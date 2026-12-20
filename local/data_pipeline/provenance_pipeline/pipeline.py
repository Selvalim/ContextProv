from __future__ import annotations

import json
import os
import shutil
import tempfile
from pathlib import Path
from typing import Any

from .action_analysis import require_valid_action_analysis
from .actions import build_actions
from .common import clone, digest
from .derivation_analysis import (
    project_derivations,
    revision_descriptions,
    unit_analysis_fingerprint,
    validate_derivation_analysis,
)
from .explanation_analysis import (
    apply_explanation_analysis,
    require_valid_explanation_analysis,
    state_fingerprint,
)
from .frontend import project_description, project_operations, project_states
from .ingest import SourceFormat, ingest_operations
from .operation_contract import OPERATION_SCHEMA
from .source_inventory import (
    build_source_inventory,
    inventory_fingerprint,
    operations_source_fingerprint,
)
from .state_storage import read_states, write_json
from .states import STATE_SCHEMA, StateBuilder
from .unit_analysis import require_valid_unit_analysis
from .validate import validate_dataset, validate_operations, validate_states

SCHEMA = "guide-pipeline-manifest-v0.4"
ACTION_FILES = {
    "action_analysis.json",
    "actions.provenance.json",
    "quality_report.json",
}


class _StateDocument:
    def __init__(self, value: dict[str, Any]) -> None:
        self.value = value


def _json_bytes(value: Any, *, compact: bool = False) -> bytes | _StateDocument:
    if isinstance(value, dict) and value.get("schema_version") == STATE_SCHEMA and isinstance(value.get("states"), list):
        return _StateDocument(value)
    options = {"separators": (",", ":")} if compact else {"indent": 2}
    return (
        json.dumps(value, ensure_ascii=False, allow_nan=False, **options) + "\n"
    ).encode("utf-8")


def _publish_documents(documents: list[tuple[Path, bytes | _StateDocument | None]]) -> None:
    """Stage all writes and backups, then replace; restore on replacement failure.

    None removes an obsolete artifact. This provides rollback for handled I/O
    failures, not crash atomicity or isolation from concurrent readers.
    """
    targets = [target for target, _ in documents]
    if len(set(targets)) != len(targets):
        raise ValueError("Duplicate publication targets")
    staged: dict[Path, Path] = {}
    backups: dict[Path, Path | None] = {}
    temporaries: list[Path] = []
    replaced: list[Path] = []

    def stage(target: Path, content: bytes | _StateDocument | Path) -> Path:
        descriptor, name = tempfile.mkstemp(
            dir=target.parent, prefix=f".{target.name}.", suffix=".tmp"
        )
        path = Path(name)
        temporaries.append(path)
        with os.fdopen(descriptor, "wb") as handle:
            if isinstance(content, Path):
                with content.open("rb") as source:
                    shutil.copyfileobj(source, handle)
            elif isinstance(content, _StateDocument):
                write_json(handle, content.value)
            else:
                handle.write(content)
            handle.flush()
            os.fsync(handle.fileno())
        return path

    try:
        for target, content in documents:
            target.parent.mkdir(parents=True, exist_ok=True)
            if target.is_symlink():
                raise ValueError(f"Publication target must not be a symlink: {target}")
            backups[target] = (
                stage(target, target) if target.exists() else None
            )
            if content is not None:
                staged[target] = stage(target, content)
        try:
            for target, content in documents:
                if content is None:
                    target.unlink(missing_ok=True)
                else:
                    os.replace(staged[target], target)
                replaced.append(target)
        except BaseException as failure:
            rollback_errors = []
            for target in reversed(replaced):
                try:
                    backup = backups[target]
                    if backup is None:
                        target.unlink(missing_ok=True)
                    else:
                        os.replace(backup, target)
                except OSError as error:
                    rollback_errors.append(
                        f"{target}: {error}; backup: {backups[target]}"
                    )
                    if backups[target] in temporaries:
                        temporaries.remove(backups[target])
            if rollback_errors:
                raise RuntimeError(
                    "Publication rollback failed: " + "; ".join(rollback_errors)
                ) from failure
            raise
    finally:
        for path in temporaries:
            path.unlink(missing_ok=True)


def _read(root: Path, name: str) -> Any:
    path = root / name
    if not path.is_file() or path.is_symlink():
        raise ValueError(
            f"Required regular Guide artifact is missing or unsafe: {path}"
        )
    return read_states(path) if name == "states.provenance.json" else json.loads(path.read_text(encoding="utf-8"))


def _frozen(root: Path) -> tuple[dict[str, Any], dict[str, Any]]:
    normalized = _read(root, "operations.provenance.json")
    manifest = _read(root, "pipeline_manifest.json")
    if manifest.get("schema_version") != SCHEMA:
        raise ValueError("Guide requires pipeline manifest v0.4; prepare a new frozen reanalysis candidate")
    fingerprint = operations_source_fingerprint(normalized)
    if manifest.get("source_fingerprint") != fingerprint:
        raise ValueError(
            "Frozen operation source fingerprint does not match pipeline manifest"
        )
    inventory = _read(root, "source_inventory.json")
    if inventory != build_source_inventory(normalized):
        raise ValueError("Source inventory does not match frozen operations")
    if inventory_fingerprint(inventory) != manifest.get("inventory_fingerprint"):
        raise ValueError("Decoded source inventory fingerprint does not match pipeline manifest")
    coverage_path = root / "coverage_report.json"
    if coverage_path.exists() and _read(root, "coverage_report.json").get("source_fingerprint") != fingerprint:
        raise ValueError("Coverage report does not match frozen operations")
    return normalized, manifest


def prepare_guide_reanalysis(
    source_guide: Path,
    output_root: Path,
    *,
    baseline_path: Path,
    dataset_id: str,
) -> dict[str, Any]:
    """Prepare fresh semantic analysis without parsing a trace or importing old answers."""
    if output_root.is_symlink() or (output_root.exists() and not output_root.is_dir()):
        raise ValueError(f"Candidate must be an owned directory: {output_root}")
    if output_root.exists() and any(output_root.iterdir()):
        raise FileExistsError(f"Output directory is not empty: {output_root}")
    if source_guide.is_symlink() or not source_guide.is_dir():
        raise ValueError(f"Source Guide must be an owned directory: {source_guide}")
    baseline = _read(baseline_path.parent, baseline_path.name)
    if baseline.get("schema_version") != "semantic-reanalysis-baseline-v0.2":
        raise ValueError("Reanalysis requires a semantic-reanalysis-baseline-v0.2 baseline")
    entries = [entry for entry in baseline["datasets"] if entry.get("dataset_id") == dataset_id]
    if len(entries) != 1:
        raise ValueError(f"Frozen baseline must contain exactly one dataset entry for {dataset_id}")
    frozen = entries[0]
    original = _read(source_guide, "operations.provenance.json")
    previous = _read(source_guide, "pipeline_manifest.json")
    coverage = _read(source_guide, "coverage_report.json")
    fingerprint = operations_source_fingerprint(original)
    if original.get("schema_version") != OPERATION_SCHEMA:
        raise ValueError(f"Frozen operations require {OPERATION_SCHEMA}")
    if (
        frozen.get("run_id") != original["run_id"]
        or frozen.get("source_fingerprint") != fingerprint
        or frozen.get("source_format") != previous.get("source_format")
        or frozen.get("operations") != len(original["operations"])
        or previous.get("source_fingerprint") != fingerprint
        or coverage.get("source_fingerprint") != fingerprint
        or coverage.get("run_id") != original["run_id"]
    ):
        raise ValueError("Frozen operation facts, source manifest, coverage and baseline do not agree")
    normalized = clone(original)
    for operation in normalized["operations"]:
        # This entire namespace is excluded from the frozen fact fingerprint.
        # Keep only the empty shape required by pending frontend projections.
        operation["derived"] = {"summary": "", "semantic_signature": {}}
    if operations_source_fingerprint(normalized) != fingerprint:
        raise ValueError("Preparing reanalysis changed frozen operation facts")
    quality = validate_operations(normalized)
    if not quality["passed"]:
        raise ValueError(f"Frozen operations fail validation: {quality['errors'][:1]}")
    inventory = build_source_inventory(normalized)
    manifest = _operations_manifest(
        normalized, inventory, output_root,
        trace_root=previous["trace_root"],
        scenario_root=previous.get("scenario_root"),
        source_format=SourceFormat(previous["source_format"]),
    )
    manifest["reanalysis"] = {
        "dataset_id": frozen["dataset_id"],
        "source_guide": str(source_guide),
        "baseline_path": str(baseline_path),
        "frozen_source_fingerprint": fingerprint,
        "raw_available": frozen["raw_available"],
    }
    documents = {
        "operations.provenance.json": _json_bytes(normalized, compact=True),
        "operations.normalized.jsonl": b"".join(_json_bytes(op, compact=True) for op in normalized["operations"]),
        "source_inventory.json": _json_bytes(inventory),
        "coverage_report.json": _json_bytes(coverage),
        "quality_report.json": _json_bytes(quality),
        "pipeline_manifest.json": _json_bytes(manifest),
    }
    # Install a whole prepared directory. A competing writer making the target
    # nonempty causes rename to fail instead of replacing any newly added file.
    output_root.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(prefix=".guide-reanalysis-", dir=output_root.parent) as directory:
        staged = Path(directory) / "guide"
        _publish_documents([(staged / name, content) for name, content in documents.items()])
        os.rename(staged, output_root)
    return manifest


def _operations_manifest(
    normalized: dict[str, Any], inventory: dict[str, Any], output_root: Path,
    *, trace_root: str, scenario_root: str | None, source_format: SourceFormat,
) -> dict[str, Any]:
    return {
        "schema_version": SCHEMA,
        "stage": "operations",
        "trace_root": trace_root,
        "output_root": str(output_root),
        "scenario_root": scenario_root,
        "source_fingerprint": operations_source_fingerprint(normalized),
        "inventory_fingerprint": inventory_fingerprint(inventory),
        "source_format": source_format.value,
        "guide_outputs": [
            "operations.provenance.json", "operations.normalized.jsonl",
            "source_inventory.json", "coverage_report.json", "quality_report.json",
        ],
        "frontend_outputs": [],
        "quality_passed": True,
        "validation_scope": "operations",
        "counts": {
            "operation_count": len(normalized["operations"]),
            "state_count": 0,
            "agent_count": len(normalized["agents"]),
        },
    }


def _bound_derivations(root: Path, manifest: dict[str, Any]) -> dict[str, Any] | None:
    """Load the derivation analysis bound to the current unit analysis, if any."""
    expected = manifest.get("derivation_analysis_fingerprint")
    if expected is None:
        return None
    document = _read(root, "derivation_analysis.json")
    if digest(document, length=32) != expected:
        raise ValueError("Derivation analysis fingerprint does not match pipeline manifest")
    if document["unit_analysis_fingerprint"] != manifest.get("unit_analysis_fingerprint"):
        raise ValueError("Derivation analysis is bound to another unit analysis")
    return document


def _state_documents(
    root: Path,
    normalized: dict[str, Any],
    states: dict[str, Any],
    manifest: dict[str, Any],
    derivation_analysis: dict[str, Any] | None = None,
) -> list[tuple[Path, bytes | None]]:
    if derivation_analysis is None:
        derivation_analysis = _bound_derivations(root, manifest)
    derivations, unresolved = project_derivations(derivation_analysis, normalized, states)
    operations = project_operations(normalized, states, derivations)
    contexts = project_states(states, normalized)
    fingerprint = digest({"operations": operations, "states": contexts}, length=32)
    manifest.update(
        frontend_data_fingerprint=fingerprint,
        state_fingerprint=state_fingerprint(states),
    )
    manifest["counts"] = {
        "operation_count": len(normalized["operations"]),
        "state_count": len(states["states"]),
        "agent_count": len(normalized["agents"]),
    }
    manifest["frontend_outputs"] = [
        "run_description.json",
        "operations.json",
        "context_states.json",
    ]
    manifest["guide_outputs"] = list(
        dict.fromkeys([*manifest["guide_outputs"], "states.provenance.json"])
    )
    values = {
        "states.provenance.json": states,
        "operations.json": operations,
        "context_states.json": contexts,
        "run_description.json": project_description(
            normalized, states, manifest["trace_root"], fingerprint
        ),
    }
    if derivation_analysis is not None:
        values["derivation_report.json"] = {
            "schema_version": "derivation-report-v0.1",
            "derivation_count": len(derivation_analysis["derivations"]),
            "projected_count": sum(len(items) for items in derivations.values()),
            "unresolved": unresolved,
        }
    return [
        (root / name, _json_bytes(value, compact=True))
        for name, value in values.items()
    ]


def _invalidate(
    root: Path, manifest: dict[str, Any], *, units: bool
) -> list[tuple[Path, bytes | None]]:
    obsolete = set(ACTION_FILES)
    keys = ["action_analysis_fingerprint", "action_data_fingerprint"]
    if units:
        obsolete.update({"explanation_analysis.json", "derivation_analysis.json", "derivation_report.json"})
        keys += [
            "derivation_analysis_fingerprint",
            "explanation_analysis_fingerprint",
            "explanation_source_fingerprint",
            "explanation_state_fingerprint",
        ]
    for key in keys:
        manifest.pop(key, None)
    manifest["quality_passed"] = None
    manifest.pop("validation_scope", None)
    manifest["guide_outputs"] = [
        name for name in manifest["guide_outputs"] if name not in obsolete
    ]
    return [(root / name, None) for name in sorted(obsolete)]


def _units(
    normalized: dict[str, Any],
    analysis: dict[str, Any],
    revisions: dict[tuple[str, str], str] | None = None,
) -> dict[str, Any]:
    require_valid_unit_analysis(normalized, analysis)
    builder = StateBuilder(normalized, analysis, revisions)
    states = builder.build()
    for state in states["states"]:
        coverage = state["raw_content_coverage"]
        if coverage["uncovered_content_ids"] or coverage["uncovered_spans"]:
            raise ValueError(f"Unit coverage is incomplete at {state['state_id']}")
    return states


def materialize_guide_units(
    guide_root: Path,
    unit_analysis: dict[str, Any],
    *,
    analysis_path: Path | None = None,
    derivation_analysis: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """Reconstruct states from frozen facts and an explicit offline analysis.

    An optional derivation analysis bound to the same unit analysis supplies
    revision descriptions for modified links and output derivations for the
    frontend projection; it never changes identities, versions or membership.
    """
    normalized, manifest = _frozen(guide_root)
    if derivation_analysis is not None:
        errors = validate_derivation_analysis(derivation_analysis, unit_analysis, normalized)
        if errors:
            raise ValueError("Derivation analysis is invalid: " + "; ".join(errors[:5]))
    states = _units(normalized, unit_analysis, revision_descriptions(derivation_analysis))
    quality = validate_states(normalized, states, unit_analysis)
    if not quality["passed"]:
        first = quality["errors"][0]
        raise ValueError(f"State validation failed at {first['check']}: {first['message']}")
    written = {"quality_report.json"} | ({"derivation_analysis.json", "derivation_report.json"} if derivation_analysis is not None else set())
    documents = [entry for entry in _invalidate(guide_root, manifest, units=True) if entry[0].name not in written]
    manifest.update(
        schema_version=SCHEMA,
        stage="states",
        unit_analysis_fingerprint=digest(unit_analysis, length=32),
        quality_passed=True,
        validation_scope="operations_and_states",
    )
    manifest["guide_outputs"].extend(["unit_analysis.json", "quality_report.json"])
    if derivation_analysis is not None:
        manifest["derivation_analysis_fingerprint"] = digest(derivation_analysis, length=32)
        manifest["guide_outputs"].extend(["derivation_analysis.json", "derivation_report.json"])
    documents += _state_documents(guide_root, normalized, states, manifest, derivation_analysis)
    documents += [
        (guide_root / "unit_analysis.json", _json_bytes(unit_analysis)),
        (guide_root / "quality_report.json", _json_bytes(quality)),
        (guide_root / "pipeline_manifest.json", _json_bytes(manifest)),
    ]
    if derivation_analysis is not None:
        documents.append((guide_root / "derivation_analysis.json", _json_bytes(derivation_analysis)))
    _publish_documents(documents)
    return manifest


def _bound_states(
    root: Path, normalized: dict[str, Any], manifest: dict[str, Any]
) -> dict[str, Any]:
    analysis = _read(root, "unit_analysis.json")
    if manifest.get("unit_analysis_fingerprint") != digest(analysis, length=32):
        raise ValueError("Unit analysis fingerprint does not match pipeline manifest")
    rebuilt = _units(normalized, analysis)
    rebuilt_fingerprint = state_fingerprint(rebuilt)
    del rebuilt
    states = _read(root, "states.provenance.json")
    fingerprint = state_fingerprint(states)
    if fingerprint != rebuilt_fingerprint or fingerprint != manifest.get(
        "state_fingerprint"
    ):
        raise ValueError(
            "States do not match validated unit analysis or manifest fingerprint"
        )
    return states


def materialize_guide_explanations(
    guide_root: Path,
    analysis: dict[str, Any],
    *,
    analysis_path: Path | None = None,
    dataset_manifest_path: Path | None = None,
) -> dict[str, Any]:
    """Apply explanations only after validating source, segmentation and states."""
    if dataset_manifest_path is not None:
        raise ValueError(
            "Explanation stage is incomplete; update dataset manifest with materialize_guide_actions after validation"
        )
    normalized, manifest = _frozen(guide_root)
    states = _bound_states(guide_root, normalized, manifest)
    require_valid_explanation_analysis(normalized, states, analysis)
    explained, states = apply_explanation_analysis(normalized, states, analysis)
    if operations_source_fingerprint(explained) != operations_source_fingerprint(
        normalized
    ):
        raise ValueError("Explanation application changed immutable operation facts")
    documents = _invalidate(guide_root, manifest, units=False)
    manifest.update(
        schema_version=SCHEMA,
        stage="explained",
        explanation_analysis_fingerprint=digest(analysis, length=32),
        explanation_source_fingerprint=analysis["source_fingerprint"],
        explanation_state_fingerprint=analysis["state_fingerprint"],
    )
    manifest["guide_outputs"] = list(
        dict.fromkeys([*manifest["guide_outputs"], "explanation_analysis.json"])
    )
    documents += _state_documents(guide_root, explained, states, manifest)
    documents += [
        (
            guide_root / "operations.provenance.json",
            _json_bytes(explained, compact=True),
        ),
        (
            guide_root / "operations.normalized.jsonl",
            b"".join(_json_bytes(op, compact=True) for op in explained["operations"]),
        ),
        (guide_root / "explanation_analysis.json", _json_bytes(analysis)),
        (guide_root / "pipeline_manifest.json", _json_bytes(manifest)),
    ]
    _publish_documents(documents)
    return manifest


def materialize_guide_actions(
    guide_root: Path,
    action_analysis: dict[str, Any],
    *,
    dataset_manifest_path: Path | None = None,
    require_clean_validation: bool = True,
) -> dict[str, Any]:
    normalized, manifest = _frozen(guide_root)
    states = _bound_states(guide_root, normalized, manifest)
    explanation = _read(guide_root, "explanation_analysis.json")
    require_valid_explanation_analysis(normalized, states, explanation)
    for key, expected in {
        "explanation_analysis_fingerprint": digest(explanation, length=32),
        "explanation_source_fingerprint": explanation["source_fingerprint"],
        "explanation_state_fingerprint": explanation["state_fingerprint"],
    }.items():
        if manifest.get(key) != expected:
            raise ValueError(f"{key} does not match pipeline manifest")
    expected_operations, expected_states = apply_explanation_analysis(
        normalized, states, explanation
    )
    if expected_operations != normalized or expected_states != states:
        raise ValueError("Stored explanations differ from validated analysis")
    projected = {
        "operations": project_operations(
            normalized, states, project_derivations(_bound_derivations(guide_root, manifest), normalized, states)[0]
        ),
        "states": project_states(states, normalized),
    }
    if digest(projected, length=32) != manifest.get("frontend_data_fingerprint"):
        raise ValueError("Frontend fingerprint does not match explained states")
    for name, expected in (
        ("operations.json", projected["operations"]),
        ("context_states.json", projected["states"]),
    ):
        if _read(guide_root, name) != expected:
            raise ValueError(f"Stored {name} differs from validated projection")
    description = project_description(
        normalized,
        states,
        manifest["trace_root"],
        manifest["frontend_data_fingerprint"],
    )
    if _read(guide_root, "run_description.json") != description:
        raise ValueError("Stored run description differs from validated projection")
    require_valid_action_analysis(normalized, action_analysis)
    action_data = build_actions(normalized, states, action_analysis)
    quality = validate_dataset(normalized, states, action_data, action_analysis)
    if not quality["passed"] and require_clean_validation:
        raise ValueError(f"Dataset validation failed: {quality['errors'][:1]}")
    manifest.update(
        schema_version=SCHEMA,
        stage="complete" if quality["passed"] else "invalid",
        quality_passed=quality["passed"],
        validation_scope="complete",
        action_analysis_fingerprint=digest(action_analysis, length=32),
        action_data_fingerprint=digest(action_data, length=32),
        counts=quality["metrics"],
    )
    manifest["guide_outputs"] = list(
        dict.fromkeys([*manifest["guide_outputs"], *sorted(ACTION_FILES)])
    )
    values = {
        "action_analysis.json": action_analysis,
        "actions.provenance.json": action_data,
        "quality_report.json": quality,
        "pipeline_manifest.json": manifest,
    }
    documents = [
        (guide_root / name, _json_bytes(value)) for name, value in values.items()
    ]
    if dataset_manifest_path is not None:
        if not quality["passed"]:
            raise ValueError("Cannot update dataset manifest for an invalid build")
        dataset = _read(dataset_manifest_path.parent, dataset_manifest_path.name)
        guide = dataset.setdefault("guide", {})
        for key in (
            "quality_passed",
            "counts",
            "frontend_data_fingerprint",
            "inventory_fingerprint",
            "unit_analysis_fingerprint",
            "explanation_analysis_fingerprint",
            "action_analysis_fingerprint",
            "action_data_fingerprint",
        ):
            guide[key] = manifest[key]
        documents.append((dataset_manifest_path, _json_bytes(dataset)))
    _publish_documents(documents)
    return manifest


def build_dataset(
    trace_root: Path,
    output_root: Path,
    *,
    scenario_root: str | None = None,
    source_format: SourceFormat | str = SourceFormat.CODEX,
    unit_analysis: dict[str, Any] | None = None,
    explanation_analysis: dict[str, Any] | None = None,
    action_analysis: dict[str, Any] | None = None,
    stop_after_operations: bool = False,
    stop_after_states: bool = False,
    require_clean_validation: bool = True,
) -> dict[str, Any]:
    if output_root.exists() and any(output_root.iterdir()):
        raise FileExistsError(f"Output directory is not empty: {output_root}")
    if stop_after_operations and (
        stop_after_states
        or any(
            a is not None
            for a in (unit_analysis, explanation_analysis, action_analysis)
        )
    ):
        raise ValueError(
            "--stop-after-operations cannot be combined with analyses or --stop-after-states"
        )
    if not stop_after_operations and unit_analysis is None:
        raise ValueError(
            "State reconstruction requires --unit-analysis; first use --stop-after-operations"
        )
    if stop_after_states and (
        explanation_analysis is not None or action_analysis is not None
    ):
        raise ValueError("--stop-after-states accepts only --unit-analysis")
    if not (stop_after_operations or stop_after_states) and (
        explanation_analysis is None or action_analysis is None
    ):
        raise ValueError(
            "A complete build requires --unit-analysis, --explanation-analysis and --action-analysis"
        )
    source_format = SourceFormat(source_format)
    normalized, coverage = ingest_operations(trace_root, source_format, scenario_root)
    quality = validate_operations(normalized)
    if not quality["passed"]:
        first = quality["errors"][0]
        raise ValueError(f"Operation validation failed at {first['check']}: {first['message']}")
    inventory = build_source_inventory(normalized)
    manifest = _operations_manifest(
        normalized, inventory, output_root, trace_root=str(trace_root),
        scenario_root=scenario_root, source_format=source_format,
    )
    # Build all stages in scratch; no destination file changes until every check passes.
    with tempfile.TemporaryDirectory(prefix="guide-build-") as directory:
        scratch = Path(directory)
        _publish_documents(
            [
                (
                    scratch / "operations.provenance.json",
                    _json_bytes(normalized, compact=True),
                ),
                (
                    scratch / "operations.normalized.jsonl",
                    b"".join(
                        _json_bytes(op, compact=True) for op in normalized["operations"]
                    ),
                ),
                (scratch / "source_inventory.json", _json_bytes(inventory)),
                (scratch / "coverage_report.json", _json_bytes(coverage)),
                (scratch / "quality_report.json", _json_bytes(quality)),
                (scratch / "pipeline_manifest.json", _json_bytes(manifest)),
            ]
        )
        if not stop_after_operations:
            manifest = materialize_guide_units(scratch, unit_analysis)
        if not (stop_after_operations or stop_after_states):
            materialize_guide_explanations(scratch, explanation_analysis)
            manifest = materialize_guide_actions(
                scratch,
                action_analysis,
                require_clean_validation=require_clean_validation,
            )
        _publish_documents(
            [
                (output_root / path.name, path.read_bytes())
                for path in sorted(scratch.iterdir())
                if path.is_file()
            ]
        )
    return manifest
