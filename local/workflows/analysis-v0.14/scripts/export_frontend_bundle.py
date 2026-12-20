#!/usr/bin/env python3
"""Validate canonical frontend wire artifacts and optionally export the 6-file dataset bundle (`analysis-v0.14`).

Runs:
1. Canonical rule schema & authority validator (`check-diagnostic-rules.ts`)
2. Canonical evaluation schema & evidence validator (`check-diagnosis-evaluation.ts`)
3. Presence & SHA-256 verification of the 6 frontend artifacts + archived `states.provenance.json.zst`
4. Optional installation into `frontend/public/data/<dataset_name>/` (`--install-dataset <dataset_name>`)

Usage:
  python3 workflows/analysis-v0.14/scripts/export_frontend_bundle.py <run_root> [--install-dataset <dataset_name>]
"""
from __future__ import annotations

import argparse
import shutil
import subprocess
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from common import REPO_ROOT, dump_json, sha256_file  # noqa: E402

FRONTEND_FILES = (
    "operations.json",
    "context_states.json",
    "actions.provenance.json",
    "run_description.json",
    "diagnostic_rules.json",
    "diagnostic_evaluations.json",
)


def find_bun() -> str:
    for cand in (shutil.which("bun"), str(Path.home() / ".bun/bin/bun"), "/opt/homebrew/bin/bun"):
        if cand and Path(cand).is_file():
            return cand
    raise RuntimeError("bun binary is required to run canonical TypeScript wire validators")


def resolve_validator(rel_candidates: tuple[str, ...]) -> Path:
    for rel in rel_candidates:
        p = REPO_ROOT / rel
        if p.is_file():
            return p
    raise FileNotFoundError(f"cannot find canonical validator script among {rel_candidates}")


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("root", type=Path)
    ap.add_argument("--guide-dir", type=Path)
    ap.add_argument("--install-dataset", help="Dataset folder name under frontend/public/data/ (e.g. teambench-sec1-guide-v0.14-claude).")
    args = ap.parse_args()

    root = args.root.resolve()
    guide = (args.guide_dir or (root / "output/guide")).resolve()

    missing = [name for name in FRONTEND_FILES if not (guide / name).is_file()]
    if missing:
        print(f"ERROR: missing required frontend artifacts in {guide}: {missing}", file=sys.stderr)
        return 1

    has_archive = any((guide / name).is_file() for name in ("states.provenance.json.zst", "states.provenance.json.gz", "states.provenance.json"))
    if not has_archive:
        print(f"ERROR: missing states.provenance.json(.zst|.gz) in {guide}", file=sys.stderr)
        return 1

    bun = find_bun()
    rules_checker = resolve_validator(
        (
            "workflows/analysis-v0.14/scripts/validators/check-diagnostic-rules.ts",
        )
    )
    eval_checker = resolve_validator(
        (
            "workflows/analysis-v0.14/scripts/validators/check-diagnosis-evaluation.ts",
        )
    )

    for label, cmd in (
        ("diagnostic_rules.json", [bun, str(rules_checker), "--input", str(guide / "diagnostic_rules.json"), "--data-dir", str(guide)]),
        ("diagnostic_evaluations.json", [bun, str(eval_checker), "--input", str(guide / "diagnostic_evaluations.json"), "--rules", str(guide / "diagnostic_rules.json"), "--data-dir", str(guide)]),
    ):
        print(f"Validating {label} ...")
        proc = subprocess.run(cmd, cwd=str(REPO_ROOT), check=False)
        if proc.returncode != 0:
            print(f"ERROR: canonical wire validation failed on {label}", file=sys.stderr)
            return proc.returncode

    bundle_hashes = {name: sha256_file(guide / name) for name in FRONTEND_FILES}
    manifest = {
        "schema": "frontend-export-manifest-v0.14",
        "guide_dir": str(guide.relative_to(REPO_ROOT)) if guide.is_relative_to(REPO_ROOT) else str(guide),
        "files_sha256": bundle_hashes,
        "installed_dataset": args.install_dataset,
    }

    if args.install_dataset:
        if "/" in args.install_dataset or ".." in args.install_dataset:
            print("ERROR: --install-dataset must be a single directory name", file=sys.stderr)
            return 1
        dest = REPO_ROOT / "frontend/public/data" / args.install_dataset
        dest.mkdir(parents=True, exist_ok=True)
        for name in FRONTEND_FILES:
            shutil.copy2(guide / name, dest / name)
        print(f"Installed 6 validated frontend files -> {dest}")

    dump_json(guide / "frontend_export_manifest.json", manifest, indent=2)
    print("Frontend wire gate passed (0 errors).")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
