#!/usr/bin/env python3
"""Build Stage B4 action-grouping packets (`analysis-v0.14`, trace- and model-agnostic).

Usage:
  python3 workflows/analysis-v0.14/skills/b4-action-grouping/scripts/b4_packets.py <run_root> [--batch-kb 60] [--batches-json FILE]
"""
from __future__ import annotations

import argparse
import random
from bisect import bisect_right
import re
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
sys.path.insert(0, str(Path(__file__).resolve().parents[3] / "scripts"))  # shared workflow scripts
from b4_common import Run, baseline  # noqa: E402
from common import WORKFLOW_ROOT, agent_sort_key, dump_json, load_json, pack_agent_batches  # noqa: E402

ACTION_GUIDE = WORKFLOW_ROOT / "skills/b4-action-grouping/references/action-guide.md"


def goal_line(run: Run, rows: list[tuple], agent_goals_before: dict) -> str:
    parts = []
    for _, gkey, version, title, kind in rows:
        h = run.handle_of[(gkey, version)]
        note = (
            "new version of a goal it had"
            if kind == "changed"
            else ("already present" if any(g[0] == gkey and g[1] == version for g in agent_goals_before.values()) else "added")
        )
        parts.append(f'{h} "{title}" ({note})')
    return "   goals: " + "; ".join(parts)


def timeline(run: Run, agent: str) -> tuple[list[str], list[str]]:
    own = run.own_ops(agent)
    incoming = run.incoming(agent)
    events = sorted([(run.index[o], "own", o) for o in own] + [(run.index[o], "in", o) for o in incoming])
    parent = next((a.get("parent_agent_id") for a in run.description["agents"] if a["agent_id"] == agent), None)
    lines = [f"## Agent {agent} ({run.agent_label[agent]}; parent {parent or 'none'})", ""]
    first = run.index[own[0]]
    start_goals = run.goals_at.get((first, agent), {})
    carried = {(r[1], r[2]) for m in incoming if run.index[m] < first for r in run.goal_changes.get((run.index[m] + 1, agent), [])}
    shown = [g for g in start_goals.values() if (g[0], g[1]) not in carried]
    if shown:
        lines.append("Goals in context before its first operation: " + "; ".join(f'{run.handle_of[(g[0], g[1])]} "{g[2]}"' for g in shown))
    lines.append("```")
    k, prev_turn = 0, None
    for idx, side, oid in events:
        before = run.goals_at.get((idx, agent), {})
        if side == "in":
            sender = run.op[oid]["actor"]["agent_id"]
            handed = run.handoffs(agent).get(oid)
            if handed and run.op[oid]["operation_type"] != "message_send":
                lines.append(
                    f"<- {oid} from {sender} (no message recorded; harness passed information into {agent}'s later input: "
                    f"{'; '.join(handed[:6])}{' …' if len(handed) > 6 else ''}): {run.describe(oid)}"
                )
            else:
                desc = run.describe(oid)
                lines.append(f"<- {oid} from {sender}: {desc.split(': ', 1)[1] if ': ' in desc else desc}")
        else:
            k += 1
            turn = run.turn(oid)
            if turn is not None and turn != prev_turn:
                lines.append("(harness marker: new turn begins)")
            prev_turn = turn
            lines.append(f"[{k}] {oid} {run.describe(oid)}")
        rows = run.goal_changes.get((idx + 1, agent))
        if rows:
            lines.append(goal_line(run, rows, before))
    lines.append("```")
    return lines, own


def sample(run: Run, agents: list[str], share: float, seed: int) -> list[str]:
    """Agents for the blind pass. Agents that worked in more than one user turn come first, because an agent with a
    single task has one action and no boundary on which two passes could disagree."""
    if not agents:
        return []
    turn_starts = [run.index[o["operation_id"]] for o in run.operations if o.get("operation_type") == "message_send" and o.get("operation_subtype") == "user_input"]
    multi = [a for a in agents if len({bisect_right(turn_starts, run.index[op]) for op in run.own_ops(a)}) > 1]
    rest = [a for a in agents if a not in multi]
    rng, n = random.Random(seed), min(len(agents), max(1, round(share * len(agents))))
    picked = rng.sample(multi, min(n, len(multi)))
    return picked + rng.sample(rest, n - len(picked))


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("root", type=Path)
    ap.add_argument("--batch-kb", type=int, default=60)
    ap.add_argument("--batches-json", type=Path)
    ap.add_argument("--sample-seed", type=int, default=9)
    ap.add_argument("--sample-share", type=float, default=0.2)
    args = ap.parse_args()

    root = args.root.resolve()
    run = Run(root / "output/guide")
    active_agents = sorted([a for a in run.agents if run.own_ops(a)], key=agent_sort_key)
    rendered = {a: timeline(run, a) for a in active_agents}
    if args.batches_json:
        batches = load_json(args.batches_json)
    else:
        weights = [(a, len("\n".join(rendered[a][0]).encode("utf-8"))) for a in active_agents]
        batches = pack_agent_batches(weights, target_bytes=args.batch_kb * 1000)

    out_dir = root / "work/b4/packets"
    out_dir.mkdir(parents=True, exist_ok=True)
    for old_pkt in out_dir.glob("batch-*.md"):
        old_pkt.unlink()

    sample_agents = sorted(sample(run, active_agents, args.sample_share, args.sample_seed), key=agent_sort_key)
    index = {"handles": run.handles, "agents": {}, "batches": batches, "sample_agents": sample_agents}

    for name, agents in batches.items():
        body = [f"# Action grouping packet: batch {name}", "", f"Follow `{ACTION_GUIDE}`. Group each agent's numbered own operations into actions.", ""]
        used: set[str] = set()
        for agent in agents:
            lines, own = rendered[agent]
            body += lines + [""]
            index["agents"][agent] = {"own": own, "incoming": run.incoming(agent), "batch": name, "held_goals": run.held_goals(agent)}
            used.update(h for line in lines for h in re.findall(r"\bU\d+\b", line))
        legend = ["Goal units mentioned in this packet (handle: title | identity, version):"] + [
            f"- {h}: {run.handles[h]['title']} | {run.handles[h]['semantic_key']}, {run.handles[h]['version_id']}"
            for h in sorted(used, key=lambda x: int(x[1:]))
        ]
        body[4:4] = legend + [""]
        (out_dir / f"batch-{name}.md").write_text("\n".join(body) + "\n", encoding="utf-8")
        print(
            f"batch {name}: agents {agents}, own ops {sum(len(index['agents'][a]['own']) for a in agents)}, "
            f"{(out_dir / f'batch-{name}.md').stat().st_size // 1000} kB"
        )

    if sample_agents:
        sbody = ["# Action grouping packet: blind sample", "", f"Follow `{ACTION_GUIDE}`. Group each agent's numbered own operations into actions.", ""]
        sused: set[str] = set()
        for agent in sample_agents:
            lines, _ = rendered[agent]
            sbody += lines + [""]
            sused.update(h for line in lines for h in re.findall(r"\bU\d+\b", line))
        slegend = ["Goal units mentioned in this packet (handle: title | identity, version):"] + [
            f"- {h}: {run.handles[h]['title']} | {run.handles[h]['semantic_key']}, {run.handles[h]['version_id']}"
            for h in sorted(sused, key=lambda x: int(x[1:]))
        ]
        sbody[4:4] = slegend + [""]
        (out_dir / "sample.md").write_text("\n".join(sbody) + "\n", encoding="utf-8")
        print(f"sample: agents {sample_agents}, {(out_dir / 'sample.md').stat().st_size // 1000} kB")

    dump_json(root / "work/b4/index.json", index, indent=1)
    dump_json(root / "work/b4/baseline.json", baseline(run), indent=1)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
