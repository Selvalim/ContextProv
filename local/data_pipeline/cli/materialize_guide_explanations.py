#!/usr/bin/env python3
# /// script
# dependencies = ["ijson>=3.5,<4"]
# ///
"""Materialize a validated offline explanation analysis into its Guide."""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

REPOSITORY_ROOT = Path(__file__).resolve().parents[2]
if str(REPOSITORY_ROOT) not in sys.path:
    sys.path.insert(0, str(REPOSITORY_ROOT))


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("guide_root", nargs="?", type=Path)
    parser.add_argument("--guide-dir", type=Path)
    parser.add_argument("--analysis", required=True, type=Path)
    parser.add_argument("--dataset-manifest", type=Path)
    args = parser.parse_args()
    if (args.guide_root is None) == (args.guide_dir is None):
        parser.error("provide exactly one positional guide_root or --guide-dir")
    guide_root = args.guide_root if args.guide_root is not None else args.guide_dir
    from data_pipeline.provenance_pipeline import pipeline
    from data_pipeline.provenance_pipeline.explanation_analysis import (
        ExplanationAnalysisValidationError,
    )

    try:
        analysis = json.loads(args.analysis.read_text(encoding="utf-8"))
        options = {"analysis_path": args.analysis.resolve()}
        if args.dataset_manifest is not None:
            options["dataset_manifest_path"] = args.dataset_manifest.resolve()
        pipeline.materialize_guide_explanations(
            guide_root.resolve(), analysis, **options
        )
    except ExplanationAnalysisValidationError as error:
        for message in error.errors:
            print(message, file=sys.stderr)
        return 1
    except (OSError, json.JSONDecodeError) as error:
        print(f"explanation materializer: {error}", file=sys.stderr)
        return 2
    print("Materialized validated provenance explanations.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
