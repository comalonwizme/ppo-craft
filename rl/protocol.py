"""Shared contract, loaded from the same file as the Mineflayer body."""
import json
import math
from pathlib import Path

SPEC = json.loads((Path(__file__).resolve().parents[1] / "shared/protocol.json").read_text())
VERSION = SPEC["version"]
ACTIONS = tuple(SPEC["actions"])
OBS_FIELDS = tuple(SPEC["observation"])
OBS_DIM = len(OBS_FIELDS)
NUM_ACTIONS = len(ACTIONS)


class ProtocolError(RuntimeError):
    pass


def validate_observation(msg):
    obs, info = msg.get("obs"), msg.get("info")
    if not isinstance(obs, list) or len(obs) != OBS_DIM:
        raise ProtocolError(f"Expected {OBS_DIM} observation features")
    if any(type(x) not in (int, float) or not math.isfinite(x) or not -1 <= x <= 1 for x in obs):
        raise ProtocolError("Non-finite or out-of-range observation")
    if not isinstance(info, dict):
        raise ProtocolError("Missing info object")
    candidates = info.get("dig_candidates")
    if not isinstance(candidates, list) or len(candidates) > 512:
        raise ProtocolError("Invalid dig_candidates")
    for p in candidates:
        if not isinstance(p, list) or len(p) != 3 or any(type(v) is not int for v in p):
            raise ProtocolError("Invalid dig candidate coordinates")
    return {"obs": obs, "info": info}
