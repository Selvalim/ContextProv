#!/usr/bin/env python3
"""Stage C2 deterministic lookup (`analysis-v0.14`).

Evaluates B1-identity `delivery`, `exclusion` over `operation_input` (`3.5`), enumerates `handoff` and `preservation`
judgement cases, and builds deduplicated `co_presence` candidates (`3.7`).

Usage:
  python3 workflows/analysis-v0.14/skills/c2-rule-evaluation/scripts/c2_lookup.py <run_root> [--analysis output/rule_analysis.json] [--c2 work/c2]
"""
from __future__ import annotations

import argparse
import sys
from collections import Counter
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
sys.path.insert(0, str(Path(__file__).resolve().parents[3] / "scripts"))  # shared workflow scripts
import c1_evaluators as pv  # noqa: E402
from c1_common import scope_group  # noqa: E402
from c2_common import Ctx, dump, sha  # noqa: E402
from common import rel_or_abs  # noqa: E402


def base(rule: dict, rcp: dict | None) -> dict:
    r = {
        "rule_id": rule["id"],
        "template": rule["template"],
        "tier": rule["tier"],
        "authority": rule["authority"],
        "explicit": rule.get("explicit"),
        "stated_scope": rule.get("stated_scope", "role"),
    }
    if rcp is not None:
        r.update(
            agent_id=rcp["agent_id"],
            nested=rcp["nested"],
            outside_stated_scope=rcp.get("outside_stated_scope", False),
            group=scope_group(rcp),
        )
    return r


def cause_of(ctx: Ctx, agent: str, row: dict) -> dict:
    for cls in ("revised", "substitute"):
        p = row.get(f"first_{cls}")
        if p and p["path"]:
            op = p["path"][0]["present_via"]["operation"]
            return {"kind": f"{cls}_delivered_by", "operation": op, "actor": ctx.trace.actor(op) if op else None}
    op = pv.first_task_delivery(ctx.trace, agent)
    return {"kind": "first_task_delivery", "operation": op, "actor": ctx.trace.actor(op) if op else None}


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("root", type=Path)
    ap.add_argument("--analysis", type=Path)
    ap.add_argument("--c2", type=Path)
    args = ap.parse_args()

    root = args.root.resolve()
    apath = (args.analysis or (root / "output/rule_analysis.json")).resolve()
    ctx = Ctx(root, apath)
    t, reg = ctx.trace, ctx.reg
    records: list[dict] = []

    for rule in ctx.analysis["rules"]:
        tmpl = rule["template"]
        if tmpl == "delivery" and rule.get("synthetic"):
            for rcp in rule["resolved"]["recipient_agents"]:
                records.append(
                    dict(
                        base(rule, rcp),
                        status="pass",
                        lookup_status="by_construction",
                        checkpoints=t.calls_of.get(rcp["agent_id"], []),
                    )
                )
        elif tmpl == "delivery":
            d = pv.delivery(t, rule, reg)
            for rcp in rule["resolved"]["recipient_agents"]:
                ag = rcp["agent_id"]
                row = d["agents"][ag]
                cps, reason = ctx.delivery_checkpoints(rule, ag)
                rec = dict(base(rule, rcp), lookup_status=row["status"], checkpoints=cps)
                if row["status"] == "pass":
                    rec["status"] = "pass"
                    if row.get("superseded_at"):
                        # A pass at which some checkpoints hold only a later authoritative version (D6): keep where
                        # and which version, so the result can say the issued version was superseded there.
                        rec["lookup_detail"] = {k: row[k] for k in row if k in ("counts", "first_superseded", "superseded_at")}
                elif row["status"] == "no_checkpoint":
                    rec.update(status="no_checkpoint", reason=row.get("reason") or reason)
                else:
                    cause = cause_of(ctx, ag, row)
                    rec.update(
                        status="needs_judgement",
                        cause=cause,
                        case_id=f"D-{ag}-{cause['operation']}",
                        lookup_detail={k: row[k] for k in row if k.startswith("first_") or k == "counts"},
                    )
                records.append(rec)
        elif tmpl == "exclusion":
            ex = pv.exclusion(t, rule, reg)
            for rcp in rule["resolved"]["agents"]:
                ag_res = ex["per_agent"][rcp["agent_id"]]
                rec = dict(
                    base(rule, rcp),
                    status=ag_res["status"],
                    lookup_status="operation_input_exclusion",
                    checkpoints=ag_res["checkpoints"],
                    occurrences=ag_res["occurrences"],
                    preexisting_before_start=ex["preexisting_before_start"],
                    unmatched_sources=ex["unmatched_sources"],
                )
                if ag_res.get("reason"):
                    rec["reason"] = ag_res["reason"]
                records.append(rec)
        elif tmpl == "handoff":
            for rcp in rule["resolved"]["consumer_agents"]:
                cps, dl, unres = ctx.handoff_window(rule, rcp["agent_id"])
                rec = dict(
                    base(rule, rcp),
                    lookup_status="handoff",
                    checkpoints=cps,
                    deadline_operation=dl,
                    deadline_unresolved=unres,
                )
                if ctx.active_since_issue(rule, rcp["agent_id"]) and not cps and not unres:
                    # The deadline passed before this agent's first model call (for example an agent created in a
                    # later turn): nothing could have been handed to it in time, so the rule does not apply to it.
                    rec.update(status="no_checkpoint", reason="no model call of this agent between the start point and the deadline")
                elif ctx.active_since_issue(rule, rcp["agent_id"]):
                    rec.update(status="needs_judgement", case_id=f"H-{rule['id']}-{rcp['agent_id']}")
                else:
                    # Same rule as delivery: an agent that never runs after the rule is issued is not a consumer of it.
                    rec.update(status="no_checkpoint", reason="no model call of this agent at or after the start point")
                records.append(rec)
        elif tmpl == "preservation":
            for n, chain in enumerate(rule["resolved"]["along_agents"], 1):
                records.append(
                    dict(
                        base(rule, None),
                        status="needs_judgement",
                        lookup_status="preservation",
                        chain=n,
                        chain_roles=rule["slots"]["along"][n - 1],
                        chain_agents=[[x["agent_id"] for x in hop] for hop in chain],
                        nested=any(x["nested"] for hop in chain for x in hop),
                        outside_stated_scope=any(x.get("outside_stated_scope") for hop in chain for x in hop),
                        case_id=f"P-{rule['id']}-chain{n}",
                    )
                )

    for c in ctx.analysis.get("collapsed", []):
        rule = c["rule"]
        for rcp in rule["resolved"]["recipient_agents"]:
            records.append(
                dict(
                    base(rule, rcp),
                    status="pass",
                    lookup_status="by_construction",
                    collapsed_into=c["into"],
                    checkpoints=t.calls_of.get(rcp["agent_id"], []),
                )
            )

    for r in records:
        r["record_id"] = f"{r['rule_id']}@{r.get('agent_id') or 'chain' + str(r.get('chain'))}"
    cases: dict[str, dict] = {}
    for r in records:
        if r.get("case_id"):
            cases.setdefault(r["case_id"], {"kind": r["case_id"][0], "record_ids": []})["record_ids"].append(r["record_id"])

    cp_idx = ctx.analysis.get("co_presence_index") or pv.co_presence_index(t)
    cop = pv.co_presence_candidates(t, cp_idx)
    c2 = (args.c2 or (root / "work/c2")).resolve()
    out = {
        "kind": "c2-lookup-v0.14",
        "analysis": rel_or_abs(apath, root),
        "analysis_sha256": sha(apath),
        "analysis_status": ctx.analysis.get("status"),
        "records": records,
        "cases": dict(sorted(cases.items())),
        "co_presence": cop,
    }
    dump(c2 / "lookup.json", out)
    print(
        f"{c2 / 'lookup.json'}: {len(records)} records {dict(Counter(r['status'] for r in records))}, "
        f"{len(cases)} cases {dict(Counter(c['kind'] for c in cases.values()))}"
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
