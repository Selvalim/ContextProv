#!/usr/bin/env python3
"""Validate a Stage B4 action-grouping answer (`analysis-v0.14`).

Usage:
  python3 workflows/analysis-v0.14/skills/b4-action-grouping/scripts/b4_check.py <run_root> <answer.json> [--batch NAME | --agents A1,A2]
"""
from __future__ import annotations

import argparse
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
sys.path.insert(0, str(Path(__file__).resolve().parents[3] / "scripts"))  # shared workflow scripts
from b4_common import CONFIDENCE, END_TYPES, START_REASONS, load_json  # noqa: E402


def check_agent(index: dict, agent: str, row: dict, op_order: dict[str, int]) -> list[str]:
    errors: list[str] = []
    info = index["agents"].get(agent)
    if info is None:
        return [f"{agent}: unknown agent"]
    own, incoming = info["own"], set(info["incoming"])
    held = info.get("held_goals")
    n, nxt = len(own), 1
    actions = row.get("actions") or []
    if not actions:
        return [f"{agent}: no actions"]
    if held is None:
        errors.append(f"{agent}: work/b4/index.json records no held goals; rebuild it with b4_packets.py")
    for k, act in enumerate(actions, 1):
        where = f"{agent} action {k}"
        ops = act.get("ops")
        if not (isinstance(ops, list) and len(ops) == 2 and all(isinstance(x, int) for x in ops)):
            errors.append(f"{where}: ops must be [first, last]")
            continue
        if ops[0] != nxt or ops[1] < ops[0] or ops[1] > n:
            errors.append(f"{where}: ops {ops} must start at {nxt} and end <= {n}")
        nxt = ops[1] + 1
        first_op = own[min(max(ops[0], 1), n) - 1]
        last_op = own[min(max(ops[1], 1), n) - 1]
        start = act.get("start") or {}
        reason = start.get("reason")
        if reason not in START_REASONS:
            errors.append(f"{where}: start.reason must be one of {sorted(START_REASONS)}")
        trig = start.get("trigger") or []
        if not isinstance(trig, list):
            errors.append(f"{where}: start.trigger must be a list")
            trig = []
        for t in trig:
            if t not in incoming:
                errors.append(f"{where}: trigger {t} is not a message received by {agent}")
            elif op_order[t] > op_order[first_op]:
                errors.append(f"{where}: trigger {t} comes after the action's first operation {first_op}")
        if reason in {"new_task", "goal_revised"} and not trig:
            errors.append(f"{where}: {reason} requires a trigger")
        if reason in {"initial", "subgoal_switch"} and trig:
            errors.append(f"{where}: {reason} takes no trigger (a message-started action is new_task or goal_revised)")
        if reason == "initial" and k != 1:
            errors.append(f"{where}: only the first action can be initial")
        cont = act.get("continues")
        if reason == "resumed":
            if not (isinstance(cont, int) and 1 <= cont < k):
                errors.append(f"{where}: resumed requires continues = an earlier action number")
        elif cont is not None:
            errors.append(f"{where}: continues is only for resumed")
        if not (isinstance(start.get("why"), str) and start["why"].strip()):
            errors.append(f"{where}: start.why required")
        goal = act.get("goal") or {}
        units, title = goal.get("units") or [], goal.get("title")
        if not isinstance(units, list):
            errors.append(f"{where}: goal.units must be a list")
            units = []
        # The action's states run from the one before its first operation to the one after its last (state i is
        # the context before operation i), the states whose goals `b4_materialize.py` links to the action.
        span = (op_order[first_op], op_order[last_op] + 1)
        for u in units:
            if u not in index["handles"]:
                errors.append(f"{where}: unknown goal unit {u}")
            elif held is not None and not any(s <= span[1] and span[0] <= e for s, e in held.get(u, [])):
                errors.append(f"{where}: goal unit {u} is not in {agent}'s context during the action (cite only goals it holds then)")
        if len(units) > 3:
            errors.append(f"{where}: cite at most 3 goal units")
        if bool(units) == bool(isinstance(title, str) and title.strip()):
            errors.append(f"{where}: give either goal units or an inferred title, not both or neither")
        if isinstance(title, str) and len(title.split()) > 10:
            errors.append(f"{where}: inferred title longer than 10 words")
        end = act.get("end") or {}
        if end.get("type") not in END_TYPES:
            errors.append(f"{where}: end.type must be one of {sorted(END_TYPES)}")
        ev = end.get("evidence") or []
        if not isinstance(ev, list) or any(e not in op_order for e in ev):
            errors.append(f"{where}: end.evidence must list existing operation ids")
        elif end.get("type") != "trace_end" and not ev:
            errors.append(f"{where}: end.evidence required for {end.get('type')}")
        if not (isinstance(end.get("why"), str) and end["why"].strip()):
            errors.append(f"{where}: end.why required")
        if act.get("confidence") not in CONFIDENCE:
            errors.append(f"{where}: confidence must be one of {sorted(CONFIDENCE)}")
    if nxt != n + 1:
        errors.append(f"{agent}: operations 1..{n} not fully covered (next uncovered {nxt})")
    return errors


def check(root: Path, answer: dict, agents: list[str]) -> list[str]:
    index = load_json(root / "work/b4/index.json")
    order = {o["operation_id"]: i for i, o in enumerate(load_json(root / "output/guide/operations.provenance.json")["operations"])}
    errors = []
    got: dict = {}
    for row in answer.get("agents", []):
        if row.get("agent") in got:
            errors.append(f"agent {row.get('agent')}: listed twice; give each agent one row")
            continue
        got[row.get("agent")] = row
    for a in agents:
        if a not in got:
            errors.append(f"missing agent {a}")
    for a, row in got.items():
        if a not in agents:
            errors.append(f"unexpected agent {a}")
            continue
        errors += check_agent(index, a, row, order)
    return errors


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("root", type=Path)
    ap.add_argument("answer", type=Path)
    g = ap.add_mutually_exclusive_group(required=True)
    g.add_argument("--batch")
    g.add_argument("--agents")
    args = ap.parse_args()

    index = load_json(args.root / "work/b4/index.json")
    agents = index["batches"][args.batch] if args.batch else [x.strip() for x in args.agents.split(",") if x.strip()]
    errors = check(args.root, load_json(args.answer), agents)
    for e in errors:
        print("ERROR", e)
    print(f"{len(errors)} error(s)")
    return 1 if errors else 0


if __name__ == "__main__":
    raise SystemExit(main())
