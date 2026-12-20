"""Evidence qualifications for state membership, independent of semantic labels."""
from __future__ import annotations

from typing import Any

from .common import clone

STATE_SCHEMA = "state-reconstruction-v0.4"


def qualified(normalized: dict[str, Any]) -> bool:
    return normalized.get("state_observation", {}).get("mode") == "qualified"


def scoped_candidate(candidate: dict[str, Any], operation: dict[str, Any], enabled: bool) -> dict[str, Any]:
    if enabled:
        scope = operation.get("conversation_scope", {}).get("scope_id")
        if scope is not None:
            candidate["semantic_key"] = f"scope:{scope}:{candidate['semantic_key']}"
            candidate["conversation_scope"] = clone(operation["conversation_scope"])
    return candidate


def pool_absence_proven(operation: dict[str, Any]) -> bool:
    assembly = operation.get("input_assembly") or {}
    return operation["operation_type"] == "model_call" and assembly.get("retained_pool_complete") is True


def mark_input(unit: dict[str, Any], candidate: dict[str, Any], state_index: int, operation: dict[str, Any]) -> None:
    unit["conversation_scope"] = clone(candidate.get("conversation_scope"))
    unit["membership_evidence"] = {
        "basis": "observed_input",
        "last_observed_state_id": f"S{state_index}",
        "last_observed_operation_id": operation["operation_id"],
        "pool_membership": "unknown",
        "evidence_refs": clone(candidate["raw_content_mappings"]),
    }


def advance_membership(snapshot: dict[str, dict[str, dict[str, Any]]]) -> None:
    for units in snapshot.values():
        for unit in units.values():
            membership = unit.get("membership_evidence")
            if membership is not None:
                membership["basis"] = "inferred_carry_forward"


def mark_resource_observations(snapshot: dict[str, dict[str, dict[str, Any]]], operation: dict[str, Any], state_index: int) -> None:
    actor = operation["actor"]["agent_id"]
    for access in operation.get("external_accesses", []):
        if access.get("status") != "completed":
            continue
        for agent_id, units in snapshot.items():
            unit = units.get(f"resource:{access['resource_name']}")
            if unit is None:
                continue
            if agent_id == actor:
                unit["membership_evidence"] = {
                    "basis": "observed_resource",
                    "last_observed_state_id": f"S{state_index}",
                    "last_observed_operation_id": operation["operation_id"],
                    "pool_membership": "tracked_resource",
                    "evidence_refs": clone(access.get("evidence_refs", [])),
                }
            if access["access_type"] in {"create", "update", "rename"}:
                unit["resource_version_evidence"] = {"operation_id": operation["operation_id"], "evidence_refs": clone(access.get("evidence_refs", []))}


def global_membership(members: list[dict[str, Any]]) -> dict[str, Any]:
    return {
        "basis": "qualified_local_aggregation",
        "shared_availability": "not_established",
        "members": [{"unit_id": unit["unit_id"], "agent_id": unit["agent_id"], **clone(unit.get("membership_evidence", {}))} for unit in sorted(members, key=lambda unit: unit["unit_id"])],
    }


def qualify_link(link: dict[str, Any], unit: dict[str, Any], state_index: int) -> None:
    membership = unit.get("membership_evidence") or {}
    if membership.get("basis") == "observed_input" and membership.get("last_observed_state_id") == f"S{state_index}":
        link["change_basis"] = "input_observation"
        link["observed_in_operation_id"] = membership["last_observed_operation_id"]
        link["source_input_refs"] = clone(membership["evidence_refs"])
        if link["relation"] == "observed_in_input":
            link["description"] = f"The unit is first observed in the input of {membership['last_observed_operation_id']}; earlier retention is unknown."
    else:
        output_effect = membership.get("basis") == "observed_output" and membership.get("last_observed_operation_id") == link["operation_id"]
        link["change_basis"] = "operation_effect" if output_effect or unit.get("resource_version_evidence", {}).get("operation_id") == link["operation_id"] else "carried_forward"


def observation_summary(units: list[dict[str, Any]]) -> dict[str, Any]:
    return {
        "pool_complete": False,
        "mode": "qualified",
        "directly_observed_unit_ids": [unit["unit_id"] for unit in units if (unit.get("membership_evidence") or {}).get("basis") != "inferred_carry_forward"],
        "carried_forward_unit_ids": [unit["unit_id"] for unit in units if (unit.get("membership_evidence") or {}).get("basis") == "inferred_carry_forward"],
    }


def membership_errors(unit: dict[str, Any], state_index: int, operations: list[dict[str, Any]]) -> list[str]:
    membership = unit.get("membership_evidence") or {}
    basis = membership.get("basis")
    if basis not in {"observed_input", "observed_output", "observed_resource", "inferred_carry_forward"}:
        return ["lacks qualified membership evidence"]
    operation = next((op for op in operations if op["operation_id"] == membership.get("last_observed_operation_id")), None)
    if operation is None:
        return ["has no matching observer operation"]
    if membership.get("pool_membership") == "recorded_delivery":
        observed_index = operation["operation_index"] + 1
        if membership.get("last_observed_state_id") != f"S{observed_index}" or observed_index > state_index:
            return ["has an invalid or future output observation boundary"]
        allowed = {ref["content_id"] for effect in operation.get("effects", [])
                   if effect.get("effect_type") == "add_information_to_agent" and effect.get("target_agent_id") == unit["agent_id"]
                   for content in effect.get("added_content", []) for ref in content.get("source_output_refs", [])}
        refs = membership.get("evidence_refs", [])
        if not refs or any(ref.get("content_id") not in allowed or ref.get("content_location") != "output" for ref in refs):
            return ["has no matching recorded output delivery to this agent"]
        if basis != "inferred_carry_forward" and (basis != "observed_output" or state_index != observed_index):
            return ["claims an output observation outside its recorded boundary"]
        return []
    if operation["actor"]["agent_id"] != unit["agent_id"]:
        return ["has no matching observer operation"]
    refs = membership.get("evidence_refs", [])
    if membership.get("pool_membership") == "tracked_resource":
        observed_index = operation["operation_index"] + 1
        accesses = [access for access in operation["external_accesses"] if access.get("status") == "completed" and access["resource_name"] == unit.get("resource_name")]
        if not refs or not any(refs == access.get("evidence_refs") for access in accesses):
            return ["has no matching resource observation"]
        direct_basis = "observed_resource"
    else:
        observed_index = operation["operation_index"]
        input_ids = {item["content_id"] for item in operation["input"]}
        if not refs or any(ref.get("content_id") not in input_ids for ref in refs):
            return ["has invalid observed input references"]
        direct_basis = "observed_input"
    if membership.get("last_observed_state_id") != f"S{observed_index}" or observed_index > state_index:
        return ["has an invalid or future observation boundary"]
    if basis != "inferred_carry_forward" and (basis != direct_basis or state_index != observed_index):
        return ["claims a direct observation outside its evidenced boundary"]
    return []
