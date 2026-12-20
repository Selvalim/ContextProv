from __future__ import annotations

from collections import Counter, defaultdict
from collections.abc import Sequence
from typing import Any

from .action_analysis import validate_action_analysis
from .actions import build_actions
from .common import LABELS, canonical_text, digest
from .observations import global_membership as qualified_global_membership
from .observations import membership_errors, qualified
from .resource_observation import unavailable_file_read_reason
from .source_inventory import UnitAnalysisError, is_context_item
from .source_inventory import item_trace_ids as source_item_trace_ids
from .state_validation import (
    global_identity,
    validate_authored_state_bindings,
    validate_state_evidence,
)
from .unit_analysis import UnitAnalysisIndex, input_coverage


class ValidationReport:
    def __init__(self) -> None:
        self.errors: list[dict[str, str]] = []
        self.warnings: list[dict[str, str]] = []
        self.metrics: dict[str, Any] = {}

    def error(self, check: str, message: str) -> None:
        self.errors.append({"check": check, "message": message})

    def warn(self, check: str, message: str) -> None:
        self.warnings.append({"check": check, "message": message})

    def as_dict(self) -> dict[str, Any]:
        return {
            "schema_version": "guide-quality-report-v0.2",
            "passed": not self.errors,
            "error_count": len(self.errors),
            "warning_count": len(self.warnings),
            "errors": self.errors,
            "warnings": self.warnings,
            "metrics": self.metrics,
        }


def _has_recovered_content(value: Any) -> bool:
    if value is None:
        return False
    if isinstance(value, str):
        return bool(value)
    if isinstance(value, (int, float, bool)):
        return True
    if isinstance(value, list):
        return any(_has_recovered_content(item) for item in value)
    if isinstance(value, dict):
        return any(_has_recovered_content(item) for item in value.values())
    return True


def validate_operations(normalized: dict[str, Any]) -> dict[str, Any]:
    return _validate(normalized)


def validate_states(normalized: dict[str, Any], state_data: dict[str, Any], unit_analysis: dict[str, Any]) -> dict[str, Any]:
    analysis = None
    analysis_error = None
    try:
        analysis = UnitAnalysisIndex(normalized, unit_analysis)
    except UnitAnalysisError as failure:
        analysis_error = str(failure)
    report = _validate(normalized, state_data, unit_index=analysis)
    if analysis_error is not None:
        report["errors"].append({"check": "unit_analysis", "message": analysis_error})
    elif analysis is not None and state_data.get("schema_version") == "state-reconstruction-v0.4":
        validate_authored_state_bindings(analysis, normalized, state_data, lambda check, message: report["errors"].append({"check": check, "message": message}))
    report["error_count"] = len(report["errors"])
    report["passed"] = not report["errors"]
    return report


def validate_dataset(normalized: dict[str, Any], state_data: dict[str, Any], action_data: dict[str, Any], action_analysis: dict[str, Any]) -> dict[str, Any]:
    return _validate(normalized, state_data, action_data, action_analysis)


def _stage_report(report: ValidationReport, normalized: dict[str, Any], states: Sequence[dict[str, Any]], scope: str, *, max_units: tuple[int, int] | None = None) -> dict[str, Any]:
    operations = normalized["operations"]
    if max_units is None:
        max_local_units = max_global_units = 0
        for state in states:
            max_local_units = max(max_local_units, sum(len(agent["information_units"]) for agent in state["agents"]))
            max_global_units = max(max_global_units, len(state["global"]["information_units"]))
        max_units = max_local_units, max_global_units
    report.metrics.update({
        "operation_count": len(operations), "state_count": len(states),
        "agent_count": len(normalized["agents"]),
        "operation_types": dict(Counter(op["operation_type"] for op in operations)),
        "operation_statuses": dict(Counter(op["status"] for op in operations)),
        "external_access_count": sum(len(op["external_accesses"]) for op in operations),
        "effect_count": sum(len(op["effects"]) for op in operations),
        "max_local_units": max_units[0],
        "max_global_units": max_units[1],
    })
    return {**report.as_dict(), "validation_scope": scope}


def _validate(normalized: dict[str, Any], state_data: dict[str, Any] | None = None, action_data: dict[str, Any] | None = None, action_analysis: dict[str, Any] | None = None, *, unit_index: UnitAnalysisIndex | None = None) -> dict[str, Any]:
    report = ValidationReport()
    action_analysis_errors = validate_action_analysis(normalized, action_analysis) if action_analysis is not None else []
    for error in action_analysis_errors:
        report.error("action_analysis", error)
    operations = normalized["operations"]
    states = state_data["states"] if state_data is not None else []
    if [operation["operation_id"] for operation in operations] != [f"O{index}" for index in range(len(operations))]:
        report.error("operation_ids", "Operation IDs are not contiguous from O0.")
    if state_data is not None:
        if len(states) != len(operations) + 1:
            report.error("state_count", f"Expected {len(operations) + 1} states, got {len(states)}.")
        if [state["state_id"] for state in states] != [f"S{index}" for index in range(len(states))]:
            report.error("state_ids", "State IDs are not contiguous from S0.")
    allowed_status = {"completed", "failed", "in_progress"}
    known_actors = {agent["agent_id"] for agent in normalized["agents"]} | {"HARNESS", "SYSTEM", "UNRESOLVED"}
    qualified_input = qualified(normalized)
    if qualified_input and normalized.get("source", {}).get("format") == "codex-rollout":
        allowed_status.add("unobserved")
    in_progress_ids = [
        operation["operation_id"]
        for operation in operations
        if operation["status"] == "in_progress"
    ]
    if in_progress_ids and in_progress_ids != [operations[-1]["operation_id"]]:
        report.error(
            "in_progress_position",
            "An in-progress operation must be unique and last; found "
            + ", ".join(in_progress_ids)
            + ".",
        )
    for operation in operations:
        if operation["actor"]["agent_id"] not in known_actors:
            report.error("actor_identity", f"{operation['operation_id']} has an unknown actor.")
        if operation["actor"]["agent_id"] == "UNRESOLVED" and operation["effects"]:
            report.error("unresolved_actor_effect", f"{operation['operation_id']} cannot assign effects to an unresolved actor.")
        ordering = operation.get("ordering") or {}
        predecessors = ordering.get("predecessor_operation_ids", [])
        preceding_ids = {value["operation_id"] for value in operations[:operation["operation_index"]]} if predecessors else set()
        for predecessor in predecessors:
            if predecessor not in preceding_ids:
                report.error("operation_dependency", f"{operation['operation_id']} has a missing or nonpreceding dependency {predecessor}.")
        if operation["status"] == "unobserved" and (
            operation["operation_type"] != "tool_call" or operation["output"] or operation["effects"]
        ):
            report.error("unobserved_result", "An unobserved tool result cannot establish effects.")
        if operation["status"] not in allowed_status:
            report.error("operation_status", f"{operation['operation_id']} has invalid status {operation['status']}.")
        if operation["status"] == "failed" and operation["failure"] is None:
            report.error("failure_reason", f"{operation['operation_id']} failed without failure information.")
        if operation["status"] != "failed" and operation["failure"] is not None:
            report.error("failure_reason", f"{operation['operation_id']} has failure information but is {operation['status']}.")
        if operation["operation_type"] == "model_call":
            assembly = operation.get("input_assembly") or {}
            if assembly.get("retained_pool_complete") is True and assembly.get("effective_input_complete") is not True:
                report.error("pool_coverage", f"{operation['operation_id']} cannot prove pool absence from incomplete input.")
            if qualified_input and assembly.get("retained_pool_complete") is True:
                report.error("pool_coverage", f"{operation['operation_id']} qualified input does not prove a complete retained pool.")
            if assembly.get("raw_request_mode") not in {"self_contained", "incremental_with_previous_response", "unknown"}:
                report.error("model_input_assembly", f"{operation['operation_id']} has no valid raw request mode.")
            effective_ids = assembly.get("effective_conversation_item_ids") or []
            represented_ids = {
                item.get("trace_content_id")
                for item in operation["input"]
                if item.get("trace_content_id")
            }
            if assembly.get("effective_input_complete"):
                if set(effective_ids) - represented_ids:
                    report.error("model_input_assembly", f"{operation['operation_id']} does not represent every effective conversation item.")
                represented_items = {
                    item.get("trace_content_id"): item
                    for item in operation["input"]
                    if item.get("trace_content_id")
                }
                empty_ids = [
                    item_id
                    for item_id in effective_ids
                    if item_id in represented_items
                    and not _has_recovered_content(represented_items[item_id].get("content"))
                ]
                if empty_ids:
                    report.error(
                        "model_input_assembly",
                        f"{operation['operation_id']} marks effective input complete but recovered empty content for {empty_ids}.",
                    )
            if assembly.get("raw_request_mode") == "incremental_with_previous_response" and not assembly.get("previous_response_id"):
                report.error("model_input_assembly", f"{operation['operation_id']} is incremental without previous_response_id.")
        expected_inputs = [f"{operation['operation_id']}I{index}" for index in range(len(operation["input"]))]
        expected_outputs = [f"{operation['operation_id']}O{index}" for index in range(len(operation["output"]))]
        if [item["content_id"] for item in operation["input"]] != expected_inputs:
            report.error("content_ids", f"{operation['operation_id']} input IDs are not contiguous.")
        if [item["content_id"] for item in operation["output"]] != expected_outputs:
            report.error("content_ids", f"{operation['operation_id']} output IDs are not contiguous.")
        for location, items in (("input", operation["input"]), ("output", operation["output"])):
            for item_index, item in enumerate(items):
                if item.get(f"{location}_id") != item["content_id"] or item.get("order") != item_index:
                    report.error("content_item_schema", f"{item['content_id']} has an inconsistent {location}_id/order.")
                if not item.get("carrier") or not item.get("source"):
                    report.error("content_item_schema", f"{item['content_id']} is missing carrier or source metadata.")
        effect_ids = [effect["effect_id"] for effect in operation["effects"]]
        if effect_ids != [f"{operation['operation_id']}E{index}" for index in range(len(effect_ids))]:
            report.error("effect_ids", f"{operation['operation_id']} effect IDs are not contiguous.")
        output_ids = {item["content_id"] for item in operation["output"]}
        for effect in operation["effects"]:
            if effect["effect_type"] == "add_information_to_agent":
                for content in effect.get("added_content", []):
                    for ref in content.get("source_output_refs", []):
                        if ref["content_id"] not in output_ids:
                            report.error("effect_output_ref", f"{effect['effect_id']} references missing output {ref['content_id']}.")
            elif effect["effect_type"] == "update_external_resource":
                resource_update = effect.get("resource_update")
                if not resource_update or not resource_update.get("resource_name") or resource_update.get("change_type") not in {"create", "modify", "delete", "rename"}:
                    report.error("resource_effect_schema", f"{effect['effect_id']} has an invalid resource_update.")
        successful_updates = {
            access["resource_name"]
            for access in operation["external_accesses"]
            if access.get("status") == "completed"
            and access["access_type"] in {"create", "update", "delete", "rename"}
        }
        effect_updates = {
            effect["resource_update"]["resource_name"]
            for effect in operation["effects"]
            if effect["effect_type"] == "update_external_resource"
        }
        if successful_updates != effect_updates:
            report.error("resource_effect_coverage", f"{operation['operation_id']} write accesses and resource effects disagree.")
        for access in operation["external_accesses"]:
            read_limitation = unavailable_file_read_reason(operation, access) if access.get("status") == "completed" else None
            if read_limitation is not None:
                report.warn("resource_read_unobserved", f"{access['access_id']}: {read_limitation}")
            if (
                access.get("resource_type") in {"url", "web_page", "api"}
                and (access.get("detail") or {}).get("result_available") is False
            ):
                report.warn(
                    "external_result_unavailable",
                    f"{access['access_id']} records a hosted web action whose returned content is absent from the raw trace.",
                )
        if operation["operation_type"] == "message_send":
            valid_receivers = {receiver.get("agent_id") for receiver in operation["receivers"] if receiver.get("agent_id")}
            receiver_effects = [effect for effect in operation["effects"] if effect["effect_type"] == "add_information_to_agent" and effect.get("target_agent_id") in valid_receivers]
            if operation["status"] == "failed" and receiver_effects:
                report.error("failed_message_effect", f"{operation['operation_id']} failed but updates a receiver.")
            if operation["status"] == "completed":
                effect_targets = {effect.get("target_agent_id") for effect in receiver_effects}
                if valid_receivers != effect_targets:
                    report.error("message_immediacy", f"{operation['operation_id']} receivers {valid_receivers} do not match immediate effects {effect_targets}.")

    if state_data is None:
        return _stage_report(report, normalized, [], "operations")

    if state_data.get("schema_version") != "state-reconstruction-v0.4":
        report.error("state_schema_version", "states.provenance.json must use state-reconstruction-v0.4.")
        return _stage_report(report, normalized, states, "operations_and_states")
    if state_data.get("run_id") != normalized.get("run_id"):
        report.error("state_run_id", "State and operation run IDs do not match.")
    validate_state_evidence(normalized, state_data, report.error, unit_index)

    if states:
        initial = states[0]
        for agent in initial["agents"]:
            if any(agent["changes_from_previous_state"].values()):
                report.error("initial_delta", f"{agent['agent_id']} has a non-empty S0 delta.")
        if any(initial["global"]["changes_from_previous_state"].values()):
            report.error("initial_global_delta", "S0 global delta is not empty.")
        if initial["links_from_previous_state"] or initial["global"]["provenance_links"]:
            report.error("initial_links", "S0 contains previous-state links.")

    max_local_units = max_global_units = 0
    activation_states_by_agent: dict[str, dict[str, Any]] = {}
    previous_state: dict[str, Any] | None = None
    previous_agents: dict[str, dict[str, Any]] = {}
    previous_local_ids: set[str] = set()
    for state_index, state in enumerate(states):
        max_local_units = max(max_local_units, sum(len(agent["information_units"]) for agent in state["agents"]))
        max_global_units = max(max_global_units, len(state["global"]["information_units"]))
        expected_link_ids = [
            f"{state['state_id']}-L{link_index}"
            for link_index in range(len(state["links_from_previous_state"]))
        ]
        observed_link_ids = [
            link["link_id"] for link in state["links_from_previous_state"]
        ]
        if observed_link_ids != expected_link_ids:
            report.error(
                "local_lineage_link_ids",
                f"{state['state_id']} local lineage link IDs must be unique, "
                "contiguous, and ordered from "
                f"{state['state_id']}-L0; observed {observed_link_ids[:10]}",
            )
        expected_after = f"O{state_index - 1}" if state_index else None
        expected_before = f"O{state_index}" if state_index < len(operations) else None
        if state["after_operation_id"] != expected_after or state["before_operation_id"] != expected_before:
            report.error("state_boundaries", f"{state['state_id']} has inconsistent before/after operation IDs.")
        if state["raw_content_coverage"]["uncovered_content_ids"] or state["raw_content_coverage"]["uncovered_spans"]:
            report.error("raw_coverage", f"{state['state_id']} has uncovered current content.")
        agents_by_id = {agent["agent_id"]: agent for agent in state["agents"]}
        if state_index < len(operations):
            operation = operations[state_index]
            actor = agents_by_id.get(operation["actor"]["agent_id"])
            if actor is not None:
                actual_coverage = input_coverage(operation, actor["information_units"])
                if actual_coverage["uncovered_content_ids"] or actual_coverage["uncovered_spans"]:
                    report.error("raw_coverage", f"{state['state_id']} saved unit content does not cover the independent input source: {actual_coverage['uncovered_content_ids'][:8]}.")
                if actual_coverage != state["raw_content_coverage"]:
                    report.error("raw_coverage_report", f"{state['state_id']} serialized coverage differs from independently recomputed coverage.")
        local_ids: set[str] = set()
        local_uid_count: Counter[str] = Counter()
        local_units_by_id: dict[str, dict[str, Any]] = {}
        for agent in state["agents"]:
            agent_local_ids: set[str] = set()
            if agent["information_units"]:
                activation_states_by_agent.setdefault(agent["agent_id"], state)
            for unit in agent["information_units"]:
                if qualified_input:
                    for error in membership_errors(unit, state_index, operations):
                        report.error("membership_evidence", f"{unit['state_unit_id']} {error}.")
                local_ids.add(unit["state_unit_id"])
                agent_local_ids.add(unit["state_unit_id"])
                local_uid_count[unit["state_unit_id"]] += 1
                local_units_by_id[unit["state_unit_id"]] = unit
                if unit["label"] not in LABELS:
                    report.error("unit_label", f"{unit['state_unit_id']} has invalid label {unit['label']}.")
                if not unit["raw_content_mappings"]:
                    report.error("raw_mapping", f"{unit['state_unit_id']} has no raw content mapping.")
                if unit["label"] in {"external_knowledge", "artifact"} and not unit.get("resource_name"):
                    report.error("resource_identity", f"{unit['state_unit_id']} is a resource unit without resource_name.")
                if unit.get("resource_name") and unit["label"] not in {"external_knowledge", "artifact"}:
                    report.error("resource_identity", f"{unit['state_unit_id']} has resource_name but is labeled {unit['label']}.")
                if unit["label"] == "tool" and not unit.get("tool_name"):
                    report.error("tool_identity", f"{unit['state_unit_id']} is a tool unit without tool_name.")
                if unit.get("tool_name") and unit["label"] != "tool":
                    report.error("tool_identity", f"{unit['state_unit_id']} has tool_name but is labeled {unit['label']}.")
            next_input = agent.get("next_operation_input")
            if next_input:
                operation = operations[state_index]
                expected_raw = [item["content_id"] for item in operation["input"]]
                if next_input["raw_input_content_ids"] != expected_raw:
                    report.error("local_to_input_raw", f"{state['state_id']} {agent['agent_id']} does not list the complete operation input IDs.")
                for mapping in next_input["local_to_input_mappings"]:
                    if mapping["source_local_state_unit_id"] not in agent_local_ids:
                        report.error("local_to_input_source", f"{mapping['mapping_id']} references a missing local unit.")
        if any(count != 1 for count in local_uid_count.values()):
            report.error("local_node_uniqueness", f"{state['state_id']} contains duplicate state-local node IDs.")
        mapped_local_ids = [local_id for mapping in state["global"]["global_to_local_mappings"] for local_id in mapping["local_state_unit_ids"]]
        mapped_counts = Counter(mapped_local_ids)
        if set(mapped_counts) != local_ids or any(count != 1 for count in mapped_counts.values()):
            report.error("global_local_totality", f"{state['state_id']} does not map every local unit exactly once.")
        global_ids = {unit["state_global_unit_id"] for unit in state["global"]["information_units"]}
        if {mapping["state_global_unit_id"] for mapping in state["global"]["global_to_local_mappings"]} != global_ids:
            report.error("global_mapping_totality", f"{state['state_id']} global mappings and units disagree.")
        global_units_by_id = {
            unit["state_global_unit_id"]: unit
            for unit in state["global"]["information_units"]
        }
        for mapping in state["global"]["global_to_local_mappings"]:
            global_unit = global_units_by_id[mapping["state_global_unit_id"]]
            if qualified_input and all(local_id in local_units_by_id for local_id in mapping["local_state_unit_ids"]):
                members = [local_units_by_id[local_id] for local_id in mapping["local_state_unit_ids"]]
                if global_unit.get("membership_evidence") != qualified_global_membership(members):
                    report.error("global_membership_evidence", f"{mapping['state_global_unit_id']} does not preserve local membership qualifications.")
            local_labels = {
                local_units_by_id[local_id]["label"]
                for local_id in mapping["local_state_unit_ids"]
            }
            if local_labels <= {"external_knowledge", "artifact"}:
                continue
            if local_labels != {global_unit["label"]}:
                report.error(
                    "global_role_consistency",
                    f"{mapping['state_global_unit_id']} mixes local roles "
                    f"{sorted(local_labels)} under {global_unit['label']}.",
                )

        if previous_state is not None:
            preceding_output_ids = {
                item["content_id"] for item in operations[state_index - 1]["output"]
            }
            links_by_target = defaultdict(list)
            for link in state["links_from_previous_state"]:
                links_by_target[link["target_state_unit_id"]].append(link)
                input_refs = link.get("source_input_refs", [])
                if input_refs:
                    observed = operations[state_index] if state_index < len(operations) else None
                    valid_input_ids = {item["content_id"] for item in observed["input"]} if observed else set()
                    target = local_units_by_id.get(link["target_state_unit_id"])
                    target_mappings = {canonical_text(ref) for ref in target.get("raw_content_mappings", [])} if target else set()
                    if (
                        link.get("change_basis") != "input_observation"
                        or not observed
                        or link.get("observed_in_operation_id") != observed["operation_id"]
                        or not target
                        or target["agent_id"] != observed["actor"]["agent_id"]
                        or any(ref.get("content_id") not in valid_input_ids or canonical_text(ref) not in target_mappings for ref in input_refs)
                    ):
                        report.error("input_observation_source", f"{link['link_id']} has invalid first-observation references.")
                if link["relation"] == "observed_in_input" and not input_refs:
                    report.error("input_observation_source", f"{link['link_id']} lacks its observed input references.")
                if link["relation"] == "observed_in_input":
                    target = local_units_by_id.get(link["target_state_unit_id"])
                    if target and (target.get("created_by_operation_id") is not None or target["first_seen_state_id"] != state["state_id"]):
                        report.error("input_observation_source", f"{link['link_id']} assigns a creator or an earlier boundary to a first observation.")
                missing_sources = set(link.get("source_state_unit_ids", [])) - previous_local_ids
                if missing_sources:
                    report.error(
                        "unit_lineage_source",
                        f"{link['link_id']} references source units absent from "
                        f"{previous_state['state_id']}: {sorted(missing_sources)}.",
                    )
                invalid_output_refs = {
                    ref.get("content_id")
                    for ref in link.get("source_output_refs", [])
                    if ref.get("content_id") not in preceding_output_ids
                }
                if invalid_output_refs:
                    report.error(
                        "unit_lineage_source",
                        f"{link['link_id']} references outputs not produced by "
                        f"{operations[state_index - 1]['operation_id']}: "
                        f"{sorted(invalid_output_refs)}.",
                    )
                if link["target_state_unit_id"] not in local_ids:
                    report.error(
                        "unit_lineage_target",
                        f"{link['link_id']} targets missing current unit "
                        f"{link['target_state_unit_id']}.",
                    )
            for agent in state["agents"]:
                current_ids = {unit["state_unit_id"] for unit in agent["information_units"]}
                changes = agent["changes_from_previous_state"]
                classified_current = set(changes["unchanged_unit_ids"] + changes["modified_unit_ids"] + changes["added_unit_ids"])
                if current_ids != classified_current:
                    report.error("local_delta_partition", f"{state['state_id']} {agent['agent_id']} delta does not partition current units.")
                previous_agent = previous_agents.get(agent["agent_id"])
                is_first_assembly = (
                    previous_agent is None
                    or not previous_agent["information_units"]
                )
                for unit_id in current_ids:
                    links = links_by_target.get(unit_id, [])
                    if not links:
                        report.error("unit_lineage", f"{unit_id} has no provenance link.")
                    elif not is_first_assembly and not any(link["source_state_unit_ids"] or link["source_output_refs"] or link.get("source_input_refs") for link in links):
                        report.error("unit_lineage", f"{unit_id} has no concrete provenance source.")
        previous_state = state
        previous_agents = agents_by_id
        previous_local_ids = local_ids

    # Equivalent current information must retain Global continuity. An authored
    # version-key change may legitimately split a formerly shared Global unit,
    # even when its raw wording happens to be byte-for-byte unchanged.
    def global_uid_by_local_uid(state: dict[str, Any]) -> dict[str, str]:
        global_units = {
            unit["state_global_unit_id"]: unit["global_unit_id"]
            for unit in state["global"]["information_units"]
        }
        result: dict[str, str] = {}
        for mapping in state["global"]["global_to_local_mappings"]:
            global_uid = global_units[mapping["state_global_unit_id"]]
            for local_state_unit_id in mapping["local_state_unit_ids"]:
                result[local_state_unit_id[local_state_unit_id.index("A"):]] = global_uid
        return result

    previous_global_by_local: dict[str, str] = {}
    previous_agents = {}
    continuity_states = states if len(states) > 1 else ()
    for current_state in continuity_states:
        current_global_by_local = global_uid_by_local_uid(current_state)
        for current_agent in current_state["agents"]:
            previous_agent = previous_agents.get(current_agent["agent_id"])
            if not previous_agent:
                continue
            previous_units = {
                unit["unit_id"]: unit for unit in previous_agent["information_units"]
            }
            for current_unit in current_agent["information_units"]:
                previous_unit = previous_units.get(current_unit["unit_id"])
                if not previous_unit:
                    continue
                if (
                    previous_unit["label"] != current_unit["label"]
                    or previous_unit["content"] != current_unit["content"]
                    or global_identity(previous_unit) != global_identity(current_unit)
                ):
                    continue
                previous_global_uid = previous_global_by_local.get(current_unit["unit_id"])
                current_global_uid = current_global_by_local.get(current_unit["unit_id"])
                if previous_global_uid != current_global_uid:
                    report.error(
                        "stable_global_identity",
                        f"{current_state['state_id']}{current_unit['unit_id']} "
                        f"moves from {previous_global_uid} to {current_global_uid} "
                        "without a local role/content or Global version-key change.",
                    )
        previous_global_by_local = current_global_by_local
        previous_agents = {
            agent["agent_id"]: agent for agent in current_state["agents"]
        }

    # Resource state is advanced only by explicit resource effects. A modify
    # or rename is shared external state: every agent already tracking that
    # resource must keep its own local UID, become modified, and link back to
    # its own previous-state resource unit.
    for operation in operations:
        if operation["status"] != "completed":
            continue
        before_state = states[operation["operation_index"]]
        after_state = states[operation["operation_index"] + 1]
        before_agents = {
            agent["agent_id"]: agent for agent in before_state["agents"]
        }
        after_agents = {
            agent["agent_id"]: agent for agent in after_state["agents"]
        }
        links_by_target = {
            link["target_state_unit_id"]: link
            for link in after_state["links_from_previous_state"]
        }
        resource_effects = [
            effect
            for effect in operation.get("effects", [])
            if effect.get("effect_type") == "update_external_resource"
        ]
        authorized_resource_names = {
            name
            for effect in resource_effects
            for name in (
                (effect.get("resource_update") or {}).get("resource_name"),
                (effect.get("resource_update") or {}).get("old_name"),
                (effect.get("resource_update") or {}).get("new_name"),
            )
            if name
        }

        for agent_id, before_agent in before_agents.items():
            after_agent = after_agents.get(agent_id)
            if not after_agent:
                continue
            current_by_uid = {
                unit["unit_id"]: unit for unit in after_agent["information_units"]
            }
            for previous_unit in before_agent["information_units"]:
                previous_name = previous_unit.get("resource_name")
                if not previous_name:
                    continue
                current_unit = current_by_uid.get(previous_unit["unit_id"])
                if current_unit is None:
                    if previous_name not in authorized_resource_names:
                        report.error(
                            "resource_effect_authority",
                            f"{operation['operation_id']} removes {agent_id}'s "
                            f"{previous_name} without a resource effect.",
                        )
                    continue
                changed = (
                    current_unit["label"] != previous_unit["label"]
                    or canonical_text(current_unit["content"])
                    != canonical_text(previous_unit["content"])
                    or current_unit.get("resource_name") != previous_name
                )
                current_name = current_unit.get("resource_name")
                if (
                    changed
                    and previous_name not in authorized_resource_names
                    and current_name not in authorized_resource_names
                ):
                    report.error(
                        "resource_effect_authority",
                        f"{operation['operation_id']} changes {agent_id}'s "
                        f"tracked resource {previous_name} without a resource effect.",
                    )

        def resource_unit(
            agents: dict[str, dict[str, Any]],
            agent_id: str,
            resource_name: str,
        ) -> dict[str, Any] | None:
            agent = agents.get(agent_id)
            if not agent:
                return None
            return next(
                (
                    unit
                    for unit in agent["information_units"]
                    if unit.get("resource_name") == resource_name
                ),
                None,
            )

        for effect in resource_effects:
            update = effect.get("resource_update") or {}
            change_type = update.get("change_type")
            resource_name = update.get("resource_name")
            if not resource_name:
                continue
            old_name = update.get("old_name") or resource_name
            new_name = update.get("new_name") or resource_name
            tracker_ids = {
                agent_id
                for agent_id in before_agents
                if resource_unit(before_agents, agent_id, old_name)
            }

            if change_type == "create":
                actor_id = operation["actor"]["agent_id"]
                created = resource_unit(after_agents, actor_id, new_name)
                if not created or created["label"] != "artifact":
                    report.error(
                        "resource_effect_propagation",
                        f"{operation['operation_id']} does not create {new_name} "
                        f"as an artifact for actor {actor_id}.",
                    )
                for agent_id in set(after_agents) - {actor_id}:
                    if (
                        not resource_unit(before_agents, agent_id, new_name)
                        and resource_unit(after_agents, agent_id, new_name)
                    ):
                        report.error(
                            "resource_effect_propagation",
                            f"{operation['operation_id']} creation gives {new_name} "
                            f"to untracking agent {agent_id}.",
                        )
                continue

            if change_type == "delete":
                for agent_id in tracker_ids:
                    if resource_unit(after_agents, agent_id, old_name):
                        report.error(
                            "resource_effect_propagation",
                            f"{operation['operation_id']} leaves deleted resource "
                            f"{old_name} in {agent_id}.",
                        )
                continue

            if change_type not in {"modify", "rename"}:
                continue
            actor_id = operation["actor"]["agent_id"]
            expected_ids = tracker_ids | ({actor_id} if actor_id in after_agents else set())
            for agent_id in expected_ids:
                previous_unit = resource_unit(before_agents, agent_id, old_name)
                current_unit = resource_unit(after_agents, agent_id, new_name)
                if not current_unit or current_unit["label"] != "artifact":
                    report.error(
                        "resource_effect_propagation",
                        f"{operation['operation_id']} does not propagate {new_name} "
                        f"to tracker {agent_id}.",
                    )
                    continue
                after_agent = after_agents[agent_id]
                if previous_unit is None:
                    if current_unit["state_unit_id"] not in after_agent["changes_from_previous_state"]["added_unit_ids"]:
                        report.error(
                            "resource_effect_propagation",
                            f"{operation['operation_id']} does not add newly tracked "
                            f"resource {new_name} for actor {agent_id}.",
                        )
                    continue
                if current_unit["unit_id"] != previous_unit["unit_id"]:
                    report.error(
                        "resource_effect_propagation",
                        f"{operation['operation_id']} changes {agent_id}'s UID for "
                        f"{old_name}.",
                    )
                if current_unit["state_unit_id"] not in after_agent["changes_from_previous_state"]["modified_unit_ids"]:
                    report.error(
                        "resource_effect_propagation",
                        f"{operation['operation_id']} does not mark {agent_id}'s "
                        f"{new_name} unit modified.",
                    )
                link = links_by_target.get(current_unit["state_unit_id"])
                expected_source = previous_unit["state_unit_id"]
                if (
                    not link
                    or link.get("relation") != "modified"
                    or link.get("source_state_unit_ids") != [expected_source]
                ):
                    report.error(
                        "resource_effect_propagation",
                        f"{operation['operation_id']} does not link {agent_id}'s "
                        f"{new_name} unit to its own previous unit {expected_source}.",
                    )

    # A first complete model request is often the trace's first observation of
    # context that the harness installed when the agent was activated. Verify
    # that this evidence has been reconstructed at the activation state rather
    # than emitted as a false unit burst immediately before the model call.
    first_model_by_agent: dict[str, dict[str, Any]] = {}
    for operation in operations:
        agent_id = operation["actor"]["agent_id"]
        if (
            operation["operation_type"] == "model_call"
            and agent_id not in first_model_by_agent
        ):
            first_model_by_agent[agent_id] = operation

    def item_trace_ids(item: dict[str, Any]) -> set[str]:
        values = set(item.get("trace_content_ids") or [])
        if item.get("trace_content_id"):
            values.add(item["trace_content_id"])
        return values

    for agent_id, first_model in first_model_by_agent.items():
        if qualified_input:
            continue
        assembly = first_model.get("input_assembly") or {}
        if assembly.get("effective_input_complete") is not True:
            continue
        activation_state = activation_states_by_agent.get(agent_id)
        if not activation_state:
            continue
        activation_index = activation_state["state_index"]
        first_model_index = first_model["operation_index"]
        if activation_index >= first_model_index:
            continue

        later_delivery_trace_ids: set[str] = set()
        for operation in operations[activation_index:first_model_index]:
            output_by_id = {
                item["content_id"]: item for item in operation["output"]
            }
            for effect in operation.get("effects", []):
                if (
                    effect.get("effect_type") != "add_information_to_agent"
                    or effect.get("target_agent_id") != agent_id
                ):
                    continue
                for content in effect.get("added_content", []):
                    for source_ref in content.get("source_output_refs", []):
                        output_item = output_by_id.get(source_ref.get("content_id"))
                        if output_item:
                            later_delivery_trace_ids.update(
                                item_trace_ids(output_item)
                            )

        required_initial_content_ids: set[str] = set()
        for item in first_model["input"]:
            if not is_context_item(item) or set(source_item_trace_ids(item)) & later_delivery_trace_ids:
                continue
            if item.get("content") is not None and str(item["content"]).strip():
                required_initial_content_ids.add(item["content_id"])

        activation_agent = next(
            agent
            for agent in activation_state["agents"]
            if agent["agent_id"] == agent_id
        )
        activation_content_ids = {
            mapping["content_id"]
            for unit in activation_agent["information_units"]
            for mapping in unit["raw_content_mappings"]
        }
        missing = sorted(required_initial_content_ids - activation_content_ids)
        if missing:
            report.error(
                "initial_context_observation_delay",
                f"{agent_id} first complete model context is missing from "
                f"activation state {activation_state['state_id']}: {missing}.",
            )

    if action_data is None:
        return _stage_report(report, normalized, states, "operations_and_states", max_units=(max_local_units, max_global_units))

    expected_action_keys = {
        "schema_version",
        "run_id",
        "analysis_schema_version",
        "analysis_fingerprint",
        "segmentation_policy",
        "agent_actions",
        "global_actions",
        "plan_versions",
    }
    if set(action_data) != expected_action_keys:
        report.error(
            "action_document_fields",
            "actions.provenance.json must contain exactly the v0.4 fields; "
            f"found {sorted(action_data)}.",
        )
    if action_data.get("schema_version") != "action-aggregation-v0.4":
        report.error(
            "action_schema_version",
            "actions.provenance.json must use action-aggregation-v0.4.",
        )
    if action_data.get("run_id") != normalized.get("run_id"):
        report.error("action_run_id", "Action and operation run IDs do not match.")
    if action_data.get("analysis_schema_version") != action_analysis.get("schema_version"):
        report.error(
            "action_analysis_schema",
            "The materialized action document does not identify its source analysis schema.",
        )
    if action_data.get("analysis_fingerprint") != digest(action_analysis, length=32):
        report.error(
            "action_analysis_fingerprint",
            "The materialized action document does not match action_analysis.json.",
        )
    if action_data.get("plan_versions") != action_analysis.get("plan_versions"):
        report.error(
            "action_plan_materialization",
            "Materialized plan_versions differ from action_analysis.json.",
        )
    if not action_analysis_errors:
        expected_action_data = build_actions(normalized, state_data, action_analysis)
        if action_data != expected_action_data:
            report.error(
                "action_deterministic_materialization",
                "actions.provenance.json differs from the canonical materialization of action_analysis.json.",
            )

    agent_actions = action_data.get("agent_actions", [])
    global_actions = action_data.get("global_actions", [])
    analyzed_agent_actions = action_analysis.get("agent_actions", [])
    analyzed_global_actions = action_analysis.get("global_actions", [])
    if [action.get("action_id") for action in agent_actions] != [
        action.get("action_id") for action in analyzed_agent_actions
    ]:
        report.error(
            "agent_action_materialization",
            "Materialized AgentAction IDs differ from action_analysis.json.",
        )
    if [action.get("global_action_id") for action in global_actions] != [
        action.get("global_action_id") for action in analyzed_global_actions
    ]:
        report.error(
            "global_action_materialization",
            "Materialized GlobalAction IDs differ from action_analysis.json.",
        )
    for action, analyzed in zip(agent_actions, analyzed_agent_actions):
        expected_values = {
            "operation_ids": analyzed.get("operation_ids"),
            "purpose": analyzed.get("goal"),
            "expected_outcome": analyzed.get("expected_outcome"),
            "status": analyzed.get("status"),
            "outcome": analyzed.get("outcome"),
            "outcome_evidence_operation_ids": analyzed.get(
                "outcome_evidence_operation_ids"
            ),
            "boundary_before": analyzed.get("boundary_before"),
            "continuation_of_action_id": analyzed.get(
                "continuation_of_action_id"
            ),
            "same_action_triggers": analyzed.get("same_action_triggers"),
        }
        for field, expected in expected_values.items():
            if action.get(field) != expected:
                report.error(
                    "agent_action_materialization",
                    f"{action.get('action_id')} field {field} differs from action_analysis.json.",
                )
    for global_action, analyzed in zip(global_actions, analyzed_global_actions):
        expected_values = {
            "member_action_ids": analyzed.get("member_action_ids"),
            "purpose": analyzed.get("motive"),
            "status": analyzed.get("status"),
            "outcome": analyzed.get("outcome"),
            "outcome_evidence_operation_ids": analyzed.get(
                "outcome_evidence_operation_ids"
            ),
            "boundary_before": analyzed.get("boundary_before"),
            "continuation_of_global_action_id": analyzed.get(
                "continuation_of_global_action_id"
            ),
        }
        for field, expected in expected_values.items():
            if global_action.get(field) != expected:
                report.error(
                    "global_action_materialization",
                    f"{global_action.get('global_action_id')} field {field} differs from action_analysis.json.",
                )
    agent_action_by_id = {
        action["action_id"]: action for action in agent_actions
    }
    action_operation_ids: dict[str, list[str]] = defaultdict(list)
    for action in agent_actions:
        for operation_id in action["operation_ids"]:
            action_operation_ids[action["agent_id"]].append(operation_id)
            operation = operations[int(operation_id[1:])]
            if operation["actor"]["agent_id"] != action["agent_id"]:
                report.error("action_membership", f"{action['action_id']} contains another agent's {operation_id}.")
    for agent in normalized["agents"]:
        expected = [operation["operation_id"] for operation in operations if operation["actor"]["agent_id"] == agent["agent_id"]]
        if action_operation_ids[agent["agent_id"]] != expected:
            report.error("action_coverage", f"Actions do not cover {agent['agent_id']} operations exactly once in order.")

    global_membership: dict[str, list[str]] = defaultdict(list)
    global_operation_ids: list[str] = []
    for global_action in global_actions:
        member_actions = []
        for action_id in global_action["member_action_ids"]:
            global_membership[action_id].append(global_action["global_action_id"])
            action = agent_action_by_id.get(action_id)
            if action is None:
                report.error(
                    "global_action_membership",
                    f"{global_action['global_action_id']} references unknown {action_id}.",
                )
                continue
            member_actions.append(action)
        expected_operation_ids = sorted(
            {
                operation_id
                for action in member_actions
                for operation_id in action["operation_ids"]
            },
            key=lambda operation_id: int(operation_id[1:]),
        )
        if global_action["operation_ids"] != expected_operation_ids:
            report.error(
                "global_action_operations",
                f"{global_action['global_action_id']} operation_ids are not the ordered union of its agent actions.",
            )
        expected_agent_ids = list(
            dict.fromkeys(action["agent_id"] for action in member_actions)
        )
        if global_action["participating_agent_ids"] != expected_agent_ids:
            report.error(
                "global_action_agents",
                f"{global_action['global_action_id']} participating_agent_ids do not match its members.",
            )
        if expected_operation_ids:
            if global_action["start_operation_id"] != expected_operation_ids[0]:
                report.error(
                    "global_action_interval",
                    f"{global_action['global_action_id']} has an incorrect start operation.",
                )
            if global_action["end_operation_id"] != expected_operation_ids[-1]:
                report.error(
                    "global_action_interval",
                    f"{global_action['global_action_id']} has an incorrect end operation.",
                )
        expected_effects = [
            {"source_operation_id": operation_id, **effect}
            for operation_id in expected_operation_ids
            for effect in operations[int(operation_id[1:])].get("effects", [])
        ]
        if global_action["action_effects"] != expected_effects:
            report.error(
                "global_action_effects",
                f"{global_action['global_action_id']} does not preserve the ordered effects of its operations.",
            )
        start_state = states[int(global_action["start_state_id"][1:])]
        start_global_goals = {
            unit["global_unit_id"]
            for unit in start_state["global"]["information_units"]
            if unit["label"] == "goal"
        }
        unknown_goal_ids = sorted(
            set(global_action["global_goal_unit_ids"]) - start_global_goals
        )
        if unknown_goal_ids:
            report.error(
                "global_action_goals",
                f"{global_action['global_action_id']} references goals absent from its start state: {unknown_goal_ids}.",
            )
        global_operation_ids.extend(global_action["operation_ids"])
    for action in agent_actions:
        memberships = global_membership.get(action["action_id"], [])
        if len(memberships) != 1:
            report.error(
                "global_action_coverage",
                f"{action['action_id']} belongs to {len(memberships)} global actions instead of exactly one.",
            )
    expected_global_operation_ids = [
        operation["operation_id"]
        for operation in operations
        if operation["actor"]["agent_id"].startswith("A")
    ]
    if sorted(global_operation_ids, key=lambda operation_id: int(operation_id[1:])) != expected_global_operation_ids:
        report.error(
            "global_action_operation_coverage",
            "Global actions do not cover every real-agent operation exactly once.",
        )
    report.metrics = {
        "operation_count": len(operations),
        "state_count": len(states),
        "agent_count": len(normalized["agents"]),
        "action_count": len(agent_actions) + len(global_actions),
        "agent_action_count": len(agent_actions),
        "global_action_count": len(global_actions),
        "operation_types": dict(Counter(operation["operation_type"] for operation in operations)),
        "operation_statuses": dict(Counter(operation["status"] for operation in operations)),
        "message_subtypes": dict(Counter(operation["operation_subtype"] for operation in operations if operation["operation_type"] == "message_send")),
        "external_access_count": sum(len(operation["external_accesses"]) for operation in operations),
        "effect_count": sum(len(operation["effects"]) for operation in operations),
        "max_local_units": max_local_units,
        "max_global_units": max_global_units,
    }
    return _stage_report(report, normalized, states, "complete", max_units=(max_local_units, max_global_units))
