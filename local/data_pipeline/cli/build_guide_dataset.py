#!/usr/bin/env python3
# /// script
# dependencies = ["ijson>=3.5,<4"]
# ///
from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

REPOSITORY_ROOT = Path(__file__).resolve().parents[2]
if str(REPOSITORY_ROOT) not in sys.path:
    sys.path.insert(0, str(REPOSITORY_ROOT))

from data_pipeline.provenance_pipeline import build_dataset


def main() -> int:
    parser = argparse.ArgumentParser(
        description="Build a Guide-compliant dataset from a recorded Codex or HyperAgent bundle."
    )
    parser.add_argument(
        "trace_root",
        type=Path,
        help="Source bundle directory for the explicitly selected format.",
    )
    parser.add_argument("output_root", type=Path, help="Generated dataset directory.")
    parser.add_argument("--source-format", choices=("codex", "hyperagent"), default="codex", help="Recorded source format; defaults to codex without filename detection.")
    parser.add_argument(
        "--scenario-root",
        help="Original scenario root used only to normalize explicit resource paths.",
    )
    parser.add_argument(
        "--unit-analysis",
        type=Path,
        help="Offline unit_analysis.json required to reconstruct states.",
    )
    parser.add_argument(
        "--explanation-analysis",
        type=Path,
        help="Offline explanation_analysis.json required for a complete build.",
    )
    parser.add_argument(
        "--action-analysis",
        type=Path,
        help="Offline action_analysis.json required for a complete build.",
    )
    stages = parser.add_mutually_exclusive_group()
    stages.add_argument(
        "--stop-after-operations",
        action="store_true",
        help="Export frozen normalized operations and source_inventory.json for offline analysis.",
    )
    stages.add_argument(
        "--stop-after-states",
        action="store_true",
        help="Build states from unit analysis; explanations and actions remain pending.",
    )
    parser.add_argument(
        "--allow-validation-errors",
        action="store_true",
        help="Write an invalid diagnostic build instead of raising on quality errors.",
    )
    arguments = parser.parse_args()
    analyses = {}
    try:
        for name in ("unit_analysis", "explanation_analysis", "action_analysis"):
            path = getattr(arguments, name)
            analyses[name] = (
                json.loads(path.read_text(encoding="utf-8")) if path else None
            )
        manifest = build_dataset(
            arguments.trace_root.resolve(),
            arguments.output_root.resolve(),
            scenario_root=arguments.scenario_root,
            source_format=arguments.source_format,
            stop_after_operations=arguments.stop_after_operations,
            stop_after_states=arguments.stop_after_states,
            require_clean_validation=not arguments.allow_validation_errors,
            **analyses,
        )
    except (ValueError, OSError) as error:
        parser.error(str(error))
    print(
        f"Built {manifest['counts']['operation_count']} operations and {manifest['counts']['state_count']} states."
    )
    print(f"Stage: {manifest['stage']}; quality passed: {manifest['quality_passed']}")
    print(f"Output: {manifest['output_root']}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
