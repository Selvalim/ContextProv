#!/usr/bin/env python3
"""Bootstrap or verify a clean `analysis-v0.14` run directory and write `orchestrator/workflow_lock.json`.

Usage:
  # Bootstrap from an existing directory containing frozen normalized inputs (`operations.provenance.json`,
  # `operations.normalized.jsonl`, `source_inventory.json`):
  python3 workflows/analysis-v0.14/scripts/bootstrap_run.py <run_root> [--from-guide <input_or_guide_dir>]
      [--author-model MODEL] [--author-effort high] [--review-model MODEL] [--review-effort xhigh]

  # Bootstrap directly from a raw Codex or HyperAgent trace bundle:
  python3 workflows/analysis-v0.14/scripts/bootstrap_run.py <run_root> --from-trace <trace_dir>
      --source-format {codex,hyperagent} [--scenario-root <dir>]

  # Verify an existing `workflow_lock.json` against current workflow files and frozen inputs:
  python3 workflows/analysis-v0.14/scripts/bootstrap_run.py <run_root> --verify-only
"""
from __future__ import annotations

import argparse
import shutil
import subprocess
import sys
from datetime import datetime, timezone
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from common import REPO_ROOT, WORKFLOW_ROOT, dump_json, interpreter_facts, load_json, rel_or_abs, sha256_file  # noqa: E402

REQUIRED_INPUTS = (
    "operations.provenance.json",
    "operations.normalized.jsonl",
    "source_inventory.json",
)
# Artifacts of an earlier run. A bootstrap over any of them would let a later stage read stale answers, packets or
# review-loop records as if this run had written them.
FORBIDDEN_PREEXISTING = (
    "work/packets",
    "work/outputs",
    "work/scratch",
    "work/protocol/tasks",
    "work/b3",
    "work/b4",
    "work/c1",
    "work/c2",
    "work/review_loops",
    "output",
    "eval",
    "work/decisions.json",
    "work/escalations.json",
    "work/review_scope.json",
    "orchestrator/workflow_lock.json",
    "orchestrator/review_loops",
)


def workflow_hashes() -> dict[str, str]:
    files: list[Path] = []
    for p in sorted(WORKFLOW_ROOT.rglob("*")):
        if p.is_file() and "__pycache__" not in p.parts and not p.name.startswith("."):
            files.append(p)
    return {rel_or_abs(p, REPO_ROOT): sha256_file(p) for p in files}


def git_head() -> str | None:
    proc = subprocess.run(
        ["git", "-C", str(REPO_ROOT), "rev-parse", "HEAD"],
        stdout=subprocess.PIPE,
        stderr=subprocess.DEVNULL,
        text=True,
        check=False,
    )
    return proc.stdout.strip() if proc.returncode == 0 and proc.stdout.strip() else None


def verify_lock(run_root: Path) -> int:
    lock_path = run_root / "orchestrator/workflow_lock.json"
    if not lock_path.is_file():
        print(f"ERROR: missing {lock_path}", file=sys.stderr)
        return 1
    lock = load_json(lock_path)
    errors: list[str] = []
    current_wf = workflow_hashes()
    locked_wf = lock.get("workflow_sha256") or {}
    for rel, expected in locked_wf.items():
        actual = current_wf.get(rel)
        if actual != expected:
            errors.append(f"workflow drift on {rel}: expected {expected}, got {actual}")
    for rel in set(current_wf) - set(locked_wf):
        errors.append(f"new unlocked workflow file present: {rel}")
    for rel, expected in (lock.get("input_sha256") or {}).items():
        p = run_root / rel
        if not p.is_file():
            errors.append(f"missing frozen input: {rel}")
        elif sha256_file(p) != expected:
            errors.append(f"frozen input drift on {rel}: expected {expected}, got {sha256_file(p)}")
    current_py = interpreter_facts()
    for key, expected in (lock.get("interpreter") or {}).items():
        if current_py.get(key) != expected:
            errors.append(f"interpreter drift on {key}: locked {expected}, now {current_py.get(key)}")
    if errors:
        for e in errors:
            print(f"ERROR: {e}", file=sys.stderr)
        return 1
    print(f"Verified workflow_lock.json on {run_root}: {len(locked_wf)} workflow files and {len(lock.get('input_sha256', {}))} input files clean.")
    return 0


def populate_inputs(run_root: Path, args: argparse.Namespace) -> None:
    input_dir = run_root / "input"
    if args.from_trace:
        if input_dir.exists() and any(input_dir.iterdir()):
            raise SystemExit(f"refusing to overwrite non-empty {input_dir}")
        sys.path.insert(0, str(REPO_ROOT))
        from data_pipeline.provenance_pipeline import build_dataset  # noqa: PLC0415

        build_dataset(
            args.from_trace.resolve(),
            input_dir.resolve(),
            scenario_root=args.scenario_root,
            source_format=args.source_format,
            stop_after_operations=True,
            stop_after_states=False,
            require_clean_validation=True,
        )
    elif args.from_guide:
        src = args.from_guide.resolve()
        input_dir.mkdir(parents=True, exist_ok=True)
        for name in (*REQUIRED_INPUTS, "pipeline_manifest.json"):
            sp = src / name
            if sp.is_file():
                shutil.copy2(sp, input_dir / name)
    for name in REQUIRED_INPUTS:
        if not (input_dir / name).is_file():
            raise SystemExit(f"missing required frozen input: {input_dir / name}")
    check_input_format(input_dir)


INVENTORY_SCHEMA = "unit-source-inventory-v0.2"
OCCURRENCE_FIELDS = {"occurrence_id", "scope_id", "operation_id", "agent_id", "location", "content_id"}


def check_input_format(input_dir: Path) -> None:
    """Refuse an input that later stages cannot read. A bootstrap that only copies files would accept it, and the
    run would fail several stages later (an inventory in the older format crashed Stage B1 assembly)."""
    inventory = load_json(input_dir / "source_inventory.json")
    schema = inventory.get("schema_version") if isinstance(inventory, dict) else None
    if schema != INVENTORY_SCHEMA:
        raise SystemExit(
            f"{input_dir / 'source_inventory.json'} has format {schema!r}; this workflow needs {INVENTORY_SCHEMA!r}. "
            "Normalize the raw trace again with the current pipeline (--from-trace) and freeze that as the input."
        )
    lacking = sum(1 for s in inventory.get("sources") or [] for o in s.get("occurrences") or [] if not OCCURRENCE_FIELDS <= set(o))
    if lacking:
        raise SystemExit(f"{input_dir / 'source_inventory.json'}: {lacking} occurrences lack one of {sorted(OCCURRENCE_FIELDS)}")
    operations = load_json(input_dir / "operations.provenance.json").get("operations") or []
    ids = [o.get("operation_id") for o in operations]
    if not ids or ids != [f"O{i}" for i in range(len(ids))]:
        raise SystemExit(f"{input_dir / 'operations.provenance.json'}: operation IDs must be O0..On in order")


def build_operation_source_facts(run_root: Path) -> dict[str, str | int]:
    src = run_root / "input/operations.provenance.json"
    out = run_root / "work/protocol/operation_source_facts.json"
    data = load_json(src)
    for op in data.get("operations", []):
        op.pop("derived", None)
    dump_json(out, data, indent=2)
    return {
        "source": "input/operations.provenance.json",
        "source_sha256": sha256_file(src),
        "projection": "work/protocol/operation_source_facts.json",
        "projection_sha256": sha256_file(out),
        "operation_count": len(data.get("operations", [])),
    }


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("run_root", type=Path)
    src_group = ap.add_mutually_exclusive_group()
    src_group.add_argument("--from-guide", type=Path, help="Copy frozen operations/inventory from an existing input or guide directory.")
    src_group.add_argument("--from-trace", type=Path, help="Normalize a raw Codex or HyperAgent trace bundle into <run_root>/input.")
    src_group.add_argument("--verify-only", action="store_true", help="Verify existing workflow_lock.json without modifying files.")
    ap.add_argument("--source-format", choices=("codex", "hyperagent"), default="codex")
    ap.add_argument("--scenario-root", help="Optional scenario directory path for normalizing explicit resource paths with --from-trace.")
    ap.add_argument("--author-model", default="unspecified")
    ap.add_argument("--author-effort", default="high")
    ap.add_argument("--review-model", default="unspecified")
    ap.add_argument("--review-effort", default="xhigh")
    args = ap.parse_args()

    run_root = args.run_root.resolve()
    if args.verify_only:
        return verify_lock(run_root)

    for rel in FORBIDDEN_PREEXISTING:
        if (run_root / rel).exists():
            raise SystemExit(f"refusing bootstrap on dirty run_root; pre-existing artifact found: {run_root / rel}")

    run_root.mkdir(parents=True, exist_ok=True)
    populate_inputs(run_root, args)
    for sub in ("work/packets", "work/outputs", "work/scratch", "work/protocol/tasks", "orchestrator/runs", "orchestrator/command_logs"):
        (run_root / sub).mkdir(parents=True, exist_ok=True)

    facts_meta = build_operation_source_facts(run_root)
    input_hashes = {
        f"input/{p.name}": sha256_file(p)
        for p in sorted((run_root / "input").iterdir())
        if p.is_file() and not p.name.startswith(".")
    }
    lock = {
        "schema": "workflow-lock-v0.14",
        "workflow": "analysis-v0.14",
        "workflow_root": rel_or_abs(WORKFLOW_ROOT, REPO_ROOT),
        "run_root": rel_or_abs(run_root, REPO_ROOT),
        "git_head": git_head(),
        "created_utc": datetime.now(timezone.utc).isoformat(),
        "planned_dispatch": {
            "author_model": args.author_model,
            "author_effort": args.author_effort,
            "review_model": args.review_model,
            "review_effort": args.review_effort,
        },
        "interpreter": interpreter_facts(),
        "input_sha256": input_hashes,
        "operation_source_facts": facts_meta,
        "workflow_sha256": workflow_hashes(),
    }
    dump_json(run_root / "orchestrator/workflow_lock.json", lock, indent=2)
    dump_json(run_root / "orchestrator/runs/operation_source_facts.json", facts_meta, indent=2)
    print(f"Bootstrapped clean v0.14 run at {run_root}")
    print(f"  locked {len(lock['workflow_sha256'])} workflow files and {len(input_hashes)} input files -> orchestrator/workflow_lock.json")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
