#!/usr/bin/env python3
"""Validate offline unit analysis and reconstruct states from frozen operations."""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

REPOSITORY_ROOT = Path(__file__).resolve().parents[2]
if str(REPOSITORY_ROOT) not in sys.path:
    sys.path.insert(0, str(REPOSITORY_ROOT))

from data_pipeline.provenance_pipeline import materialize_guide_units


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("guide_root", type=Path)
    parser.add_argument("--analysis", required=True, type=Path)
    parser.add_argument("--derivations", type=Path, help="optional derivation-analysis-v0.1 bound to the unit analysis")
    arguments = parser.parse_args()
    try:
        analysis = json.loads(arguments.analysis.read_text(encoding="utf-8"))
        derivations = json.loads(arguments.derivations.read_text(encoding="utf-8")) if arguments.derivations else None
        manifest = materialize_guide_units(
            arguments.guide_root.resolve(),
            analysis,
            analysis_path=arguments.analysis.resolve(),
            derivation_analysis=derivations,
        )
    except (ValueError, OSError) as error:
        parser.error(str(error))
    print(
        f"Materialized {manifest['counts']['state_count']} states; explanation analysis is pending."
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
