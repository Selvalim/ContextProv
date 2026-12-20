#!/usr/bin/env python3
"""Stage C2 review and blind-sample selection (`analysis-v0.14`).

Usage:
  python3 workflows/analysis-v0.14/skills/c2-rule-evaluation/scripts/c2_review.py <run_root> build [--c2 work/c2] [--suffix .json] [--seed 7] [--share 0.2]
  python3 workflows/analysis-v0.14/skills/c2-rule-evaluation/scripts/c2_review.py <run_root> blind [--c2 work/c2] [--suffix .json] [--seed 11] [--share 0.2]
"""
from __future__ import annotations

import argparse
import random
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
sys.path.insert(0, str(Path(__file__).resolve().parents[3] / "scripts"))  # shared workflow scripts
from c2_check import answer_path, verify  # noqa: E402
from c2_common import c2_dir, dump, load, load_ctx  # noqa: E402
from common import WORKFLOW_ROOT, rel_or_abs  # noqa: E402

EVAL_GUIDE = WORKFLOW_ROOT / "skills/c2-rule-evaluation/references/eval-guide.md"
REVIEW_GUIDE = WORKFLOW_ROOT / "skills/c2-rule-evaluation/references/review-guide.md"


def derive_preview(rec: dict, ra: dict) -> str:
    t = rec["template"]
    if t == "delivery":
        st = [c["status"] for c in ra["clauses"]]
        if "absent" in st:
            return "absent"
        if "altered" in st:
            return "altered"
        covered = set(rec["checkpoints"])
        for c in ra["clauses"]:
            covered &= set(c.get("quote_at") or [])
        seq = [c in covered for c in rec["checkpoints"]]
        if all(seq):
            return "pass"
        lead = next((i for i, x in enumerate(seq) if x), len(seq))
        return "late" if lead and all(seq[lead:]) else "dropped"
    if t == "handoff":
        cond = (ra.get("condition") or {}).get("applies")
        if cond == "no":
            return "not_applicable"
        if cond == "unknown":
            return "unknown"
        st = [c["status"] for c in ra["clauses"]]
        missing = not ra.get("received") or "absent" in st
        if missing:
            return "absent"
        return "altered" if "altered" in st else "pass"
    st = [c["status"] for h in ra["hops"] for c in h["clauses"]]
    if "dropped" in st:
        return "dropped"
    if "altered" in st:
        return "altered"
    if st and all(x == "not_passed" for x in st):
        return "not_applicable"
    return "pass"


KEPT = {"present", "preserved"}


def inconsistencies(answers: dict[str, dict], clause_text: dict[tuple[str, int], str] | None = None) -> dict[str, list[str]]:
    """Find clauses judged differently against the same source in different cases.

    A rule applies to several agents, so its clauses are answered once per case, and the cases of one rule are usually
    spread over several authors. Two cases that cite the same source for the same clause read the same text, so one
    cannot say the clause is kept (`present`/`preserved`) while the other says `altered`. A clause is identified by
    its text (`clause_text`: (rule id, n) -> text), so a delivery rule and a preservation rule that carry the same
    clause are compared too. Returns, per case, one reason for each such clause; `absent`/`dropped` clauses cite no
    source and are not compared.
    """
    clause_text = clause_text or {}
    seen: dict[tuple, dict[tuple[str, str, int], str]] = {}
    for cid, ans in answers.items():
        for ra in ans.get("rules") or []:
            clauses = list(ra.get("clauses") or []) + [c for h in ra.get("hops") or [] for c in h.get("clauses") or []]
            for c in clauses:
                if c.get("source") and c.get("status") in KEPT | {"altered"} and ra.get("rule_id") and isinstance(c.get("n"), int):
                    text = clause_text.get((ra["rule_id"], c["n"]))
                    key = (" ".join(text.split()), c["source"]) if text else (ra["rule_id"], c["n"], c["source"])
                    seen.setdefault(key, {})[(cid, ra["rule_id"], c["n"])] = "kept" if c["status"] in KEPT else "altered"
    out: dict[str, list[str]] = {}
    for key, by_case in sorted(seen.items(), key=lambda kv: sorted(kv[1])):
        if len(set(by_case.values())) < 2:
            continue
        src = key[-1]
        for (cid, rid, n), status in sorted(by_case.items()):
            others = ", ".join(f"{o}{'' if r == rid else f' ({r} clause {m})'} ({s})" for (o, r, m), s in sorted(by_case.items()) if s != status)
            reason = f"inconsistent: {rid} clause {n} is {status} on {src} here but not in {others}"
            if reason not in out.setdefault(cid, []):
                out[cid].append(reason)
    return out


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("root", type=Path)
    ap.add_argument("mode", choices=["build", "blind"])
    ap.add_argument("--c2", type=Path)
    ap.add_argument("--suffix", default=".json")
    ap.add_argument("--seed", type=int)
    ap.add_argument("--share", type=float, default=0.2)
    args = ap.parse_args()

    root = args.root.resolve()
    c2 = c2_dir(args)
    ctx, lk = load_ctx(root, c2)
    recs = {r["record_id"]: r for r in lk["records"]}
    cases = sorted(lk["cases"])

    if args.mode == "blind":
        rng = random.Random(11 if args.seed is None else args.seed)
        chosen = sorted(rng.sample(cases, max(1, round(args.share * len(cases))))) if cases else []
        dump(
            c2 / "blind.json",
            {
                "kind": "c2-blind-v0.14",
                "guide": str(EVAL_GUIDE),
                "note": "Re-judge these cases from the packet alone without reading primary answers.",
                "cases": [
                    {
                        "case_id": c,
                        "packet": rel_or_abs(c2 / "packets" / f"{c}.json", root),
                        "answer_path": rel_or_abs(c2 / "outputs" / "blind" / f"{c}{args.suffix}", root),
                    }
                    for c in chosen
                ],
            },
        )
        print(f"{c2 / 'blind.json'}: {len(chosen)} of {len(cases)} cases")
        return 0

    flagged, rest, unanswered = [], [], []
    for cid in cases:
        p = answer_path(c2, cid, args.suffix)
        if not p.exists():
            unanswered.append(cid)
            continue
        ans = load(p)
        errs, ann = verify(ctx, lk, ans, cid)
        reasons, derived = [], []
        if errs:
            reasons.append(f"answer has {len(errs)} check errors")
        else:
            for rid in lk["cases"][cid]["record_ids"]:
                r = recs[rid]
                v = derive_preview(r, ann["rules"][r["rule_id"]])
                derived.append({"rule_id": r["rule_id"], "agent_id": r.get("agent_id"), "chain": r.get("chain"), "verdict": v})
            if any(d["verdict"] not in ("pass", "not_applicable") for d in derived):
                reasons.append("non-pass derived verdict")
            if any(recs[rid].get("deadline_unresolved") for rid in lk["cases"][cid]["record_ids"]):
                reasons.append("handoff deadline unresolved")  # a pass here rests on texts up to trace end: always reviewed
            if ann.get("absent_with_term_hits"):
                reasons.append("absent_with_term_hits")
        entry = {
            "case_id": cid,
            "packet": rel_or_abs(c2 / "packets" / f"{cid}.json", root),
            "answer_path": rel_or_abs(p, root),
            "answer": ans,
            "derived": derived,
            "reasons": reasons,
            "check_errors": errs,
            "term_hits": {
                rid: [
                    h
                    for c in r.get("clauses", []) + [c for h in r.get("hops", []) for c in h["clauses"]]
                    for h in c.get("term_hits", [])
                ][:20]
                for rid, r in ann.get("rules", {}).items()
                if r.get("absent_with_term_hits")
            },
        }
        (flagged if reasons else rest).append(entry)

    # A case that passes on its own is still reviewed when another case reads the same text differently.
    clause_text = {(rid, c["n"]): c["text"] for rid, rule in ctx.rules.items() for c in rule.get("clauses") or []}
    clash = inconsistencies({e["case_id"]: e["answer"] for e in flagged + rest}, clause_text)
    for e in flagged + rest:
        e["reasons"] += clash.get(e["case_id"], [])
    flagged, rest = [e for e in flagged + rest if e["reasons"]], [e for e in rest if not e["reasons"]]

    rng = random.Random(7 if args.seed is None else args.seed)
    sample = sorted(rng.sample(range(len(rest)), round(args.share * len(rest)))) if rest else []
    for i in sample:
        rest[i]["reasons"] = ["seeded sample"]
    chosen = sorted(flagged + [rest[i] for i in sample], key=lambda e: e["case_id"])
    dump(
        c2 / "packets" / "review.json",
        {
            "kind": "c2-review-packet-v0.14",
            "guide": str(REVIEW_GUIDE),
            "answer_path": rel_or_abs(c2 / "outputs" / f"review{args.suffix}", root),
            "cases": chosen,
            "unanswered_cases": unanswered,
        },
    )
    print(f"{c2 / 'packets/review.json'}: {len(chosen)} cases ({len(flagged)} flagged, {len(sample)} sampled), {len(unanswered)} unanswered")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
