#!/usr/bin/env python3
from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path


def _repository_root(explicit: Path | None) -> Path:
    if explicit is not None:
        return explicit.resolve()
    for candidate in [Path.cwd(), *Path.cwd().parents]:
        if (candidate / "data_pipeline/provenance_pipeline/action_analysis.py").is_file():
            return candidate
    raise FileNotFoundError(
        "Could not locate ContextDiagnoser; run inside the repository or pass --repo."
    )


def main() -> int:
    parser = argparse.ArgumentParser(
        description="Validate action_analysis.json against canonical Guide operations."
    )
    parser.add_argument("--input", required=True, type=Path)
    parser.add_argument("--guide-dir", required=True, type=Path)
    parser.add_argument("--repo", type=Path)
    arguments = parser.parse_args()
    try:
        repository_root = _repository_root(arguments.repo)
        if str(repository_root) not in sys.path:
            sys.path.insert(0, str(repository_root))
        from data_pipeline.provenance_pipeline.action_analysis import (
            validate_action_analysis,
        )

        analysis = json.loads(arguments.input.read_text(encoding="utf-8"))
        normalized = json.loads(
            (arguments.guide_dir / "operations.provenance.json").read_text(
                encoding="utf-8"
            )
        )
    except (FileNotFoundError, OSError, json.JSONDecodeError) as error:
        print(f"action-analysis checker: {error}", file=sys.stderr)
        return 2

    errors = validate_action_analysis(normalized, analysis)
    if errors:
        for error in errors:
            print(error, file=sys.stderr)
        print(f"Invalid action analysis: {len(errors)} error(s).", file=sys.stderr)
        return 1
    print(
        "Valid action analysis: "
        f"{len(analysis['agent_actions'])} AgentActions, "
        f"{len(analysis['global_actions'])} GlobalActions, and "
        f"{len(analysis['plan_versions'])} plan versions."
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
