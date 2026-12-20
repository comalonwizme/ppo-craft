"""Integration smoke tests for the actual Minecraft server (not an RL agent)."""
import argparse
import random
import statistics

from infra import Infrastructure
from protocol import ACTIONS, OBS_DIM, OBS_FIELDS

def print_frame(frame):
    print(dict(zip(OBS_FIELDS, (round(v, 3) for v in frame.obs))))
    print(frame.info)

def main():
    p = argparse.ArgumentParser()
    p.add_argument("--mode", choices=["manual", "random", "reset"], default="manual")
    p.add_argument("--steps", type=int, default=100)
    p.add_argument("--resets", type=int, default=100)
    p.add_argument("--seed", type=int, default=42)
    p.add_argument("--slots", type=int, default=1)
    p.add_argument("--slot", type=int, default=0)
    p.add_argument("--port", type=int, default=8765)
    args = p.parse_args()
    if args.steps < 1 or args.resets < 1:
        p.error("steps and resets must be positive")
    rng = random.Random(args.seed)
    with Infrastructure(slots=args.slots, port=args.port) as infra:
        print(f"Waiting for bot{args.slot}...")
        infra.wait_ready(args.slot, timeout=60)
        if args.mode == "reset":
            times = []
            for i in range(args.resets):
                frame = infra.reset(slot=args.slot, seed=args.seed+i)
                assert len(frame.obs) == OBS_DIM
                assert frame.info["logs_broken"] == 0
                assert frame.info["remaining_planned_logs"] == frame.info["planned_logs"]
                times.append(frame.info["elapsed_ms"])
                print(f"reset {i+1}/{args.resets}: {times[-1]:.0f}ms", flush=True)
            print(f"reset mean={statistics.mean(times):.0f}ms max={max(times):.0f}ms")
            return
        frame = infra.reset(slot=args.slot, seed=args.seed)
        print("Reset OK")
        print_frame(frame)
        if args.mode == "manual":
            print("Actions:", ", ".join(f"{i}={a}" for i,a in enumerate(ACTIONS)))
            print("Enter action name/id, reset, or exit.")
            while True:
                cmd = input("> ").strip()
                if cmd == "exit": return
                if cmd == "reset":
                    frame = infra.reset(slot=args.slot, seed=args.seed)
                else:
                    try:
                        a = int(cmd) if cmd.isdecimal() else ACTIONS.index(cmd)
                    except ValueError:
                        print("Unknown action"); continue
                    if not 0 <= a < len(ACTIONS):
                        print("Unknown action"); continue
                    frame = infra.step(a, slot=args.slot)
                print_frame(frame)
        else:
            samples = []
            for i in range(args.steps):
                frame = infra.step(rng.randrange(len(ACTIONS)), slot=args.slot)
                assert len(frame.obs) == OBS_DIM
                samples.append(frame.info["elapsed_ms"])
                if (i+1) % 20 == 0:
                    print(f"step {i+1}: {frame.info['logs_broken']} logs confirmed", flush=True)
            print_frame(frame)
            print(f"mean={statistics.mean(samples):.1f}ms max={max(samples):.1f}ms "
                  f"throughput={1000/statistics.mean(samples):.2f} steps/s")

if __name__ == "__main__":
    try:
        main()
    except KeyboardInterrupt:
        print("\nStopped.")
