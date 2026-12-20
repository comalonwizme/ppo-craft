"""Reproducible Phase 1a arena plans and RCON-owned world resets."""
from dataclasses import dataclass
import random
from protocol import ProtocolError

HALF = 7        # 15x15 inside the wall
SLOT_SPACING = 40
DEFAULT_Y = -60
TREE_COUNT = 4
POLE_HEIGHT = 3
TOP_CLEARANCE = 6


@dataclass(frozen=True)
class ArenaPlan:
    slot: int
    bounds: dict
    spawn: list
    yaw: int
    poles: tuple
    logs: tuple

    def location(self):
        return {"spawn": self.spawn, "bounds": self.bounds}

    def reset_payload(self):
        return {**self.location(), "logs": [list(p) for p in self.logs]}


def make_plan(slot, seed, ground_y=DEFAULT_Y):
    if type(slot) is not int or slot < 0:
        raise ValueError("Invalid arena slot")
    rng = random.Random(seed)
    cx = slot * SLOT_SPACING
    bounds = dict(x1=cx-HALF, x2=cx+HALF, z1=-HALF, z2=HALF,
                  y=ground_y, top=ground_y+TOP_CLEARANCE)
    # Poles are at least 3 blocks from spawn, and >=3 blocks from each other.
    candidates = [(x,z) for x in range(-HALF+2, HALF-1)
                  for z in range(-HALF+2, HALF-1) if x*x+z*z >= 9]
    rng.shuffle(candidates)
    poles = []
    for x,z in candidates:
        p = (cx+x, z)
        if all((p[0]-a)**2+(p[1]-b)**2 >= 9 for a,b in poles):
            poles.append(p)
        if len(poles) == TREE_COUNT:
            break
    if len(poles) != TREE_COUNT:
        raise RuntimeError("Couldn't place all poles")
    logs = tuple((x, ground_y+dy, z) for x,z in poles for dy in range(POLE_HEIGHT))
    return ArenaPlan(slot, bounds, [cx+0.5, ground_y, 0.5],
                     rng.randrange(-180, 180), tuple(poles), logs)


class Arena:
    def __init__(self, rcon):
        self.rcon = rcon

    async def teleport(self, plan):
        x,y,z = plan.spawn
        # Command response can differ by server locale/version; the body
        # separately verifies position, ground contact and loaded corners.
        await self.rcon.run(f"tp bot{plan.slot} {x} {y} {z} {plan.yaw} 0")

    async def build(self, p):
        """Call only after the body confirms teleport and loaded arena corners."""
        r = self.rcon
        b = p.bounds
        x1,x2,z1,z2,y,top = (b[k] for k in ("x1","x2","z1","z2","y","top"))
        name = f"bot{p.slot}"
        fill_ok = ("successfully filled", "no blocks were filled")
        # Remove every old block from the interior, not just known logs.
        await r.checked(f"fill {x1} {y} {z1} {x2} {top} {z2} minecraft:air", fill_ok)
        await r.checked(f"fill {x1} {y-1} {z1} {x2} {y-1} {z2} minecraft:grass_block", fill_ok)
        for a,b_,c,d in [
            (x1-1,z1-1,x2+1,z1-1), (x1-1,z2+1,x2+1,z2+1),
            (x1-1,z1-1,x1-1,z2+1), (x2+1,z1-1,x2+1,z2+1),
        ]:
            await r.checked(f"fill {a} {y} {b_} {c} {y+2} {d} minecraft:bedrock", fill_ok)
        # Do not delete items in other arenas or elsewhere in this world.
        await r.checked(f"kill @e[type=item,x={x1},y={y-1},z={z1},dx={x2-x1},dy={top-y+2},dz={z2-z1}]", ("killed", "no entity was found", "no entities found"))
        await r.run(f"gamemode survival {name}")
        await r.checked(f"clear {name}", ("removed", "no items were found"))
        for x,z in p.poles:
            await r.checked(f"fill {x} {y} {z} {x} {y+POLE_HEIGHT-1} {z} minecraft:oak_log[axis=y]", fill_ok)
        await r.checked(f"give {name} minecraft:iron_axe", ("gave",))
        # No assumption that success of /give proves all earlier commands worked:
        # finish_reset checks the actual client-visible inventory and all logs.

    async def confirm_candidates(self, plan, candidates, confirmed):
        known = set(plan.logs)
        for p in candidates:
            pos = tuple(p)
            if pos not in known:
                raise ProtocolError(f"Dig candidate outside plan: {pos}")
            if pos not in confirmed and not await self.rcon.is_log(pos):
                confirmed.add(pos)
