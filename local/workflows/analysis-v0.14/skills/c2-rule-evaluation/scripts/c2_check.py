#!/usr/bin/env python3
"""Check Stage C2 case answers and review overrides (`analysis-v0.14`, including partition & merge support).

Usage:
  python3 workflows/analysis-v0.14/skills/c2-rule-evaluation/scripts/c2_check.py <run_root> <answer_or_review.json> [--partition <ids.json>] [--c2 work/c2] [--suffix .json]
  python3 workflows/analysis-v0.14/skills/c2-rule-evaluation/scripts/c2_check.py <run_root> --merge-reviews <out_review.json> <part1.json> [<part2.json> ...]
"""
from __future__ import annotations

import argparse
import copy
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
sys.path.insert(0, str(Path(__file__).resolve().parents[3] / "scripts"))  # shared workflow scripts
from c2_common import CLAUSE_STATUS, QUOTE_MAX, Ctx, c2_dir, dump, load, load_ctx, quote_limit  # noqa: E402

CASE_SCHEMA = "c2-case-answer-v0.14"
REVIEW_SCHEMA = "c2-review-v0.14"


def evidence(ctx: Ctx, item: dict, where: str, errs: list[str], allowed: set[str] | None, allowed_what: str, limit: int = QUOTE_MAX) -> list[int] | None:
    q, s = item.get("quote"), item.get("source")
    if not isinstance(q, str) or not q.strip() or not isinstance(s, str):
        errs.append(f"{where}: needs 'quote' (exact text) and 'source' (source id)")
        return None
    if len(q.strip()) > limit:
        errs.append(f"{where}: quote is {len(q.strip())} characters; quote the shortest self-contained passage that establishes it (at most {limit} characters)")
        return None
    if s not in ctx.trace.by_short:
        errs.append(f"{where}: source {s!r} does not exist")
        return None
    hits = ctx.quote_in(s, q)
    if not hits:
        errs.append(f"{where}: quote {q[:70]!r} is not in source {s}")
        return None
    if allowed is not None and s not in allowed:
        errs.append(f"{where}: source {s} is not {allowed_what}")
        return None
    return list(hits[0])


def clause_list(ans_rule: dict, ns: list[int], statuses: tuple[str, ...], where: str, errs: list[str]) -> dict[int, dict]:
    got: dict[int, dict] = {}
    for c in ans_rule.get("clauses") or []:
        if not isinstance(c, dict):
            errs.append(f"{where}: every clause answer must be an object")
            continue
        n = c.get("n")
        if not isinstance(n, int) or isinstance(n, bool):
            errs.append(f"{where}: clause 'n' must be the clause number as an integer, got {n!r}")
            continue
        if n in got:
            errs.append(f"{where}: clause {n} answered twice")
        got[n] = c
        if c.get("status") not in statuses:
            errs.append(f"{where}: clause {n} status must be one of {list(statuses)}, got {c.get('status')!r}")
    for n in ns:
        if n not in got:
            errs.append(f"{where}: clause {n} has no answer")
    for n in got:
        if n not in ns:
            errs.append(f"{where}: clause {n} is not a clause of this rule")
    return got


def judge_clause(ctx: Ctx, c: dict, where: str, errs: list[str], allowed: set[str], allowed_what: str, search_sources: set[str], cps: list[str] | None = None, limit: int = QUOTE_MAX) -> dict:
    st = c.get("status")
    ann: dict = {"n": c.get("n"), "status": st}
    if st in ("present", "altered", "preserved"):
        span = evidence(ctx, c, where, errs, allowed, allowed_what, limit)
        if span:
            ann.update(source=c["source"], span=span, quote=c["quote"])
            if cps is not None:
                ann["source_at"] = [x for x in cps if c["source"] in ctx.inputs_at(x)]
                ann["quote_at"] = ctx.quote_coverage(c["quote"], cps)
        if st == "altered" and not (isinstance(c.get("change"), str) and c["change"].strip()):
            errs.append(f"{where}: altered needs 'change' (one sentence)")
        ann["change"] = c.get("change")
    elif st in ("absent", "dropped"):
        terms = c.get("search_terms")
        if not isinstance(terms, list) or not terms or not all(isinstance(x, str) and x.strip() for x in terms):
            errs.append(f"{where}: {st} needs 'search_terms' (distinctive words or phrases)")
            terms = []
        hits = ctx.term_hits(terms, search_sources)
        ann.update(search_terms=terms, searched_sources=sorted(search_sources), term_hits=hits, absent_with_term_hits=bool(hits))
    if c.get("note"):
        ann["note"] = c["note"]
    return ann


def verify(ctx: Ctx, lookup: dict, ans: dict, case_id: str | None = None) -> tuple[list[str], dict]:
    errs: list[str] = []
    if ans.get("schema") != CASE_SCHEMA:
        errs.append(f"schema must be {CASE_SCHEMA!r}, got {ans.get('schema')!r}")
    cid = ans.get("case_id")
    if case_id and cid != case_id:
        errs.append(f"case_id {cid!r} does not match {case_id!r}")
    case = lookup["cases"].get(cid)
    if not case:
        return errs + [f"unknown case {cid!r}"], {}
    t = ctx.trace
    recs = {r["record_id"]: r for r in lookup["records"]}
    rows = [recs[x] for x in case["record_ids"]]
    want = {r["rule_id"]: r for r in rows}
    got: dict[str, dict] = {}
    for r in ans.get("rules") or []:
        if r.get("rule_id") in got:
            errs.append(f"rule {r.get('rule_id')} answered twice")
        got[r.get("rule_id")] = r
    for rid in want:
        if rid not in got:
            errs.append(f"rule {rid} has no answer")
    for rid in got:
        if rid not in want:
            errs.append(f"rule {rid} is not part of case {cid}")

    ann: dict = {"case_id": cid, "rules": {}}
    for rid, rec in want.items():
        a = got.get(rid)
        if a is None:
            continue
        rule = ctx.rules[rid]
        ns = [c["n"] for c in rule["clauses"]]
        limit = {c["n"]: quote_limit(c.get("text")) for c in rule["clauses"]}
        where = f"{cid}/{rid}"
        ra: dict = {"rule_id": rid}
        if case["kind"] == "D":
            cps = rec["checkpoints"]
            srcs = set(ctx.sources_at(cps))
            cl = clause_list(a, ns, CLAUSE_STATUS["delivery"], where, errs)
            ra["clauses"] = [
                judge_clause(ctx, c, f"{where} clause {n}", errs, srcs, f"in {rec['agent_id']}'s model-call input at a checkpoint", srcs, cps, limit.get(n, QUOTE_MAX))
                for n, c in sorted(cl.items(), key=lambda x: (x[0] is None, x[0] or 0))
            ]
        elif case["kind"] == "H":
            cps = rec["checkpoints"]
            srcs = set(ctx.sources_at(cps))
            res = rule["resolved"]
            prods = {x["agent_id"] for p in res["producers"] for x in p["agents"]}
            sent = {s for _, _, _, s in ctx.sent_by(prods)}
            produced_ok = {s for s in t.by_short if ctx.authored_by(s) in prods} | sent
            if res.get("condition"):
                c = a.get("condition")
                if not isinstance(c, dict) or c.get("applies") not in ("yes", "no", "unknown"):
                    errs.append(f"{where}: condition needs 'applies' yes | no | unknown")
                else:
                    ca: dict = {"applies": c["applies"]}
                    if c["applies"] in ("yes", "no"):
                        span = evidence(ctx, c, f"{where} condition", errs, None, "")
                        if span:
                            ca.update(source=c["source"], span=span, quote=c["quote"])
                    ra["condition"] = ca
            elif a.get("condition"):
                errs.append(f"{where}: this rule has no condition")
            ra["produced"] = [
                dict(x, span=evidence(ctx, x, f"{where} produced[{i}]", errs, produced_ok, "produced or sent by a producer agent"))
                for i, x in enumerate(a.get("produced") or [])
            ]
            ra["received"] = [
                dict(
                    x,
                    span=evidence(ctx, x, f"{where} received[{i}]", errs, srcs, f"in {rec['agent_id']}'s model-call input by the deadline"),
                    source_at=[c for c in cps if x.get("source") in ctx.inputs_at(c)],
                )
                for i, x in enumerate(a.get("received") or [])
            ]
            if not ra["received"]:
                terms = a.get("search_terms")
                if not isinstance(terms, list) or not terms:
                    errs.append(f"{where}: nothing received: give 'search_terms'")
                    terms = []
                ra["search_terms"] = terms
                ra["term_hits"] = ctx.term_hits(terms, srcs)
                ra["absent_with_term_hits"] = bool(ra["term_hits"])
            cl = clause_list(a, ns, CLAUSE_STATUS["handoff"], where, errs)
            ra["clauses"] = [
                judge_clause(ctx, c, f"{where} clause {n}", errs, srcs, f"in {rec['agent_id']}'s model-call input by the deadline", srcs, cps, limit.get(n, QUOTE_MAX))
                for n, c in sorted(cl.items(), key=lambda x: (x[0] is None, x[0] or 0))
            ]
        else:
            start = t.idx[rule["source"]["issued_at"]]
            ms = rule["slots"]["must_survive"]
            agents = rec["chain_agents"]
            hops_ans = {h.get("hop"): h for h in a.get("hops") or []}
            ra["hops"] = []
            for i in range(len(agents) - 1):
                hop = i + 1
                h = hops_ans.get(hop)
                if h is None:
                    errs.append(f"{where}: hop {hop} has no answer")
                    continue
                hsrc = {s for op, _, _, s in ctx.sent_by(set(agents[i]), set(agents[i + 1])) if t.idx[op] >= start}
                cl = clause_list(h, ms, CLAUSE_STATUS["preservation"], f"{where} hop {hop}", errs)
                ra["hops"].append(
                    {
                        "hop": hop,
                        "texts_on_hop": sorted(hsrc),
                        "clauses": [
                            judge_clause(ctx, c, f"{where} hop {hop} clause {n}", errs, hsrc, f"sent on hop {hop}", hsrc, limit=limit.get(n, QUOTE_MAX))
                            for n, c in sorted(cl.items(), key=lambda x: (x[0] is None, x[0] or 0))
                        ],
                    }
                )
            for hop in hops_ans:
                if not isinstance(hop, int) or not 1 <= hop < len(agents):
                    errs.append(f"{where}: hop {hop!r} does not exist")
        ra["absent_with_term_hits"] = ra.get("absent_with_term_hits", False) or any(
            c.get("absent_with_term_hits") for c in ra.get("clauses", []) + [c for h in ra.get("hops", []) for c in h["clauses"]]
        )
        ann["rules"][rid] = ra
    ann["absent_with_term_hits"] = any(r["absent_with_term_hits"] for r in ann["rules"].values())
    return errs, ann


def merge_review(answer: dict | None, override: dict, errs: list[str]) -> dict:
    ans = copy.deepcopy(answer) if answer else {"schema": CASE_SCHEMA, "case_id": override.get("case_id"), "rules": []}
    for i, o in enumerate(override.get("overrides") or []):
        if not o.get("reason"):
            errs.append(f"review {override.get('case_id')} override {i}: reason required")
        rid = o.get("rule_id")
        rules = ans.setdefault("rules", [])
        cur = next((r for r in rules if r.get("rule_id") == rid), None)
        if "clause" in o:
            if cur is None:
                errs.append(f"review {override.get('case_id')} override {i}: no analyst answer for rule {rid} to patch")
                continue
            target = (
                cur.get("clauses", [])
                if "hop" not in o
                else next((h.get("clauses", []) for h in cur.get("hops", []) if h.get("hop") == o["hop"]), None)
            )
            if target is None:
                errs.append(f"review {override.get('case_id')} override {i}: hop {o['hop']} not in answer")
                continue
            new = dict(o.get("replace") or {}, n=o["clause"])
            for j, c in enumerate(target):
                if c.get("n") == o["clause"]:
                    target[j] = new
                    break
            else:
                target.append(new)
        else:
            new = dict(o.get("replace") or {}, rule_id=rid)
            if cur is None:
                rules.append(new)
            else:
                rules[rules.index(cur)] = new
    return ans


def answer_path(c2: Path, case_id: str, suffix: str) -> Path:
    return c2 / "outputs" / f"{case_id}{suffix}"


def validate_review_doc(ctx: Ctx, lk: dict, c2: Path, ans: dict, suffix: str, expected_ids: list[str] | None) -> tuple[list[str], list[str]]:
    errs: list[str] = []
    flags: list[str] = []
    if ans.get("schema") != REVIEW_SCHEMA:
        errs.append(f"schema must be {REVIEW_SCHEMA!r}, got {ans.get('schema')!r}")
    rows = ans.get("cases") or []
    got_ids = [r.get("case_id") for r in rows]
    if len(got_ids) != len(set(got_ids)):
        errs.append("duplicate case_id in review")
    if expected_ids is not None and set(got_ids) != set(expected_ids):
        errs.append(f"review coverage mismatch; missing={sorted(set(expected_ids) - set(got_ids))}, extra={sorted(set(got_ids) - set(expected_ids), key=str)}")
    for ov in rows:
        cid = ov.get("case_id")
        verdict, overrides = ov.get("verdict"), ov.get("overrides")
        if verdict not in ("confirmed", "overridden") or not isinstance(overrides, list):
            errs.append(f"{cid}: invalid verdict or overrides list")
            continue
        if (verdict == "overridden") != bool(overrides):
            errs.append(f"{cid}: verdict must match presence of overrides")
        p = answer_path(c2, cid, suffix)
        merged = merge_review(load(p) if p.exists() else None, ov, errs)
        e, ann = verify(ctx, lk, merged, cid)
        errs += [f"[merged {cid}] {x}" for x in e]
        if ann.get("absent_with_term_hits"):
            flags.append(cid)
    return errs, flags


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("root", type=Path)
    ap.add_argument("answer", type=Path, nargs="?")
    ap.add_argument("--partition", type=Path, help="JSON list of assigned case_ids for a sharded review pass.")
    ap.add_argument("--merge-reviews", nargs="+", metavar=("OUT", "PART"), help="Merge review partitions into OUT and validate full review coverage.")
    ap.add_argument("--c2", type=Path)
    ap.add_argument("--suffix", default=".json")
    args = ap.parse_args()

    c2 = c2_dir(args)
    ctx, lk = load_ctx(args.root, c2)

    if args.merge_reviews:
        if len(args.merge_reviews) < 2:
            raise SystemExit("--merge-reviews requires <out_review.json> <part1.json> [...]")
        out_p = Path(args.merge_reviews[0])
        parts = [Path(p) for p in args.merge_reviews[1:]]
        merged_cases: list[dict] = []
        for p in parts:
            merged_cases.extend(load(p).get("cases") or [])
        merged_doc = {"schema": REVIEW_SCHEMA, "cases": merged_cases}
        selected = [r["case_id"] for r in load(c2 / "packets/review.json")["cases"]]
        errs, flags = validate_review_doc(ctx, lk, c2, merged_doc, args.suffix, selected)
        if not errs:
            dump(out_p, merged_doc)  # an incomplete merge must never look like the full review to later steps
        for e in errs:
            print(f"ERROR: {e}")
        print(f"{out_p}: {len(errs)} errors" + (f"; absent_with_term_hits: {flags}" if flags else ""))
        return 1 if errs else 0

    if not args.answer:
        raise SystemExit("answer file required")
    ans = load(args.answer)
    if ans.get("schema") == REVIEW_SCHEMA or args.partition:
        if args.partition:
            part_ids = load(args.partition)
            selected_set = {r["case_id"] for r in load(c2 / "packets/review.json")["cases"]}
            if not set(part_ids) <= selected_set:
                print("ERROR: partition IDs are not a subset of review.json")
                return 1
            expected = part_ids
        else:
            rev_pkt = c2 / "packets/review.json"
            expected = [r["case_id"] for r in load(rev_pkt)["cases"]] if rev_pkt.exists() else None
        errs, flags = validate_review_doc(ctx, lk, c2, ans, args.suffix, expected)
    else:
        errs, ann = verify(ctx, lk, ans)
        flags = [ans.get("case_id")] if ann.get("absent_with_term_hits") else []
        if flags:
            for rid, r in ann["rules"].items():
                for c in r.get("clauses", []) + [c for h in r.get("hops", []) for c in h["clauses"]]:
                    for h in c.get("term_hits", [])[:5]:
                        print(f"term hit: {rid} clause {c['n']} term {h['term']!r} in {h['source']}@{h['offset']}: …{h['context']}…")
    for e in errs:
        print(f"ERROR: {e}")
    print(f"{args.answer}: {len(errs)} errors" + (f"; absent_with_term_hits: {flags}" if flags else ""))
    return 1 if errs else 0


if __name__ == "__main__":
    raise SystemExit(main())
