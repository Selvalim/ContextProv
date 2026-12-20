#!/usr/bin/env python3
"""Stage C2 materiality: packets, author-answer checker and review checker (`analysis-v0.14`).

One author labels each discrepancy; one reviewer then confirms or overrides those labels in a two-phase
source-first review. The reviewed label is final (`c2_resolve.py` applies the overrides).

Usage:
  python3 workflows/analysis-v0.14/skills/c2-rule-evaluation/scripts/c2_materiality.py <run_root> packets [--c2 work/c2] [--suffix .json] [--batch-kb 250] [--batch-clauses 40]
  python3 workflows/analysis-v0.14/skills/c2-rule-evaluation/scripts/c2_materiality.py <run_root> check <answer.json> [--c2 work/c2]
  python3 workflows/analysis-v0.14/skills/c2-rule-evaluation/scripts/c2_materiality.py <run_root> check-review <review.json> --batch <Mxx> [--c2 work/c2]

Files (under `<c2>/materiality/`):
  packets/<case-id>.json, packets/index.json   what to label, in batches Mxx
  outputs/<case-id>.json                       author answers
  reviews/<Mxx>.json                           reviewer answers, one per batch
"""
from __future__ import annotations

import argparse
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
sys.path.insert(0, str(Path(__file__).resolve().parents[3] / "scripts"))  # shared workflow scripts
from c2_check import answer_path, evidence, merge_review, verify  # noqa: E402
from c2_common import Ctx, c2_dir, dump, fully_recorded, load, load_ctx, quote_limit, timing_gaps  # noqa: E402
from common import WORKFLOW_ROOT, rel_or_abs  # noqa: E402

SCHEMA = "c2-materiality-v0.14"
REVIEW_SCHEMA = "c2-materiality-review-v0.14"
LABELS = ("lost", "covered", "narrowed", "unclear")
LABEL_STATUSES = {"altered", "absent", "dropped"}
MAT_GUIDE = WORKFLOW_ROOT / "skills/c2-rule-evaluation/references/materiality-guide.md"

README = [
    f"Materiality packet. Follow `{MAT_GUIDE}`.",
    "case_packet: the case's evaluation packet; read it for the eligible texts the agent had.",
    "clauses: each clause to label, with the requirement clause, rule statement, tier, agent/chain, and checked status + evidence.",
    "missing_at (delivery clauses): the checkpoints at which the agent does not hold the clause's own text. A `present` clause "
    "is listed when its text is held only at `present_at` (it arrived after the first checkpoint, or was lost later): judge "
    "its absence at `missing_at`. A `covered` label must quote a statement held at every checkpoint in `missing_at`.",
    "Label every listed clause exactly once. Do not re-judge status and do not decide final verdicts.",
]


def reviewed_answers(c2: Path, suffix: str, case_ids) -> dict[str, dict]:
    rp = c2 / "outputs" / f"review{suffix}"
    review = {c["case_id"]: c for c in load(rp).get("cases", [])} if rp.exists() else {}
    out = {}
    for cid in case_ids:
        p = answer_path(c2, cid, suffix)
        ans = load(p) if p.exists() else None
        if cid in review:
            ans = merge_review(ans, review[cid], [])
        if ans is not None:
            out[cid] = ans
    return out


def clauses_to_label(ctx: Ctx, lk: dict, cid: str, ann: dict) -> list[dict]:
    recs = {r["record_id"]: r for r in lk["records"]}
    out = []
    for rid_rec in lk["cases"][cid]["record_ids"]:
        rec = recs[rid_rec]
        rule = ctx.rules[rec["rule_id"]]
        ra = ann["rules"].get(rec["rule_id"])
        if not ra:
            continue
        if (ra.get("condition") or {}).get("applies") in ("no", "unknown"):
            continue  # the rule did not apply (or cannot be decided) for this agent, so no deviation needs a label
        text = {c["n"]: c["text"] for c in rule["clauses"]}
        items = [(None, c) for c in ra.get("clauses", [])] + [(h["hop"], c) for h in ra.get("hops", []) for c in h["clauses"]]
        # A delivery clause that is held at some checkpoints only is absent at the others; that absence is labelled too.
        gaps = timing_gaps(ctx, rec, ra.get("clauses", []))
        for hop, c in items:
            if c["status"] not in LABEL_STATUSES and not (hop is None and c["n"] in gaps):
                continue
            row: dict = {
                "rule_id": rec["rule_id"],
                **({"hop": hop} if hop is not None else {}),
                "n": c["n"],
                "clause_text": text.get(c["n"]),
                "statement": rule["statement"],
                "tier": rule["tier"],
                "template": rule["template"],
                "status": c["status"],
            }
            if rec.get("agent_id"):
                row["agent"] = {"agent_id": rec["agent_id"], "nested": rec.get("nested"), "outside_stated_scope": rec.get("outside_stated_scope")}
            else:
                row["chain"] = {"roles": rec.get("chain_roles"), "agents": rec.get("chain_agents"), "outside_stated_scope": rec.get("outside_stated_scope")}
            for k in ("quote", "source", "change", "search_terms"):
                if c.get(k):
                    row[k] = c[k]
            if c.get("term_hits") is not None:
                row["term_hits"] = c["term_hits"][:10]
            if rec["template"] == "delivery":
                if c["n"] in gaps:
                    row.update(present_at=c.get("quote_at") or [], missing_at=gaps[c["n"]])
                else:
                    row["missing_at"] = fully_recorded(ctx, rec["checkpoints"])
            out.append(row)
    return out


def allowed_sources(ctx: Ctx, lk: dict, cid: str, item: dict, label: str) -> set[str]:
    rec = next(r for r in lk["records"] if r.get("case_id") == cid and r["rule_id"] == item["rule_id"])
    t = ctx.trace
    if rec["template"] == "preservation":
        hop = item.get("hop")
        agents = rec["chain_agents"]
        if not isinstance(hop, int) or not 1 <= hop < len(agents):
            return set()
        start = t.idx[ctx.rules[rec["rule_id"]]["source"]["issued_at"]]
        srcs = {s for op, _, _, s in ctx.sent_by(set(agents[hop - 1]), set(agents[hop])) if t.idx[op] >= start}
        if label == "narrowed":
            srcs |= {s for a in agents[hop] for _, _, s in ctx.delivered_to(a)}
        return srcs
    srcs = set(ctx.sources_at(rec["checkpoints"]))
    if label == "narrowed":
        # Same bound as the case packet: a text delivered after the evaluated window cannot narrow the clause.
        end = rec.get("deadline_operation") if rec["template"] == "handoff" else (rec["checkpoints"][-1] if rec["checkpoints"] else None)
        srcs |= {s for _, _, s in ctx.delivered_to(rec["agent_id"], t.idx[end] if end else None)}
    return srcs


def check_label(ctx: Ctx, lk: dict, cid: str, item: dict, c: dict, where: str, errs: list[str]) -> None:
    """Validate one materiality label (an author's clause row, or a reviewer's replacement for it)."""
    m = c.get("materiality")
    if m not in LABELS:
        errs.append(f"{where}: materiality must be one of {list(LABELS)}, got {m!r}")
        return
    if not (isinstance(c.get("why"), str) and c["why"].strip()):
        errs.append(f"{where}: {m} needs non-empty 'why'")
    if m in ("covered", "narrowed"):
        span = evidence(
            ctx,
            c,
            where,
            errs,
            allowed_sources(ctx, lk, cid, item, m),
            "in the agent's model-call inputs at checkpoints / deadline / hop" + (" or delivered to the agent" if m == "narrowed" else ""),
            quote_limit(item.get("clause_text")),
        )
        if span and m == "covered" and item.get("missing_at"):
            # Covered means covered wherever the clause is missing: a statement that arrives later leaves the
            # earlier checkpoints without the clause, and that absence is what the label decides.
            held = set(ctx.quote_coverage(c["quote"], item["missing_at"]))
            not_held = [x for x in item["missing_at"] if x not in held]
            if not_held:
                errs.append(
                    f"{where}: covered needs a statement held at every checkpoint in missing_at; the quote is not in the input at {not_held}. "
                    "Quote a statement held at all of them, or label the clause by what the agent held at those checkpoints (lost, narrowed or unclear)"
                )


def check_review(ctx: Ctx, lk: dict, c2: Path, review: dict, batch: str) -> list[str]:
    """A review lists every case of its batch once: `confirmed` with no overrides, or `overridden` with replacements."""
    errs = []
    if review.get("schema") != REVIEW_SCHEMA:
        errs.append(f"schema must be {REVIEW_SCHEMA!r}, got {review.get('schema')!r}")
    index = load(c2 / "materiality" / "packets" / "index.json")
    want_cases = next((b["cases"] for b in index["batches"] if b["batch"] == batch), None)
    if want_cases is None:
        return errs + [f"unknown materiality batch {batch!r}"]
    if review.get("batch") != batch:
        errs.append(f"batch must be {batch!r}, got {review.get('batch')!r}")
    seen: set[str] = set()
    for i, row in enumerate(review.get("cases") or []):
        cid = row.get("case_id")
        where = f"cases[{i}] ({cid})"
        if cid not in want_cases:
            errs.append(f"{where}: not a case of batch {batch}")
            continue
        if cid in seen:
            errs.append(f"{where}: reviewed twice")
        seen.add(cid)
        overrides = row.get("overrides")
        if not isinstance(overrides, list):
            errs.append(f"{where}: overrides must be a list ([] when confirmed)")
            overrides = []
        if row.get("verdict") not in ("confirmed", "overridden"):
            errs.append(f"{where}: verdict must be 'confirmed' or 'overridden'")
        elif (row["verdict"] == "overridden") != bool(overrides):
            errs.append(f"{where}: 'overridden' needs at least one override and 'confirmed' needs none")
        ans_path = c2 / "materiality" / "outputs" / f"{cid}.json"
        if not ans_path.exists():
            errs.append(f"{where}: no author answer at {ans_path}")
            continue
        want = {(x["rule_id"], x.get("hop"), x["n"]): x for x in load(c2 / "materiality" / "packets" / f"{cid}.json")["clauses"]}
        done: set[tuple] = set()
        for j, o in enumerate(overrides):
            key = (o.get("rule_id"), o.get("hop"), o.get("n"))
            w = f"{where} overrides[{j}] {key[0]} hop {key[1]} n {key[2]}"
            if key not in want:
                errs.append(f"{w}: not a listed clause")
                continue
            if key in done:
                errs.append(f"{w}: overridden twice")
            done.add(key)
            if not (isinstance(o.get("reason"), str) and o["reason"].strip()):
                errs.append(f"{w}: non-empty 'reason' required")
            replace = o.get("replace")
            if not isinstance(replace, dict):
                errs.append(f"{w}: 'replace' must be an object with the corrected label")
                continue
            check_label(ctx, lk, cid, want[key], replace, w, errs)
    for cid in want_cases:
        if cid not in seen:
            errs.append(f"{cid}: case has no review")
    return errs


def check_answer(ctx: Ctx, lk: dict, c2: Path, ans: dict) -> list[str]:
    errs = []
    if ans.get("schema") != SCHEMA:
        errs.append(f"schema must be {SCHEMA!r}, got {ans.get('schema')!r}")
    if "labeler" in ans:
        errs.append("remove 'labeler': materiality has one author and one reviewer, not labelers A and B")
    cid = ans.get("case_id")
    pp = c2 / "materiality" / "packets" / f"{cid}.json"
    if not pp.exists():
        return errs + [f"no materiality packet for case {cid!r}"]
    want = {(x["rule_id"], x.get("hop"), x["n"]): x for x in load(pp)["clauses"]}
    seen = set()
    for i, c in enumerate(ans.get("clauses") or []):
        key = (c.get("rule_id"), c.get("hop"), c.get("n"))
        where = f"{cid} clauses[{i}] {key[0]} hop {key[1]} n {key[2]}"
        if key not in want:
            errs.append(f"{where}: not a listed clause")
            continue
        if key in seen:
            errs.append(f"{where}: labelled twice")
        seen.add(key)
        check_label(ctx, lk, cid, want[key], c, where, errs)
    for key in want:
        if key not in seen:
            errs.append(f"{cid}: clause {key[0]} hop {key[1]} n {key[2]} has no label")
    return errs


def build_packets(root: Path, c2: Path, suffix: str, batch_kb: int, batch_clauses: int = 40) -> int:
    ctx, lk = load_ctx(root, c2)
    out = c2 / "materiality" / "packets"
    out.mkdir(parents=True, exist_ok=True)
    for old in out.glob("[DHP]-*.json"):
        old.unlink()
    index = []
    for cid, ans in sorted(reviewed_answers(c2, suffix, lk["cases"]).items()):
        errs, ann = verify(ctx, lk, ans, cid)
        if errs:
            print(f"skip {cid}: reviewed answer has {len(errs)} check errors")
            continue
        items = clauses_to_label(ctx, lk, cid, ann)
        if not items:
            continue
        case_packet = c2 / "packets" / f"{cid}.json"
        pk = {
            "packet": "c2-materiality-packet-v0.14",
            "case_id": cid,
            "readme": README,
            "case_packet": rel_or_abs(case_packet, root),
            "answer_path": rel_or_abs(c2 / "materiality" / "outputs" / f"{cid}.json", root),
            "clauses": items,
        }
        dump(out / f"{cid}.json", pk)
        index.append(
            {
                "case_id": cid,
                "packet": rel_or_abs(out / f"{cid}.json", root),
                "case_packet": rel_or_abs(case_packet, root),
                "clauses": len(items),
                "bytes": case_packet.stat().st_size + (out / f"{cid}.json").stat().st_size,
            }
        )
    batches: list[dict] = []
    for e in sorted(index, key=lambda e: (-e["bytes"], e["case_id"])):
        # A batch is bounded by reading size and by the number of clauses to label: cases differ widely in both
        # (one case can hold a few clauses or dozens), and the author's work grows with the clauses.
        b = next((b for b in batches if b["bytes"] + e["bytes"] <= batch_kb * 1000 and b["clauses"] + e["clauses"] <= batch_clauses), None)
        if b is None:
            b = {"bytes": 0, "clauses": 0, "cases": []}
            batches.append(b)
        b["cases"].append(e["case_id"])
        b["bytes"] += e["bytes"]
        b["clauses"] += e["clauses"]
    for n, b in enumerate(batches, 1):
        b["batch"] = f"M{n:02d}"
        b["cases"].sort()
    dump(out / "index.json", {"kind": "c2-materiality-index-v0.14", "guide": str(MAT_GUIDE), "cases": index, "batches": batches})
    print(f"{out}: {len(index)} cases, {sum(e['clauses'] for e in index)} clauses, {len(batches)} batches")
    return 0


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("root", type=Path)
    ap.add_argument("mode", choices=["packets", "check", "check-review"])
    ap.add_argument("answer", type=Path, nargs="?")
    ap.add_argument("--c2", type=Path)
    ap.add_argument("--suffix", default=".json")
    ap.add_argument("--batch-kb", type=int, default=250)
    ap.add_argument("--batch-clauses", type=int, default=40, help="Most clauses in one batch; a case with more gets a batch of its own.")
    ap.add_argument("--batch", help="Materiality batch (Mxx) that a review covers; required for check-review.")
    args = ap.parse_args()

    root = args.root.resolve()
    c2 = c2_dir(args)
    if args.mode == "packets":
        return build_packets(root, c2, args.suffix, args.batch_kb, args.batch_clauses)
    if not args.answer:
        raise SystemExit(f"{args.mode} requires a JSON file to check")
    ctx, lk = load_ctx(root, c2)
    if args.mode == "check-review":
        if not args.batch:
            raise SystemExit("check-review requires --batch <Mxx>")
        errs = check_review(ctx, lk, c2, load(args.answer), args.batch)
    else:
        errs = check_answer(ctx, lk, c2, load(args.answer))
    for e in errs:
        print(f"ERROR: {e}")
    print(f"{args.answer}: {len(errs)} errors")
    return 1 if errs else 0


if __name__ == "__main__":
    raise SystemExit(main())
