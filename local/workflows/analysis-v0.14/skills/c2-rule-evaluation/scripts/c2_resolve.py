#!/usr/bin/env python3
"""Merge Stage C2 lookup, reviewed case answers, reviewed materiality labels, and reviewed co-presence judgements into `output/evaluation_analysis.json`.

Usage:
  python3 workflows/analysis-v0.14/skills/c2-rule-evaluation/scripts/c2_resolve.py <run_root> [--c2 work/c2] [--suffix .json] [--no-review] [--no-materiality] [--out output/evaluation_analysis.json]
"""
from __future__ import annotations

import argparse
import sys
from collections import Counter, defaultdict
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
sys.path.insert(0, str(Path(__file__).resolve().parents[3] / "scripts"))  # shared workflow scripts
from c2_check import answer_path, merge_review, verify  # noqa: E402
from c2_common import LEVEL_ORDER, NEGATIVE_VERDICTS, c2_dir, dump, load, load_ctx, sha, timing_gaps  # noqa: E402
from common import rel_or_abs  # noqa: E402

# Verdicts that the materiality test can change. A `late` or `dropped` delivery is a clause missing at some
# checkpoints: an absence there, judged like an `absent` clause (the label rows carry `missing_at`).
MATERIAL_VERDICTS = {
    "delivery": {"altered", "absent", "late", "dropped"},
    "handoff": {"altered", "absent"},
    "preservation": {"altered", "dropped"},
}
MAT_STATUSES = {"altered", "absent", "dropped"}


def load_materiality(c2: Path) -> dict:
    """Clause key -> the author's label and, where the reviewer overrode it, the reviewer's replacement."""
    out: dict = {}
    d = c2 / "materiality"
    for p in sorted((d / "outputs").glob("*.json")) if (d / "outputs").exists() else []:
        ans = load(p)
        for c in ans.get("clauses", []):
            out[(ans["case_id"], c.get("rule_id"), c.get("hop"), c.get("n"))] = {
                "author": {k: c.get(k) for k in ("materiality", "quote", "source", "why") if c.get(k) is not None},
                "reviewed": False,
            }
    for p in sorted((d / "reviews").glob("*.json")) if (d / "reviews").exists() else []:
        for row in load(p).get("cases", []):
            for key, entry in out.items():
                if key[0] == row["case_id"]:
                    entry["reviewed"] = True
            for o in row.get("overrides", []):
                entry = out.get((row["case_id"], o.get("rule_id"), o.get("hop"), o.get("n")))
                if entry is not None:
                    entry["reviewer"] = dict({k: o["replace"].get(k) for k in ("materiality", "quote", "source", "why") if o["replace"].get(k) is not None}, reason=o.get("reason"))
    return out


def combine(entry: dict) -> dict:
    """The reviewer's label is final; without an override the author's label stands."""
    final = entry.get("reviewer") or entry["author"]
    # `labels` lists the final label first; the author's superseded label is kept for audit.
    labels = {"reviewer": entry["reviewer"], "author": entry["author"]} if entry.get("reviewer") else {"author": entry["author"]}
    return {
        "label": final["materiality"],
        "labels": labels,
        "overridden": "reviewer" in entry and entry["reviewer"]["materiality"] != entry["author"]["materiality"],
        **({} if entry["reviewed"] else {"unreviewed": True}),
    }


def covered_timing(ctx, rec: dict, rows: list[dict]) -> tuple[str, dict]:
    """Whether a delivery record whose labels leave no loss held everything it needs at every checkpoint.

    A clause counts as held where its quote is in the input (a `present` clause) or where the statement that covers it
    is (a clause labelled `covered`; for a `present` clause missing at some checkpoints, the covering statement fills
    those). Clauses labelled `narrowed` or `unclear` lie outside this question and are left out. A `present` clause with
    no label, or labelled `lost`, is held only where its quote is.
    """
    cps = rec["checkpoints"]
    held = set(cps)
    label = {r["n"]: r for r in rows}
    for c in rec["evidence"].get("clauses", []):
        row = label.get(c["n"])
        own = set(c.get("quote_at") or [])
        if row is None or row.get("label") in (None, "lost"):
            held &= own
        elif row["label"] == "covered":
            quote = next(iter(row["labels"].values())).get("quote")
            cover = set(ctx.quote_coverage(quote, cps)) if quote else set()
            held &= (own | cover) if c["status"] not in MAT_STATUSES else (cover if quote else own)
    v, extra = coverage_verdict(cps, held, {c for c in cps if ctx.partly(c)})
    return v, dict(extra, held_at=[c for c in cps if c in held])


def apply_materiality(ctx, rec: dict, mat: dict) -> None:
    ev = rec.get("evidence") or {}
    items = [(None, c) for c in ev.get("clauses", [])] + [(h["hop"], c) for h in ev.get("hops", []) for c in h["clauses"]]
    has_present = any(c["status"] == "present" for hop, c in items if hop is None)
    gaps = timing_gaps(ctx, rec, ev.get("clauses", [])) if has_present else {}
    items = [(hop, c) for hop, c in items if c["status"] in MAT_STATUSES or (hop is None and c["n"] in gaps)]
    if not items:
        return
    applies = rec["verdict"] in MATERIAL_VERDICTS.get(rec["template"], set())
    if not applies and not any((rec["case_id"], rec["rule_id"], hop, c["n"]) in mat for hop, c in items):
        return  # e.g. a hand-off whose condition does not apply: no label was asked for, so none is missing
    rows, missing, missing_timing = [], False, []
    for hop, c in items:
        labels = mat.get((rec["case_id"], rec["rule_id"], hop, c["n"]))
        timing = {"missing_at": gaps[c["n"]]} if c["status"] not in MAT_STATUSES else {}
        if not labels:
            if timing:
                missing_timing.append(c["n"])
            else:
                missing = True
            rows.append({"hop": hop, "n": c["n"], "status": c["status"], "label": None, **timing})
            continue
        rows.append(dict(combine(labels), hop=hop, n=c["n"], status=c["status"], **timing))
    rec["materiality"] = rows
    if not applies:
        rec["materiality_note"] = f"labels recorded; level is unchanged for verdict {rec['verdict']}"
        return
    if missing_timing:
        # The clause is missing at some checkpoints and nobody judged whether that absence matters. It stays an
        # absence there (the record keeps its timing verdict) and is flagged; c2_resolve.py refuses such a run by default.
        rec["materiality_missing"] = True
        rec["materiality_missing_note"] = (
            f"no materiality label for clause(s) {missing_timing}, which are missing at some checkpoints; "
            "the absence there has not been through the materiality test"
        )
    if missing:
        rec["materiality_missing"] = True
        return
    got = {r["label"] for r in rows if r["label"]}
    wording_lost = any(r["label"] == "lost" and r["status"] in MAT_STATUSES for r in rows)
    if "lost" in got:
        if rec["template"] == "delivery" and not wording_lost and rec["verdict"] in ("altered", "absent"):
            # The wording is not lost, but a clause is lost at the checkpoints where it is missing: the finding is its timing.
            v, extra = covered_timing(ctx, rec, rows)
            if v != "pass":
                rec["verdict_before_materiality"] = rec["verdict"]
                rec["verdict"] = v
                rec.update(extra)
                rec["materiality_note"] = f"the wording is covered, but a clause is lost at the checkpoints where it is missing, so the verdict is {v}"
        return
    rec["level_before_materiality"] = rec["level"]
    if "unclear" in got:
        rec["level"] = "unknown"
    elif "narrowed" in got:
        rec["level"] = "observation"
    else:
        rec["verdict_before_materiality"] = rec["verdict"]
        rec["verdict"], rec["level"] = "covered", "none"
    if rec["template"] != "delivery":
        return
    # Text that arrives late with intact wording is `late`. The same holds when the wording is changed or missing but
    # covered: the timing of what the agent relies on is still a finding, and it is never milder than the wording alone.
    v, extra = covered_timing(ctx, rec, rows)
    if v != "pass" or rec["verdict"] == "covered":
        # The covered timing replaces what the lookup recorded when it still finds a gap, or when everything is covered.
        # When it passes only because the missing clause is narrowed or unclear (left out of the timing), the record
        # keeps its late/dropped verdict and the checkpoints where its text was held.
        rec["held_at"] = extra["held_at"]
    if v != "pass":
        mat_level = rec["level"]
        rec.setdefault("verdict_before_materiality", rec["verdict"])
        rec["verdict"] = v
        rec.update(extra)
        rec["level"] = max(mat_level, level(rec), key=lambda x: LEVEL_ORDER[x])
        rec["materiality_note"] = f"the wording is not lost, but what the agent relies on was not held at every checkpoint, so the verdict is {v}"


def apply_partly_recorded(ctx, rec: dict) -> None:
    """A model call whose input was only partly recorded can show that a text was there, never that it was not.

    A delivery is judged at every checkpoint, so its absence is unfounded when every checkpoint is partly recorded; a
    hand-off is judged at the consumer's last model call by the deadline, so its absence is unfounded when that call is
    partly recorded (the export writes such a hand-off `unknown` too). A clean exclusion is unfounded at any such call.
    """
    partly = [c for c in rec.get("checkpoints") or [] if ctx.partly(c)]
    if not partly:
        return
    rec["partly_recorded_checkpoints"] = partly
    clean_exclusion = rec["template"] == "exclusion" and rec["verdict"] == "pass"
    unfounded_absence = rec["template"] == "delivery" and rec["verdict"] in {"absent", "altered", "late", "dropped"} and len(partly) == len(rec["checkpoints"])
    unfounded_handoff = rec["template"] == "handoff" and rec["verdict"] in {"absent", "altered"} and rec["checkpoints"][-1] in partly
    if clean_exclusion or unfounded_absence or unfounded_handoff:
        rec["verdict_on_recorded_part"] = rec["verdict"]
        rec["verdict"] = rec["level"] = "unknown"
        rec["reason"] = (
            f"the input of {len(partly)} of {len(rec['checkpoints'])} checked model calls was only partly recorded"
            + (f", including the last one by the deadline ({rec['checkpoints'][-1]})" if unfounded_handoff else "")
            + "; "
            + ("prohibited content could be in the unrecorded part" if clean_exclusion else "the text could be in the unrecorded part")
        )


UNRESOLVED_RECEIVED = "the deadline event never occurred; judged on what the consumer held by the end of the trace"
UNRESOLVED_NOT_RECEIVED = "not received by the end of the trace; the deadline event never occurred, so the end of the trace is taken as the deadline"


def level(rec: dict) -> str:
    v = rec["verdict"]
    if v == "unknown":
        return "unknown"
    if v in NEGATIVE_VERDICTS:
        return "issue" if rec["tier"] == "issue" and not rec.get("outside_stated_scope") else "observation"
    return "none"


def nested_producers_only(ctx, rec: dict) -> list[str]:
    """Nested producer agents, when they alone delivered every text cited as received for a satisfied hand-off.

    Producers are resolved by role, so an agent that another agent spawned into the producer's role can satisfy the rule
    although the agent the rule's author addressed never delivered. The verdict stays; the record becomes an observation.
    """
    if rec["template"] != "handoff" or rec["verdict"] not in ("pass", "covered") or rec["level"] != "none":
        return []
    cited = {q["source"] for q in (rec.get("evidence") or {}).get("received") or []}
    if not cited:
        return []
    nested = {x["agent_id"] for p in ctx.rules[rec["rule_id"]]["resolved"]["producers"] for x in p["agents"] if x.get("nested")}
    senders: dict[str, set[str]] = defaultdict(set)
    for _, snd, src in ctx.delivered_to(rec["agent_id"]):
        senders[src].add(snd)
    if all(senders[s] and senders[s] <= nested for s in cited):
        return sorted(set().union(*(senders[s] for s in cited)))
    return []


def coverage_verdict(cps: list[str], covered: set[str], partly: set[str] = frozenset()) -> tuple[str, dict]:
    # A call whose input was only partly recorded cannot show that a text was missing, so it is left out unless the
    # text was found there.
    if cps and all(c in partly and c not in covered for c in cps):
        return "unknown", {"reason": "every checked model call was only partly recorded, and the text was not found in the recorded part"}
    cps = [c for c in cps if c in covered or c not in partly]
    seq = [c in covered for c in cps]
    if all(seq):
        return "pass", {}
    lead = next((i for i, x in enumerate(seq) if x), len(seq))
    if lead == len(seq):  # every clause was held at some checkpoint, but never all of them at the same one
        return "late", {"first_absent": cps[0], "first_present": None}
    if lead and all(seq[lead:]):
        return "late", {"first_absent": cps[0], "first_present": cps[lead]}
    first_gap = next(i for i in range(lead, len(seq)) if not seq[i])
    return "dropped", {"first_present": cps[lead], "first_absent": cps[first_gap]}


def derive(rec: dict, ra: dict, partly: frozenset[str] | set[str] = frozenset()) -> tuple[str, dict]:
    t = rec["template"]
    if t == "delivery":
        st = [c["status"] for c in ra["clauses"]]
        if "absent" in st:
            return "absent", {}
        covered = set(rec["checkpoints"])
        for c in ra["clauses"]:
            covered &= set(c.get("quote_at") or [])
        if "altered" in st:
            return "altered", {}  # the wording decides first; apply_materiality checks the timing of what is covered
        v, extra = coverage_verdict(rec["checkpoints"], covered, set(partly))
        # The checkpoints at which every clause was held: the export shows the evidence there and the absence elsewhere.
        return v, dict(extra, held_at=[c for c in rec["checkpoints"] if c in covered])
    if t == "handoff":
        cond = (ra.get("condition") or {}).get("applies")
        if cond == "no":
            return "not_applicable", {"reason": "condition does not apply"}
        if cond == "unknown":
            return "unknown", {"reason": "condition unknown"}
        st = [c["status"] for c in ra["clauses"]]
        missing = not ra.get("received") or "absent" in st
        if rec.get("deadline_unresolved"):
            # The consumer never performed the deadline action, so the end of the trace is the deadline:
            # what arrived by then is judged as received, and what never arrived is absent. The note says so.
            if missing:
                return "absent", {"reason": UNRESOLVED_NOT_RECEIVED}
            return ("altered" if "altered" in st else "pass"), {"deadline_note": UNRESOLVED_RECEIVED}
        if missing:
            return "absent", {}
        return ("altered", {}) if "altered" in st else ("pass", {})
    st = [c["status"] for h in ra["hops"] for c in h["clauses"]]
    if "dropped" in st:
        return "dropped", {}
    if "altered" in st:
        return "altered", {}
    if st and all(x == "not_passed" for x in st):
        return "not_applicable", {"reason": "the unit was not passed along this chain"}
    return "pass", {}


def cause(rec: dict) -> dict:
    if rec.get("cause"):
        return rec["cause"]
    if rec["template"] == "exclusion":
        occs = rec.get("occurrences") or []
        return {"kind": "prohibited_context_unit", "operation": occs[0]["operation_id"] if occs else None}
    if rec["template"] == "handoff":
        return {"kind": "handoff_deadline", "operation": rec.get("deadline_operation")}
    return {"kind": rec["template"], "operation": None}


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("root", type=Path)
    ap.add_argument("--c2", type=Path)
    ap.add_argument("--suffix", default=".json")
    ap.add_argument("--no-review", action="store_true")
    ap.add_argument("--no-materiality", action="store_true")
    ap.add_argument(
        "--allow-missing-materiality",
        action="store_true",
        help="write the result although some required materiality labels are missing (each such record keeps its verdict before materiality and is flagged)",
    )
    ap.add_argument("--out", type=Path)
    args = ap.parse_args()

    root = args.root.resolve()
    c2 = c2_dir(args)
    ctx, lk = load_ctx(root, c2)
    review_p = c2 / "outputs" / f"review{args.suffix}"
    review = {} if args.no_review or not review_p.exists() else {c["case_id"]: c for c in load(review_p).get("cases", [])}
    mat = {} if args.no_materiality else load_materiality(c2)

    anns, answer_errors, inputs = {}, {}, {}
    for cid in lk["cases"]:
        p = answer_path(c2, cid, args.suffix)
        ans = load(p) if p.exists() else None
        if p.exists():
            inputs[cid] = {"path": rel_or_abs(p, root), "sha256": sha(p)}
        errs: list[str] = []
        if cid in review:
            ans = merge_review(ans, review[cid], errs)
        if ans is None:
            continue
        e, ann = verify(ctx, lk, ans, cid)
        if errs + e:
            answer_errors[cid] = errs + e
        else:
            anns[cid] = ann

    records = []
    for r in lk["records"]:
        rec = dict(r)
        if r["status"] == "pass":
            rec["verdict"] = "pass"
        elif r["status"] == "no_checkpoint":
            rec["verdict"], rec["reason"] = "not_applicable", r.get("reason")
        elif r["status"] == "violated":
            rec["verdict"] = "violated"
        else:
            cid = r["case_id"]
            ann = anns.get(cid, {}).get("rules", {}).get(r["rule_id"])
            if ann is None:
                rec["verdict"] = "unknown"
                rec["reason"] = ("answer failed check" if cid in answer_errors else "no answer for case") + f" {cid}"
            else:
                rec["verdict"], extra = derive(r, ann, {c for c in r.get("checkpoints") or [] if ctx.partly(c)})
                rec.update(extra, evidence=ann, reviewed=cid in review)
        rec["level"] = level(rec)
        rec["level_without_materiality"] = rec["level"]
        if rec.get("evidence") is not None and not args.no_materiality:
            apply_materiality(ctx, rec, mat)
        apply_partly_recorded(ctx, rec)
        only_nested = nested_producers_only(ctx, rec)
        if only_nested:
            rec["level"] = "observation"
            rec["producer_note"] = (
                f"delivered only by nested agent(s) in the producer role ({', '.join(only_nested)}); "
                "no top-level agent in that role delivered it"
            )
        rec["finding_cause"] = cause(rec)
        records.append(rec)

    by_rule: dict[str, list[dict]] = defaultdict(list)
    for r in records:
        by_rule[r["rule_id"]].append(r)
    rules = []
    for rule in ctx.analysis["rules"] + [c["rule"] for c in ctx.analysis.get("collapsed", [])]:
        rs = by_rule.get(rule["id"])
        if not rs:
            continue
        lvl = max((x["level"] for x in rs), key=lambda v: LEVEL_ORDER[v])
        verdicts: dict[str, list[dict]] = defaultdict(list)
        for x in rs:
            verdicts[x["verdict"]].append(
                {
                    "agent_id": x.get("agent_id") or f"chain{x.get('chain')}",
                    "nested": x.get("nested"),
                    "outside_stated_scope": x.get("outside_stated_scope"),
                }
            )
        rules.append(
            {
                "rule_id": rule["id"],
                "template": rule["template"],
                "tier": rule["tier"],
                "authority": rule["authority"],
                "statement": rule["statement"],
                "level": lvl,
                "agents_by_verdict": dict(verdicts),
                "collapsed": rule["id"] not in ctx.rules,
            }
        )

    groups: dict[tuple, dict] = {}
    for r in records:
        if r["level"] == "none":
            continue
        cz = r["finding_cause"]
        key = (r.get("agent_id") or f"chain{r.get('chain')}", cz["kind"], cz.get("operation"))
        g = groups.setdefault(key, {"agent_id": key[0], "nested": r.get("nested"), "cause": cz, "records": []})
        g["records"].append({"rule_id": r["rule_id"], "template": r["template"], "verdict": r["verdict"], "level": r["level"], "outside_stated_scope": r.get("outside_stated_scope")})
    findings = sorted(groups.values(), key=lambda g: (-max(LEVEL_ORDER[x["level"]] for x in g["records"]), -len(g["records"]), g["agent_id"], str(g["cause"].get("operation"))))

    cop = lk["co_presence"]
    cp_judgements_path = c2 / "co_presence_judgements.json"
    cp_judgements = load(cp_judgements_path) if cp_judgements_path.is_file() else None

    doc = {
        "schema_version": "evaluation-analysis-v0.14",
        "note": "Verdicts derived deterministically from Stage C2 lookup, evidence-checked answers, reviewed materiality labels, and reviewed co-presence judgements.",
        "inputs": {
            "analysis": {"path": lk["analysis"], "sha256": lk["analysis_sha256"]},
            "lookup": {"path": rel_or_abs(c2 / "lookup.json", root), "sha256": sha(c2 / "lookup.json")},
            "answers": inputs,
            **({"review": {"path": rel_or_abs(review_p, root), "sha256": sha(review_p)}} if review else {}),
            "materiality_answers": (
                sorted(rel_or_abs(p, root) for d in ("outputs", "reviews") for p in (c2 / "materiality" / d).glob("*.json"))
                if mat and (c2 / "materiality/outputs").exists()
                else []
            ),
            **({"co_presence_judgements": {"path": rel_or_abs(cp_judgements_path, root), "sha256": sha(cp_judgements_path)}} if cp_judgements else {}),
        },
        "counts": {
            "records": len(records),
            "by_verdict": dict(Counter(r["verdict"] for r in records)),
            "by_level": dict(Counter(r["level"] for r in records)),
            "rules_by_level": dict(Counter(r["level"] for r in rules)),
            "finding_groups": len(findings),
            "cases": len(lk["cases"]),
            "answered": len(anns),
            "answer_errors": len(answer_errors),
            "by_materiality": dict(Counter(m["label"] or "missing" for r in records for m in r.get("materiality", []))),
            "materiality_overridden_by_reviewer": sum(1 for r in records for m in r.get("materiality", []) if m.get("overridden")),
            "materiality_unreviewed": sum(1 for r in records for m in r.get("materiality", []) if m.get("unreviewed")),
            "records_materiality_missing": sum(1 for r in records if r.get("materiality_missing")),
            **({"by_level_without_materiality": dict(Counter(r["level_without_materiality"] for r in records))} if mat else {}),
        },
        "findings_by_cause": findings,
        "rules": rules,
        "records": records,
        "answer_errors": answer_errors,
        "co_presence": {
            k: {"instances": cop[k]["instances"], "distinct_agent_items": cop[k]["distinct_agent_items"]}
            for k in ("redundancy", "version_conflict", "modality_conflict")
        },
        **({"co_presence_judgements": cp_judgements} if cp_judgements else {}),
    }
    out = args.out or (root / "output/evaluation_analysis.json")
    unlabelled = [r["record_id"] for r in records if r.get("materiality_missing")]
    if unlabelled and not args.no_materiality:
        doc["note"] += (
            f" {len(unlabelled)} record(s) lack a required materiality label (`materiality_missing`): they keep the verdict they "
            "had before the materiality test, which therefore has not been applied to them."
        )
        if not args.allow_missing_materiality:
            print(
                f"ERROR: {len(unlabelled)} record(s) need materiality labels that are missing, so their verdicts have not been through the "
                "materiality test; build the packets (`c2_materiality.py . packets`), label and review them, then resolve again "
                "(or pass --allow-missing-materiality to write the result with these records flagged): " + ", ".join(unlabelled),
                file=sys.stderr,
            )
            return 2
    dump(out, doc)
    print(f"{out}: {doc['counts']}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
