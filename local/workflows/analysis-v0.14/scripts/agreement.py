#!/usr/bin/env python3
"""Pilot-only: agreement between primary answers and blind re-runs (`analysis-v0.14`).

The blind passes (`b1-sample`, `b4-sample`, `c2-blind`) repeat part of a stage without seeing the primary answer.
This script compares the two. It measures how repeatable the pipeline's own decisions are, NOT how accurate they
are; accuracy comes from the human-labelled validation. It exists to sanity-check v0.14 on the pilot trace and is
to be removed, together with the blind passes, once the pilot is done (see `TODO.md`).

Usage:
  python3 workflows/analysis-v0.14/scripts/agreement.py <run_root> b1   # writes eval/b1_agreement.json
  python3 workflows/analysis-v0.14/scripts/agreement.py <run_root> b4   # writes eval/b4_agreement.json
  python3 workflows/analysis-v0.14/scripts/agreement.py <run_root> c2   # writes eval/c2_agreement.json

Compared files (primary answers are taken as written by the analyst, before review overrides):
  b1: work/outputs/batch-*.json            vs work/outputs/sample.json
  b4: work/b4/outputs/batch-*.json         vs work/b4/outputs/sample.json
  c2: work/c2/outputs/<case-id>.json       vs the `answer_path` of each case in work/c2/blind.json
"""
from __future__ import annotations

import argparse
import sys
from collections import Counter
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from common import SEG_ID, dump_json, load_json  # noqa: E402


def kappa(pairs: list[tuple]) -> float | None:
    """Cohen's kappa over paired labels; `None` when undefined (no pairs, or both raters used a single shared label)."""
    n = len(pairs)
    if not n:
        return None
    po = sum(a == b for a, b in pairs) / n
    ca, cb = Counter(a for a, _ in pairs), Counter(b for _, b in pairs)
    pe = sum(ca[k] * cb[k] for k in set(ca) | set(cb)) / (n * n)
    return None if pe == 1 else round((po - pe) / (1 - pe), 3)


def _rate(pairs: list[tuple]) -> float | None:
    return round(sum(a == b for a, b in pairs) / len(pairs), 3) if pairs else None


def _confusion(pairs: list[tuple]) -> list[list]:
    return [[k, n] for k, n in Counter(f"{a}->{b}" for a, b in pairs if a != b).most_common()]


# ---------------------------------------------------------------- B1


def _per_atom(src: dict) -> dict[int, tuple]:
    """Atom number -> (role, relation, cited base units) of the segment covering it."""
    rows: dict[int, tuple] = {}
    for seg in src["segments"]:
        first, last = seg["atoms"]
        cited = set()
        for ref in seg.get("targets") or []:
            m = SEG_ID.match(ref["unit"])
            cited.add(m.group(1) if m else ref["unit"])
        for n in range(first, last + 1):
            rows[n] = (seg["role"], seg["relation"], frozenset(cited))
    return rows


def b1_agreement(primary: dict[str, dict], blind: dict[str, dict]) -> dict:
    """Both arguments map a target ID to its `{"target", "segments"}` answer. Only targets in `blind` are compared."""
    tp = fp = fn = identical = n_primary = n_blind = 0
    role_pairs: list[tuple] = []
    rel_pairs: list[tuple] = []
    jaccard: list[float] = []
    missing = sorted(t for t in blind if t not in primary)
    for target, b in blind.items():
        p = primary.get(target)
        if p is None:
            continue
        starts_p = {seg["atoms"][0] for seg in p["segments"]} - {1}
        starts_b = {seg["atoms"][0] for seg in b["segments"]} - {1}
        tp += len(starts_p & starts_b)
        fp += len(starts_p - starts_b)
        fn += len(starts_b - starts_p)
        spans_p = {tuple(seg["atoms"]) for seg in p["segments"]}
        spans_b = {tuple(seg["atoms"]) for seg in b["segments"]}
        identical += len(spans_p & spans_b)
        n_primary += len(spans_p)
        n_blind += len(spans_b)
        atoms_p, atoms_b = _per_atom(p), _per_atom(b)
        for n in sorted(set(atoms_p) & set(atoms_b)):
            role_pairs.append((atoms_p[n][0], atoms_b[n][0]))
            rel_pairs.append((atoms_p[n][1], atoms_b[n][1]))
            cp, cb = atoms_p[n][2], atoms_b[n][2]
            jaccard.append(1.0 if not cp and not cb else len(cp & cb) / len(cp | cb))
    prec = tp / (tp + fp) if tp + fp else 1.0
    rec = tp / (tp + fn) if tp + fn else 1.0
    return {
        "kind": "b1-blind-agreement-v0.14",
        "targets_compared": len(blind) - len(missing),
        "targets_missing_a_primary_answer": missing,
        "atoms": len(role_pairs),
        "primary_segments": n_primary,
        "blind_segments": n_blind,
        "identical_segments": identical,
        "boundary_precision": round(prec, 3),
        "boundary_recall": round(rec, 3),
        "boundary_f1": round(2 * prec * rec / (prec + rec), 3) if prec + rec else 0.0,
        "role_agreement": _rate(role_pairs),
        "role_kappa": kappa(role_pairs),
        "relation_agreement": _rate(rel_pairs),
        "relation_kappa": kappa(rel_pairs),
        "citation_jaccard": round(sum(jaccard) / len(jaccard), 3) if jaccard else None,
        "role_confusion_primary_to_blind": _confusion(role_pairs),
        "relation_confusion_primary_to_blind": _confusion(rel_pairs),
    }


def run_b1(root: Path) -> dict:
    primary: dict[str, dict] = {}
    for p in sorted((root / "work/outputs").glob("batch-*.json")):
        for src in load_json(p)["sources"]:
            primary[src["target"]] = src
    blind = {s["target"]: s for s in load_json(root / "work/outputs/sample.json")["sources"]}
    return b1_agreement(primary, blind)


# ---------------------------------------------------------------- B4


def b4_agreement(primary: dict[str, dict], blind: dict[str, dict]) -> dict:
    """Both arguments map an agent ID to its `{"agent", "actions"}` answer. Only agents in `blind` are compared."""
    agents = sorted(a for a in blind if a in primary)
    spans = lambda row: [tuple(x["ops"]) for x in row["actions"]]  # noqa: E731
    same = [a for a in agents if spans(primary[a]) == spans(blind[a])]
    starts_p = {(a, s[0]) for a in agents for s in spans(primary[a])[1:]}
    starts_b = {(a, s[0]) for a in agents for s in spans(blind[a])[1:]}
    end_pairs: list[tuple] = []
    reason_pairs: list[tuple] = []
    goal_same = goal_total = 0
    for a in same:  # action-level fields are only comparable where both cut the same actions
        for x, y in zip(primary[a]["actions"], blind[a]["actions"]):
            end_pairs.append((x["end"]["type"], y["end"]["type"]))
            reason_pairs.append((x["start"]["reason"], y["start"]["reason"]))
            goal_total += 1
            goal_same += sorted(x["goal"].get("units") or []) == sorted(y["goal"].get("units") or [])
    return {
        "kind": "b4-blind-agreement-v0.14",
        "agents_compared": agents,
        "agents_missing_a_primary_answer": sorted(a for a in blind if a not in primary),
        "agents_with_identical_actions": same,
        "differing_agents": [a for a in agents if a not in same],
        "actions": {"primary": sum(len(spans(primary[a])) for a in agents), "blind": sum(len(spans(blind[a])) for a in agents)},
        "internal_boundaries": {"primary": len(starts_p), "blind": len(starts_b), "shared": len(starts_p & starts_b)},
        "on_identically_cut_agents": {
            "actions": goal_total,
            "end_type_agreement": _rate(end_pairs),
            "start_reason_agreement": _rate(reason_pairs),
            "goal_units_identical": goal_same,
            "end_type_confusion_primary_to_blind": _confusion(end_pairs),
        },
    }


def run_b4(root: Path) -> dict:
    primary: dict[str, dict] = {}
    for p in sorted((root / "work/b4/outputs").glob("batch-*.json")):
        for row in load_json(p)["agents"]:
            primary[row["agent"]] = row
    blind = {row["agent"]: row for row in load_json(root / "work/b4/outputs/sample.json")["agents"]}
    return b4_agreement(primary, blind)


# ---------------------------------------------------------------- C2


def c2_items(answer: dict) -> dict[tuple, str]:
    """(rule, hop-or-kind, clause) -> status for every judgement in one case answer."""
    out: dict[tuple, str] = {}
    for r in answer.get("rules", []):
        rid = r.get("rule_id")
        for c in r.get("clauses", []):
            out[(rid, None, c.get("n"))] = c.get("status")
        for h in r.get("hops", []):
            for c in h.get("clauses", []):
                out[(rid, h.get("hop"), c.get("n"))] = c.get("status")
        if r.get("condition"):
            out[(rid, "condition", 0)] = r["condition"].get("applies")
        if "received" in r:
            out[(rid, "received", 0)] = "received" if r["received"] else "nothing"
    return out


def c2_agreement(cases: list[tuple[str, dict | None, dict | None]]) -> dict:
    """`cases` holds `(case_id, primary_answer, blind_answer)`; a missing answer is `None`."""
    pairs: list[tuple] = []
    per_case, missing = [], []
    for cid, primary, blind in cases:
        if primary is None or blind is None:
            missing.append(cid)
            continue
        ip, ib = c2_items(primary), c2_items(blind)
        keys = sorted(set(ip) & set(ib), key=str)
        pp = [(ip[k], ib[k]) for k in keys]
        pairs += pp
        per_case.append(
            {
                "case_id": cid,
                "items": len(keys),
                "agree": sum(x == y for x, y in pp),
                "only_in_one": len(set(ip) ^ set(ib)),
                "disagreements": [{"item": [str(x) for x in k], "primary": ip[k], "blind": ib[k]} for k in keys if ip[k] != ib[k]],
            }
        )
    return {
        "kind": "c2-blind-agreement-v0.14",
        "cases_compared": len(per_case),
        "cases_missing_an_answer": missing,
        "items": len(pairs),
        "agreement": _rate(pairs),
        "cohen_kappa": kappa(pairs),
        "confusion_primary_to_blind": _confusion(pairs),
        "per_case": per_case,
    }


def run_c2(root: Path) -> dict:
    blind = load_json(root / "work/c2/blind.json")
    cases = []
    for e in blind["cases"]:
        primary_path = root / "work/c2/outputs" / f"{e['case_id']}.json"
        blind_path = root / e["answer_path"]
        cases.append((e["case_id"], load_json(primary_path) if primary_path.is_file() else None, load_json(blind_path) if blind_path.is_file() else None))
    return c2_agreement(cases)


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("run_root", type=Path)
    ap.add_argument("stage", choices=("b1", "b4", "c2"))
    args = ap.parse_args()
    root = args.run_root.resolve()
    doc = {"b1": run_b1, "b4": run_b4, "c2": run_c2}[args.stage](root)
    doc["note"] = "Repeatability of the pipeline's own decisions on a blind re-run; not an accuracy measure."
    out = root / "eval" / f"{args.stage}_agreement.json"
    dump_json(out, doc)
    flat = {k: v for k, v in doc.items() if k not in {"kind", "note"}}
    flat.update({f"{k}.{k2}": v2 for k, v in list(flat.items()) if isinstance(v, dict) for k2, v2 in v.items()})
    headline = {k: (len(v) if isinstance(v, list) else v) for k, v in flat.items() if not isinstance(v, dict)}
    print(f"{out}: {headline}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
