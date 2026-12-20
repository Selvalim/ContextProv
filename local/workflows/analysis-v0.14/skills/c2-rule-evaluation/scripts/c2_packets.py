#!/usr/bin/env python3
"""Build self-contained Stage C2 judgement packets and `index.json` (`analysis-v0.14`).

Usage:
  python3 workflows/analysis-v0.14/skills/c2-rule-evaluation/scripts/c2_packets.py <run_root> [--c2 work/c2] [--suffix .json] [--batch-kb 120]
"""
from __future__ import annotations

import argparse
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
sys.path.insert(0, str(Path(__file__).resolve().parents[3] / "scripts"))  # shared workflow scripts
from c2_common import OMIT_KINDS, Ctx, c2_dir, common_args, dump, load  # noqa: E402
from common import WORKFLOW_ROOT, rel_or_abs  # noqa: E402

EVAL_GUIDE = WORKFLOW_ROOT / "skills/c2-rule-evaluation/references/eval-guide.md"

README = {
    "D": [
        f"Delivery case. Follow `{EVAL_GUIDE}` (section 'Delivery').",
        "agent: the agent whose context is judged. checkpoints: its model calls at which the rules must hold.",
        "rules: requirements whose B1 identity lookup did not confirm presence at every checkpoint; judge each clause from the texts.",
        "delivered_texts: every text a recorded message delivered to the agent.",
        "other_sources: every other text in the agent's model-call inputs at those checkpoints (`present_at`).",
    ],
    "H": [
        f"Handoff case. Follow `{EVAL_GUIDE}` (section 'Handoff').",
        "rule: what the producer role(s) must hand to the consumer by the resolved deadline.",
        "producer_texts: texts the producer agents sent or authored. consumer_texts: texts delivered to or in the consumer's inputs up to the deadline.",
    ],
    "P": [
        f"Preservation case. Follow `{EVAL_GUIDE}` (section 'Preservation').",
        "rule: the unit's text and must-survive clauses. hops: texts sent on each step of the role chain after issuance.",
    ],
}


def compress(present: list[str], all_cps: list[str]):
    return "all" if present == all_cps else present


def tool_defs(ctx: Ctx, present: dict, cps: list[str]) -> dict:
    ids = sorted(s for s in present if ctx.trace.kind.get(s) in OMIT_KINDS)
    return {
        "note": "harness tool definitions in model-call inputs; not shown, covered by term search",
        "sources": ids,
        "present_at": sorted({c for s in ids for c in present[s]}, key=lambda c: ctx.trace.idx[c]) if ids else [],
    }


def clause_rows(rule: dict) -> list[dict]:
    return [{"n": c["n"], "text": c["text"], "segment": c["segment"], "span": c["span"]} for c in rule["clauses"]]


def rule_head(rule: dict) -> dict:
    return {
        "rule_id": rule["id"],
        "template": rule["template"],
        "statement": rule["statement"],
        "tier": rule["tier"],
        "authority": rule["authority"],
        "requirement_text": rule["source"]["text"],
        "issued_at": rule["source"]["issued_at"],
        "clauses": clause_rows(rule),
    }


def delivery_packet(ctx: Ctx, recs: list[dict]) -> dict:
    t = ctx.trace
    agent = recs[0]["agent_id"]
    cps = sorted({c for r in recs for c in r["checkpoints"]}, key=lambda c: t.idx[c])
    rules = []
    for r in recs:
        rule = ctx.rules[r["rule_id"]]
        rules.append(
            dict(
                rule_head(rule),
                unit=rule["slots"]["unit"],
                nested=r["nested"],
                outside_stated_scope=r["outside_stated_scope"],
                lookup_status=r["lookup_status"],
                lookup_detail=r.get("lookup_detail"),
                checkpoints=compress(r["checkpoints"], cps),
                by=(rule["resolved"].get("by_after_issue") or {}).get("event"),
            )
        )
    delivered = ctx.delivered_to(agent, t.idx[cps[-1]] if cps else None)
    dsrc = {s for _, _, s in delivered}
    present = ctx.sources_at(cps)
    return {
        "agent": {"agent_id": agent, "harness_name": t.agent_info[agent].get("description"), "nested": recs[0]["nested"]},
        "cause": recs[0]["cause"],
        "checkpoints": cps,
        "partly_recorded_checkpoints": [c for c in cps if ctx.partly(c)],
        "rules": rules,
        "delivered_texts": [ctx.source_entry(s, compress(present.get(s, []), cps), full=True, operation=op, sender=snd) for op, snd, s in delivered],
        "other_sources": [ctx.source_entry(s, compress(p, cps)) for s, p in sorted(present.items(), key=lambda x: x[0]) if s not in dsrc and t.kind.get(s) not in {"empty"} | OMIT_KINDS],
        "tool_definitions_omitted": tool_defs(ctx, present, cps),
    }


def handoff_packet(ctx: Ctx, rec: dict) -> dict:
    t = ctx.trace
    rule = ctx.rules[rec["rule_id"]]
    res, s = rule["resolved"], rule["slots"]
    consumer = rec["agent_id"]
    cps, dl, unres = rec["checkpoints"], rec["deadline_operation"], rec["deadline_unresolved"]
    prods = {x["agent_id"] for p in res["producers"] for x in p["agents"]}
    start = t.idx[rule["source"]["issued_at"]]
    ptexts, seen = [], set()
    for op, snd, rcv, src in ctx.sent_by(prods):
        if t.idx[op] >= start:
            ptexts.append(ctx.source_entry(src, full=True, operation=op, sender=snd, receiver=rcv, how="message_sent"))
            seen.add(src)
    for op, ag, src in ctx.authored_outputs(prods):
        if t.idx[op] >= start and src not in seen:
            ptexts.append(ctx.source_entry(src, full=True, operation=op, sender=ag, how="authored_output"))
            seen.add(src)
    end = t.idx[dl] if dl else None
    delivered = list(ctx.delivered_to(consumer, end))
    present = ctx.sources_at(cps)
    dsrc = {src for _, _, src in delivered}
    cond = res.get("condition")
    return {
        "rule": dict(
            rule_head(rule),
            product=s["product"],
            condition={"text": cond["text"], "description": cond.get("description")} if cond else None,
            producers=[{"role": p["role"], "agents": [x["agent_id"] for x in p["agents"]]} for p in res["producers"]],
            consumer={"role": s["consumer"], "agent_id": consumer, "nested": rec["nested"], "outside_stated_scope": rec["outside_stated_scope"]},
            deadline={
                "event": s["deadline"]["event"],
                "role": s["deadline"].get("role"),
                "description": s["deadline"].get("description"),
                "operation": dl,
                "unresolved": unres,
                **({"note": "no such event recorded: texts up to trace end are given"} if unres else {}),
            },
        ),
        "checkpoints": cps,
        "partly_recorded_checkpoints": [c for c in cps if ctx.partly(c)],
        "producer_texts": ptexts,
        "consumer_texts": [ctx.source_entry(src, compress(present.get(src, []), cps), full=True, operation=op, sender=snd, how="delivered") for op, snd, src in delivered]
        + [ctx.source_entry(src, compress(p, cps), how="in_model_call_input") for src, p in sorted(present.items()) if src not in dsrc and t.kind.get(src) not in {"empty"} | OMIT_KINDS],
        "tool_definitions_omitted": tool_defs(ctx, present, cps),
    }


def preservation_packet(ctx: Ctx, rec: dict) -> dict:
    t = ctx.trace
    rule = ctx.rules[rec["rule_id"]]
    start = t.idx[rule["source"]["issued_at"]]
    roles, agents = rec["chain_roles"], rec["chain_agents"]
    hops = []
    for i in range(len(roles) - 1):
        frm, to = set(agents[i]), set(agents[i + 1])
        texts = [ctx.source_entry(src, full=True, operation=op, sender=snd, receiver=rcv) for op, snd, rcv, src in ctx.sent_by(frm, to) if t.idx[op] >= start]
        hops.append({"hop": i + 1, "from_role": roles[i], "to_role": roles[i + 1], "from_agents": sorted(frm), "to_agents": sorted(to), "texts": texts})
    return {
        "rule": dict(rule_head(rule), unit=rule["slots"]["unit"], must_survive=rule["slots"]["must_survive"], nested=rec["nested"], outside_stated_scope=rec["outside_stated_scope"]),
        "chain_roles": roles,
        "hops": hops,
    }


def main() -> int:
    ap = common_args(argparse.ArgumentParser(description=__doc__))
    ap.add_argument("--batch-kb", type=int, default=120)
    args = ap.parse_args()

    root = args.root.resolve()
    c2 = c2_dir(args)
    lk = load(c2 / "lookup.json")
    ap_ = Path(lk["analysis"])
    ctx = Ctx(root, ap_ if ap_.is_absolute() else (root / ap_))
    recs = {r["record_id"]: r for r in lk["records"]}
    out = c2 / "packets"
    out.mkdir(parents=True, exist_ok=True)
    for old in out.glob("[DHP]-*.json"):
        old.unlink()

    index = []
    for cid, case in lk["cases"].items():
        rs = [recs[x] for x in case["record_ids"]]
        body = {"D": lambda: delivery_packet(ctx, rs), "H": lambda: handoff_packet(ctx, rs[0]), "P": lambda: preservation_packet(ctx, rs[0])}[case["kind"]]()
        pk = {
            "packet": "c2-case-packet-v0.14",
            "case_id": cid,
            "kind": {"D": "delivery", "H": "handoff", "P": "preservation"}[case["kind"]],
            "readme": README[case["kind"]],
            "answer_path": rel_or_abs(c2 / "outputs" / f"{cid}{args.suffix}", root),
            **body,
        }
        path = out / f"{cid}.json"
        dump(path, pk)
        index.append({"case_id": cid, "kind": pk["kind"], "packet": rel_or_abs(path, root), "bytes": path.stat().st_size, "rules": [r["rule_id"] for r in rs], "answer_path": pk["answer_path"]})

    limit = args.batch_kb * 1000
    batches: list[dict] = []
    for e in sorted(index, key=lambda e: (-e["bytes"], e["case_id"])):
        b = next((b for b in batches if b["bytes"] + e["bytes"] <= limit), None)
        if b is None:
            b = {"bytes": 0, "cases": []}
            batches.append(b)
        b["cases"].append(e["case_id"])
        b["bytes"] += e["bytes"]
    for n, b in enumerate(batches, 1):
        b["batch"] = f"B{n:02d}"
        b["cases"].sort()

    dump(out / "index.json", {"kind": "c2-packet-index-v0.14", "analysis": lk["analysis"], "guide": str(EVAL_GUIDE), "cases": index, "batches": batches})
    sizes = sorted(e["bytes"] for e in index)
    if sizes:
        print(f"{out}: {len(index)} packets ({sum(sizes) / 1000:.0f} kB; min {sizes[0] / 1000:.1f}, max {sizes[-1] / 1000:.1f} kB), {len(batches)} batches")
    else:
        print(f"{out}: 0 judgement cases needed")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
