#!/usr/bin/env python3
"""Stage C2 Redundancy & Contradiction materiality and cross-family conflict pass (`analysis-v0.14`, `3.7`).

Implements the lightweight C2 semantic filter and cross-family external `goal`/`instruction` contradiction scan
for `DEFAULT-NO-REDUNDANCY` and `DEFAULT-NO-CONTRADICTION`:
1. `packets`: build `work/c2/co_presence/packets/co_presence.json` from `work/c2/lookup.json` and B1 segments.
2. `check`: validate the author's answer (`outputs/co_presence.json`), including exact co-occurrence verification for
   any proposed `cross_family_conflicts`.
3. `check-review`: validate the reviewer's answer (`outputs/review.json`), which confirms or corrects every author
   label and may drop or add cross-family conflicts.
4. `resolve`: apply the review to the author's answer and write `work/c2/co_presence_judgements.json`, consumed by
   `c2_resolve.py` and `c2_frontend.py`. The reviewer's label is final.

Usage:
  python3 workflows/analysis-v0.14/skills/c2-rule-evaluation/scripts/c2_co_presence.py <run_root> packets [--c2 work/c2]
  python3 workflows/analysis-v0.14/skills/c2-rule-evaluation/scripts/c2_co_presence.py <run_root> check <answer.json> [--c2 work/c2]
  python3 workflows/analysis-v0.14/skills/c2-rule-evaluation/scripts/c2_co_presence.py <run_root> check-review <review.json> [--c2 work/c2]
  python3 workflows/analysis-v0.14/skills/c2-rule-evaluation/scripts/c2_co_presence.py <run_root> resolve [--c2 work/c2]
"""
from __future__ import annotations

import argparse
import sys
from collections import defaultdict
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
sys.path.insert(0, str(Path(__file__).resolve().parents[3] / "scripts"))  # shared workflow scripts
from c1_evaluators import authored_by  # noqa: E402
from c2_common import Ctx, c2_dir, dump, load, load_ctx  # noqa: E402
from common import WORKFLOW_ROOT, agent_sort_key, rel_or_abs  # noqa: E402

SCHEMA = "c2-co-presence-v0.14"
REVIEW_SCHEMA = "c2-co-presence-review-v0.14"
RED_CLASSES = ("material_redundancy", "benign_repetition", "unclear")
CON_CLASSES = ("active_conflict", "sequential_update", "unclear")
# Cross-family reports are voluntary: the author (or reviewer) lists only pairs it believes conflict, and omits
# compatible or harmlessly superseded pairs. So there is no "benign" label here, unlike the scripted candidates above.
CROSS_CLASSES = ("active_conflict", "unclear")

LEVEL_OF_RED = {"material_redundancy": "issue", "benign_repetition": "observation", "unclear": "unknown"}
LEVEL_OF_CON = {"active_conflict": "issue", "sequential_update": "observation", "unclear": "unknown"}

GUIDE_PATH = WORKFLOW_ROOT / "skills/c2-rule-evaluation/references/co-presence-guide.md"

README = [
    f"Co-presence materiality and cross-family conflict packet. Follow `{GUIDE_PATH}`.",
    "redundancy_candidates: deduplicated non-self B1 (family, version) repetitions in an agent's model-call input, anchored at `first_operation`.",
    "conflict_candidates: deduplicated multi-version and opposite-modality pairs co-present in an agent's model-call input, anchored at `first_operation`.",
    "agent_instruction_sets: per agent, all external (non-self-authored) `goal` and `instruction` B1 segments that entered its model-call inputs, with checkpoints where each segment was present.",
]


def seg_info(ctx: Ctx, sid: str) -> dict:
    seg = ctx.trace.seg[sid]
    return {
        "segment_id": sid,
        "role": seg["role"],
        "family": seg["family"],
        "version": seg["version"],
        "source": seg["source"],
        "author": authored_by(ctx.trace, seg["source"]) or "external",
        "first_seen": ctx.trace.first_occurrence(seg["source"]),
        "fields": seg.get("fields"),
        "text": ctx.trace.seg_text(sid),
    }


def build_packet(root: Path, c2: Path) -> int:
    ctx, lk = load_ctx(root, c2)
    t = ctx.trace
    cop = lk.get("co_presence") or {}

    red_items = (cop.get("redundancy") or {}).get("items") or []
    red_cands = []
    for idx, item in enumerate(red_items, 1):
        sids = item.get("segments") or []
        red_cands.append(
            {
                "group_id": f"RED-{idx}",
                "agent_id": item["agent_id"],
                "first_operation": item["first_operation"],
                "last_operation": item.get("last_operation", item["first_operation"]),
                "inputs": item["inputs"],
                "family": item["family"],
                "version": item["version"],
                "sources": item["sources"],
                "segments": sids,
                "segment_texts": [seg_info(ctx, sid) for sid in sids if sid in t.seg],
            }
        )

    con_cands = []
    seen_con: set[tuple[str, tuple[str, ...]]] = set()
    c_idx = 0
    for kind_key in ("version_conflict", "modality_conflict"):
        for item in (cop.get(kind_key) or {}).get("items") or []:
            sids = sorted(set(item.get("segments") or item.get("versions") or []))
            dedup_key = (item["agent_id"], tuple(sids))
            if dedup_key in seen_con:
                continue
            seen_con.add(dedup_key)
            c_idx += 1
            con_cands.append(
                {
                    "conflict_id": f"CONF-{c_idx}",
                    "candidate_kind": kind_key,
                    "agent_id": item["agent_id"],
                    "first_operation": item["first_operation"],
                    "last_operation": item.get("last_operation", item["first_operation"]),
                    "inputs": item["inputs"],
                    "versions": item.get("versions", []),
                    "segments": sids,
                    "segment_texts": [seg_info(ctx, sid) for sid in sids if sid in t.seg],
                }
            )

    agent_sets: dict[str, list[dict]] = {}
    for a in sorted(t.agents, key=agent_sort_key):
        cps_by_seg: dict[str, list[str]] = defaultdict(list)
        for c in t.calls_of.get(a, []):
            for s in t.segments_in_input(c):
                if s["role"] not in {"goal", "instruction"}:
                    continue
                if authored_by(t, s["source"]) == a:
                    continue
                if c not in cps_by_seg[s["id"]]:
                    cps_by_seg[s["id"]].append(c)
        rows = []
        for sid, cps in sorted(cps_by_seg.items(), key=lambda kv: (t.idx[kv[1][0]], kv[0])):
            rows.append(dict(seg_info(ctx, sid), first_checkpoint=cps[0], checkpoints=cps))
        agent_sets[a] = rows

    pkt_path = c2 / "co_presence/packets/co_presence.json"
    pkt = {
        "packet": "c2-co-presence-packet-v0.14",
        "readme": README,
        "guide": str(GUIDE_PATH),
        "answer_path": rel_or_abs(c2 / "co_presence/outputs/co_presence.json", root),
        "redundancy_candidates": red_cands,
        "conflict_candidates": con_cands,
        "agent_instruction_sets": agent_sets,
    }
    dump(pkt_path, pkt)
    print(f"{pkt_path}: {len(red_cands)} redundancy candidates, {len(con_cands)} conflict candidates, {len(agent_sets)} agent instruction sets")
    return 0


def check_answer(ctx: Ctx, c2: Path, ans: dict) -> list[str]:
    errs: list[str] = []
    if ans.get("schema") != SCHEMA:
        errs.append(f"schema must be {SCHEMA!r}, got {ans.get('schema')!r}")
    if "labeler" in ans:
        errs.append("remove 'labeler': co-presence has one author and one reviewer, not labelers A and B")
    pkt_path = c2 / "co_presence/packets/co_presence.json"
    if not pkt_path.is_file():
        return errs + [f"missing packet {pkt_path}"]
    pkt = load(pkt_path)

    want_red = {x["group_id"]: x for x in pkt["redundancy_candidates"]}
    seen_red: set[str] = set()
    for i, r in enumerate(ans.get("redundancy") or []):
        gid = r.get("group_id")
        where = f"redundancy[{i}] ({gid})"
        if gid not in want_red:
            errs.append(f"{where}: unknown group_id")
            continue
        if gid in seen_red:
            errs.append(f"{where}: duplicate group_id")
        seen_red.add(gid)
        if r.get("classification") not in RED_CLASSES:
            errs.append(f"{where}: classification must be one of {list(RED_CLASSES)}")
        if not (isinstance(r.get("why"), str) and r["why"].strip()):
            errs.append(f"{where}: non-empty 'why' required")
    for gid in want_red:
        if gid not in seen_red:
            errs.append(f"redundancy: missing label for {gid}")

    want_con = {x["conflict_id"]: x for x in pkt["conflict_candidates"]}
    seen_con: set[str] = set()
    for i, c in enumerate(ans.get("conflicts") or []):
        cid = c.get("conflict_id")
        where = f"conflicts[{i}] ({cid})"
        if cid not in want_con:
            errs.append(f"{where}: unknown conflict_id")
            continue
        if cid in seen_con:
            errs.append(f"{where}: duplicate conflict_id")
        seen_con.add(cid)
        if c.get("classification") not in CON_CLASSES:
            errs.append(f"{where}: classification must be one of {list(CON_CLASSES)}")
        if not (isinstance(c.get("why"), str) and c["why"].strip()):
            errs.append(f"{where}: non-empty 'why' required")
    for cid in want_con:
        if cid not in seen_con:
            errs.append(f"conflicts: missing label for {cid}")

    agent_sets = {a: {row["segment_id"]: row for row in rows} for a, rows in pkt["agent_instruction_sets"].items()}
    cross = ans.get("cross_family_conflicts")
    if not isinstance(cross, list):
        errs.append("cross_family_conflicts must be a list ([] when none)")
        cross = []
    seen_cross: set[tuple[str, tuple[str, ...]]] = set()
    for i, x in enumerate(cross):
        where = f"cross_family_conflicts[{i}]"
        key = check_cross_entry(agent_sets, x, where, errs)
        if key is None:
            continue
        if key in seen_cross:
            errs.append(f"{where}: duplicate cross-family pair {key}")
        seen_cross.add(key)
        if x.get("classification") not in CROSS_CLASSES:
            errs.append(f"{where}: classification must be one of {list(CROSS_CLASSES)}")
        if not (isinstance(x.get("why"), str) and x["why"].strip()):
            errs.append(f"{where}: non-empty 'why' required")
    return errs


def check_cross_entry(agent_sets: dict, x: dict, where: str, errs: list[str]) -> tuple[str, tuple[str, ...]] | None:
    """Validate the agent and segments of one cross-family entry; return its `(agent, sorted segments)` key."""
    ag = x.get("agent_id")
    sids = x.get("segments")
    if ag not in agent_sets:
        errs.append(f"{where}: unknown agent_id {ag!r}")
        return None
    if not isinstance(sids, list) or len(sids) < 2 or len(sids) != len(set(sids)):
        errs.append(f"{where}: segments must list >= 2 distinct segment IDs")
        return None
    if any(s not in agent_sets[ag] for s in sids):
        errs.append(f"{where}: every segment must belong to agent_instruction_sets[{ag}]")
        return None
    fams = {agent_sets[ag][s]["family"] for s in sids}
    if len(fams) < 2:
        errs.append(f"{where}: segments must come from >= 2 distinct B1 families (got {sorted(fams)})")
        return None
    shared_cps = set(agent_sets[ag][sids[0]]["checkpoints"])
    for s in sids[1:]:
        shared_cps &= set(agent_sets[ag][s]["checkpoints"])
    if not shared_cps:
        errs.append(f"{where}: segments {sids} never co-occur in the same model-call input of {ag}")
        return None
    return ag, tuple(sorted(sids))


def check_review(ctx: Ctx, c2: Path, author: dict, review: dict) -> list[str]:
    """The review answers every author label once and may drop or add cross-family conflicts.

    Candidate rows (`redundancy`, `conflicts`): `verdict` is `confirm` or `correct`; `correct` carries the new
    `classification` and `why`. Cross-family rows: `confirm`, `correct` or `drop` for each author entry (same agent
    and segment set), plus `add` rows for conflicts the author missed. Every row needs a `reason`.
    """
    errs: list[str] = []
    if review.get("schema") != REVIEW_SCHEMA:
        errs.append(f"schema must be {REVIEW_SCHEMA!r}, got {review.get('schema')!r}")
    pkt = load(c2 / "co_presence/packets/co_presence.json")

    def candidate_rows(name: str, id_key: str, want: list[str], classes: tuple[str, ...]) -> None:
        seen: set[str] = set()
        for i, r in enumerate(review.get(name) or []):
            ident = r.get(id_key)
            where = f"{name}[{i}] ({ident})"
            if ident not in want:
                errs.append(f"{where}: unknown {id_key}")
                continue
            if ident in seen:
                errs.append(f"{where}: reviewed twice")
            seen.add(ident)
            if not (isinstance(r.get("reason"), str) and r["reason"].strip()):
                errs.append(f"{where}: non-empty 'reason' required")
            if r.get("verdict") == "correct":
                if r.get("classification") not in classes:
                    errs.append(f"{where}: classification must be one of {list(classes)}")
                if not (isinstance(r.get("why"), str) and r["why"].strip()):
                    errs.append(f"{where}: a corrected label needs non-empty 'why'")
            elif r.get("verdict") != "confirm":
                errs.append(f"{where}: verdict must be 'confirm' or 'correct'")
        errs.extend(f"{name}: missing review for {ident}" for ident in want if ident not in seen)

    candidate_rows("redundancy", "group_id", [x["group_id"] for x in pkt["redundancy_candidates"]], RED_CLASSES)
    candidate_rows("conflicts", "conflict_id", [x["conflict_id"] for x in pkt["conflict_candidates"]], CON_CLASSES)

    agent_sets = {a: {row["segment_id"]: row for row in rows} for a, rows in pkt["agent_instruction_sets"].items()}
    authored = {(x["agent_id"], tuple(sorted(x["segments"]))) for x in author.get("cross_family_conflicts") or []}
    cross = review.get("cross_family_conflicts")
    if not isinstance(cross, list):
        errs.append("cross_family_conflicts must be a list ([] when the author reported none and you add none)")
        cross = []
    seen_cross: set[tuple[str, tuple[str, ...]]] = set()
    for i, x in enumerate(cross):
        where = f"cross_family_conflicts[{i}]"
        key = check_cross_entry(agent_sets, x, where, errs)
        if key is None:
            continue
        if key in seen_cross:
            errs.append(f"{where}: reviewed twice")
        seen_cross.add(key)
        verdict = x.get("verdict")
        if not (isinstance(x.get("reason"), str) and x["reason"].strip()):
            errs.append(f"{where}: non-empty 'reason' required")
        if verdict not in ("confirm", "correct", "drop", "add"):
            errs.append(f"{where}: verdict must be 'confirm', 'correct', 'drop' or 'add'")
            continue
        if verdict == "add" and key in authored:
            errs.append(f"{where}: the author already reported this pair; use confirm, correct or drop")
        if verdict != "add" and key not in authored:
            errs.append(f"{where}: the author did not report this pair; use 'add' for a conflict the author missed")
        if verdict in ("correct", "add"):
            if x.get("classification") not in CROSS_CLASSES:
                errs.append(f"{where}: classification must be one of {list(CROSS_CLASSES)}")
            if not (isinstance(x.get("why"), str) and x["why"].strip()):
                errs.append(f"{where}: '{verdict}' needs non-empty 'why'")
    errs.extend(f"cross_family_conflicts: missing review for author entry {key}" for key in sorted(authored - seen_cross))
    return errs


def reviewed_label(author_row: dict, review_row: dict | None) -> dict:
    """Final label for one item: the reviewer's correction when there is one, else the author's label."""
    if review_row is None:
        return {"classification": author_row["classification"], "why": author_row["why"], "author": author_row, "reviewed": False}
    out = {"author": author_row, "review": review_row, "reviewed": True}
    if review_row["verdict"] == "correct":
        return dict(out, classification=review_row["classification"], why=review_row["why"], overridden=review_row["classification"] != author_row["classification"])
    return dict(out, classification=author_row["classification"], why=author_row["why"])


def explain(label: dict) -> str:
    if not label["reviewed"]:
        return f"Author ({label['classification']}), not reviewed: {label['why']}"
    if label.get("overridden"):
        return f"Reviewer corrected the author's {label['author']['classification']} to {label['classification']}: {label['why']}"
    return f"Reviewer confirmed ({label['classification']}): {label['why']}"


def resolve_judgements(root: Path, c2: Path) -> int:
    ctx, _ = load_ctx(root, c2)
    pkt = load(c2 / "co_presence/packets/co_presence.json")
    author_path = c2 / "co_presence/outputs/co_presence.json"
    review_path = c2 / "co_presence/outputs/review.json"
    if not author_path.is_file():
        raise SystemExit(f"missing co-presence author answer {author_path}")
    author = load(author_path)
    errs = check_answer(ctx, c2, author)
    if errs:
        raise SystemExit(f"{author_path} failed check: {errs}")
    review = load(review_path) if review_path.is_file() else None
    if review is not None:
        errs = check_review(ctx, c2, author, review)
        if errs:
            raise SystemExit(f"{review_path} failed check: {errs}")
    else:
        print(f"WARNING: no review at {review_path}; using the author's labels unreviewed")

    def review_row(name: str, id_key: str, ident: str) -> dict | None:
        return next(x for x in review[name] if x[id_key] == ident) if review is not None else None

    red_out = []
    for cand in pkt["redundancy_candidates"]:
        gid = cand["group_id"]
        label = reviewed_label(next(x for x in author["redundancy"] if x["group_id"] == gid), review_row("redundancy", "group_id", gid))
        red_out.append(
            {
                "group_id": gid,
                "agent_id": cand["agent_id"],
                "first_operation": cand["first_operation"],
                "inputs": cand["inputs"],
                "family": cand["family"],
                "version": cand["version"],
                "sources": cand["sources"],
                "segments": cand["segments"],
                "level": LEVEL_OF_RED[label["classification"]],
                "label": label,
                "explanation": explain(label),
            }
        )

    con_out = []
    for cand in pkt["conflict_candidates"]:
        cid = cand["conflict_id"]
        label = reviewed_label(next(x for x in author["conflicts"] if x["conflict_id"] == cid), review_row("conflicts", "conflict_id", cid))
        con_out.append(
            {
                "conflict_id": cid,
                "candidate_kind": cand["candidate_kind"],
                "agent_id": cand["agent_id"],
                "first_operation": cand["first_operation"],
                "inputs": cand["inputs"],
                "versions": cand["versions"],
                "level": LEVEL_OF_CON[label["classification"]],
                "label": label,
                "explanation": explain(label),
            }
        )

    # Cross-family conflicts: the author's reports as confirmed or corrected by the reviewer, minus the ones the
    # reviewer dropped, plus the ones the reviewer added.
    agent_sets = {a: {row["segment_id"]: row for row in rows} for a, rows in pkt["agent_instruction_sets"].items()}
    key_of = lambda x: (x["agent_id"], tuple(sorted(x["segments"])))  # noqa: E731
    review_cross = {key_of(x): x for x in (review or {}).get("cross_family_conflicts") or []}
    finals: list[tuple[tuple[str, tuple[str, ...]], dict]] = []
    dropped = []
    for x in author.get("cross_family_conflicts") or []:
        rv = review_cross.get(key_of(x))
        if rv is not None and rv["verdict"] == "drop":
            dropped.append({"agent_id": x["agent_id"], "segments": list(key_of(x)[1]), "author": x, "review": rv})
            continue
        finals.append((key_of(x), reviewed_label(x, rv)))
    for key, rv in review_cross.items():
        if rv["verdict"] == "add":
            finals.append((key, {"classification": rv["classification"], "why": rv["why"], "review": rv, "reviewed": True, "added_by_reviewer": True}))
    for xf_idx, ((ag, sids), label) in enumerate(sorted(finals, key=lambda f: f[0]), 1):
        shared = set(agent_sets[ag][sids[0]]["checkpoints"])
        for s in sids[1:]:
            shared &= set(agent_sets[ag][s]["checkpoints"])
        ordered_cps = sorted(shared, key=lambda op: ctx.trace.idx[op])
        con_out.append(
            {
                "conflict_id": f"CONF-XF-{xf_idx}",
                "candidate_kind": "cross_family_conflict",
                "agent_id": ag,
                "first_operation": ordered_cps[0],
                "inputs": len(ordered_cps),
                "segments": list(sids),
                "level": LEVEL_OF_CON[label["classification"]],
                "label": label,
                "explanation": f"Reviewer added ({label['classification']}): {label['why']}" if label.get("added_by_reviewer") else explain(label),
            }
        )

    out_path = c2 / "co_presence_judgements.json"
    doc = {
        "schema": "c2-co-presence-judgements-v0.14",
        "reviewed": review is not None,
        "redundancy": red_out,
        "contradiction": con_out,
        "cross_family_dropped_by_reviewer": dropped,
    }
    dump(out_path, doc)
    print(
        f"{out_path}: redundancy={len(red_out)} (issues={sum(1 for x in red_out if x['level'] == 'issue')}), "
        f"contradiction={len(con_out)} (issues={sum(1 for x in con_out if x['level'] == 'issue')}), "
        f"cross-family dropped by reviewer={len(dropped)}"
    )
    return 0


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("root", type=Path)
    ap.add_argument("mode", choices=["packets", "check", "check-review", "resolve"])
    ap.add_argument("answer", type=Path, nargs="?")
    ap.add_argument("--c2", type=Path)
    args = ap.parse_args()

    root = args.root.resolve()
    c2 = c2_dir(args)
    if args.mode == "packets":
        return build_packet(root, c2)
    if args.mode == "resolve":
        return resolve_judgements(root, c2)
    if not args.answer:
        raise SystemExit(f"{args.mode} requires a JSON file to check")
    ctx, _ = load_ctx(root, c2)
    if args.mode == "check-review":
        errs = check_review(ctx, c2, load(c2 / "co_presence/outputs/co_presence.json"), load(args.answer))
    else:
        errs = check_answer(ctx, c2, load(args.answer))
    for e in errs:
        print(f"ERROR: {e}")
    print(f"{args.answer}: {len(errs)} errors")
    return 1 if errs else 0


if __name__ == "__main__":
    raise SystemExit(main())
