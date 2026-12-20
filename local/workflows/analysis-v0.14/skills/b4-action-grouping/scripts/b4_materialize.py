#!/usr/bin/env python3
"""Validate `output/action_analysis.json` and materialize `output/guide/actions.provenance.json` (`action-aggregation-v0.5`).

Usage:
  python3 workflows/analysis-v0.14/skills/b4-action-grouping/scripts/b4_materialize.py <run_root>
"""
from __future__ import annotations

import argparse
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
sys.path.insert(0, str(Path(__file__).resolve().parents[3] / "scripts"))  # shared workflow scripts
from b4_common import ACTIVITY_REASONS, END_TYPES, START_REASONS, STATUS_OF_END, Run, clean, load_json  # noqa: E402
from common import REPO_ROOT, dump_json  # noqa: E402

sys.path.insert(0, str(REPO_ROOT))
from data_pipeline.provenance_pipeline.actions import _action_effects, _action_resources, _activity_summary  # noqa: E402
from data_pipeline.provenance_pipeline.common import digest  # noqa: E402
from data_pipeline.provenance_pipeline.derivation_analysis import unit_analysis_fingerprint  # noqa: E402

SCHEMA = "action-analysis-v0.2"


def validate(run: Run, doc: dict, unit_analysis: dict) -> list[str]:
    errors = []
    if doc.get("schema_version") != SCHEMA:
        errors.append("schema_version")
    if doc.get("unit_analysis_fingerprint") != unit_analysis_fingerprint(unit_analysis):
        errors.append("unit_analysis_fingerprint does not match output/unit_analysis.json")
    versions = {(u["semantic_key"], v["version_id"]) for u in unit_analysis["units"] for v in u["versions"]}
    seen, ids = {}, set()
    for a in doc["agent_actions"]:
        aid, agent = a["action_id"], a["agent_id"]
        ids.add(aid)
        for oid in a["operation_ids"]:
            if run.op[oid]["actor"]["agent_id"] != agent:
                errors.append(f"{aid}: {oid} is not {agent}'s operation")
            if oid in seen:
                errors.append(f"{aid}: {oid} already in {seen[oid]}")
            seen[oid] = aid
        if a["start"]["reason"] not in START_REASONS or a["end"]["type"] not in END_TYPES:
            errors.append(f"{aid}: bad start reason or end type")
        for t in a["start"]["trigger_operation_ids"]:
            if run.index[t] >= run.index[a["operation_ids"][0]] or t not in run.incoming(agent):
                errors.append(f"{aid}: trigger {t} must precede the action and bring information to {agent}")
        for ref in a["goal"]["units"]:
            if (ref["semantic_key"], ref["version_id"]) not in versions:
                errors.append(f"{aid}: unknown goal unit {ref}")
        if bool(a["goal"]["units"]) == bool(a["goal"]["inferred_title"]):
            errors.append(f"{aid}: goal needs units or an inferred title")
    for agent in run.agents:
        own = run.own_ops(agent)
        mine = [a for a in doc["agent_actions"] if a["agent_id"] == agent]
        if [o for a in mine for o in a["operation_ids"]] != own:
            errors.append(f"{agent}: actions must cover its operations once, in order, without interleaving")
    covered = [m for g in doc["global_actions"] for m in g["member_action_ids"]]
    if sorted(covered) != sorted(ids) or len(covered) != len(set(covered)):
        errors.append("global actions must partition the agent actions")
    for g in doc["global_actions"]:
        if g["start"]["reason"] not in ACTIVITY_REASONS:
            errors.append(f"{g['global_action_id']}: bad start reason")
    return errors


def shorten(text: str, limit: int) -> str:
    if len(text) <= limit:
        return text
    cut = text[:limit].rsplit(" ", 1)[0].rstrip(" ,;:")
    return cut + "..."


def goal_text(run: Run, goal: dict, agent: str | None, state_indexes: list[int]) -> str:
    if not goal["units"]:
        return f"{goal['inferred_title']} (inferred)"
    texts_out: list[str] = []
    for ref in goal["units"]:
        wording = None
        for i in state_indexes:
            for k, v, _, content in (run.goals_at.get((i, agent), {}).values() if agent else []):
                if (k, v) == (ref["semantic_key"], ref["version_id"]) and content:
                    body = content.replace('\\"', '"').replace("\\n", "\n")
                    body = "\n".join(line for line in body.splitlines() if not line.lstrip().startswith("#"))
                    wording = shorten(clean(body, 400), 80)
                    break
            if wording:
                break
        if wording is None:
            h = run.handle_of.get((ref["semantic_key"], ref["version_id"]))
            wording = run.handles[h]["title"] if h else ref["semantic_key"]
        if wording not in texts_out:
            texts_out.append(wording)
    return " · ".join(texts_out)


def local_goal_units(run: Run, agent: str, state_indexes: range, goal: dict) -> list[str]:
    """Local IDs of the cited goal units the agent held at any state of the action.

    The state before the first operation is not enough: a goal often arrives with the action's first operation (the
    task message is in that model call's input), so it is held only from the state after it.
    """
    wanted = {(g["semantic_key"], g["version_id"]) for g in goal["units"]}
    out: list[str] = []
    for i in state_indexes:
        for uid, (k, v, _, _) in run.goals_at.get((i, agent), {}).items():
            if (k, v) in wanted and uid not in out:
                out.append(uid)
    return out


def end_text(a: dict) -> str:
    ev = ", ".join(a["end"]["evidence_operation_ids"])
    return f"Ended {a['end']['type'].replace('_', ' ')}{f' ({ev})' if ev else ''}: {a['end']['explanation']}"


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("root", type=Path)
    args = ap.parse_args()

    root = args.root.resolve()
    run = Run(root / "output/guide")
    doc = load_json(root / "output/action_analysis.json")
    errors = validate(run, doc, load_json(root / "output/unit_analysis.json"))
    if errors:
        for e in errors:
            print("ERROR", e)
        return 1
    names = {o["actor"]["agent_id"]: o["actor"].get("agent_name") or o["actor"]["agent_id"] for o in run.operations}
    agent_actions, by_id = [], {}
    counter: dict[str, int] = {}
    for a in doc["agent_actions"]:
        ops = [run.op[o] for o in a["operation_ids"]]
        first, last = ops[0], ops[-1]
        title, detail, _ = _activity_summary(names[a["agent_id"]], ops)
        goal = goal_text(run, a["goal"], a["agent_id"], [first["operation_index"], last["operation_index"] + 1])
        k = counter.get(a["agent_id"], 0)
        counter[a["agent_id"]] = k + 1
        inside = [m for m in run.incoming(a["agent_id"]) if run.index[first["operation_id"]] < run.index[m] < run.index[last["operation_id"]]]
        row = {
            "action_id": a["action_id"],
            "action_index": k,
            "agent_id": a["agent_id"],
            "operation_ids": a["operation_ids"],
            "start_operation_id": first["operation_id"],
            "end_operation_id": last["operation_id"],
            "start_state_id": f"S{first['operation_index']}",
            "end_state_id": f"S{last['operation_index'] + 1}",
            "title": goal,
            "purpose": goal,
            "expected_outcome": "",
            "shared_goal": None,
            "activity_summary": title,
            "summary": " ".join(x for x in (detail or title, end_text(a)) if x),
            "status": STATUS_OF_END[a["end"]["type"]],
            "outcome": end_text(a),
            "outcome_evidence_operation_ids": a["end"]["evidence_operation_ids"],
            "goal_unit_ids": local_goal_units(run, a["agent_id"], range(first["operation_index"], last["operation_index"] + 2), a["goal"]),
            "resource_names": _action_resources(ops),
            "boundary_before": {
                "reason_type": a["start"]["reason"],
                "trigger_operation_ids": a["start"]["trigger_operation_ids"],
                "explanation": a["start"]["explanation"],
            },
            "continuation_of_action_id": a["continuation_of_action_id"],
            "same_action_triggers": [
                {"reason_type": "received_message", "trigger_operation_ids": [m], "explanation": "Message received during the action without a goal change."}
                for m in inside
            ],
            "action_effects": _action_effects(ops),
            "goal_source": "units" if a["goal"]["units"] else "inferred",
            "end": a["end"],
            "confidence": a["confidence"],
            "decided_by": a["decided_by"],
        }
        agent_actions.append(row)
        by_id[a["action_id"]] = row

    global_actions = []
    for k, g in enumerate(doc["global_actions"]):
        members = [by_id[m] for m in g["member_action_ids"]]
        op_ids = sorted({o for m in members for o in m["operation_ids"]}, key=lambda o: run.index[o])
        ops = [run.op[o] for o in op_ids]
        agents = list(dict.fromkeys(m["agent_id"] for m in members))
        title, detail, _ = _activity_summary("The MAS", ops, [f"coordinated {len(agents)} agents through {len(members)} agent actions"])
        closing = max(members, key=lambda m: run.index[m["end_operation_id"]])
        roots = [m["agent_id"] for m in members if m["agent_id"] in {x["agent_id"] for x in run.description["agents"] if not x.get("parent_agent_id")}]
        goal = goal_text(run, g["goal"], roots[0] if roots else None, [ops[0]["operation_index"], ops[0]["operation_index"] + 1, ops[-1]["operation_index"] + 1])
        global_actions.append(
            {
                "global_action_id": g["global_action_id"],
                "global_action_index": k,
                "member_action_ids": g["member_action_ids"],
                "participating_agent_ids": agents,
                "operation_ids": op_ids,
                "start_operation_id": op_ids[0],
                "end_operation_id": op_ids[-1],
                "start_state_id": f"S{ops[0]['operation_index']}",
                "end_state_id": f"S{ops[-1]['operation_index'] + 1}",
                "title": goal,
                "purpose": goal,
                "activity_summary": title,
                "summary": " ".join(x for x in (detail or title, f"Closed by {closing['action_id']}: {closing['outcome']}") if x),
                "status": closing["status"],
                "outcome": closing["outcome"],
                "outcome_evidence_operation_ids": closing["outcome_evidence_operation_ids"],
                "global_goal_unit_ids": [],
                "resource_names": _action_resources(ops),
                "boundary_before": {
                    "reason_type": g["start"]["reason"],
                    "trigger_operation_ids": g["start"]["trigger_operation_ids"],
                    "explanation": g["start"]["explanation"],
                },
                "continuation_of_global_action_id": None,
                "plan_ids": [],
                "action_effects": _action_effects(ops),
                "goal_source": "units" if g["goal"]["units"] else "inferred",
                "confidence": g["confidence"],
            }
        )
    out = {
        "schema_version": "action-aggregation-v0.5",
        "run_id": doc["run_id"],
        "analysis_schema_version": SCHEMA,
        "analysis_fingerprint": digest(doc, length=32),
        "segmentation_policy": {
            "global_action_boundary": "user_request_or_root_goal_revision",
            "agent_action_boundary": "llm_grouped_goal_assignment",
            "operation_coverage": "exactly_once_per_recorded_agent",
            "source": "v0.14_llm_grouped_with_review_and_deterministic_validation",
        },
        "agent_actions": agent_actions,
        "global_actions": global_actions,
        "plan_versions": [],
    }
    dump_json(root / "output/guide/actions.provenance.json", out, indent=1)
    manifest_path = root / "output/guide/pipeline_manifest.json"
    if manifest_path.is_file():
        manifest = load_json(manifest_path)
        manifest["stage"] = "complete"
        manifest["action_analysis_fingerprint"] = digest(doc, length=32)
        manifest["action_data_fingerprint"] = digest(out, length=32)
        if "actions.provenance.json" not in manifest.get("guide_outputs", []):
            manifest.setdefault("guide_outputs", []).append("actions.provenance.json")
        dump_json(manifest_path, manifest, indent=2)
    print(f"Materialized agent_actions={len(agent_actions)} global_actions={len(global_actions)} -> output/guide/actions.provenance.json")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
