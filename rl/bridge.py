"""Async WebSocket transport only. No reward, Gymnasium, or learning logic."""
import asyncio
import json
from dataclasses import dataclass
from websockets.asyncio.server import serve
from websockets.exceptions import ConnectionClosed

from protocol import VERSION, ProtocolError


class TransportError(RuntimeError):
    pass


@dataclass
class Peer:
    ws: object
    session: str
    pending: asyncio.Future | None = None
    seq: int | None = None


class Bridge:
    def __init__(self, slots=1, host="127.0.0.1", port=8765):
        if type(slots) is not int or not 1 <= slots <= 32:
            raise ValueError("slots must be 1..32")
        self.slots, self.host, self.port = slots, host, port
        self.peers = {}
        self.seq = 0
        self.server = None

    async def start(self):
        self.server = await serve(
            self._handler, self.host, self.port, max_size=256 * 1024,
            close_timeout=1, ping_interval=10, ping_timeout=10,
        )

    def session(self, slot):
        peer = self.peers.get(slot)
        if peer is None:
            raise TransportError(f"Slot {slot} isn't connected")
        return peer.session

    async def wait_ready(self, slot=0, timeout=30):
        deadline = asyncio.get_running_loop().time() + timeout
        while slot not in self.peers:
            if asyncio.get_running_loop().time() >= deadline:
                raise TransportError(f"Slot {slot} not connected after {timeout}s")
            await asyncio.sleep(0.1)
        return self.peers[slot].session

    @staticmethod
    def _fail(peer, reason):
        if peer.pending is not None and not peer.pending.done():
            peer.pending.set_exception(TransportError(reason))

    async def _handler(self, ws):
        peer = slot = None
        try:
            hello = json.loads(await asyncio.wait_for(ws.recv(), 5))
            if not isinstance(hello, dict):
                raise ProtocolError("Expected hello object")
            slot = hello.get("slot")
            session = hello.get("session")
            if (hello.get("type") != "hello" or type(hello.get("version")) is not int
                or hello["version"] != VERSION or type(slot) is not int
                or not 0 <= slot < self.slots or not isinstance(session, str)
                or not 1 <= len(session) <= 128):
                raise ProtocolError("Invalid hello / protocol version / slot")
            peer = Peer(ws, session)
            await ws.send(json.dumps({"type": "hello_ack", "version": VERSION, "session": session}))
            old = self.peers.get(slot)
            self.peers[slot] = peer
            if old is not None:
                self._fail(old, "Slot replaced by a new connection")
                await old.ws.close(code=1008, reason="Slot replaced")
            print(f"[bridge] slot {slot} connected ({session[:8]})", flush=True)

            async for raw in ws:
                msg = json.loads(raw)
                if self.peers.get(slot) is not peer:
                    break
                # No stale/unsolicited messages are ever used as transitions.
                if (not isinstance(msg, dict) or peer.pending is None
                    or peer.pending.done() or type(msg.get("seq")) is not int
                    or msg.get("seq") != peer.seq or type(msg.get("version")) is not int
                    or msg["version"] != VERSION):
                    raise ProtocolError("Unexpected or mismatched response")
                peer.pending.set_result(msg)
        except (json.JSONDecodeError, ProtocolError, asyncio.TimeoutError) as error:
            if peer is not None:
                self._fail(peer, str(error))
            await ws.close(code=1008, reason="Invalid protocol")
        except ConnectionClosed:
            pass
        finally:
            if peer is not None:
                self._fail(peer, "Minecraft body disconnected")
                if self.peers.get(slot) is peer:
                    del self.peers[slot]

    async def request(self, slot, session, episode, message_type, expected, timeout=3, **payload):
        peer = self.peers.get(slot)
        if peer is None or peer.session != session:
            raise TransportError("Slot disconnected or session changed; reset required")
        if peer.pending is not None:
            raise TransportError("Another request is already in flight for this slot")
        self.seq += 1
        seq = self.seq
        future = asyncio.get_running_loop().create_future()
        peer.pending, peer.seq = future, seq
        message = {"type": message_type, "version": VERSION, "seq": seq, "episode": episode, **payload}
        try:
            async with asyncio.timeout(timeout):
                await peer.ws.send(json.dumps(message, allow_nan=False))
                reply = await future
            if self.peers.get(slot) is not peer:
                raise TransportError("Slot replaced during request")
            if reply.get("episode") != episode:
                raise ProtocolError("Episode mismatch")
            if reply.get("type") == "error":
                raise TransportError(str(reply.get("message", "Remote body error")))
            if reply.get("type") != expected:
                raise ProtocolError(f"Expected {expected}, got {reply.get('type')}")
            return reply
        except (TimeoutError, ConnectionClosed, ProtocolError, TransportError) as error:
            # Closing makes a late reply unusable. Do not substitute stale obs.
            if self.peers.get(slot) is peer:
                del self.peers[slot]
            await peer.ws.close(code=1008, reason="Request failed; reset required")
            raise TransportError(f"{message_type} failed: {error}") from error
        except asyncio.CancelledError:
            await peer.ws.close(code=1008, reason="Request cancelled")
            raise
        finally:
            if not future.done():
                future.cancel()
            elif not future.cancelled():
                future.exception()  # consume any teardown error
            if peer.pending is future:
                peer.pending, peer.seq = None, None

    async def close(self):
        if self.server is not None:
            self.server.close()
            await self.server.wait_closed()
            self.server = None

    async def invalidate(self, slot, session):
        peer = self.peers.get(slot)
        if peer is not None and peer.session == session:
            del self.peers[slot]
            self._fail(peer, "Session invalidated")
            await peer.ws.close(code=1008, reason="Reset required")
