#!/usr/bin/env python3
"""Validate a Stage B1 attribution output (`analysis-v0.14`).

Usage:
  python3 workflows/analysis-v0.14/skills/b1-unit-attribution/scripts/b1_check.py <run_root> <output.json> --anchors
  python3 workflows/analysis-v0.14/skills/b1-unit-attribution/scripts/b1_check.py <run_root> <output.json> --batch <name>
  python3 workflows/analysis-v0.14/skills/b1-unit-attribution/scripts/b1_check.py <run_root> <output.json> --sample
"""
from __future__ import annotations

import argparse
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
sys.path.insert(0, str(Path(__file__).resolve().parents[3] / "scripts"))  # shared workflow scripts
from common import CONFIDENCE, RELATIONS, ROLES, SEG_ID, TOOL_RESULT_ROLES, UNIT_ID, Ctx, load_json  # noqa: E402


def check(
    ctx: Ctx,
    out: dict,
    expected_targets: list[str] | None,
    expected_tool_results: list[str] | None,
    anchors: bool,
    external_segments: set[str],
) -> list[str]:
    errors: list[str] = []
    defined = set(external_segments)
    seen_targets: list[str] = []
    for src in out.get("sources", []):
        t = src.get("target")
        if t not in ctx.units or "atoms" not in ctx.units[t]:
            errors.append(f"{t}: not a segmentable target")
            continue
        if t in seen_targets:
            errors.append(f"{t}: duplicate target entry")
        seen_targets.append(t)
        n_atoms = len(ctx.atoms(t))
        nxt = 1
        for k, seg in enumerate(src.get("segments", []), 1):
            sid = seg.get("id")
            where = f"{t} segment {sid}"
            if sid != f"{t}.{k}":
                errors.append(f"{where}: id must be {t}.{k}")
            a = seg.get("atoms")
            if not (isinstance(a, list) and len(a) == 2 and all(isinstance(x, int) for x in a)):
                errors.append(f"{where}: atoms must be [first, last]")
                continue
            if a[0] != nxt or a[1] < a[0] or a[1] > n_atoms:
                errors.append(f"{where}: atoms {a} must start at {nxt} and end <= {n_atoms}")
            nxt = a[1] + 1
            if seg.get("role") not in ROLES:
                errors.append(f"{where}: role must be one of {sorted(ROLES)}")
            if not isinstance(seg.get("title"), str) or not seg["title"].strip():
                errors.append(f"{where}: title required")
            rel = seg.get("relation")
            if rel not in RELATIONS:
                errors.append(f"{where}: relation must be one of {sorted(RELATIONS)}")
            if anchors and rel == "derives":
                errors.append(f"{where}: user-authored anchor segments must not use derives")
            targets = seg.get("targets") or []
            if rel == "new" and targets:
                errors.append(f"{where}: relation new must have no targets")
            if rel in {"restates", "revises", "derives"} and not targets:
                errors.append(f"{where}: relation {rel} requires targets")
            if rel in {"restates", "revises"} and len(targets) != 1:
                errors.append(f"{where}: relation {rel} must cite exactly 1 upstream target, got {len(targets)}")
            for tgt in targets:
                if not isinstance(tgt, dict):
                    errors.append(f"{where}: each target must be an object with `unit` and `quote`, got {tgt!r}")
                    continue
                u, q = tgt.get("unit"), tgt.get("quote")
                m = SEG_ID.match(u or "")
                if m:
                    if u not in defined:
                        errors.append(f"{where}: target {u} is not an earlier defined segment")
                    base = m.group(1)
                elif UNIT_ID.match(u or "") and u in ctx.units:
                    base = u
                else:
                    errors.append(f"{where}: unknown target unit {u}")
                    continue
                if q is not None:
                    if not isinstance(q, str) or ctx.find_quote(base, q) is None:
                        errors.append(f"{where}: quote not found in {base}: {str(q)[:80]!r}")
            if rel == "revises" and not (isinstance(seg.get("change"), str) and seg["change"].strip()):
                errors.append(f"{where}: revises requires a change description")
            if rel != "revises" and seg.get("change") not in (None, ""):
                errors.append(f"{where}: change is only allowed when relation is revises")
            if seg.get("role") in {"goal", "instruction"}:
                f = seg.get("fields")
                if not isinstance(f, dict) or not all(k2 in f for k2 in ("actor", "action", "object", "modality", "scope")):
                    errors.append(f"{where}: goal/instruction requires fields actor, action, object, modality, scope")
            elif seg.get("role") in {"state", "memory"} and seg.get("fields") is not None:
                errors.append(f"{where}: fields must be null for role {seg['role']}")
            if seg.get("confidence") not in CONFIDENCE:
                errors.append(f"{where}: confidence must be one of {sorted(CONFIDENCE)}")
            if anchors and not isinstance(seg.get("anchor"), bool):
                errors.append(f"{where}: anchor must be true or false")
            defined.add(sid)
        if nxt != n_atoms + 1:
            errors.append(f"{t}: atoms 1..{n_atoms} not fully covered (next uncovered {nxt})")
    if expected_targets is not None:
        missing = [t for t in expected_targets if t not in seen_targets]
        extra = [t for t in seen_targets if t not in expected_targets]
        if missing:
            errors.append(f"missing targets: {missing}")
        if extra:
            errors.append(f"unexpected targets: {extra}")
    if expected_tool_results is not None:
        got = {r.get("unit"): r for r in out.get("tool_result_roles", [])}
        for u in expected_tool_results:
            if u not in got:
                errors.append(f"tool result {u}: role missing")
            elif got[u].get("role") not in TOOL_RESULT_ROLES:
                errors.append(f"tool result {u}: role must be one of {sorted(TOOL_RESULT_ROLES)}")
    return errors


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("root", type=Path)
    ap.add_argument("output", type=Path)
    g = ap.add_mutually_exclusive_group(required=True)
    g.add_argument("--batch")
    g.add_argument("--anchors", action="store_true")
    g.add_argument("--sample", action="store_true")
    args = ap.parse_args()

    ctx = Ctx(args.root)
    out = load_json(args.output)
    external: set[str] = set()
    anchors_path = args.root / "work/outputs/anchors.json"
    if not args.anchors and anchors_path.exists():
        external = {seg["id"] for s in load_json(anchors_path)["sources"] for seg in s["segments"]}
    if args.anchors:
        targets = [u for u, e in ctx.units.items() if e["kind"] == "user"]
        errors = check(ctx, out, targets, None, True, set())
    elif args.sample:
        sample_expected = ctx.index.get("sample_targets") or None
        errors = check(ctx, out, sample_expected, None, False, external)
    else:
        b = ctx.index["batches"][args.batch]
        errors = check(ctx, out, b["targets"], b["tool_results"], False, external)
    for e in errors:
        print("ERROR", e)
    print(f"{len(errors)} error(s)")
    return 1 if errors else 0


if __name__ == "__main__":
    raise SystemExit(main())
