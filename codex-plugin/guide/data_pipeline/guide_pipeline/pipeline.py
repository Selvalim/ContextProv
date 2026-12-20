from __future__ import annotations

import json
import gzip
import hashlib
import os
import shutil
import tempfile
from pathlib import Path
from typing import Any

from .action_analysis import require_valid_action_analysis
from .actions import build_actions
from .common import digest
from .explanation_analysis import (
    apply_explanation_analysis,
    require_valid_explanation_analysis,
    state_fingerprint,
)
from .frontend import project_description, project_operations, project_states
from .source_inventory import (
    build_source_inventory,
    inventory_fingerprint,
    operations_source_fingerprint,
)
from .state_storage import read_states, write_json, json_chunks, read_state_array
from .states import STATE_SCHEMA, StateBuilder
from .unit_analysis import require_valid_unit_analysis
from .validate import validate_dataset, validate_states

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
    if compact and isinstance(value, list):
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
        if isinstance(content, Path):
            # Same-directory immutable backup; replacement never mutates its inode.
            os.close(descriptor)
            path.unlink()
            os.link(content, path)
            return path
        with os.fdopen(descriptor, "wb") as handle:
            if isinstance(content, Path):
                with content.open("rb") as source:
                    shutil.copyfileobj(source, handle)
            elif isinstance(content, _StateDocument):
                if target.name in {"states.provenance.json", "context_states.json"}:
                    with gzip.GzipFile(fileobj=handle, mode="wb", compresslevel=1, mtime=0) as compressed:
                        write_json(compressed, content.value)
                else:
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
    if name == "context_states.json":
        return read_state_array(path)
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


def _operations_manifest(
    normalized: dict[str, Any], inventory: dict[str, Any], output_root: Path,
    *, trace_root: str, scenario_root: str | None, source_format: str,
) -> dict[str, Any]:
    return {
        "schema_version": SCHEMA,
        "stage": "operations",
        "trace_root": trace_root,
        "output_root": str(output_root),
        "scenario_root": scenario_root,
        "source_fingerprint": operations_source_fingerprint(normalized),
        "inventory_fingerprint": inventory_fingerprint(inventory),
        "source_format": source_format,
        "guide_outputs": [
            "operations.provenance.json",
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


def _frontend_digest(value: dict[str, Any], length: int = 32) -> str:
    # Same sorted compact UTF-8 bytes as common.digest; bounded temporary memory.
    digestor = hashlib.sha256()
    for chunk in json_chunks(value, sort_keys=True):
        digestor.update(chunk)
    return digestor.hexdigest()[:length]


def _state_documents(
    root: Path,
    normalized: dict[str, Any],
    states: dict[str, Any],
    manifest: dict[str, Any],
) -> list[tuple[Path, bytes | None]]:
    operations = project_operations(normalized, states)
    contexts = project_states(states, normalized)
    fingerprint = _frontend_digest({"operations": operations, "states": contexts}, length=32)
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
        obsolete.add("explanation_analysis.json")
        keys += [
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


def _units(normalized: dict[str, Any], analysis: dict[str, Any]) -> dict[str, Any]:
    require_valid_unit_analysis(normalized, analysis)
    builder = StateBuilder(normalized, analysis)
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
) -> dict[str, Any]:
    """Reconstruct states from frozen facts and an explicit offline analysis."""
    normalized, manifest = _frozen(guide_root)
    states = _units(normalized, unit_analysis)
    quality = validate_states(normalized, states, unit_analysis)
    if not quality["passed"]:
        first = quality["errors"][0]
        raise ValueError(f"State validation failed at {first['check']}: {first['message']}")
    documents = [entry for entry in _invalidate(guide_root, manifest, units=True) if entry[0].name != "quality_report.json"]
    manifest.update(
        schema_version=SCHEMA,
        stage="states",
        unit_analysis_fingerprint=digest(unit_analysis, length=32),
        quality_passed=True,
        validation_scope="operations_and_states",
    )
    manifest["guide_outputs"].extend(["unit_analysis.json", "quality_report.json"])
    documents += _state_documents(guide_root, normalized, states, manifest)
    documents += [
        (guide_root / "unit_analysis.json", _json_bytes(unit_analysis)),
        (guide_root / "quality_report.json", _json_bytes(quality)),
        (guide_root / "pipeline_manifest.json", _json_bytes(manifest)),
    ]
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
        "operations": project_operations(normalized, states),
        "states": project_states(states, normalized),
    }
    if _frontend_digest(projected, length=32) != manifest.get("frontend_data_fingerprint"):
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
