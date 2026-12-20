"""Explicit source-format dispatch into the common operation contract."""
from __future__ import annotations

from enum import StrEnum
from pathlib import Path
from typing import Any

from .operations import build_operations
from .source_inventory import operations_source_fingerprint
from .trace_bundle import TraceBundle


class SourceFormat(StrEnum):
    CODEX = "codex"
    HYPERAGENT = "hyperagent"


def ingest_operations(trace_root: Path, source_format: SourceFormat, scenario_root: str | None) -> tuple[dict[str, Any], dict[str, Any]]:
    if source_format is SourceFormat.HYPERAGENT:
        from data_pipeline.hyperagent_adapter import HyperAgentBundle, normalize_hyperagent
        from data_pipeline.hyperagent_adapter.validate import validate_source_evidence

        bundle = HyperAgentBundle.load(trace_root)
        normalized, coverage = normalize_hyperagent(bundle)
        validate_source_evidence(normalized, bundle)
    else:
        normalized = build_operations(TraceBundle.load(trace_root), scenario_root=scenario_root)
        models = [op for op in normalized["operations"] if op["operation_type"] == "model_call"]
        coverage = {
            "schema_version": "trace-coverage-v0.1", "run_id": normalized["run_id"],
            "source_format": source_format.value,
            "counts": {"generation_records": len(models), "complete_effective_inputs": sum(op["input_assembly"]["effective_input_complete"] is True for op in models)},
            "limitations": [{"code": "incomplete_effective_input", "operation_id": op["operation_id"]} for op in models if not op["input_assembly"]["effective_input_complete"]],
        }
    coverage["source_fingerprint"] = operations_source_fingerprint(normalized)
    return normalized, coverage
