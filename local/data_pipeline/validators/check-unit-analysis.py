from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT))

from data_pipeline.provenance_pipeline.source_inventory import UnitAnalysisError
from data_pipeline.provenance_pipeline.unit_analysis import UnitAnalysisIndex


def main() -> int:
    parser = argparse.ArgumentParser(description="Validate unit-analysis-v0.2 against frozen operations and an independently verified inventory.")
    parser.add_argument("--input", type=Path, required=True)
    parser.add_argument("--guide-dir", type=Path, required=True)
    args = parser.parse_args()
    try:
        normalized = json.loads((args.guide_dir / "operations.provenance.json").read_text(encoding="utf-8"))
        inventory = json.loads((args.guide_dir / "source_inventory.json").read_text(encoding="utf-8"))
        analysis = json.loads(args.input.read_text(encoding="utf-8"))
    except (OSError, ValueError) as error:
        print(f"Cannot load analysis inputs: {error}", file=sys.stderr)
        return 2
    try:
        index = UnitAnalysisIndex(normalized, analysis, inventory)
    except UnitAnalysisError as error:
        print(str(error), file=sys.stderr)
        return 1
    print(
        f"Validated {len(index.units)} semantic identities, {len(index.realizations)} complete occurrence realizations, "
        f"and coverage of {len(index.occurrences)} source occurrences. "
        "Semantic boundaries, identity judgments, and equivalence rationales still require independent review."
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
