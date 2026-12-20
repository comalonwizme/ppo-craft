import asyncio
import json
import math
import unittest

from websockets.asyncio.client import connect

from arena import make_plan, Arena
from bridge import Bridge, TransportError
from infra import Infrastructure, ResetRequired
from protocol import VERSION, OBS_DIM, ProtocolError, validate_observation


def response(request, kind, **payload):
    return {"type": kind, "version": VERSION,
            "seq": request["seq"], "episode": request["episode"], **payload}


async def handshake(ws, session):
    await ws.send(json.dumps({"type": "hello", "version": VERSION, "slot": 0, "session": session}))
    ack = json.loads(await ws.recv())
    assert ack == {"type": "hello_ack", "version": VERSION, "session": session}


class PlanTests(unittest.TestCase):
    def test_seeded_disjoint_arenas(self):
        for seed in range(1000):
            a = make_plan(0, seed)
            self.assertEqual(a, make_plan(0, seed))
            self.assertEqual(len(a.logs), 12)
            self.assertEqual(len(set(a.logs)), 12)
            self.assertFalse(set(a.logs) & set(make_plan(1, seed).logs))
            for i,(x,z) in enumerate(a.poles):
                self.assertGreaterEqual(x*x+z*z, 9)
                for xx,zz in a.poles[:i]:
                    self.assertGreaterEqual((x-xx)**2+(z-zz)**2, 9)

    def test_invalid_observation(self):
        with self.assertRaises(ProtocolError):
            validate_observation({"obs": [math.nan]*OBS_DIM, "info": {"dig_candidates": []}})
        with self.assertRaises(ProtocolError):
            validate_observation({"obs": [0]*OBS_DIM, "info": {"dig_candidates": [[1,2,"x"]]}})


class BridgeTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.bridge = Bridge(port=0)
        await self.bridge.start()
        self.port = self.bridge.server.sockets[0].getsockname()[1]
        self.url = f"ws://127.0.0.1:{self.port}"

    async def asyncTearDown(self):
        await self.bridge.close()

    async def test_exchange(self):
        async with connect(self.url) as ws:
            await handshake(ws, "a")
            await self.bridge.wait_ready(timeout=1)
            p = asyncio.create_task(self.bridge.request(0,"a","ep","prepare_reset","ack"))
            req = json.loads(await ws.recv())
            await ws.send(json.dumps(response(req,"ack")))
            self.assertEqual((await p)["type"],"ack")

    async def test_wrong_seq(self):
        async with connect(self.url) as ws:
            await handshake(ws,"a")
            await self.bridge.wait_ready(timeout=1)
            p = asyncio.create_task(self.bridge.request(0,"a","ep","step","obs"))
            req = json.loads(await ws.recv())
            bad = response(req,"obs")
            bad["seq"] += 1
            await ws.send(json.dumps(bad))
            with self.assertRaises(TransportError):
                await p

    async def test_timeout_and_reconnect(self):
        async with connect(self.url) as ws:
            await handshake(ws,"a")
            await self.bridge.wait_ready(timeout=1)
            p = asyncio.create_task(self.bridge.request(0,"a","ep","step","obs",timeout=.05))
            await ws.recv()
            with self.assertRaises(TransportError):
                await p
        async with connect(self.url) as ws:
            await handshake(ws,"b")
            await self.bridge.wait_ready(timeout=1)
            with self.assertRaises(TransportError):
                await self.bridge.request(0,"a","old","step","obs")

    async def test_disconnect(self):
        async with connect(self.url) as ws:
            await handshake(ws,"a")
            await self.bridge.wait_ready(timeout=1)
            p = asyncio.create_task(self.bridge.request(0,"a","ep","step","obs"))
            await ws.recv()
            await ws.close()
            with self.assertRaises(TransportError):
                await p


class FakeRcon:
    def __init__(self):
        self.commands = []
        self.confirmations = 0
    async def run(self, command):
        self.commands.append(command)
        return "OK"
    async def checked(self, command, allowed):
        self.commands.append(command)
        return allowed[0]
    async def is_log(self, pos):
        self.confirmations += 1
        return self.confirmations == 1  # server confirms only on the second check


class IntegrationTests(unittest.IsolatedAsyncioTestCase):
    async def test_reset_step_confirm_no_duplicate(self):
        fake = FakeRcon()
        infra = Infrastructure(port=0, rcon=fake)
        port = infra.bridge.server.sockets[0].getsockname()[1]
        plan = make_plan(0,42)
        log = list(plan.logs[0])

        async def fake_body():
            async with connect(f"ws://127.0.0.1:{port}") as ws:
                await handshake(ws,"body")
                async for raw in ws:
                    req = json.loads(raw)
                    if req["type"] in ("prepare_reset","await_location"):
                        out = response(req,"ack")
                    else:
                        candidates = [] if req["type"]=="finish_reset" else [log]
                        if req["type"]=="finish_reset":
                            assert req["logs"] == [list(p) for p in plan.logs]
                        out = response(req,"obs",obs=[0.0]*OBS_DIM,info={"dig_candidates":candidates})
                    await ws.send(json.dumps(out))

        task=asyncio.create_task(fake_body())
        try:
            with self.assertRaises(ResetRequired):
                await asyncio.to_thread(infra.step,0)
            first = await asyncio.to_thread(infra.reset,seed=42)
            self.assertEqual(first.info["planned_logs"],12)
            self.assertEqual(first.info["logs_broken"],0)
            first_step=await asyncio.to_thread(infra.step,7)
            second_step=await asyncio.to_thread(infra.step,7)
            third_step=await asyncio.to_thread(infra.step,7)
            self.assertEqual(first_step.info["logs_broken_delta"],0)
            self.assertEqual(second_step.info["logs_broken_delta"],1)
            self.assertEqual(third_step.info["logs_broken_delta"],0)
            self.assertEqual(fake.confirmations,2)
            self.assertTrue(any("kill @e[type=item,x=" in c for c in fake.commands))
        finally:
            await asyncio.to_thread(infra.close)
            await task
