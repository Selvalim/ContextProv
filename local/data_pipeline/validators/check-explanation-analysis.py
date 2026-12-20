#!/usr/bin/env python3
# /// script
# dependencies = ["ijson>=3.5,<4"]
# ///
"""Read-only contract checker; never writes Guide artifacts."""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--input", required=True, type=Path)
    parser.add_argument("--guide-dir", required=True, type=Path)
    parser.add_argument("--repo", type=Path)
    args = parser.parse_args()
    root = args.repo.resolve() if args.repo else Path(__file__).resolve().parents[2]
    sys.path.insert(0, str(root))
    from data_pipeline.provenance_pipeline.explanation_analysis import (
        validate_explanation_analysis,
    )
    from data_pipeline.provenance_pipeline.state_storage import read_states

    try:

        def read(path: Path):
            return json.loads(path.read_text(encoding="utf-8"))

        normalized = read(args.guide_dir / "operations.provenance.json")
        states = read_states(args.guide_dir / "states.provenance.json")
        analysis = read(args.input)
        errors = validate_explanation_analysis(normalized, states, analysis)
    except (OSError, json.JSONDecodeError, KeyError, TypeError, ValueError) as error:
        print(
            f"explanation checker: cannot load valid native inputs: {error}",
            file=sys.stderr,
        )
        return 2
    if errors:
        for error in errors:
            print(error, file=sys.stderr)
        return 1
    print("Valid explanation analysis.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
