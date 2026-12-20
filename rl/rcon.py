"""Run the already working itzg rcon-cli through the existing Compose service.

No Minecraft operator privileges for bots; no RCON port exposed to the host.
"""
import asyncio
import os
import subprocess
from pathlib import Path


class RconError(RuntimeError):
    pass


class Rcon:
    def __init__(self, project_dir=None, service="paper", timeout=8):
        self.project_dir = Path(project_dir or os.environ.get(
            "MC_COMPOSE_DIR", Path(__file__).resolve().parents[1]
        )).resolve()
        self.service, self.timeout = service, timeout
        # Optional explicit filename: existing compose.yml/docker-compose.yml is
        # otherwise discovered by Docker Compose in project_dir.
        self.compose_file = os.environ.get("MC_COMPOSE_FILE")

    def _run(self, command):
        args = ["docker", "compose"]
        if self.compose_file:
            args += ["-f", self.compose_file]
        args += ["exec", "-T", self.service, "rcon-cli", command]
        try:
            result = subprocess.run(
                args, cwd=self.project_dir, capture_output=True, text=True,
                timeout=self.timeout, check=False,
            )
        except (OSError, subprocess.TimeoutExpired) as error:
            raise RconError(f"RCON invocation failed: {command}: {error}") from error
        if result.returncode != 0:
            raise RconError(f"RCON command failed: {command}: {result.stderr.strip()}")
        output = result.stdout.strip()
        return output

    async def run(self, command):
        return await asyncio.to_thread(self._run, command)

    async def is_log(self, pos):
        """Authoritative server test; unknown replies must NOT become rewards."""
        x, y, z = pos
        result = (await self.run(f"execute if block {x} {y} {z} minecraft:oak_log")).lower()
        if "test passed" in result and "test failed" not in result:
            return True
        if "test failed" in result and "test passed" not in result:
            return False
        raise RconError(f"Unexpected block-test result: {result!r}")

    async def checked(self, command, allowed):
        output = await self.run(command)
        if not any(token.lower() in output.lower() for token in allowed):
            raise RconError(f"Unexpected answer to {command!r}: {output!r}")
        return output
