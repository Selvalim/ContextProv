#!/usr/bin/env python3
"""Build and check Stage B1 boundary re-segmentation packets (`analysis-v0.14`).

Generates BOTH:
  - `work/packets/reseg-source-only.md` (for Phase-1 source-first reseg review)
  - `work/packets/reseg.md` (for reseg author and Phase-2 review)

Usage:
  python3 workflows/analysis-v0.14/skills/b1-unit-attribution/scripts/b1_reseg.py <run_root> build
  python3 workflows/analysis-v0.14/skills/b1-unit-attribution/scripts/b1_reseg.py <run_root> check <reseg.json>
"""
from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
sys.path.insert(0, str(Path(__file__).resolve().parents[3] / "scripts"))  # shared workflow scripts
from b1_check import check as check_output  # noqa: E402
from b1_review import boundary_flags, load_segments, shown_atoms  # noqa: E402
from common import SEG_ID, UNIT_ID, WORKFLOW_ROOT, Ctx, load_json  # noqa: E402

ATTR_GUIDE = WORKFLOW_ROOT / "skills/b1-unit-attribution/references/attribution-guide.md"
RESEG_GUIDE = WORKFLOW_ROOT / "skills/b1-unit-attribution/references/reseg-guide.md"


def current_decisions(root: Path) -> tuple[dict[str, dict], dict[str, str], dict[str, dict]]:
    segs, batch_of = load_segments(root)
    review = {r["id"]: r for r in load_json(root / "work/outputs/review.json")["segments"]}
    for sid, r in review.items():
        if sid in segs and r.get("verdict") == "correct":
            segs[sid] = dict(
                segs[sid],
                **{k: v for k, v in r.items() if k in {"role", "relation", "targets", "change", "fields", "confidence", "title"}},
            )
    return segs, batch_of, review


def select(root: Path):
    segs, batch_of, review = current_decisions(root)
    links = {r["id"]: r for r in load_json(root / "output/links.json")["links"]}
    flagged = boundary_flags(list(review.values()))
    need = set(flagged)
    changed = True
    while changed:
        changed = False
        for sid, row in links.items():
            if sid in need or row["relation"] not in {"restates", "revises"}:
                continue
            if any(t in need for t in row.get("resolved") or []):
                need.add(sid)
                changed = True
    ctx = Ctx(root)
    op_index = {o["operation_id"]: i for i, o in enumerate(load_json(root / "input/operations.provenance.json")["operations"])}

    def first_op(short: str) -> int:
        sid = ctx.units[short]["source_id"]
        return min(op_index[o["operation_id"]] for o in ctx.by_sid[sid]["occurrences"])

    targets = sorted({sid.split(".")[0] for sid in need}, key=lambda t: (first_op(t), t))
    return ctx, segs, batch_of, flagged, need, targets, links


def build_packets(root: Path) -> int:
    ctx, segs, batch_of, flagged, need, targets, _ = select(root)
    if not targets:
        print("targets=0; no segment carries a `boundary` request, so nothing requires re-segmentation.")
        return 0

    src_only = [
        "# Boundary re-segmentation: source-only packet (`analysis-v0.14`, Phase 1)\n",
        f"Read `{ATTR_GUIDE}` and examine the numbered atoms of each target below independently before seeing candidate repairs.\n",
    ]
    out = [
        "# Boundary re-segmentation packet (`analysis-v0.14`)\n",
        f"Read `{ATTR_GUIDE}` and `{RESEG_GUIDE}` first.",
        f"Write `{{\"sources\": [...]}}` (no `tool_result_roles`) for these targets in exact order: {', '.join(targets)} -> `work/outputs/reseg.json`.\n",
    ]
    for t in targets:
        own = sorted((s for s in segs if segs[s]["target"] == t), key=lambda s: segs[s]["atoms"][0])
        producer = ctx.units[t].get("producer") or ["?", "?"]
        header = f"\n## Target {t} (batch {batch_of[own[0]]}; first occurrence in {producer[0]}'s context at {producer[1]})\n"
        src_only.append(header)
        out.append(header)
        text = ctx.text(t)
        raw_lines = [f"   [{n}] {text[a:b].strip()}" for n, (a, b) in enumerate(ctx.atoms(t), 1)]
        src_only.append("Target atoms:\n```\n" + "\n".join(raw_lines) + "\n```")

        notes = [f"- {s}: {flagged[s]}" for s in own if s in flagged]
        if notes:
            out.append("Reported boundary problems:\n" + "\n".join(notes))
        rr = [s for s in own if s in need and s not in flagged]
        if rr:
            out.append("NEEDS RE-REVIEW (cites a segment whose boundary may change): " + ", ".join(rr))
        bounds = {segs[s]["atoms"][0]: s for s in own}
        delim_lines = [f"{f'--- {bounds[n]} ---' + chr(10) if n in bounds else ''}   [{n}] {text[a:b].strip()}" for n, (a, b) in enumerate(ctx.atoms(t), 1)]
        out.append("Current segmentation:\n```\n" + "\n".join(delim_lines) + "\n```")
        out.append(
            "Current decisions (after review):\n```json\n"
            + "\n".join(
                json.dumps(
                    dict(id=s, **{k: segs[s].get(k) for k in ("atoms", "role", "title", "relation", "targets", "change", "fields", "confidence")}),
                    ensure_ascii=False,
                )
                for s in own
            )
            + "\n```"
        )
        cited: dict[str, dict] = {}
        for s in own:
            for ref in segs[s].get("targets") or []:
                cited.setdefault(ref["unit"], ref)
        for u in cited:
            m = SEG_ID.match(u)
            if m and u in segs:
                base = m.group(1)
                body = "\n".join(ln for ln in shown_atoms(ctx, base, *segs[u]["atoms"]).splitlines() if ln.startswith(">>"))
                note = " (re-segmented in this packet; cite your new IDs)" if base in targets else ""
                out.append(f"Cited {u} (segment of {base}){note}:\n```\n{body}\n```")
            elif UNIT_ID.match(u) and u in ctx.units:
                body = ctx.text(u).strip()
                if len(body) > 2500:
                    body = body[:2500] + "\n...[truncated; see the batch packet for the full text]"
                note = " (re-segmented in this packet)" if u in targets else ""
                out.append(f"Cited {u}{note}:\n```\n{body}\n```")

    p_src = root / "work/packets/reseg-source-only.md"
    p_full = root / "work/packets/reseg.md"
    p_src.write_text("\n".join(src_only) + "\n", encoding="utf-8")
    p_full.write_text("\n".join(out) + "\n", encoding="utf-8")
    print(f"targets={len(targets)} ({', '.join(targets)}) flagged={len(flagged)} needing_rereview={len(need)} packet={p_full.stat().st_size // 1000} kB")
    return 0


def id_map(old: dict[str, list[int]], new: dict[str, list[int]]) -> dict[str, list[str]]:
    return {o: [n for n, (c, d) in new.items() if c <= b and a <= d] for o, (a, b) in old.items()}


def check_reseg(root: Path, path: Path) -> int:
    ctx, segs, _, _, _, targets, _ = select(root)
    answer = load_json(path)
    external = {s for s in segs if segs[s]["target"] not in targets}
    errors = check_output(ctx, answer, targets, None, False, external)
    if [s.get("target") for s in answer.get("sources", [])] != targets:
        errors.append(f"sources must be in packet order: {targets}")
    for src in answer.get("sources", []):
        t = src.get("target")
        old = {s: segs[s]["atoms"] for s in segs if segs[s]["target"] == t}
        new = {s["id"]: s["atoms"] for s in src.get("segments", []) if isinstance(s.get("atoms"), list)}
        m = id_map(old, new)
        split = {o: n for o, n in m.items() if len(n) > 1}
        merged: dict[str, list[str]] = {}
        for o, ns in m.items():
            for n in ns:
                merged.setdefault(n, []).append(o)
        print(f"{t}: {len(old)} -> {len(new)} segments; split {split or '-'}; merged {({n: os for n, os in merged.items() if len(os) > 1}) or '-'}")
    for e in errors:
        print("ERROR", e)
    print(f"{len(errors)} error(s)")
    return 1 if errors else 0


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("root", type=Path)
    ap.add_argument("cmd", choices=("build", "check"))
    ap.add_argument("reseg", type=Path, nargs="?")
    args = ap.parse_args()

    root = args.root.resolve()
    if args.cmd == "build":
        return build_packets(root)
    if not args.reseg:
        raise SystemExit("check requires <reseg.json>")
    return check_reseg(root, args.reseg)


if __name__ == "__main__":
    raise SystemExit(main())
