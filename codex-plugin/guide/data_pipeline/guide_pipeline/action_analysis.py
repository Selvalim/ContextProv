from __future__ import annotations

import re
from collections import defaultdict
from typing import Any


ACTION_ANALYSIS_SCHEMA_VERSION = "action-analysis-v0.1"
ACTION_STATUSES = {"completed", "failed", "in-progress", "abandoned"}
AGENT_BOUNDARY_REASONS = {
    "initial",
    "spawn",
    "new_subgoal",
    "new_delegation",
    "completed_then_new",
    "failed_then_new",
    "abandoned_then_new",
    "resumed_subgoal",
    "global_motive_change",
}
GLOBAL_BOUNDARY_REASONS = {"initial", "global_motive_change"}
SAME_ACTION_TRIGGER_REASONS = {
    "supplemental_instruction",
    "feedback",
    "handoff",
    "retry_request",
}
PLAN_SOURCE_TYPES = {"user_instruction", "agent_authored", "inferred"}
UNOBSERVED_REASONS = {"not_started", "skipped", "superseded", "unresolved"}


class ActionAnalysisValidationError(ValueError):
    def __init__(self, errors: list[str]) -> None:
        self.errors = errors
        super().__init__(errors[0] if errors else "Invalid action analysis.")


def _operation_index(operation_id: str) -> int:
    return int(operation_id[1:])


def _is_non_empty_string(value: Any) -> bool:
    return isinstance(value, str) and bool(value.strip())


def _semantic_text(value: Any) -> str:
    return re.sub(r"\s+", " ", value.strip()) if isinstance(value, str) else ""


def _plan_intention_signature(plan: dict[str, Any]) -> tuple[Any, ...]:
    """Return intended work only, excluding IDs, evidence, and realization."""
    signature: list[Any] = []
    for planned in plan.get("planned_actions", []):
        if not isinstance(planned, dict):
            continue
        owner = planned.get("intended_owner")
        if isinstance(owner, dict) and owner.get("type") == "agents":
            owner_signature: Any = (
                "agents",
                tuple(
                    sorted(
                        value
                        for value in owner.get("agent_ids", [])
                        if isinstance(value, str)
                    )
                ),
            )
        elif isinstance(owner, dict) and owner.get("type") == "unassigned":
            owner_signature = ("unassigned",)
        else:
            owner_signature = ("invalid",)
        signature.append(
            (
                _semantic_text(planned.get("goal")),
                _semantic_text(planned.get("expected_outcome")),
                owner_signature,
            )
        )
    return tuple(signature)


def _expect_object(value: Any, path: str, errors: list[str]) -> dict[str, Any] | None:
    if not isinstance(value, dict):
        errors.append(f"{path} must be an object.")
        return None
    return value


def _expect_array(value: Any, path: str, errors: list[str]) -> list[Any] | None:
    if not isinstance(value, list):
        errors.append(f"{path} must be an array.")
        return None
    return value


def _expect_exact_keys(
    value: dict[str, Any],
    required: set[str],
    path: str,
    errors: list[str],
) -> None:
    missing = sorted(required - set(value))
    extra = sorted(set(value) - required)
    if missing:
        errors.append(f"{path} is missing required fields: {', '.join(missing)}.")
    if extra:
        errors.append(f"{path} contains unsupported fields: {', '.join(extra)}.")


def _require_text(value: Any, path: str, errors: list[str]) -> None:
    if not _is_non_empty_string(value):
        errors.append(f"{path} must be a non-empty string.")


def _validate_operation_ids(
    value: Any,
    path: str,
    operation_by_id: dict[str, dict[str, Any]],
    errors: list[str],
    *,
    allow_empty: bool = False,
) -> list[str]:
    values = _expect_array(value, path, errors)
    if values is None:
        return []
    if not values and not allow_empty:
        errors.append(f"{path} must contain at least one operation ID.")
    result: list[str] = []
    seen: set[str] = set()
    for index, operation_id in enumerate(values):
        item_path = f"{path}[{index}]"
        if not isinstance(operation_id, str):
            errors.append(f"{item_path} must be an operation ID string.")
            continue
        if operation_id not in operation_by_id:
            errors.append(f"{item_path} references unknown operation {operation_id}.")
            continue
        if operation_id in seen:
            errors.append(f"{item_path} duplicates {operation_id}.")
            continue
        seen.add(operation_id)
        result.append(operation_id)
    indexes = [_operation_index(operation_id) for operation_id in result]
    if indexes != sorted(indexes):
        errors.append(f"{path} must be ordered by operation_index.")
    return result


def _validate_status(
    value: dict[str, Any],
    path: str,
    operation_by_id: dict[str, dict[str, Any]],
    errors: list[str],
) -> None:
    status = value.get("status")
    if status not in ACTION_STATUSES:
        errors.append(
            f"{path}.status must be one of {', '.join(sorted(ACTION_STATUSES))}."
        )
    outcome = value.get("outcome")
    if outcome is not None and not _is_non_empty_string(outcome):
        errors.append(f"{path}.outcome must be null or a non-empty string.")
    evidence = _validate_operation_ids(
        value.get("outcome_evidence_operation_ids"),
        f"{path}.outcome_evidence_operation_ids",
        operation_by_id,
        errors,
        allow_empty=True,
    )
    if status in {"completed", "failed", "abandoned"}:
        if not _is_non_empty_string(outcome):
            errors.append(f"{path}.outcome must explain a {status} result.")
        if not evidence:
            errors.append(
                f"{path}.outcome_evidence_operation_ids must support a {status} result."
            )


def _validate_boundary(
    value: Any,
    path: str,
    allowed_reasons: set[str],
    operation_by_id: dict[str, dict[str, Any]],
    errors: list[str],
) -> tuple[str | None, list[str]]:
    boundary = _expect_object(value, path, errors)
    if boundary is None:
        return None, []
    _expect_exact_keys(
        boundary,
        {"reason_type", "trigger_operation_ids", "explanation"},
        path,
        errors,
    )
    reason = boundary.get("reason_type")
    if reason not in allowed_reasons:
        errors.append(
            f"{path}.reason_type must be one of {', '.join(sorted(allowed_reasons))}."
        )
    trigger_ids = _validate_operation_ids(
        boundary.get("trigger_operation_ids"),
        f"{path}.trigger_operation_ids",
        operation_by_id,
        errors,
        allow_empty=True,
    )
    _require_text(boundary.get("explanation"), f"{path}.explanation", errors)
    if reason in {"spawn", "new_delegation", "global_motive_change"} and not trigger_ids:
        errors.append(f"{path}.trigger_operation_ids must support reason {reason}.")
    return reason if isinstance(reason, str) else None, trigger_ids


def _targets_agent(operation: dict[str, Any], agent_id: str) -> bool:
    return any(
        receiver.get("agent_id") == agent_id
        for receiver in operation.get("receivers", [])
    ) or any(
        effect.get("target_agent_id") == agent_id
        for effect in operation.get("effects", [])
    )


def validate_action_analysis(
    normalized: dict[str, Any],
    analysis: Any,
) -> list[str]:
    errors: list[str] = []
    document = _expect_object(analysis, "$", errors)
    if document is None:
        return errors
    _expect_exact_keys(
        document,
        {"schema_version", "run_id", "agent_actions", "global_actions", "plan_versions"},
        "$",
        errors,
    )
    if document.get("schema_version") != ACTION_ANALYSIS_SCHEMA_VERSION:
        errors.append(
            f"$.schema_version must equal {ACTION_ANALYSIS_SCHEMA_VERSION}; legacy action analysis is not accepted."
        )
    if document.get("run_id") != normalized.get("run_id"):
        errors.append("$.run_id must match operations.provenance.json.")

    operations = normalized.get("operations") or []
    operation_by_id = {
        operation["operation_id"]: operation
        for operation in operations
        if isinstance(operation, dict) and isinstance(operation.get("operation_id"), str)
    }
    known_agents = {
        agent["agent_id"]
        for agent in normalized.get("agents", [])
        if isinstance(agent, dict) and isinstance(agent.get("agent_id"), str)
    }

    raw_agent_actions = _expect_array(document.get("agent_actions"), "$.agent_actions", errors)
    agent_actions = raw_agent_actions or []
    if not agent_actions:
        errors.append("$.agent_actions must contain at least one observed AgentAction.")
    agent_action_by_id: dict[str, dict[str, Any]] = {}
    agent_action_operations: dict[str, list[str]] = {}
    actions_by_agent: dict[str, list[tuple[dict[str, Any], list[str], int]]] = defaultdict(list)
    action_start_indexes: list[int] = []
    coverage: dict[str, list[str]] = defaultdict(list)

    agent_action_keys = {
        "action_id",
        "agent_id",
        "operation_ids",
        "goal",
        "expected_outcome",
        "status",
        "outcome",
        "outcome_evidence_operation_ids",
        "boundary_before",
        "continuation_of_action_id",
        "same_action_triggers",
    }
    for index, raw_action in enumerate(agent_actions):
        path = f"$.agent_actions[{index}]"
        action = _expect_object(raw_action, path, errors)
        if action is None:
            continue
        _expect_exact_keys(action, agent_action_keys, path, errors)
        action_id = action.get("action_id")
        agent_id = action.get("agent_id")
        if not _is_non_empty_string(action_id):
            errors.append(f"{path}.action_id must be a non-empty string.")
        elif action_id in agent_action_by_id:
            errors.append(f"{path}.action_id duplicates {action_id}.")
        else:
            agent_action_by_id[action_id] = action
        if agent_id not in known_agents:
            errors.append(f"{path}.agent_id references unknown agent {agent_id}.")
        _require_text(action.get("goal"), f"{path}.goal", errors)
        _require_text(action.get("expected_outcome"), f"{path}.expected_outcome", errors)
        operation_ids = _validate_operation_ids(
            action.get("operation_ids"),
            f"{path}.operation_ids",
            operation_by_id,
            errors,
        )
        if operation_ids and isinstance(agent_id, str):
            action_start_indexes.append(_operation_index(operation_ids[0]))
            for operation_id in operation_ids:
                actor_id = operation_by_id[operation_id].get("actor", {}).get("agent_id")
                if actor_id != agent_id:
                    errors.append(
                        f"{path}.operation_ids contains {operation_id}, owned by {actor_id}, not {agent_id}."
                    )
                coverage[agent_id].append(operation_id)
            actions_by_agent[agent_id].append((action, operation_ids, index))
        if isinstance(action_id, str):
            agent_action_operations[action_id] = operation_ids
        _validate_status(action, path, operation_by_id, errors)
        reason, boundary_triggers = _validate_boundary(
            action.get("boundary_before"),
            f"{path}.boundary_before",
            AGENT_BOUNDARY_REASONS,
            operation_by_id,
            errors,
        )
        if operation_ids:
            first_index = _operation_index(operation_ids[0])
            for trigger_id in boundary_triggers:
                if _operation_index(trigger_id) >= first_index:
                    errors.append(
                        f"{path}.boundary_before.trigger_operation_ids must precede {operation_ids[0]}."
                    )
                elif isinstance(agent_id, str) and not _targets_agent(operation_by_id[trigger_id], agent_id):
                    errors.append(
                        f"{path}.boundary_before trigger {trigger_id} does not target {agent_id}."
                    )

        same_triggers = _expect_array(
            action.get("same_action_triggers"),
            f"{path}.same_action_triggers",
            errors,
        ) or []
        same_trigger_ids: set[str] = set()
        for trigger_index, raw_trigger in enumerate(same_triggers):
            trigger_path = f"{path}.same_action_triggers[{trigger_index}]"
            trigger = _expect_object(raw_trigger, trigger_path, errors)
            if trigger is None:
                continue
            _expect_exact_keys(
                trigger,
                {"reason_type", "trigger_operation_ids", "explanation"},
                trigger_path,
                errors,
            )
            trigger_reason = trigger.get("reason_type")
            if trigger_reason not in SAME_ACTION_TRIGGER_REASONS:
                errors.append(
                    f"{trigger_path}.reason_type must be one of {', '.join(sorted(SAME_ACTION_TRIGGER_REASONS))}."
                )
            trigger_ids = _validate_operation_ids(
                trigger.get("trigger_operation_ids"),
                f"{trigger_path}.trigger_operation_ids",
                operation_by_id,
                errors,
            )
            _require_text(trigger.get("explanation"), f"{trigger_path}.explanation", errors)
            for trigger_id in trigger_ids:
                if trigger_id in same_trigger_ids:
                    errors.append(f"{trigger_path} repeats same-action trigger {trigger_id}.")
                same_trigger_ids.add(trigger_id)
                if trigger_id in boundary_triggers:
                    errors.append(
                        f"{trigger_path} cannot reuse boundary trigger {trigger_id}."
                    )
                if operation_ids:
                    trigger_operation_index = _operation_index(trigger_id)
                    first_index = _operation_index(operation_ids[0])
                    last_index = _operation_index(operation_ids[-1])
                    if not first_index < trigger_operation_index < last_index:
                        errors.append(
                            f"{trigger_path} trigger {trigger_id} must occur inside the action interval and before later owned work."
                        )
                    elif not any(
                        _operation_index(operation_id) > trigger_operation_index
                        for operation_id in operation_ids
                    ):
                        errors.append(
                            f"{trigger_path} trigger {trigger_id} has no later operation in the action."
                        )
                if isinstance(agent_id, str) and not _targets_agent(operation_by_id[trigger_id], agent_id):
                    errors.append(f"{trigger_path} trigger {trigger_id} does not target {agent_id}.")
        if reason == "initial" and boundary_triggers:
            errors.append(f"{path}.boundary_before initial actions cannot have trigger operations.")

    if action_start_indexes != sorted(action_start_indexes):
        errors.append("$.agent_actions must be ordered by their first operation_index.")

    for agent_id in sorted(known_agents):
        entries = sorted(
            actions_by_agent.get(agent_id, []),
            key=lambda entry: _operation_index(entry[1][0]) if entry[1] else 10**12,
        )
        previous_last = -1
        for action_index, (action, operation_ids, source_index) in enumerate(entries):
            path = f"$.agent_actions[{source_index}]"
            expected_action_id = f"{agent_id}AC{action_index}"
            if action.get("action_id") != expected_action_id:
                errors.append(
                    f"{path}.action_id must be {expected_action_id} for canonical agent-local order."
                )
            if operation_ids:
                first_index = _operation_index(operation_ids[0])
                last_index = _operation_index(operation_ids[-1])
                if first_index <= previous_last:
                    errors.append(f"{path}.operation_ids interleave with an earlier {agent_id} action.")
                previous_last = last_index
            reason = (action.get("boundary_before") or {}).get("reason_type")
            if action_index == 0 and reason not in {"initial", "spawn"}:
                errors.append(f"{path}.boundary_before must use initial or spawn for the first action.")
            if action_index > 0 and reason in {"initial", "spawn"}:
                errors.append(f"{path}.boundary_before cannot use {reason} after the first action.")
            if action_index > 0:
                previous_action = entries[action_index - 1][0]
                required_previous_status = {
                    "completed_then_new": "completed",
                    "failed_then_new": "failed",
                    "abandoned_then_new": "abandoned",
                }.get(reason)
                if (
                    required_previous_status is not None
                    and previous_action.get("status") != required_previous_status
                ):
                    errors.append(
                        f"{path}.boundary_before reason {reason} requires the preceding "
                        f"{agent_id} action to be {required_previous_status}."
                    )
            continuation_id = action.get("continuation_of_action_id")
            if reason == "resumed_subgoal" and continuation_id is None:
                errors.append(
                    f"{path}.continuation_of_action_id must identify the resumed action."
                )
            if continuation_id is not None and reason != "resumed_subgoal":
                errors.append(
                    f"{path}.boundary_before.reason_type must be resumed_subgoal when continuation_of_action_id is set."
                )
            if continuation_id is not None:
                continued = agent_action_by_id.get(continuation_id)
                if continued is None:
                    errors.append(f"{path}.continuation_of_action_id references unknown {continuation_id}.")
                elif continued.get("agent_id") != agent_id:
                    errors.append(f"{path}.continuation_of_action_id must reference the same agent.")
                elif continuation_id == action.get("action_id"):
                    errors.append(f"{path}.continuation_of_action_id cannot reference itself.")
                else:
                    continued_ids = agent_action_operations.get(continuation_id) or []
                    if continued_ids and operation_ids and _operation_index(continued_ids[-1]) >= _operation_index(operation_ids[0]):
                        errors.append(f"{path}.continuation_of_action_id must reference an earlier action.")
                    elif (
                        continued_ids
                        and operation_ids
                        and _operation_index(operation_ids[0])
                        == _operation_index(continued_ids[-1]) + 1
                    ):
                        errors.append(
                            f"{path}.continuation_of_action_id requires intervening trace work before resumption."
                        )

        expected = [
            operation["operation_id"]
            for operation in operations
            if operation.get("actor", {}).get("agent_id") == agent_id
        ]
        if coverage.get(agent_id, []) != expected:
            errors.append(
                f"$.agent_actions do not cover {agent_id} operations exactly once in order."
            )

    raw_global_actions = _expect_array(document.get("global_actions"), "$.global_actions", errors)
    global_actions = raw_global_actions or []
    if agent_actions and not global_actions:
        errors.append("$.global_actions must contain at least one Activity-level GlobalAction.")
    global_action_by_id: dict[str, dict[str, Any]] = {}
    action_to_global: dict[str, str] = {}
    previous_global_end = -1
    global_keys = {
        "global_action_id",
        "member_action_ids",
        "motive",
        "status",
        "outcome",
        "outcome_evidence_operation_ids",
        "boundary_before",
        "continuation_of_global_action_id",
    }
    for index, raw_global_action in enumerate(global_actions):
        path = f"$.global_actions[{index}]"
        global_action = _expect_object(raw_global_action, path, errors)
        if global_action is None:
            continue
        _expect_exact_keys(global_action, global_keys, path, errors)
        global_action_id = global_action.get("global_action_id")
        expected_global_action_id = f"GAC{index}"
        if global_action_id != expected_global_action_id:
            errors.append(f"{path}.global_action_id must be {expected_global_action_id}.")
        if isinstance(global_action_id, str):
            if global_action_id in global_action_by_id:
                errors.append(f"{path}.global_action_id duplicates {global_action_id}.")
            global_action_by_id[global_action_id] = global_action
        _require_text(global_action.get("motive"), f"{path}.motive", errors)
        _validate_status(global_action, path, operation_by_id, errors)
        reason, trigger_ids = _validate_boundary(
            global_action.get("boundary_before"),
            f"{path}.boundary_before",
            GLOBAL_BOUNDARY_REASONS,
            operation_by_id,
            errors,
        )
        if index == 0 and reason != "initial":
            errors.append(f"{path}.boundary_before must use initial for the first GlobalAction.")
        if index > 0 and reason != "global_motive_change":
            errors.append(f"{path}.boundary_before must use global_motive_change after the first GlobalAction.")
        member_ids = _expect_array(
            global_action.get("member_action_ids"),
            f"{path}.member_action_ids",
            errors,
        ) or []
        if not member_ids:
            errors.append(f"{path}.member_action_ids must not be empty.")
        member_start_indexes: list[int] = []
        member_end_indexes: list[int] = []
        seen_members: set[str] = set()
        for member_index, member_id in enumerate(member_ids):
            member_path = f"{path}.member_action_ids[{member_index}]"
            if not isinstance(member_id, str) or member_id not in agent_action_by_id:
                errors.append(f"{member_path} references unknown AgentAction {member_id}.")
                continue
            if member_id in seen_members:
                errors.append(f"{member_path} duplicates {member_id}.")
                continue
            seen_members.add(member_id)
            if member_id in action_to_global:
                errors.append(
                    f"{member_path} is already assigned to {action_to_global[member_id]}."
                )
            elif isinstance(global_action_id, str):
                action_to_global[member_id] = global_action_id
            operation_ids = agent_action_operations.get(member_id) or []
            if operation_ids:
                member_start_indexes.append(_operation_index(operation_ids[0]))
                member_end_indexes.append(_operation_index(operation_ids[-1]))
        if member_start_indexes != sorted(member_start_indexes):
            errors.append(f"{path}.member_action_ids must be ordered by first operation_index.")
        if member_start_indexes:
            global_start = min(member_start_indexes)
            global_end = max(member_end_indexes)
            if global_start <= previous_global_end:
                errors.append(f"{path} overlaps an earlier GlobalAction interval.")
            previous_global_end = global_end
            for trigger_id in trigger_ids:
                if _operation_index(trigger_id) >= global_start:
                    errors.append(
                        f"{path}.boundary_before trigger {trigger_id} must precede the GlobalAction."
                    )
        continuation_id = global_action.get("continuation_of_global_action_id")
        if continuation_id is not None:
            if continuation_id not in global_action_by_id:
                errors.append(
                    f"{path}.continuation_of_global_action_id must reference an earlier GlobalAction."
                )
            elif continuation_id == global_action_id:
                errors.append(f"{path}.continuation_of_global_action_id cannot reference itself.")

    missing_memberships = sorted(set(agent_action_by_id) - set(action_to_global))
    if missing_memberships:
        errors.append(
            "$.global_actions do not include AgentActions: " + ", ".join(missing_memberships) + "."
        )

    raw_plans = _expect_array(document.get("plan_versions"), "$.plan_versions", errors)
    plans = raw_plans or []
    plan_by_id: dict[str, dict[str, Any]] = {}
    plan_source_operation_ids: dict[str, list[str]] = {}
    plans_by_series: dict[str, list[tuple[dict[str, Any], int]]] = defaultdict(list)
    planned_action_by_id: dict[str, tuple[dict[str, Any], str]] = {}
    plan_keys = {
        "plan_series_id",
        "plan_id",
        "version_index",
        "global_action_id",
        "scope",
        "source",
        "supersedes_plan_id",
        "planned_actions",
    }
    for index, raw_plan in enumerate(plans):
        path = f"$.plan_versions[{index}]"
        plan = _expect_object(raw_plan, path, errors)
        if plan is None:
            continue
        _expect_exact_keys(plan, plan_keys, path, errors)
        series_id = plan.get("plan_series_id")
        plan_id = plan.get("plan_id")
        if not _is_non_empty_string(series_id):
            errors.append(f"{path}.plan_series_id must be a non-empty string.")
        if not _is_non_empty_string(plan_id):
            errors.append(f"{path}.plan_id must be a non-empty string.")
        elif plan_id in plan_by_id:
            errors.append(f"{path}.plan_id duplicates {plan_id}.")
        else:
            plan_by_id[plan_id] = plan
        if isinstance(series_id, str):
            plans_by_series[series_id].append((plan, index))
        version_index = plan.get("version_index")
        if not isinstance(version_index, int) or isinstance(version_index, bool) or version_index < 0:
            errors.append(f"{path}.version_index must be a non-negative integer.")
        global_action_id = plan.get("global_action_id")
        if global_action_id not in global_action_by_id:
            errors.append(f"{path}.global_action_id references unknown {global_action_id}.")

        scope = _expect_object(plan.get("scope"), f"{path}.scope", errors)
        if scope is not None:
            scope_type = scope.get("type")
            if scope_type == "team":
                _expect_exact_keys(scope, {"type"}, f"{path}.scope", errors)
            elif scope_type == "agent":
                _expect_exact_keys(scope, {"type", "agent_id"}, f"{path}.scope", errors)
                if scope.get("agent_id") not in known_agents:
                    errors.append(f"{path}.scope.agent_id references unknown {scope.get('agent_id')}.")
            else:
                errors.append(f"{path}.scope.type must be team or agent.")

        source = _expect_object(plan.get("source"), f"{path}.source", errors)
        if source is not None:
            source_type = source.get("type")
            required_source_keys = (
                {"type", "operation_ids", "explanation"}
                if source_type == "inferred"
                else {"type", "operation_ids"}
            )
            _expect_exact_keys(source, required_source_keys, f"{path}.source", errors)
            if source_type not in PLAN_SOURCE_TYPES:
                errors.append(
                    f"{path}.source.type must be one of {', '.join(sorted(PLAN_SOURCE_TYPES))}."
                )
            source_operation_ids = _validate_operation_ids(
                source.get("operation_ids"),
                f"{path}.source.operation_ids",
                operation_by_id,
                errors,
            )
            if isinstance(plan_id, str):
                plan_source_operation_ids[plan_id] = source_operation_ids
            if source_type == "inferred":
                _require_text(source.get("explanation"), f"{path}.source.explanation", errors)

        raw_planned_actions = _expect_array(
            plan.get("planned_actions"),
            f"{path}.planned_actions",
            errors,
        )
        planned_actions = raw_planned_actions or []
        if not planned_actions:
            errors.append(f"{path}.planned_actions must not be empty.")
        observed_in_plan: set[str] = set()
        planned_keys = {
            "planned_action_id",
            "sequence_index",
            "goal",
            "expected_outcome",
            "intended_owner",
            "source_operation_ids",
            "revises_planned_action_id",
            "realization",
        }
        for planned_index, raw_planned in enumerate(planned_actions):
            planned_path = f"{path}.planned_actions[{planned_index}]"
            planned = _expect_object(raw_planned, planned_path, errors)
            if planned is None:
                continue
            _expect_exact_keys(planned, planned_keys, planned_path, errors)
            planned_id = planned.get("planned_action_id")
            if not _is_non_empty_string(planned_id):
                errors.append(f"{planned_path}.planned_action_id must be a non-empty string.")
            elif planned_id in planned_action_by_id:
                errors.append(f"{planned_path}.planned_action_id duplicates {planned_id}.")
            elif isinstance(plan_id, str):
                planned_action_by_id[planned_id] = (planned, plan_id)
            if planned.get("sequence_index") != planned_index:
                errors.append(
                    f"{planned_path}.sequence_index must equal its zero-based array position {planned_index}."
                )
            _require_text(planned.get("goal"), f"{planned_path}.goal", errors)
            _require_text(planned.get("expected_outcome"), f"{planned_path}.expected_outcome", errors)
            _validate_operation_ids(
                planned.get("source_operation_ids"),
                f"{planned_path}.source_operation_ids",
                operation_by_id,
                errors,
            )
            owner = _expect_object(
                planned.get("intended_owner"),
                f"{planned_path}.intended_owner",
                errors,
            )
            intended_agents: set[str] | None = None
            if owner is not None:
                if owner.get("type") == "unassigned":
                    _expect_exact_keys(owner, {"type"}, f"{planned_path}.intended_owner", errors)
                elif owner.get("type") == "agents":
                    _expect_exact_keys(owner, {"type", "agent_ids"}, f"{planned_path}.intended_owner", errors)
                    agent_ids = _expect_array(
                        owner.get("agent_ids"),
                        f"{planned_path}.intended_owner.agent_ids",
                        errors,
                    ) or []
                    if not agent_ids:
                        errors.append(f"{planned_path}.intended_owner.agent_ids must not be empty.")
                    intended_agents = set()
                    for owner_index, owner_agent_id in enumerate(agent_ids):
                        if owner_agent_id not in known_agents:
                            errors.append(
                                f"{planned_path}.intended_owner.agent_ids[{owner_index}] references unknown {owner_agent_id}."
                            )
                        elif owner_agent_id in intended_agents:
                            errors.append(
                                f"{planned_path}.intended_owner.agent_ids[{owner_index}] duplicates {owner_agent_id}."
                            )
                        intended_agents.add(owner_agent_id)
                else:
                    errors.append(f"{planned_path}.intended_owner.type must be agents or unassigned.")

            realization = _expect_object(
                planned.get("realization"),
                f"{planned_path}.realization",
                errors,
            )
            if realization is not None:
                realization_type = realization.get("type")
                if realization_type == "observed":
                    _expect_exact_keys(
                        realization,
                        {"type", "agent_action_ids"},
                        f"{planned_path}.realization",
                        errors,
                    )
                    realized_ids = _expect_array(
                        realization.get("agent_action_ids"),
                        f"{planned_path}.realization.agent_action_ids",
                        errors,
                    ) or []
                    if not realized_ids:
                        errors.append(
                            f"{planned_path}.realization.agent_action_ids must not be empty."
                        )
                    realized_start_indexes: list[int] = []
                    for realized_index, realized_id in enumerate(realized_ids):
                        realized_path = f"{planned_path}.realization.agent_action_ids[{realized_index}]"
                        action = agent_action_by_id.get(realized_id)
                        if action is None:
                            errors.append(f"{realized_path} references unknown AgentAction {realized_id}.")
                            continue
                        if realized_id in observed_in_plan:
                            errors.append(f"{realized_path} is already used by another step in this plan version.")
                        observed_in_plan.add(realized_id)
                        if action_to_global.get(realized_id) != global_action_id:
                            errors.append(
                                f"{realized_path} must belong to the plan's GlobalAction {global_action_id}."
                            )
                        if intended_agents is not None and action.get("agent_id") not in intended_agents:
                            errors.append(
                                f"{realized_path} is owned by {action.get('agent_id')}, outside intended_owner."
                            )
                        operation_ids = agent_action_operations.get(realized_id) or []
                        if operation_ids:
                            realized_start_indexes.append(
                                _operation_index(operation_ids[0])
                            )
                    if realized_start_indexes != sorted(realized_start_indexes):
                        errors.append(
                            f"{planned_path}.realization.agent_action_ids must be ordered by first operation_index."
                        )
                elif realization_type == "unobserved":
                    _expect_exact_keys(
                        realization,
                        {"type", "reason", "evidence_operation_ids", "explanation"},
                        f"{planned_path}.realization",
                        errors,
                    )
                    reason = realization.get("reason")
                    if reason not in UNOBSERVED_REASONS:
                        errors.append(
                            f"{planned_path}.realization.reason must be one of {', '.join(sorted(UNOBSERVED_REASONS))}."
                        )
                    evidence_ids = _validate_operation_ids(
                        realization.get("evidence_operation_ids"),
                        f"{planned_path}.realization.evidence_operation_ids",
                        operation_by_id,
                        errors,
                        allow_empty=True,
                    )
                    _require_text(
                        realization.get("explanation"),
                        f"{planned_path}.realization.explanation",
                        errors,
                    )
                    if reason in {"skipped", "superseded"} and not evidence_ids:
                        errors.append(
                            f"{planned_path}.realization.evidence_operation_ids must support reason {reason}."
                        )
                else:
                    errors.append(f"{planned_path}.realization.type must be observed or unobserved.")

    for series_id, entries in plans_by_series.items():
        ordered_entries = sorted(
            entries,
            key=lambda entry: entry[0].get("version_index")
            if isinstance(entry[0].get("version_index"), int)
            else 10**12,
        )
        first_plan = ordered_entries[0][0] if ordered_entries else None
        for expected_version, (plan, source_index) in enumerate(ordered_entries):
            path = f"$.plan_versions[{source_index}]"
            if plan.get("version_index") != expected_version:
                errors.append(
                    f"{path}.version_index must be contiguous from zero within {series_id}."
                )
            expected_supersedes = (
                ordered_entries[expected_version - 1][0].get("plan_id")
                if expected_version > 0
                else None
            )
            if plan.get("supersedes_plan_id") != expected_supersedes:
                errors.append(
                    f"{path}.supersedes_plan_id must be {expected_supersedes!r}."
                )
            if first_plan is not None:
                if plan.get("global_action_id") != first_plan.get("global_action_id"):
                    errors.append(f"{path} must keep one GlobalAction within a plan series.")
                if plan.get("scope") != first_plan.get("scope"):
                    errors.append(f"{path} must keep one scope within a plan series.")
            previous_plan = ordered_entries[expected_version - 1][0] if expected_version > 0 else None
            if previous_plan is not None:
                if _plan_intention_signature(plan) == _plan_intention_signature(previous_plan):
                    errors.append(
                        f"{path} repeats an unchanged plan; only a material change to intended steps creates a new version."
                    )
                previous_source_ids = plan_source_operation_ids.get(
                    str(previous_plan.get("plan_id")), []
                )
                current_source_ids = plan_source_operation_ids.get(
                    str(plan.get("plan_id")), []
                )
                if (
                    previous_source_ids
                    and current_source_ids
                    and max(map(_operation_index, current_source_ids))
                    <= max(map(_operation_index, previous_source_ids))
                ):
                    errors.append(
                        f"{path}.source.operation_ids must include evidence later than the superseded plan source."
                    )
            previous_planned_ids = {
                planned.get("planned_action_id")
                for planned in (previous_plan or {}).get("planned_actions", [])
                if isinstance(planned, dict)
            }
            for planned_index, planned in enumerate(plan.get("planned_actions", [])):
                if not isinstance(planned, dict):
                    continue
                revision_id = planned.get("revises_planned_action_id")
                planned_path = f"{path}.planned_actions[{planned_index}]"
                if expected_version == 0 and revision_id is not None:
                    errors.append(
                        f"{planned_path}.revises_planned_action_id must be null in version zero."
                    )
                if expected_version > 0 and revision_id is not None and revision_id not in previous_planned_ids:
                    errors.append(
                        f"{planned_path}.revises_planned_action_id must reference the immediately superseded plan."
                    )

    return errors


def require_valid_action_analysis(
    normalized: dict[str, Any],
    analysis: Any,
) -> None:
    errors = validate_action_analysis(normalized, analysis)
    if errors:
        raise ActionAnalysisValidationError(errors)
