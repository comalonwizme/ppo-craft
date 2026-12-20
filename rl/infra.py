"""Sync interface for the future Gymnasium environment.

Infrastructure only: reset/step return observations and verified facts.
There is deliberately no reward, done, truncation or automatic reset.
"""
import asyncio
import concurrent.futures
import os
import secrets
import threading
import time
import uuid
from dataclasses import dataclass

from arena import Arena, ArenaPlan, make_plan
from bridge import Bridge, TransportError
from protocol import NUM_ACTIONS, validate_observation
from rcon import Rcon


class ResetRequired(RuntimeError):
    pass


@dataclass
class Frame:
    obs: list
    info: dict


@dataclass
class Episode:
    token: str
    session: str
    seed: int
    plan: ArenaPlan
    confirmed: set


class Infrastructure:
    """Use from a single synchronous caller, e.g. a future gym.Env.

    All protocol and world-episode state lives on one asyncio event loop.
    Multiple slots are supported, but vectorized stepping isn't implemented yet.
    """
    def __init__(self, slots=1, *, host="127.0.0.1", port=8765,
                 ground_y=None, rcon=None):
        self.bridge = Bridge(slots, host, port)
        self.arena = Arena(rcon or Rcon())
        self.ground_y = int(os.environ.get("MC_GROUND_Y", "-60")) if ground_y is None else ground_y
        self.slots = slots
        self._episodes = {}
        self._closed = False
        self._started = concurrent.futures.Future()
        self._thread = threading.Thread(target=self._run, name="mcrl-transport", daemon=True)
        self._thread.start()
        self._started.result(timeout=10)

    def _run(self):
        self._loop = asyncio.new_event_loop()
        asyncio.set_event_loop(self._loop)
        try:
            self._loop.run_until_complete(self.bridge.start())
        except BaseException as error:
            self._started.set_exception(error)
            self._loop.close()
            return
        self._started.set_result(None)
        try:
            self._loop.run_forever()
        finally:
            pending = asyncio.all_tasks(self._loop)
            for task in pending:
                task.cancel()
            if pending:
                self._loop.run_until_complete(asyncio.gather(*pending, return_exceptions=True))
            self._loop.run_until_complete(self._loop.shutdown_asyncgens())
            self._loop.run_until_complete(self._loop.shutdown_default_executor())
            self._loop.close()

    def _call(self, coro):
        if self._closed:
            coro.close()
            raise RuntimeError("Infrastructure is closed")
        future = asyncio.run_coroutine_threadsafe(coro, self._loop)
        try:
            return future.result()
        except KeyboardInterrupt:
            future.cancel()
            raise

    def _check_slot(self, slot):
        if type(slot) is not int or not 0 <= slot < self.slots:
            raise ValueError(f"Invalid slot: {slot}")

    def wait_ready(self, slot=0, timeout=30):
        self._check_slot(slot)
        return self._call(self.bridge.wait_ready(slot, timeout))

    @staticmethod
    def _frame(reply, ep, delta, elapsed_ms):
        data = validate_observation(reply)
        info = dict(data["info"])
        info.update(
            episode=ep.token,
            seed=ep.seed,
            logs_broken=len(ep.confirmed),
            logs_broken_delta=delta,
            planned_logs=len(ep.plan.logs),
            remaining_planned_logs=len(ep.plan.logs)-len(ep.confirmed),
            elapsed_ms=elapsed_ms,
        )
        return Frame(data["obs"], info)

    async def _reset(self, slot, seed):
        start = time.monotonic()
        self._episodes.pop(slot, None)
        session = await self.bridge.wait_ready(slot, timeout=30)
        if seed is None:
            seed = secrets.randbits(32)
        token = str(uuid.uuid4())
        plan = make_plan(slot, seed, self.ground_y)
        ep = Episode(token, session, seed, plan, set())
        try:
            await self.bridge.request(slot, session, token, "prepare_reset", "ack")
            await self.arena.teleport(plan)
            await self.bridge.request(slot, session, token, "await_location", "ack",
                                      timeout=12, **plan.location())
            await self.arena.build(plan)
            reply = await self.bridge.request(slot, session, token, "finish_reset", "obs",
                                              timeout=16, **plan.reset_payload())
            frame = self._frame(reply, ep, 0, (time.monotonic()-start)*1000)
            self._episodes[slot] = ep
            return frame
        except (Exception, asyncio.CancelledError):
            await self.bridge.invalidate(slot, session)
            raise

    def reset(self, *, slot=0, seed=None):
        self._check_slot(slot)
        return self._call(self._reset(slot, seed))

    async def _step(self, slot, action):
        start = time.monotonic()
        ep = self._episodes.get(slot)
        if ep is None:
            raise ResetRequired("Call reset() before step()")
        try:
            reply = await self.bridge.request(slot, ep.session, ep.token, "step", "obs",
                                              timeout=5, action=action)
            data = validate_observation(reply)
            before = len(ep.confirmed)
            await self.arena.confirm_candidates(ep.plan, data["info"]["dig_candidates"], ep.confirmed)
            if self.bridge.session(slot) != ep.session:
                raise TransportError("Connection changed while confirming block state")
            return self._frame(reply, ep, len(ep.confirmed)-before,
                               (time.monotonic()-start)*1000)
        except (Exception, asyncio.CancelledError):
            # Unknown transition -> no synthetic reward or observation.
            self._episodes.pop(slot, None)
            await self.bridge.invalidate(slot, ep.session)
            raise

    def step(self, action, *, slot=0):
        self._check_slot(slot)
        if type(action) is not int or not 0 <= action < NUM_ACTIONS:
            raise ValueError(f"Invalid action id: {action}")
        return self._call(self._step(slot, action))

    def close(self):
        if self._closed:
            return
        try:
            self._call(self.bridge.close())
        finally:
            self._closed = True
            self._loop.call_soon_threadsafe(self._loop.stop)
            self._thread.join(timeout=12)
            if self._thread.is_alive():
                raise RuntimeError("Transport thread did not stop")

    def __enter__(self):
        return self

    def __exit__(self, *_):
        self.close()
