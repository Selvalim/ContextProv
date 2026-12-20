#!/usr/bin/env python3
"""Build, validate (including partitions), and merge Stage B1 escalation review packets (`analysis-v0.14`).

Usage:
  python3 workflows/analysis-v0.14/skills/b1-unit-attribution/scripts/b1_review.py <run_root> build
  python3 workflows/analysis-v0.14/skills/b1-unit-attribution/scripts/b1_review.py <run_root> check <review.json> [--partition <part.json>]
  python3 workflows/analysis-v0.14/skills/b1-unit-attribution/scripts/b1_review.py <run_root> merge <out_review.json> <part1.json> [<part2.json> ...]
"""
from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
sys.path.insert(0, str(Path(__file__).resolve().parents[3] / "scripts"))  # shared workflow scripts
from common import CONFIDENCE, RELATIONS, ROLES, SEG_ID, TAG, UNIT_ID, Ctx, dump_json, load_json  # noqa: E402

# A reviewer requests whole-target re-segmentation with `"boundary": {"defect": ..., "note": ...}` on a review row.
# `merged`: the segment joins independent information objects. `detached`: a dependent fragment was split from its referent.
BOUNDARY_DEFECTS = {"merged", "detached"}


def boundary_flags(review_rows: list[dict]) -> dict[str, str]:
    """Segment ID -> reviewer note for every review row that requests boundary re-segmentation."""
    return {
        r["id"]: f"{r['boundary']['defect']}: {r['boundary']['note'].strip()}"
        for r in review_rows
        if isinstance(r.get("boundary"), dict)
    }


def load_segments(root: Path) -> tuple[dict[str, dict], dict[str, str]]:
    segs: dict[str, dict] = {}
    batch_of: dict[str, str] = {}
    idx = load_json(root / "work/packets/index.json")
    for batch in sorted(idx["batches"]):
        p = root / f"work/outputs/batch-{batch}.json"
        if not p.exists():
            continue
        for src in load_json(p)["sources"]:
            for seg in src["segments"]:
                segs[seg["id"]] = dict(seg, target=src["target"])
                batch_of[seg["id"]] = batch
    anchors_p = root / "work/outputs/anchors.json"
    if anchors_p.exists():
        for src in load_json(anchors_p)["sources"]:
            for seg in src["segments"]:
                segs.setdefault(seg["id"], dict(seg, target=src["target"]))
                batch_of.setdefault(seg["id"], "anchors")
    return segs, batch_of


def shown_atoms(ctx: Ctx, short: str, lo: int, hi: int) -> str:
    text = ctx.text(short)
    lines = []
    for n, (a, b) in enumerate(ctx.atoms(short), 1):
        piece = text[a:b]
        mark = ">>" if lo <= n <= hi else "  "
        lines.append(f"{mark} [{n}] {piece.strip()}")
    return "\n".join(lines)


def build_packet(root: Path, partition_path: Path | None = None, out_path: Path | None = None) -> int:
    """Write the review packet. With a partition, the packet holds only that shard's segments, so a shard's reviewer
    never reads decisions it wrote no source-first notes for."""
    ctx = Ctx(root)
    esc = load_json(root / "work/escalations.json")
    if partition_path:
        part = load_json(partition_path)
        part_ids = part["segments"] if isinstance(part, dict) else part
        if len(part_ids) != len(set(part_ids)) or not set(part_ids) <= set(esc["segments"]):
            print("ERROR Invalid partition of frozen work/escalations.json")
            return 1
        esc = {"segments": [s for s in esc["segments"] if s in set(part_ids)]}
    segs, batch_of = load_segments(root)
    out = [
        "# Escalation review (`analysis-v0.14`)\n",
        "Each item is a segment decision made by another analyst. The target text is shown with escalated atoms marked `>>`.",
        "Full agent timelines (all candidates the agent received) are in `work/packets/batch-<batch>.md`; read the relevant timeline before correcting a relation or citation.",
        "In this review pass, you see the ORIGINAL text including agent-written `<mas ...>` tags. Tag IDs do not establish identity, but attributes such as `paths=` or `to=` carry real scope or recipient semantics.\n",
    ]
    by_target: dict[str, list[str]] = {}
    for sid in esc["segments"]:
        by_target.setdefault(segs[sid]["target"], []).append(sid)
    for t, sids in by_target.items():
        out.append(f"\n## Target {t} (batch {batch_of[sids[0]]}) [review: {', '.join(sids)}]\n")
        marked: set[int] = set()
        for sid in sids:
            a, b = segs[sid]["atoms"]
            marked.update(range(a, b + 1))
        text = ctx.text(t)
        lines = []
        bounds = {segs[x]["atoms"][0]: x for x in segs if segs[x]["target"] == t}
        for n, (a, b) in enumerate(ctx.atoms(t), 1):
            head = f"--- {bounds[n]} ---\n" if n in bounds else ""
            lines.append(f"{head}{'>>' if n in marked else '  '} [{n}] {text[a:b].strip()}")
        out.append("Target text (segments delimited, reviewed atoms marked >>):\n```\n" + "\n".join(lines) + "\n```")
        cited_once: dict[str, dict] = {}
        for sid in sids:
            s = segs[sid]
            decision = {k: s.get(k) for k in ("atoms", "role", "title", "relation", "targets", "change", "fields", "confidence")}
            out.append(f"Decision {sid}:\n```json\n" + json.dumps(decision, ensure_ascii=False) + "\n```")
            for ref in s.get("targets") or []:
                cited_once.setdefault(ref["unit"], ref)
        for u in cited_once:
            m = SEG_ID.match(u)
            if m and u in segs:
                base = m.group(1)
                ts = segs[u]
                body = "\n".join(ln for ln in shown_atoms(ctx, base, *ts["atoms"]).splitlines() if ln.startswith(">>"))
                out.append(f"Cited {u} (segment of {base}):\n```\n{body}\n```")
            elif UNIT_ID.match(u) and u in ctx.units:
                body = ctx.text(u).strip()
                if len(body) > 2500:
                    body = body[:2500] + "\n...[truncated; see the batch packet for the full text]"
                out.append(f"Cited {u}:\n```\n{body}\n```")
    pkt_path = out_path or root / "work/packets/review.md"
    pkt_path.write_text("\n".join(out) + "\n", encoding="utf-8")
    print(f"review items={len(esc['segments'])} packet={pkt_path.stat().st_size // 1000} kB")
    return 0


def check_review(root: Path, path: Path, partition_path: Path | None = None) -> int:
    ctx = Ctx(root)
    full_esc = load_json(root / "work/escalations.json")["segments"]
    if partition_path:
        part_data = load_json(partition_path)
        expected_ids = part_data["segments"] if isinstance(part_data, dict) else part_data
        if len(expected_ids) != len(set(expected_ids)) or not set(expected_ids) <= set(full_esc):
            print("ERROR Invalid partition of frozen work/escalations.json")
            return 1
    else:
        expected_ids = full_esc

    segs, batch_of = load_segments(root)
    order = {sid: i for i, sid in enumerate(segs)}  # batch files are loaded in order, so this is the authors' order
    review = load_json(path)
    errors: list[str] = []
    rows = review.get("segments", [])
    got_ids = [r.get("id") for r in rows]
    if len(got_ids) != len(set(got_ids)):
        errors.append("duplicate segment IDs in review output")
    extra = sorted(set(got_ids) - set(expected_ids), key=str)
    if extra:
        errors.append(f"unexpected unassigned segment IDs: {extra}")
    got = {r.get("id"): r for r in rows}
    for sid in expected_ids:
        r = got.get(sid)
        if r is None:
            errors.append(f"{sid}: missing review")
            continue
        if r.get("verdict") not in {"confirm", "correct"}:
            errors.append(f"{sid}: verdict must be confirm or correct")
        if not isinstance(r.get("reason"), str) or not r["reason"].strip():
            errors.append(f"{sid}: reason required")
        boundary = r.get("boundary")
        if boundary is not None:
            if not isinstance(boundary, dict) or set(boundary) != {"defect", "note"}:
                errors.append(f"{sid}: boundary must be null or an object with exactly `defect` and `note`")
            else:
                if boundary["defect"] not in BOUNDARY_DEFECTS:
                    errors.append(f"{sid}: boundary.defect must be one of {sorted(BOUNDARY_DEFECTS)}")
                if not isinstance(boundary["note"], str) or not boundary["note"].strip():
                    errors.append(f"{sid}: boundary.note required")
        if r.get("verdict") == "correct":
            merged = dict(segs[sid], **{k: v for k, v in r.items() if k in {"role", "relation", "targets", "change", "fields", "confidence", "title"}})
            if merged["role"] not in ROLES:
                errors.append(f"{sid}: bad role")
            if merged["relation"] not in RELATIONS:
                errors.append(f"{sid}: bad relation")
            if merged["relation"] == "new" and merged.get("targets"):
                errors.append(f"{sid}: new must have no targets")
            if merged["relation"] != "new" and not merged.get("targets"):
                errors.append(f"{sid}: {merged['relation']} requires targets")
            if merged["relation"] in {"restates", "revises"} and len(merged.get("targets") or []) != 1:
                errors.append(f"{sid}: {merged['relation']} must cite exactly 1 target")
            if merged["relation"] == "revises" and not merged.get("change"):
                errors.append(f"{sid}: revises requires change")
            if merged["relation"] != "revises" and merged.get("change") not in (None, ""):
                errors.append(f"{sid}: change must be null when relation != revises")
            if merged["role"] in {"goal", "instruction"}:
                f = merged.get("fields")
                if not isinstance(f, dict) or not all(k2 in f for k2 in ("actor", "action", "object", "modality", "scope")):
                    errors.append(f"{sid}: goal/instruction requires fields")
            elif merged.get("fields") is not None:
                errors.append(f"{sid}: fields must be null for state/memory")
            if merged.get("confidence") not in CONFIDENCE:
                errors.append(f"{sid}: bad confidence")
            for ref in merged.get("targets") or []:
                if not isinstance(ref, dict):
                    errors.append(f"{sid}: each target must be an object with `unit` and `quote`, got {ref!r}")
                    continue
                u, q = ref.get("unit"), ref.get("quote")
                m = SEG_ID.match(u or "")
                base = m.group(1) if m else u
                if m and u not in segs:
                    errors.append(f"{sid}: unknown segment {u}")
                elif m and batch_of[u] != "anchors" and (batch_of[u] != batch_of[sid] or order[u] >= order[sid]):
                    # The author applies this correction under its own checker, which accepts only user-message
                    # segments and earlier segments of its own batch. A correction it cannot apply is no correction.
                    why = "is not earlier in the same batch" if batch_of[u] == batch_of[sid] else f"belongs to batch {batch_of[u]}"
                    errors.append(
                        f"{sid}: target {u} {why}, so the author of {sid} cannot cite it; "
                        f'cite the unit with a quote instead: {{"unit": "{base}", "quote": "<5 to 25 exact words>"}}'
                    )
                elif not m and not (UNIT_ID.match(u or "") and u in ctx.units):
                    errors.append(f"{sid}: unknown unit {u}")
                elif q is not None and ctx.find_quote(base, q) is None:
                    errors.append(f"{sid}: quote not found in {base}")
    for e in errors:
        print("ERROR", e)
    print(f"{len(errors)} error(s)")
    return 1 if errors else 0


def merge_partitions(root: Path, out_path: Path, parts: list[Path]) -> int:
    merged_rows: list[dict] = []
    seen: set[str] = set()
    for p in parts:
        for r in load_json(p).get("segments", []):
            sid = r.get("id")
            if sid in seen:
                print(f"ERROR duplicate segment {sid} across partitions")
                return 1
            seen.add(sid)
            merged_rows.append(r)
    dump_json(out_path, {"segments": merged_rows}, indent=1)
    return check_review(root, out_path)


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("root", type=Path)
    sub = ap.add_subparsers(dest="cmd", required=True)
    bld = sub.add_parser("build")
    bld.add_argument("--partition", type=Path, help="JSON list of segment IDs: build the packet of one review shard.")
    bld.add_argument("--out", type=Path, help="Packet path for a shard (default: work/packets/review.md).")
    chk = sub.add_parser("check")
    chk.add_argument("review", type=Path)
    chk.add_argument("--partition", type=Path)
    mrg = sub.add_parser("merge")
    mrg.add_argument("out", type=Path)
    mrg.add_argument("parts", type=Path, nargs="+")
    args = ap.parse_args()

    root = args.root.resolve()
    if args.cmd == "build":
        return build_packet(root, args.partition, args.out)
    if args.cmd == "check":
        return check_review(root, args.review, args.partition)
    return merge_partitions(root, args.out, args.parts)


if __name__ == "__main__":
    raise SystemExit(main())
