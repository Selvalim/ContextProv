#!/usr/bin/env python3
"""Resolve Stage B4 answers into `output/action_analysis.json` (`action-analysis-v0.2`, `analysis-v0.14`).

Usage:
  python3 workflows/analysis-v0.14/skills/b4-action-grouping/scripts/b4_resolve.py <run_root> activities-packet
  python3 workflows/analysis-v0.14/skills/b4-action-grouping/scripts/b4_resolve.py <run_root> check-activities <activities.json>
  python3 workflows/analysis-v0.14/skills/b4-action-grouping/scripts/b4_resolve.py <run_root> write
"""
from __future__ import annotations

import argparse
import hashlib
import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
sys.path.insert(0, str(Path(__file__).resolve().parents[3] / "scripts"))  # shared workflow scripts
from b4_common import ACTIVITY_REASONS, CONFIDENCE, Run, load_json  # noqa: E402
from common import REPO_ROOT, WORKFLOW_ROOT, dump_json  # noqa: E402

SCHEMA = "action-analysis-v0.2"
ACTIVITIES_GUIDE = WORKFLOW_ROOT / "skills/b4-action-grouping/references/activities-guide.md"


def agent_actions(root: Path, run: Run) -> list[dict]:
    index = load_json(root / "work/b4/index.json")
    rows: dict[str, tuple[list[dict], str]] = {}
    for batch in sorted(index["batches"]):
        p = root / f"work/b4/outputs/batch-{batch}.json"
        for row in load_json(p)["agents"]:
            if row["agent"] in rows:
                raise SystemExit(f"agent {row['agent']} is answered twice in the B4 batch outputs ({p.name}); each agent needs one row")
            rows[row["agent"]] = (row["actions"], "author")
    review_path = root / "work/b4/outputs/review.json"
    if review_path.exists():
        reviewed: set[str] = set()
        for r in load_json(review_path)["agents"]:
            if r["agent"] in reviewed:
                raise SystemExit(f"agent {r['agent']} is reviewed twice in {review_path.name}; each agent needs one row")
            reviewed.add(r["agent"])
            if r["verdict"] == "replace":
                rows[r["agent"]] = (r["actions"], "review_replace")
            else:
                rows[r["agent"]] = (rows[r["agent"]][0], "author_confirmed_by_review")
    out = []
    for agent, (actions, by) in rows.items():
        own = index["agents"][agent]["own"]
        for k, a in enumerate(actions):
            out.append(
                {
                    "action_id": f"{agent}AC{k}",
                    "agent_id": agent,
                    "operation_ids": own[a["ops"][0] - 1: a["ops"][1]],
                    "start": {
                        "reason": a["start"]["reason"],
                        "trigger_operation_ids": a["start"].get("trigger") or [],
                        "explanation": a["start"]["why"],
                    },
                    "goal": {
                        "units": [{k2: index["handles"][h][k2] for k2 in ("semantic_key", "version_id")} for h in a["goal"].get("units") or []],
                        "inferred_title": a["goal"].get("title"),
                    },
                    "end": {
                        "type": a["end"]["type"],
                        "evidence_operation_ids": a["end"].get("evidence") or [],
                        "explanation": a["end"]["why"],
                    },
                    "continuation_of_action_id": f"{agent}AC{a['continues'] - 1}" if a.get("continues") else None,
                    "confidence": a["confidence"],
                    "decided_by": by,
                }
            )
    out.sort(key=lambda a: run.index[a["operation_ids"][0]])
    return out


def handle_of(index: dict, ref: dict) -> str:
    return next(h for h, v in index["handles"].items() if v["semantic_key"] == ref["semantic_key"] and v["version_id"] == ref["version_id"])


def root_agents(run: Run) -> list[str]:
    return [a for a in run.agents if not next(x for x in run.description["agents"] if x["agent_id"] == a).get("parent_agent_id")]


def external_after_start(run: Run, roots: list[str]) -> list[str]:
    out: list[str] = []
    for r in roots:
        own = run.own_ops(r)
        first_idx = run.index[own[0]] if own else 0
        for m in run.incoming(r):
            if run.op[m]["actor"]["agent_id"] not in run.agents and run.index[m] > first_idx:
                out.append(m)
    return out


def activities_packet(root: Path) -> int:
    run = Run(root / "output/guide")
    index = load_json(root / "work/b4/index.json")
    acts = agent_actions(root, run)
    roots = root_agents(run)
    external = external_after_start(run, roots)
    lines = [
        "# Global activities (`analysis-v0.14`)",
        "",
        f"Follow `{ACTIVITIES_GUIDE}`. Write output to `work/b4/outputs/activities.json`.",
        "",
    ]
    for r in roots:
        own = run.own_ops(r)
        first = run.index[own[0]] if own else 0
        goals = run.goals_at.get((first, r), {})
        lines.append(f"Root agent {r} goals at start: " + "; ".join(f'{run.handle_of[(g[0], g[1])]} "{g[2]}"' for g in goals.values()))
        lines.append("External user messages received by the root agent after start and goal changes caused:")
        for m in run.incoming(r):
            o = run.op[m]
            if o["actor"]["agent_id"] in run.agents or run.index[m] <= first:
                continue
            lines.append(f"- {m}: {run.describe(m, 400)}")
            for _, gkey, version, title, kind in run.goal_changes.get((run.index[m] + 1, r), []):
                lines.append(f'    goal {kind}: {run.handle_of[(gkey, version)]} "{title}"')
    lines += ["", "Agent actions (time order):"]
    for a in acts:
        goal = "; ".join(f'{handle_of(index, u)} "{index["handles"][handle_of(index, u)]["title"]}"' for u in a["goal"]["units"]) or f'(inferred) {a["goal"]["inferred_title"]}'
        lines.append(
            f"- {a['action_id']} ({a['agent_id']}) {a['operation_ids'][0]}..{a['operation_ids'][-1]}: "
            f"start {a['start']['reason']} {a['start']['trigger_operation_ids'] or ''}; goal {goal}; ended {a['end']['type']}"
        )
    (root / "work/b4/packets/activities.md").write_text("\n".join(lines) + "\n", encoding="utf-8")
    print(f"activities packet written (external_messages_after_start={len(external)})")
    return 0


def check_activities(root: Path, path: Path) -> list[str]:
    run = Run(root / "output/guide")
    index = load_json(root / "work/b4/index.json")
    roots = root_agents(run)
    external = set(external_after_start(run, roots))
    errors: list[str] = []
    prev = -1
    acts = load_json(path).get("activities") or []
    if not acts:
        errors.append("no activities")
    for k, a in enumerate(acts, 1):
        start = a.get("start") or {}
        if start.get("reason") not in ACTIVITY_REASONS:
            errors.append(f"activity {k}: start.reason must be one of {sorted(ACTIVITY_REASONS)}")
        trig = start.get("trigger") or []
        if k == 1 and (start.get("reason") != "initial" or trig):
            errors.append("activity 1: must be initial without trigger")
        if k > 1:
            if start.get("reason") == "initial":
                errors.append(f"activity {k}: only activity 1 is initial")
            if len(trig) != 1 or trig[0] not in external:
                errors.append(f"activity {k}: needs exactly one trigger, an external user message to root ({sorted(external)})")
            elif run.index[trig[0]] <= prev:
                errors.append(f"activity {k}: triggers must be in time order")
            else:
                prev = run.index[trig[0]]
        if not (isinstance(start.get("why"), str) and start["why"].strip()):
            errors.append(f"activity {k}: start.why required")
        goal = a.get("goal") or {}
        units, title = goal.get("units") or [], goal.get("title")
        if any(u not in index["handles"] for u in units) or len(units) > 3:
            errors.append(f"activity {k}: goal units must be known handles, at most 3")
        if bool(units) == bool(isinstance(title, str) and title.strip()):
            errors.append(f"activity {k}: give either goal units or a title")
        elif isinstance(title, str) and len(title.split()) > 10:
            errors.append(f"activity {k}: title longer than 10 words")
        if a.get("confidence") not in CONFIDENCE:
            errors.append(f"activity {k}: bad confidence")
    return errors


def write_action_analysis(root: Path) -> int:
    sys.path.insert(0, str(REPO_ROOT))
    from data_pipeline.provenance_pipeline.derivation_analysis import unit_analysis_fingerprint  # noqa: PLC0415

    run = Run(root / "output/guide")
    index = load_json(root / "work/b4/index.json")
    acts = agent_actions(root, run)
    path = root / "work/b4/outputs/activities.json"
    roots = root_agents(run)
    external = external_after_start(run, roots)
    if path.exists():
        errs = check_activities(root, path)
        if errs:
            for e in errs:
                print("ERROR", e)
            return 1
        answer = load_json(path)["activities"]
        by = "llm_activities"
    elif not external:
        first = {r: run.index[run.own_ops(r)[0]] for r in roots if run.own_ops(r)}
        handles: list[str] = []
        for r, i in first.items():
            for k2, v2, _, _ in run.goals_at.get((i, r), {}).values():
                h = run.handle_of[(k2, v2)]
                if h not in handles:
                    handles.append(h)
        answer = [
            {
                "start": {"reason": "initial", "trigger": [], "why": "The trace records no external user request after the start."},
                "goal": {"units": handles[:3], "title": None if handles else "Team task"},
                "confidence": "high",
            }
        ]
        by = "deterministic_single_activity"
    else:
        raise SystemExit("external user messages exist after start; run the `b4-activities` subagent step first")

    starts = [run.index[a["start"]["trigger"][0]] if a["start"].get("trigger") else -1 for a in answer]
    members: list[list[str]] = [[] for _ in answer]
    for a in acts:
        first_idx = run.index[a["operation_ids"][0]]
        k = max(i for i, s in enumerate(starts) if s < first_idx)
        members[k].append(a["action_id"])
    empty = [k + 1 for k, mem in enumerate(members) if not mem]
    if empty:
        raise SystemExit(
            f"activities {empty} have no agent action that starts after their trigger: every action continues across that user message. "
            "An activity needs at least one action. Have the b4-activities author remove the activity, or, if an agent's work did change "
            "at that message, have the action author cut that agent's action there; then run this step again"
        )
    globals_ = []
    for k, (a, mem) in enumerate(zip(answer, members)):
        globals_.append(
            {
                "global_action_id": f"GAC{k}",
                "member_action_ids": mem,
                "start": {
                    "reason": a["start"]["reason"],
                    "trigger_operation_ids": a["start"].get("trigger") or [],
                    "explanation": a["start"]["why"],
                },
                "goal": {
                    "units": [{k2: index["handles"][h][k2] for k2 in ("semantic_key", "version_id")} for h in a["goal"].get("units") or []],
                    "inferred_title": a["goal"].get("title"),
                },
                "confidence": a["confidence"],
                "decided_by": by,
            }
        )
    analysis = load_json(root / "output/unit_analysis.json")
    doc = {
        "schema_version": SCHEMA,
        "run_id": analysis["run_id"],
        "unit_analysis_fingerprint": unit_analysis_fingerprint(analysis),
        "agent_actions": acts,
        "global_actions": globals_,
    }
    dump_json(root / "output/action_analysis.json", doc, indent=1)
    print(
        f"agent actions={len(acts)} global activities={len(globals_)} members={[len(m) for m in members]} "
        f"sha={hashlib.sha256(json.dumps(doc, sort_keys=True).encode()).hexdigest()[:12]}"
    )
    return 0


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("root", type=Path)
    sub = ap.add_subparsers(dest="cmd", required=True)
    sub.add_parser("activities-packet")
    chk = sub.add_parser("check-activities")
    chk.add_argument("answer", type=Path)
    sub.add_parser("write")
    args = ap.parse_args()

    root = args.root.resolve()
    if args.cmd == "activities-packet":
        return activities_packet(root)
    if args.cmd == "check-activities":
        errs = check_activities(root, args.answer)
        for e in errs:
            print("ERROR", e)
        print(f"{len(errs)} error(s)")
        return 1 if errs else 0
    return write_action_analysis(root)


if __name__ == "__main__":
    raise SystemExit(main())
