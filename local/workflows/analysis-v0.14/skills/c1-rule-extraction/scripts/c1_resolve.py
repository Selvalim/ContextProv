#!/usr/bin/env python3
"""Merge Stage C1 answers into `work/c1/packets/review.json` (`--draft`) or `output/rule_analysis.json` (`analysis-v0.14`).

Usage:
  python3 workflows/analysis-v0.14/skills/c1-rule-extraction/scripts/c1_resolve.py <run_root> [--roles F] [--rules F] [--review F] [--draft] [--out F]

Defaults: `work/c1/outputs/{roles,rules,review}.json` -> `output/rule_analysis.json` (or `work/c1/packets/review.json` with `--draft`).
"""
from __future__ import annotations

import argparse
import sys
from collections import defaultdict
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
sys.path.insert(0, str(Path(__file__).resolve().parents[3] / "scripts"))  # shared workflow scripts
from c1_check import apply_review, check_roles, check_rules  # noqa: E402
from c1_common import (  # noqa: E402
    TEMPLATES,
    Trace,
    agent_ids,
    dump,
    is_nested,
    load,
    packet_registry,
    resolve_event,
    resolve_recipients,
)
from c1_evaluators import co_presence_index  # noqa: E402
from common import rel_or_abs, sha256_file  # noqa: E402


def authority_of(rule: dict, reg: dict) -> str:
    return "analyst" if rule.get("explicit") is False else reg[rule["segment"]]["authority_hint"]


def unit_sources(unit: dict, trace: Trace, reg: dict) -> list[str]:
    fam, ver = unit["family"], unit["version"]
    if fam in reg and reg[fam].get("coarse"):
        return [reg[fam]["source"]] + list(reg[fam].get("also_in") or [])
    return sorted({l["source"] for l in trace.family.get(fam, []) if l["version"] == ver and l["id"] == ver})


def cannot_fail(trace: Trace, srcs: list[str], agents: list[str]) -> bool:
    if not agents or not srcs:
        return False
    for a in agents:
        calls = trace.calls_of.get(a, [])
        if not calls or not all(set(srcs) & set(trace.input_sources.get(c, [])) for c in calls):
            return False
    return True


def built_in_co_presence_rules() -> list[dict]:
    """Emit the 2 consolidated built-in `default_policy` rules (`3.7`)."""
    return [
        {
            "id": "DEFAULT-NO-REDUNDANCY",
            "template": "co_presence",
            "tier": "observation",
            "authority": "default_policy",
            "explicit": False,
            "origin": "built_in",
            "statement": "A model-visible context should not contain semantically redundant units that add no distinct information.",
            "source": {"segments": [], "basis": "default_policy", "name": "context-economy"},
            "clauses": [],
            "slots": {"kind": "redundancy", "scope": "every model-call input"},
            "rationale": "Consolidated v0.14 built-in redundancy policy; evaluated in Stage C2 with materiality filtering.",
        },
        {
            "id": "DEFAULT-NO-CONTRADICTION",
            "template": "co_presence",
            "tier": "observation",
            "authority": "default_policy",
            "explicit": False,
            "origin": "built_in",
            "statement": "A model-visible context should not contain incompatible goals, instructions, or status claims without an explicit conflict marker.",
            "source": {"segments": [], "basis": "default_policy", "name": "context-consistency"},
            "clauses": [],
            "slots": {"kind": "contradiction", "scope": "every model-call input"},
            "rationale": "Consolidated v0.14 built-in contradiction policy covering multi-version coexistence, opposite modalities, and cross-family conflicts.",
        },
    ]


def build(root: Path, roles_path: Path, rules_path: Path, review_path: Path | None, status: str) -> dict:
    trace = Trace(root)
    reg = packet_registry(root)
    roles, rules_ans = load(roles_path), load(rules_path)
    errs: list[str] = []
    review = None
    if review_path:
        review = load(review_path)
        roles, rules_ans, e = apply_review(roles, rules_ans, review, reg)
        errs += e
    e1, w1 = check_roles(trace, roles)
    e2, w2, resolved = check_rules(trace, reg, roles, rules_ans)
    errs += e1 + e2
    if errs:
        for e in errs:
            print(f"ERROR: {e}")
        raise SystemExit(f"c1_resolve: {len(errs)} errors; run c1_check.py and fix answers")

    roots = trace.root_agents()
    order = {sid: i for i, sid in enumerate(reg)}
    origin_of: dict[int, str] = {}
    if review:
        added = [r for c in review.get("rule_changes", []) if c.get("action") == "add" for r in [c.get("rule")]]
        replaced = [c.get("rule") for c in review.get("rule_changes", []) if c.get("action") == "replace"]
        for r in rules_ans["rules"]:
            origin_of[id(r)] = "review_add" if any(r is x for x in added) else "review_replace" if any(r is x for x in replaced) else "analyst"

    out_rules, collapsed = [], []
    for r, info in zip(rules_ans["rules"], resolved):
        seg = reg[r["segment"]]
        auth = authority_of(r, reg)
        issued = trace.first_occurrence(seg["source"])
        rec: dict = {
            "id": info["id"],
            "template": r["template"],
            "tier": "issue" if auth in {"user", "harness", "scenario_spec"} else "observation",
            "authority": auth,
            "explicit": r["explicit"],
            "statement": r["statement"],
            "source": {
                "segments": [r["segment"]] + list(r.get("also_segments") or []),
                "source_id": seg["source"],
                "span": seg["span"],
                "text": seg["text"],
                "title": seg.get("title"),
                "scenario_reference": seg.get("scenario_reference"),
                "issued_at": issued,
            },
            "clauses": info["clauses"],
            "slots": r["slots"],
            "stated_scope": info["scope"],
            "scope_evidence": info["scope_evidence"],
            "rationale": r["rationale"],
            "origin": origin_of.get(id(r), "analyst"),
        }
        s = r["slots"]
        sc = info["scope"]

        def event(spec: dict) -> dict:
            ev = resolve_event(
                trace,
                spec,
                agent_ids(resolve_recipients(roles, [spec["role"]], roots)) if spec.get("role") else [],
                issued,
                agent_ids(resolve_recipients(roles, [spec["to_role"]], roots)) if spec.get("to_role") else None,
            )
            if ev["operation"] is None and spec["event"] != "next_user_message":
                w2.append(f"{info['id']}: {spec['event']} of {spec.get('role')} has no recorded event at or after {issued} (deadline_unresolved; rule kept)")
            return ev

        if r["template"] == "delivery":
            agents = resolve_recipients(roles, s["recipients"], roots, sc)
            srcs = unit_sources(s["unit"], trace, reg)
            rec["resolved"] = {"recipient_agents": agents, "unit_sources": srcs}
            if s.get("by"):
                ev = event(s["by"])
                rec["resolved"]["by_after_issue"] = ev
                rec["resolved"]["deadline_unresolved"] = ev["operation"] is None and s["by"]["event"] != "next_user_message"
            if not agents:
                w2.append(f"{info['id']}: recipients resolve to no agent")
            if not s.get("by") and cannot_fail(trace, srcs, agent_ids(agents)):
                collapsed.append(rec)
                continue
        elif r["template"] == "exclusion":
            agents = resolve_recipients(roles, s["roles"], roots, sc)
            rec["resolved"] = {"agents": agents, "unmatched_sources": info["unmatched_sources"]}
            if s.get("after"):
                ev = event(s["after"])
                rec["resolved"]["after_issue"] = ev
                rec["resolved"]["deadline_unresolved"] = ev["operation"] is None and s["after"]["event"] != "next_user_message"
            if not agents:
                w2.append(f"{info['id']}: exclusion roles resolve to no agent")
        elif r["template"] == "handoff":
            d = s["deadline"]
            prods = s["producer"] if isinstance(s["producer"], list) else [s["producer"]]
            ev = event(d)
            rec["resolved"] = {
                "producers": [{"role": p, "agents": resolve_recipients(roles, [p], roots, sc)} for p in prods],
                "consumer_agents": resolve_recipients(roles, [s["consumer"]], roots, sc),
                "deadline_agents": resolve_recipients(roles, [d["role"]], roots, sc) if d.get("role") else [],
                "deadline_after_issue": ev,
                "deadline_unresolved": ev["operation"] is None and d["event"] != "next_user_message",
                "condition": info.get("condition"),
            }
        elif r["template"] == "preservation":
            rec["resolved"] = {
                "along_agents": [[resolve_recipients(roles, [role], roots, sc) for role in chain] for chain in s["along"]],
                "unit_sources": unit_sources(s["unit"], trace, reg),
            }
        out_rules.append(rec)

    per_agent: dict[str, list[dict]] = defaultdict(list)
    for c in collapsed:
        for a in agent_ids(c["resolved"]["recipient_agents"]):
            per_agent[a].append(c)
    synthetic = []
    for a in sorted(per_agent, key=lambda x: (len(x), x)):
        cs = per_agent[a]
        auths = {c["authority"] for c in cs}
        srcs = sorted({s for c in cs for s in c["resolved"]["unit_sources"]})
        first = trace.calls_of[a][0]
        synthetic.append(
            {
                "id": f"R-{a}-initial-prompt",
                "template": "delivery",
                "tier": "observation",
                "authority": next(x for x in ("user", "scenario_spec", "harness", "analyst") if x in auths) if auths else "default_policy",
                "explicit": True,
                "synthetic": True,
                "origin": "generated",
                "statement": f"Initial prompt delivered to {a} ({trace.agent_info[a].get('description')}): {len(cs)} requirement(s) whose source is in {a}'s first model-call input ({first}) and every later one.",
                "source": {
                    "segments": sorted({sg for c in cs for sg in c["source"]["segments"]}, key=lambda x: order.get(x, 10**6)),
                    "source_ids": srcs,
                    "authorities": sorted(auths),
                },
                "clauses": [],
                "slots": {"recipient_agent": a, "units": [c["slots"]["unit"] for c in cs], "sources": srcs},
                "resolved": {
                    "recipient_agents": [{"agent_id": a, "nested": is_nested(a, trace.parent(a), roots), "outside_stated_scope": False}],
                    "unit_sources": srcs,
                },
                "collapsed_rule_ids": [c["id"] for c in cs],
                "rationale": "These delivery rules cannot fail: the unit's source is in the agent's initial input and persists across all inputs.",
            }
        )

    tmpl_order = {t: i for i, t in enumerate(TEMPLATES)}
    out_rules.sort(key=lambda x: (order.get(x["source"]["segments"][0], 10**6), tmpl_order[x["template"]], x["id"]))
    collapsed.sort(key=lambda x: (order.get(x["source"]["segments"][0], 10**6), x["id"]))
    cp_idx = co_presence_index(trace)
    rules_all = out_rules + synthetic + built_in_co_presence_rules()

    set_aside = []
    for x in sorted(rules_ans.get("set_aside", []), key=lambda x: order.get(x["segment"], 10**6)):
        seg = reg[x["segment"]]
        set_aside.append(
            {
                "segment": x["segment"],
                "reason": x["reason"],
                "note": x.get("note"),
                "title": seg.get("title"),
                "authority_hint": seg["authority_hint"],
                "also_in_rules": [r["id"] for r in out_rules + collapsed if x["segment"] in r["source"]["segments"]],
            }
        )

    by_id = {r["agent_id"]: r for r in roles["agents"]}
    inputs = {
        "packet_requirements": root / "work/c1/packets/requirements.json",
        "packet_roles": root / "work/c1/packets/roles.json",
        "links": root / "output/links.json",
        "roles_answer": roles_path,
        "rules_answer": rules_path,
    }
    if review_path:
        inputs["review"] = review_path
    counts: dict[str, int] = defaultdict(int)
    for r in rules_all:
        counts[r["template"]] += 1

    return {
        "schema_version": "rule-analysis-v0.14",
        "status": status,
        "run_id": trace.description.get("run_id"),
        "inputs": {k: {"path": rel_or_abs(p, root), "sha256": sha256_file(p)} for k, p in inputs.items()},
        "role_table": {
            "root_agents": roots,
            "agents": [
                dict(by_id[a], harness_name=trace.agent_info[a].get("description"), nested=is_nested(a, by_id[a].get("parent_agent_id"), roots))
                for a in trace.agents
            ],
        },
        "counts": {
            "rules": len(rules_all),
            "by_template": dict(counts),
            "collapsed": len(collapsed),
            "synthetic_initial_prompt": len(synthetic),
            "set_aside": len(set_aside),
            "by_tier": {t: sum(1 for r in rules_all if r["tier"] == t) for t in ("issue", "observation")},
        },
        "rules": rules_all,
        "co_presence_index": cp_idx,
        "collapsed": [
            {
                "rule": c,
                "into": [f"R-{a}-initial-prompt" for a in agent_ids(c["resolved"]["recipient_agents"])],
                "reason": "by_construction: the unit's source is in every model-call input of every recipient from its first one",
            }
            for c in collapsed
        ],
        "set_aside": set_aside,
        "warnings": w1 + w2,
    }


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("root", type=Path)
    ap.add_argument("--roles", type=Path)
    ap.add_argument("--rules", type=Path)
    ap.add_argument("--review", type=Path)
    ap.add_argument("--draft", action="store_true")
    ap.add_argument("--out", type=Path)
    args = ap.parse_args()

    root = args.root.resolve()
    roles = args.roles or root / "work/c1/outputs/roles.json"
    rules = args.rules or root / "work/c1/outputs/rules.json"
    review = None if args.draft else (args.review or (root / "work/c1/outputs/review.json"))
    for p in (roles, rules):
        if not p.exists():
            raise SystemExit(f"missing C1 answer {p}")
    if review and not review.exists():
        if args.review:
            raise SystemExit(f"review file {review} does not exist")
        review = None
    doc = build(root, roles, rules, review, "draft" if args.draft else ("reviewed" if review else "unreviewed"))
    out = args.out or (root / ("work/c1/packets/review.json" if args.draft else "output/rule_analysis.json"))
    dump(out, doc)
    c = doc["counts"]
    print(f"{out}: {c['rules']} rules {c['by_template']}, {c['collapsed']} collapsed, {c['set_aside']} set aside, {len(doc['warnings'])} warnings")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
