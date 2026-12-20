"""Optional analyst-authored derivations and revision descriptions for state reconstruction.

`derivation-analysis-v0.1` is bound to one `unit-analysis-v0.2` document. It adds
two kinds of semantic claims that unit identities alone cannot express:

* ``revisions``: why a semantic version differs from the previous version of the
  same identity. The state builder uses the text for modified-link descriptions.
* ``derivations``: an operation's output unit (a new identity) derived from units
  in the producing agent's input. The frontend projection exposes them as
  ``operation.output.derivations``.

Validation is strict about structure and references to the bound analysis.
Projection resolves each derivation against reconstructed states and reports
the derivations it cannot place instead of guessing.
"""
from __future__ import annotations

from typing import Any

from .common import FRONTEND_ROLES, digest

SCHEMA = "derivation-analysis-v0.1"
TRANSFORMS = ("copy", "restate", "compress", "infer", "distort")
IDENTITY_PREFIX = "analysis:identity:"
_TOP = {"schema_version", "run_id", "unit_analysis_fingerprint", "revisions", "derivations"}
_REVISION = {"semantic_key", "version_id", "change", "evidence"}
_DERIVATION = {"operation_id", "agent_id", "target", "sources", "transform", "evidence", "rationale"}
_REF = {"semantic_key", "version_id"}


def unit_analysis_fingerprint(unit_analysis: dict[str, Any]) -> str:
    return digest(unit_analysis, length=32)


def validate_derivation_analysis(document: Any, unit_analysis: dict[str, Any], normalized: dict[str, Any]) -> list[str]:
    errors: list[str] = []
    if not isinstance(document, dict) or set(document) != _TOP:
        return [f"derivation analysis must have exactly the fields {sorted(_TOP)}"]
    if document["schema_version"] != SCHEMA:
        errors.append(f"schema_version must be {SCHEMA}")
    if document["run_id"] != unit_analysis.get("run_id") or document["run_id"] != normalized.get("run_id"):
        errors.append("run_id does not match the unit analysis and operations")
    if document["unit_analysis_fingerprint"] != unit_analysis_fingerprint(unit_analysis):
        errors.append("unit_analysis_fingerprint does not bind the supplied unit analysis")
    versions = {
        (unit["semantic_key"], version["version_id"])
        for unit in unit_analysis.get("units", []) for version in unit.get("versions", [])
    }
    operations = {op["operation_id"]: op for op in normalized.get("operations", [])}

    def text(value: Any) -> bool:
        return isinstance(value, str) and bool(value.strip())

    def ref_ok(ref: Any, where: str) -> bool:
        if not isinstance(ref, dict) or set(ref) != _REF:
            errors.append(f"{where}: reference must have exactly {sorted(_REF)}")
            return False
        if (ref["semantic_key"], ref["version_id"]) not in versions:
            errors.append(f"{where}: {ref['semantic_key']} {ref['version_id']} is not an analysis version")
            return False
        return True

    if not isinstance(document["revisions"], list):
        errors.append("revisions must be a list")
    else:
        seen = set()
        for index, revision in enumerate(document["revisions"]):
            where = f"revisions[{index}]"
            if not isinstance(revision, dict) or set(revision) != _REVISION:
                errors.append(f"{where}: must have exactly {sorted(_REVISION)}")
                continue
            key = (revision["semantic_key"], revision["version_id"])
            ref_ok({"semantic_key": key[0], "version_id": key[1]}, where)
            if key in seen:
                errors.append(f"{where}: duplicate revision for {key[0]} {key[1]}")
            seen.add(key)
            if not text(revision["change"]) or not text(revision["evidence"]):
                errors.append(f"{where}: change and evidence must be nonempty text")
    if not isinstance(document["derivations"], list):
        errors.append("derivations must be a list")
    else:
        for index, derivation in enumerate(document["derivations"]):
            where = f"derivations[{index}]"
            if not isinstance(derivation, dict) or set(derivation) != _DERIVATION:
                errors.append(f"{where}: must have exactly {sorted(_DERIVATION)}")
                continue
            operation = operations.get(derivation["operation_id"])
            if operation is None:
                errors.append(f"{where}: unknown operation {derivation['operation_id']}")
            elif operation["actor"]["agent_id"] != derivation["agent_id"]:
                errors.append(f"{where}: agent {derivation['agent_id']} is not the actor of {derivation['operation_id']}")
            ref_ok(derivation["target"], f"{where}.target")
            sources = derivation["sources"]
            if not isinstance(sources, list) or not sources:
                errors.append(f"{where}: sources must be a nonempty list")
            else:
                for source_index, source in enumerate(sources):
                    if ref_ok(source, f"{where}.sources[{source_index}]") and source == derivation["target"]:
                        errors.append(f"{where}: a unit cannot derive from itself")
            if derivation["transform"] not in TRANSFORMS:
                errors.append(f"{where}: transform must be one of {list(TRANSFORMS)}")
            if not text(derivation["evidence"]) or not text(derivation["rationale"]):
                errors.append(f"{where}: evidence and rationale must be nonempty text")
    return errors


def revision_descriptions(document: dict[str, Any] | None) -> dict[tuple[str, str], str]:
    """Map (state semantic_key, version id) to the authored revision description."""
    if not document:
        return {}
    return {(IDENTITY_PREFIX + item["semantic_key"], item["version_id"]): item["change"].strip()
            for item in document["revisions"]}


def project_derivations(document: dict[str, Any] | None, normalized: dict[str, Any], state_data: dict[str, Any]) -> tuple[dict[str, list[dict[str, Any]]], list[str]]:
    """Resolve derivations to Local UIDs: target in the actor's after-state, sources in its before-state."""
    if not document:
        return {}, []
    states = state_data["states"]
    index = {op["operation_id"]: i for i, op in enumerate(normalized["operations"])}

    def agent_units(state: dict[str, Any], agent_id: str) -> list[dict[str, Any]]:
        return next((agent["information_units"] for agent in state["agents"] if agent["agent_id"] == agent_id), [])

    def changed_units(state: dict[str, Any], agent_id: str) -> list[dict[str, Any]]:
        """Units the producing operation added or modified for this agent."""
        agent = next((agent for agent in state["agents"] if agent["agent_id"] == agent_id), None)
        if agent is None:
            return []
        changes = agent["changes_from_previous_state"]
        changed = set(changes["added_unit_ids"]) | set(changes["modified_unit_ids"])
        return [unit for unit in agent["information_units"] if unit["state_unit_id"] in changed]

    def find(units: list[dict[str, Any]], ref: dict[str, str], *, exact_version: bool) -> dict[str, Any] | None:
        key = IDENTITY_PREFIX + ref["semantic_key"]
        matches = [unit for unit in units if unit.get("semantic_key") == key]
        exact = [unit for unit in matches if unit.get("semantic_version_id") == ref["version_id"]]
        if exact:
            return exact[0]
        return None if exact_version or not matches else matches[0]

    resolved: dict[str, list[dict[str, Any]]] = {}
    unresolved: list[str] = []
    for item in document["derivations"]:
        op_index = index[item["operation_id"]]
        before, after = states[op_index], states[op_index + 1]
        target = find(changed_units(after, item["agent_id"]), item["target"], exact_version=True)
        if target is None:
            unresolved.append(f"{item['evidence']}: target {item['target']['semantic_key']} is not added or changed for {item['agent_id']} by {item['operation_id']}")
            continue
        sources, missing = [], []
        for ref in item["sources"]:
            unit = find(agent_units(before, item["agent_id"]), ref, exact_version=False)
            if unit is None:
                missing.append(ref["semantic_key"])
            elif unit["unit_id"] not in sources and unit["unit_id"] != target["unit_id"]:
                sources.append(unit["unit_id"])
        if missing:
            unresolved.append(f"{item['evidence']}: sources {missing} are not in {item['agent_id']}'s state before {item['operation_id']}")
        if not sources:
            continue
        resolved.setdefault(item["operation_id"], []).append({
            "unit_id": target["unit_id"], "kind": "derived", "transform": item["transform"],
            "source_unit_ids": sources, "role": FRONTEND_ROLES[target["label"]],
        })
    return resolved, unresolved
