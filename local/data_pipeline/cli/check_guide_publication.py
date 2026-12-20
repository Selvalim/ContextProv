#!/usr/bin/env python3
"""Validate staged Guide publication artifacts from a JSON payload on stdin.

The payload contains owned artifactPaths and the already-checked pipeline manifest.
This read-only CLI shares the producer digest and canonical action validation.
"""

import json
import sys
from pathlib import Path
from typing import Any

REPOSITORY_ROOT = Path(__file__).resolve().parents[2]
if str(REPOSITORY_ROOT) not in sys.path:
    sys.path.insert(0, str(REPOSITORY_ROOT))

from data_pipeline.provenance_pipeline.actions import build_actions
from data_pipeline.provenance_pipeline.common import digest
from data_pipeline.provenance_pipeline.derivation_analysis import project_derivations
from data_pipeline.provenance_pipeline.explanation_analysis import (
    apply_explanation_analysis,
    require_valid_explanation_analysis,
    state_fingerprint,
)
from data_pipeline.provenance_pipeline.frontend import (
    project_description,
    project_operations,
    project_states,
)
from data_pipeline.provenance_pipeline.observations import ACCEPTED_STATE_SCHEMAS
from data_pipeline.provenance_pipeline.operation_contract import OPERATION_SCHEMA
from data_pipeline.provenance_pipeline.source_inventory import (
    build_source_inventory,
    inventory_fingerprint,
    operations_source_fingerprint,
)
from data_pipeline.provenance_pipeline.states import build_states
from data_pipeline.provenance_pipeline.unit_analysis import require_valid_unit_analysis


def read_document(path: Path) -> Any:
    if path.is_symlink() or not path.is_file():
        raise ValueError(f"Publication artifact must be a regular owned file: {path}")
    return json.loads(path.read_text(encoding="utf-8"))


def require(condition: bool, message: str) -> None:
    if not condition:
        raise ValueError(message)


def main() -> None:
    payload = json.load(sys.stdin)
    artifact_paths = {
        name: Path(path) for name, path in payload["artifactPaths"].items()
    }
    pipeline = payload["pipeline"]
    require(pipeline.get("schema_version") == "guide-pipeline-manifest-v0.4", "publication requires pipeline v0.4")
    docs = {
        name: read_document(path)
        for name, path in artifact_paths.items()
        if name != "states.provenance.json"
    }
    for name, field in (
        ("unit_analysis.json", "unit_analysis_fingerprint"),
        ("explanation_analysis.json", "explanation_analysis_fingerprint"),
        ("action_analysis.json", "action_analysis_fingerprint"),
        ("actions.provenance.json", "action_data_fingerprint"),
    ):
        require(digest(docs[name], length=32) == pipeline[field], "stale " + name)
    projection = {
        "operations": docs["operations.json"],
        "states": docs["context_states.json"],
    }
    fingerprint = digest(projection, length=32)
    require(
        fingerprint
        == pipeline["frontend_data_fingerprint"]
        == docs["run_description.json"]["data_fingerprint"],
        "stale staged frontend fingerprint",
    )
    normalized = docs["operations.provenance.json"]
    require(normalized.get("schema_version") == OPERATION_SCHEMA, "unexpected frozen operations schema")
    inventory = docs["source_inventory.json"]
    require(inventory == build_source_inventory(normalized), "staged source inventory differs from independently decoded operations")
    require(
        inventory_fingerprint(inventory)
        == inventory.get("inventory_fingerprint")
        == pipeline.get("inventory_fingerprint")
        == docs["unit_analysis.json"].get("inventory_fingerprint"),
        "stale decoded inventory fingerprint",
    )
    require_valid_unit_analysis(normalized, docs["unit_analysis.json"], inventory)
    analysis, actions = docs["action_analysis.json"], docs["actions.provenance.json"]
    require(
        actions["run_id"]
        == analysis["run_id"]
        == normalized["run_id"]
        == docs["run_description.json"]["run_id"],
        "action run binding differs",
    )
    require(
        actions["analysis_schema_version"] == analysis["schema_version"]
        and actions["analysis_fingerprint"] == pipeline["action_analysis_fingerprint"],
        "action analysis binding differs",
    )
    states = read_document(artifact_paths["states.provenance.json"])
    require(states.get("schema_version") in ACCEPTED_STATE_SCHEMAS, "publication requires states v0.4 or v0.5")
    require(
        operations_source_fingerprint(normalized) == pipeline["source_fingerprint"],
        "stale operation source fingerprint",
    )
    require(
        state_fingerprint(states) == pipeline["state_fingerprint"],
        "stale state fingerprint",
    )
    require(
        state_fingerprint(build_states(normalized, docs["unit_analysis.json"])) == state_fingerprint(states),
        "states differ from canonical unit analysis materialization",
    )
    explanation = docs["explanation_analysis.json"]
    require_valid_explanation_analysis(normalized, states, explanation)
    explained_operations, explained_states = apply_explanation_analysis(normalized, states, explanation)
    require(
        explained_operations == normalized and explained_states == states,
        "stored explanations differ from validated analysis",
    )
    derivation_analysis = None
    if pipeline.get("derivation_analysis_fingerprint") is not None:
        derivation_analysis = read_document(artifact_paths["states.provenance.json"].parent / "derivation_analysis.json")
        require(
            digest(derivation_analysis, length=32) == pipeline["derivation_analysis_fingerprint"]
            and derivation_analysis["unit_analysis_fingerprint"] == pipeline["unit_analysis_fingerprint"],
            "derivation analysis binding differs",
        )
    derivations = project_derivations(derivation_analysis, normalized, states)[0]
    require(
        project_operations(normalized, states, derivations) == projection["operations"]
        and project_states(states, normalized) == projection["states"],
        "staged frontend differs from canonical projection",
    )
    require(
        docs["run_description.json"] == project_description(normalized, states, pipeline["trace_root"], fingerprint),
        "staged run description differs from canonical projection",
    )
    # build_actions invokes require_valid_action_analysis: exact per-agent operation coverage,
    # ownership, ordering, global membership, and plan references use the canonical validator.
    require(
        actions == build_actions(normalized, states, analysis),
        "action data differs from canonical materialization",
    )


if __name__ == "__main__":
    main()
