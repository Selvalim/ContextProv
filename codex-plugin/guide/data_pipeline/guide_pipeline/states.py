from __future__ import annotations

from collections import defaultdict, deque
from collections.abc import Iterator
from typing import Any

from .common import clone, digest
from .observations import (
    STATE_SCHEMA,
    advance_membership,
    mark_input,
    mark_resource_observations,
    observation_summary,
    pool_absence_proven,
    qualified,
    qualify_link,
    scoped_candidate,
)
from .resource_observation import unavailable_file_read_reason
from .semantic import resource_candidate
from .source_inventory import UnitAnalysisError, content_view
from .state_global import build_global
from .state_output_lineage import OutputLineageIndex, output_position
from .state_semantics import (
    realized_occurrences,
    semantic_payload,
    update_representation,
)
from .unit_analysis import UnitAnalysisIndex, input_coverage

INPUT_CONTEXT_LABELS = {"goal", "instruction", "tool", "state", "memory"}


def _reindex_state_links(
    state_id: str,
    links: list[dict[str, Any]],
) -> list[dict[str, Any]]:
    """Assign one deterministic, state-wide sequence of local lineage IDs."""
    for link_index, link in enumerate(links):
        link["link_id"] = f"{state_id}-L{link_index}"
    return links


class StateBuilder:
    def __init__(self, normalized: dict[str, Any], unit_analysis: dict[str, Any]):
        self.normalized = normalized
        self.qualified = qualified(normalized)
        self.analysis = UnitAnalysisIndex(normalized, unit_analysis)
        self.output_lineage = OutputLineageIndex(self.analysis.documents.values())
        self.operations = normalized["operations"]
        self.agents = {agent["agent_id"]: agent for agent in normalized["agents"]}
        self.agent_order = [agent["agent_id"] for agent in normalized["agents"]]
        self.local_counters: dict[str, int] = defaultdict(int)
        self.global_counter = 0
        self.artifact_resources: set[str] = set()
        self.snapshots: deque[dict[str, dict[str, dict[str, Any]]]] = deque(maxlen=2)
        self.global_history: deque[dict[str, Any]] = deque(maxlen=1)
        self.first_model_operation_by_agent: dict[str, dict[str, Any]] = {}
        for operation in self.operations:
            actor_id = operation["actor"]["agent_id"]
            if (
                operation["operation_type"] == "model_call"
                and actor_id in self.agents
                and actor_id not in self.first_model_operation_by_agent
            ):
                self.first_model_operation_by_agent[actor_id] = operation
        self.initial_context_assembled_agents: set[str] = set()

    def _next_uid(self, agent_id: str) -> str:
        value = f"{agent_id}U{self.local_counters[agent_id]}"
        self.local_counters[agent_id] += 1
        return value

    def _unit_from_candidate(
        self,
        agent_id: str,
        candidate: dict[str, Any],
        state_index: int,
        operation_id: str | None,
        source_output_refs: list[dict[str, Any]] | None = None,
        source_state_unit_ids: list[str] | None = None,
        relation: str | None = None,
    ) -> dict[str, Any]:
        unit_id = self._next_uid(agent_id)
        return {
            "unit_id": unit_id,
            "agent_id": agent_id,
            "label": candidate["label"],
            "title": candidate["title"],
            "content": candidate["content"],
            "subtype": candidate.get("subtype"),
            "related_goal_ids": [],
            "resource_name": candidate.get("resource_name"),
            "tool_name": candidate.get("tool_name"),
            "raw_content_mappings": clone(candidate.get("raw_content_mappings", [])),
            "first_seen_state_id": f"S{state_index}",
            "created_by_operation_id": operation_id,
            **semantic_payload(candidate),
            "_identity_key": candidate["semantic_key"],
            "_source_output_refs": clone(source_output_refs or []),
            "_source_state_unit_ids": clone(source_state_unit_ids or []),
            "_source_relation": relation,
        }

    def _merge_candidate(
        self,
        units: dict[str, dict[str, Any]],
        agent_id: str,
        candidate: dict[str, Any],
        state_index: int,
        operation_id: str | None,
        source_output_refs: list[dict[str, Any]] | None = None,
        source_state_unit_ids: list[str] | None = None,
        relation: str | None = None,
        replace_mapping: bool = True,
    ) -> dict[str, Any]:
        key = candidate["semantic_key"]
        existing = units.get(key)
        if existing is None:
            existing = self._unit_from_candidate(
                agent_id,
                candidate,
                state_index,
                operation_id,
                source_output_refs,
                source_state_unit_ids,
                relation,
            )
            units[key] = existing
            return existing
        existing["_identity_key"] = key
        update_representation(existing, candidate, replace_evidence=replace_mapping)
        existing["title"] = candidate["title"]
        existing["label"] = candidate["label"]
        existing["subtype"] = candidate.get("subtype")
        if candidate.get("resource_name"):
            existing["resource_name"] = candidate["resource_name"]
        if candidate.get("tool_name"):
            existing["tool_name"] = candidate["tool_name"]
        if operation_id is not None and source_output_refs and not candidate.get("resource_name"):
            existing["_latest_output_addition"] = {
                "operation_id": operation_id, "global_semantic_key": candidate["global_semantic_key"],
                "label": candidate["label"], "tool_name": candidate.get("tool_name"),
                "refs": clone(source_output_refs),
            }
        return existing

    def _candidates_for_inputs(self, operation: dict[str, Any]) -> list[dict[str, Any]]:
        return [
            scoped_candidate(self._as_input_context_candidate(candidate), operation, self.qualified)
            for candidate in self.analysis.candidates_for_operation(
                operation, "input", agent_id=operation["actor"]["agent_id"],
                scope_id=(operation.get("conversation_scope") or {}).get("scope_id"),
            )
        ]

    @staticmethod
    def _as_input_context_candidate(candidate: dict[str, Any]) -> dict[str, Any]:
        """Keep model/message evidence separate from tracked resources.

        A prompt can mention or quote a resource without establishing direct
        access. Resource-labelled input candidates become memory with
        subtype=resource_reference; they cannot create, overwrite, reclassify,
        or delete a tracked external_knowledge/artifact unit. Those transitions
        require recorded successful resource accesses/effects.

        Memory includes retained messages and observations without a deliberate
        save or persistent store. Existing input-context labels are preserved;
        this conversion is not a full semantic classification of quoted text.
        """

        if candidate["label"] in INPUT_CONTEXT_LABELS:
            return candidate
        reference = clone(candidate)
        reference["semantic_key"] = (
            "content:memory:resource-reference:"
            + digest({
                "resource_name": candidate.get("resource_name"),
                "content": candidate.get("content"),
            })
        )
        reference["label"] = "memory"
        reference["subtype"] = "resource_reference"
        reference["resource_name"] = None
        reference["tool_name"] = None
        return reference

    @staticmethod
    def _item_trace_ids(item: dict[str, Any]) -> set[str]:
        trace_ids = set(item.get("trace_content_ids") or [])
        if item.get("trace_content_id"):
            trace_ids.add(item["trace_content_id"])
        return trace_ids

    def _delivery_trace_ids(
        self,
        operation: dict[str, Any],
        target_agent_id: str,
    ) -> set[str]:
        output_by_id = {item["content_id"]: item for item in operation["output"]}
        trace_ids: set[str] = set()
        for effect in operation.get("effects", []):
            if (
                effect.get("effect_type") != "add_information_to_agent"
                or effect.get("target_agent_id") != target_agent_id
            ):
                continue
            for content in effect.get("added_content", []):
                for source_ref in content.get("source_output_refs", []):
                    output_item = output_by_id.get(source_ref.get("content_id"))
                    if output_item:
                        trace_ids.update(self._item_trace_ids(output_item))
        return trace_ids

    def _initial_model_candidates(
        self,
        agent_id: str,
        activation_operation: dict[str, Any],
    ) -> list[dict[str, Any]]:
        if self.qualified:
            return []
        first_model = self.first_model_operation_by_agent.get(agent_id)
        if not first_model:
            return []
        assembly = first_model.get("input_assembly") or {}
        if assembly.get("effective_input_complete") is not True:
            return []

        activation_index = activation_operation["operation_index"]
        first_model_index = first_model["operation_index"]
        if first_model_index < activation_index + 1:
            return []

        # A complete first model input can also contain messages/results that
        # were explicitly delivered after activation. Those retain their real
        # effect time and must not be backdated with the harness baseline.
        later_delivery_trace_ids: set[str] = set()
        for operation in self.operations[activation_index + 1 : first_model_index]:
            later_delivery_trace_ids.update(
                self._delivery_trace_ids(operation, agent_id)
            )

        delivered_versions = {
            candidate["semantic_key"]: candidate["semantic_version_id"]
            for candidate in self.analysis.candidates_for_operation(
                activation_operation, "output", agent_id=agent_id,
                scope_id=(activation_operation.get("conversation_scope") or {}).get("scope_id"),
            )
        }
        candidates: list[dict[str, Any]] = []
        for candidate in self._candidates_for_inputs(first_model):
            delivered_version = delivered_versions.get(candidate["semantic_key"])
            if delivered_version is not None and delivered_version != candidate["semantic_version_id"]:
                # An explicit update to the delivered identity is not evidence
                # that the updated version existed in the initial harness.
                continue
            candidate_trace_ids = {
                mapping["trace_content_id"]
                for mapping in candidate.get("raw_content_mappings", [])
                if mapping.get("trace_content_id")
            }
            if candidate_trace_ids & later_delivery_trace_ids:
                continue
            candidates.append(candidate)
        return candidates

    def _activation_output_refs(
        self, activation_operation: dict[str, Any], candidate: dict[str, Any], agent_id: str,
    ) -> list[dict[str, Any]]:
        # Only the actual activation delivery can provide output ancestry.
        # Future model-input mappings remain assembly evidence, not outputs.
        references: list[dict[str, Any]] = []
        for delivered in self.analysis.candidates_for_operation(
            activation_operation, "output", agent_id=agent_id,
            scope_id=(activation_operation.get("conversation_scope") or {}).get("scope_id"),
        ):
            if (delivered["global_semantic_key"] == candidate["global_semantic_key"]
                    and delivered["label"] == candidate["label"]):
                references.extend(clone(delivered["raw_content_mappings"]))
        return references

    def _assemble_context_at_first_activation(
        self,
        before: dict[str, dict[str, dict[str, Any]]],
        after: dict[str, dict[str, dict[str, Any]]],
        operation: dict[str, Any],
        state_index: int,
    ) -> None:
        for agent_id in self.agent_order:
            if agent_id in self.initial_context_assembled_agents:
                continue
            if before.get(agent_id) or not after.get(agent_id):
                continue
            candidates = self._initial_model_candidates(agent_id, operation)
            if not candidates:
                continue

            # Units inferred from the complete first model input describe the
            # harness workspace already present when the agent first becomes
            # active. Rebuild that first snapshot now so stable IDs, deltas,
            # global membership, and every downstream view share this timing.
            self.local_counters[agent_id] = 0
            assembled: dict[str, dict[str, Any]] = {}
            for candidate in candidates:
                source_refs = self._activation_output_refs(operation, candidate, agent_id)
                relation = "delivered_from" if source_refs else "assembled_from_harness"
                source_ids = (
                    self._source_sender_units(before, operation, candidate)
                    if source_refs
                    else []
                )
                self._merge_candidate(
                    assembled,
                    agent_id,
                    candidate,
                    state_index,
                    operation["operation_id"],
                    source_refs,
                    source_ids,
                    relation,
                    replace_mapping=True,
                )

            # Keep actual activation effects not represented by the inferred
            # initial harness. Only a later complete input may prove absence.
            for key, unit in after[agent_id].items():
                if key in assembled:
                    continue
                preserved = clone(unit)
                preserved["unit_id"] = self._next_uid(agent_id)
                preserved["first_seen_state_id"] = f"S{state_index}"
                assembled[key] = preserved

            after[agent_id] = assembled
            self.initial_context_assembled_agents.add(agent_id)

    def _reconcile_before_operation(self, state_index: int, snapshot: dict[str, dict[str, dict[str, Any]]], operation: dict[str, Any]) -> None:
        actor_id = operation["actor"]["agent_id"]
        if actor_id not in self.agents:
            return
        units = snapshot.setdefault(actor_id, {})
        candidates = self._candidates_for_inputs(operation)
        input_keys = {candidate["semantic_key"] for candidate in candidates}
        # Authored identities are aligned before absence admission. Carrier or
        # occurrence changes only refresh support for that continuous identity.
        for candidate in candidates:
            is_new = candidate["semantic_key"] not in units
            prior = units.get(candidate["semantic_key"])
            prior_content = prior["content"] if prior is not None else None
            prior_version = prior.get("semantic_version_id") if prior is not None else None
            unit = self._merge_candidate(
                units, actor_id, candidate, state_index, None,
                relation="observed_in_input" if self.qualified or state_index > 0 else "assembled_from_harness",
                replace_mapping=True,
            )
            changed_unmaterialized_version = (
                prior is not None and prior_version != candidate.get("semantic_version_id")
                and not any(previous["unit_id"] == unit["unit_id"]
                            for previous in (self.snapshots[-1].get(actor_id, {}) if self.snapshots else {}).values())
            )
            if changed_unmaterialized_version:
                # The prior effect established another version but that
                # version never occupied a materialized state. The current
                # version first appears through this input observation.
                unit["created_by_operation_id"] = None
                unit["_source_output_refs"] = []
                unit["_source_state_unit_ids"] = []
                unit["_source_relation"] = "observed_in_input"
            if (is_new or changed_unmaterialized_version) and (self.qualified or state_index > 0):
                unit["_input_observation"] = {
                    "operation_id": operation["operation_id"],
                    "refs": clone(candidate["raw_content_mappings"]),
                }
            if prior is not None and unit["content"] != prior_content:
                unit["_change_input_observation"] = {
                    "operation_id": operation["operation_id"],
                    "refs": clone(candidate["raw_content_mappings"]),
                }
            if self.qualified:
                mark_input(unit, candidate, state_index, operation)
        if pool_absence_proven(operation):
            pool_scope = operation["input_assembly"].get("pool_scope_id")
            for key in list(units):
                same_scope = pool_scope is None or (units[key].get("conversation_scope") or {}).get("scope_id") == pool_scope
                if same_scope and units[key]["label"] in INPUT_CONTEXT_LABELS and key not in input_keys:
                    del units[key]
        # An omitted identity is not an ancestor of a newly observed identity.
        # Reorganizations require explicit target-specific ancestry evidence.

    def _source_sender_units(self, snapshot: dict[str, dict[str, dict[str, Any]]], operation: dict[str, Any], candidate: dict[str, Any]) -> list[str]:
        actor_id = operation["actor"]["agent_id"]
        actor_units = snapshot.get(actor_id, {})
        matching = [
            unit for unit in actor_units.values()
            if unit["label"] == candidate["label"]
            and unit.get("global_semantic_key") == candidate.get("global_semantic_key")
            and candidate.get("global_semantic_key") is not None
        ]
        if matching:
            return [f"S{operation['operation_index']}{unit['unit_id']}" for unit in matching]
        # The exact delivered output remains a source even when the trace does
        # not establish a sender-local ancestor. Word overlap is not lineage.
        return []

    def _apply_information_effects(
        self,
        before: dict[str, dict[str, dict[str, Any]]],
        after: dict[str, dict[str, dict[str, Any]]],
        operation: dict[str, Any],
        target_id: str,
        effects: list[dict[str, Any]],
        state_index: int,
    ) -> None:
        if target_id not in self.agents:
            return
        units = after.setdefault(target_id, {})
        actual_output_ids = {
            ref["content_id"] for effect in effects
            for content in effect.get("added_content", [])
            for ref in content.get("source_output_refs", [])
        }
        # The analysis boundary is the complete operation/target. Separate
        # effect rows may supply different parts of one complete realization.
        candidates = self.analysis.candidates_for_operation(
            operation, "output", agent_id=target_id,
            scope_id=(operation.get("conversation_scope") or {}).get("scope_id"),
        )
        for raw_candidate in candidates:
            candidate = scoped_candidate(self._as_input_context_candidate(raw_candidate), operation, self.qualified)
            source_refs = clone(candidate["raw_content_mappings"])
            if not source_refs or any(ref["content_id"] not in actual_output_ids or ref["content_location"] != "output" for ref in source_refs):
                raise UnitAnalysisError(f"{operation['operation_id']}: semantic output lacks an actual effect for target {target_id}")
            relevant_ids = {ref["content_id"] for ref in source_refs}
            additions = {
                effect.get("addition_type") for effect in effects
                if any(ref["content_id"] in relevant_ids for content in effect.get("added_content", []) for ref in content.get("source_output_refs", []))
            }
            if additions == {"message"}:
                relation = "delivered_from"
                sources = self._source_sender_units(before, operation, candidate)
            elif additions == {"tool_result"} or (
                operation["operation_type"] != "model_call"
                and additions
                and additions <= {"tool_result", "runtime_information", "error_information"}
            ):
                relation, sources = "retrieved_from", []
            else:
                relation, sources = "reasoned_from", []
            observed_unit = self._merge_candidate(
                units, target_id, candidate, state_index,
                operation["operation_id"], source_refs, sources, relation,
                replace_mapping=False,
            )
            if self.qualified:
                observed_unit["membership_evidence"] = {
                    "basis": "observed_output",
                    "last_observed_state_id": f"S{state_index}",
                    "last_observed_operation_id": operation["operation_id"],
                    "pool_membership": "recorded_delivery",
                    "evidence_refs": clone(source_refs),
                }


    def _resource_mapping(self, operation: dict[str, Any], location: str) -> dict[str, Any]:
        items = operation["output"] if location == "output" and operation["output"] else operation["input"]
        content_id = items[0]["content_id"]
        return {
            "content_id": content_id,
            "content_location": location if operation["output"] or location == "input" else "input",
            "mapping_type": "full",
            "span": None,
            "field_path": None,
            "trace_content_id": items[0].get("trace_content_id"),
        }

    def _apply_resource_accesses(
        self,
        before: dict[str, dict[str, dict[str, Any]]],
        after: dict[str, dict[str, dict[str, Any]]],
        operation: dict[str, Any],
        state_index: int,
    ) -> None:
        actor_id = operation["actor"]["agent_id"]
        if actor_id not in self.agents:
            return
        updated_resources: set[str] = set()
        for access in operation.get("external_accesses", []):
            if access.get("status") != "completed":
                continue
            if unavailable_file_read_reason(operation, access) is not None:
                continue
            access_type = access["access_type"]
            resource_name = access["resource_name"]
            if (
                access_type not in {"create", "update", "delete", "rename"}
                and resource_name in updated_resources
            ):
                # A later read/execute of a resource changed earlier in the
                # same compound command cannot revert its newly observed
                # artifact version to the operation-before snapshot.
                continue
            if (
                access_type not in {"create", "update", "delete", "rename"}
                and (access.get("detail") or {}).get("result_available") is False
            ):
                # The hosted web action is observed, but the trace has no
                # returned page/search body from which to construct knowledge.
                continue
            resource_effect = next(
                (
                    effect
                    for effect in operation.get("effects", [])
                    if effect.get("effect_type") == "update_external_resource"
                    and (effect.get("resource_update") or {}).get("resource_name")
                    == resource_name
                ),
                None,
            )
            resource_update = (
                resource_effect.get("resource_update") or {}
                if resource_effect
                else {}
            )
            old_name = resource_update.get("old_name") or (access.get("detail") or {}).get("old_name")
            new_name = resource_update.get("new_name") or (access.get("detail") or {}).get("new_name")
            source_name = old_name if access_type == "rename" and old_name else resource_name
            target_name = new_name if access_type == "rename" and new_name else resource_name
            source_key = f"resource:{source_name}"
            target_key = f"resource:{target_name}"
            if access_type == "delete":
                for units in after.values():
                    units.pop(source_key, None)
                updated_resources.add(source_name)
                continue
            is_update = access_type in {"create", "update", "rename"}
            if is_update:
                self.artifact_resources.add(target_name)
                updated_resources.add(target_name)
            label = "artifact" if is_update or target_name in self.artifact_resources else "external_knowledge"
            evidence_item = operation["input"][0] if is_update or not operation["output"] else operation["output"][0]
            evidence = next(
                (
                    resource_update.get(field)
                    for field in ("after_content", "diff", "update_content")
                    if resource_update.get(field) is not None
                ),
                evidence_item["content"],
            )
            version_note = (
                f" after {operation['operation_id']} ({access_type})"
                if is_update
                else f" observed by {operation['operation_id']}"
            )
            content = (
                f"Recorded evidence for {target_name}{version_note}. "
                f"Evidence: {content_view({'content': evidence}).text}"
            )
            candidate = resource_candidate(
                target_name,
                label,
                content,
                self._resource_mapping(operation, "input" if is_update else "output"),
            )
            if is_update:
                if access_type == "create":
                    tracker_ids = [actor_id]
                else:
                    tracker_ids = [
                        agent_id
                        for agent_id, units in after.items()
                        if source_key in units
                    ]
                    if actor_id not in tracker_ids:
                        tracker_ids.append(actor_id)
                for target_id in tracker_ids:
                    previous = before.get(target_id, {}).get(source_key)
                    if previous and source_key != target_key:
                        migrated = after.setdefault(target_id, {}).pop(source_key)
                        migrated["_identity_key"] = target_key
                        migrated["resource_name"] = target_name
                        after[target_id][target_key] = migrated
                    source_ids = [f"S{operation['operation_index']}{previous['unit_id']}"] if previous else []
                    self._merge_candidate(
                        after.setdefault(target_id, {}), target_id, candidate, state_index,
                        operation["operation_id"],
                        clone(resource_effect.get("source_output_refs", [])) if resource_effect else [],
                        source_ids,
                        "modified" if previous else "retrieved_from",
                    )
            else:
                previous = before.get(actor_id, {}).get(target_key)
                source_ids = [f"S{operation['operation_index']}{previous['unit_id']}"] if previous else []
                source_refs = [{"content_id": operation["output"][0]["content_id"], "mapping_type": "full", "span": None, "field_path": None}] if operation["output"] else []
                if previous:
                    # A read refreshes evidence, not the external version.
                    candidate["content"] = previous["content"]
                    candidate["label"] = previous["label"]
                self._merge_candidate(
                    after.setdefault(actor_id, {}), actor_id, candidate, state_index,
                    operation["operation_id"], source_refs, source_ids,
                    "unchanged" if previous else "retrieved_from",
                )

    def _apply_operation(self, before: dict[str, dict[str, dict[str, Any]]], operation: dict[str, Any]) -> dict[str, dict[str, dict[str, Any]]]:
        after = clone(before)
        if self.qualified:
            advance_membership(after)
        state_index = operation["operation_index"] + 1
        for receiver in operation.get("receivers", []):
            receiver_id = receiver.get("agent_id")
            if operation["operation_subtype"] == "spawn" and operation["status"] == "completed" and receiver_id in self.agents:
                after.setdefault(receiver_id, {})
        information_by_target: dict[str, list[dict[str, Any]]] = defaultdict(list)
        for effect in operation.get("effects", []):
            if effect["effect_type"] == "add_information_to_agent":
                information_by_target[effect["target_agent_id"]].append(effect)
        for target_id, effects in information_by_target.items():
            self._apply_information_effects(before, after, operation, target_id, effects, state_index)
        self._apply_resource_accesses(before, after, operation, state_index)
        self._assemble_context_at_first_activation(
            before,
            after,
            operation,
            state_index,
        )
        for invalidation in self.analysis.state_invalidations:
            if invalidation.operation_id.value != operation["operation_id"]:
                continue
            key = scoped_candidate(
                {"semantic_key": f"analysis:identity:{invalidation.semantic_key.value}"}, operation, self.qualified,
            )["semantic_key"]
            agent_id = invalidation.agent_id.value
            prior = before.get(agent_id, {}).get(key)
            current = after.get(agent_id, {}).get(key)
            expected_version = invalidation.version_id.value
            if not prior or prior["label"] != "state" or prior.get("semantic_version_id") != expected_version:
                raise UnitAnalysisError(f"{operation['operation_id']}: state invalidation requires active {agent_id}/{key}/{expected_version} before the operation")
            if not current or current["unit_id"] != prior["unit_id"] or current.get("semantic_version_id") != expected_version:
                raise UnitAnalysisError(f"{operation['operation_id']}: state invalidation cannot erase a target already replaced by this operation")
            # The explicit source-bound decision retires only this current
            # State. Historical Memory and later acknowledgments require their
            # own actual occurrence bindings; no replacement text is invented.
            del after[agent_id][key]
        if self.qualified:
            mark_resource_observations(after, operation, state_index)
        return after

    def _build_global(self, state_index: int, snapshot: dict[str, dict[str, dict[str, Any]]]) -> dict[str, Any]:
        record, self.global_counter = build_global(
            state_index, snapshot, self.agent_order,
            self.global_history[-1] if self.global_history else None,
            self.global_counter, self.qualified,
        )
        self.global_history.append(record)
        return record

    def _next_operation_input(self, state_index: int, agent_id: str, snapshot: dict[str, dict[str, dict[str, Any]]]) -> dict[str, Any] | None:
        if state_index >= len(self.operations):
            return None
        operation = self.operations[state_index]
        if operation["actor"]["agent_id"] != agent_id:
            return None
        raw_ids = [item["content_id"] for item in operation["input"]]
        mappings: list[dict[str, Any]] = []
        by_key = snapshot.get(agent_id, {})
        candidates = self._candidates_for_inputs(operation)
        input_occurrences: list[dict[str, Any]] = []
        candidate_by_key: dict[str, list[dict[str, Any]]] = defaultdict(list)
        for candidate in candidates:
            candidate_by_key[candidate["semantic_key"]].append(candidate)
        receivers = [receiver["agent_id"] for receiver in operation.get("receivers", []) if receiver.get("agent_id")]
        for key, candidates_for_key in candidate_by_key.items():
            unit = by_key.get(key)
            if not unit:
                continue
            refs = []
            for candidate in candidates_for_key:
                input_occurrences.extend(realized_occurrences(candidate, unit["unit_id"]))
                for raw in candidate["raw_content_mappings"]:
                    refs.append(clone(raw))
            # Source spans locate complete authored variant components. Their
            # shape does not make the semantic unit only partially included.
            mappings.append({
                "mapping_id": f"{operation['operation_id']}LIM{len(mappings)}",
                "operation_id": operation["operation_id"],
                "source_local_state_unit_id": f"S{state_index}{unit['unit_id']}",
                "inclusion": "full",
                "included_part": None,
                "input_content_refs": refs,
                "receiver_agent_ids": receivers if operation["operation_type"] == "message_send" else [],
                "description": f"The complete {unit['unit_id']} is included in the operation request.",
            })
        mapped_source_ids = {
            mapping["source_local_state_unit_id"] for mapping in mappings
        }
        for access in operation.get("external_accesses", []):
            resource_name = access["resource_name"]
            if access["access_type"] == "rename":
                resource_name = (
                    (access.get("detail") or {}).get("old_name")
                    or resource_name
                )
            unit = by_key.get(f"resource:{resource_name}")
            if not unit:
                continue
            source_id = f"S{state_index}{unit['unit_id']}"
            if source_id in mapped_source_ids:
                continue
            mappings.append({
                "mapping_id": f"{operation['operation_id']}LIM{len(mappings)}",
                "operation_id": operation["operation_id"],
                "source_local_state_unit_id": source_id,
                "inclusion": "partial",
                "included_part": {
                    "content": unit["content"],
                    "span_in_local_unit": None,
                    "field_path_in_local_unit": None,
                },
                "input_content_refs": [
                    {
                        "content_id": item["content_id"],
                        "mapping_type": "full",
                        "span": None,
                        "field_path": None,
                    }
                    for item in operation["input"]
                ],
                "receiver_agent_ids": [],
                "description": (
                    f"The tool request accesses tracked resource "
                    f"{resource_name} through {unit['unit_id']} being available."
                ),
            })
            mapped_source_ids.add(source_id)
        return {
            "operation_id": operation["operation_id"],
            "raw_input_content_ids": raw_ids,
            "local_to_input_mappings": mappings,
            "input_occurrences": input_occurrences,
        }

    def _local_changes_and_links(
        self,
        state_index: int,
        agent_id: str,
        current: dict[str, dict[str, Any]],
    ) -> tuple[dict[str, list[str]], list[dict[str, Any]]]:
        changes = {name: [] for name in ("unchanged_unit_ids", "modified_unit_ids", "added_unit_ids", "removed_unit_ids")}
        if state_index == 0:
            return changes, []
        previous = self.snapshots[-2].get(agent_id, {})
        previous_by_uid = {unit["unit_id"]: unit for unit in previous.values()}
        current_by_uid = {unit["unit_id"]: unit for unit in current.values()}
        links: list[dict[str, Any]] = []
        operation = self.operations[state_index - 1]
        for uid, unit in current_by_uid.items():
            state_uid = f"S{state_index}{uid}"
            if uid in previous_by_uid:
                old = previous_by_uid[uid]
                same = (
                    old["content"] == unit["content"]
                    and old["label"] == unit["label"]
                    and old.get("resource_name") == unit.get("resource_name")
                )
                relation = "unchanged" if same else "modified"
                changes[f"{relation}_unit_ids"].append(state_uid)
                links.append({
                    "link_id": f"S{state_index}-L{len(links)}",
                    "operation_id": operation["operation_id"],
                    "relation": relation,
                    "source_state_unit_ids": [f"S{state_index - 1}{uid}"],
                    "source_output_refs": [],
                    "target_state_unit_id": state_uid,
                    "description": f"The unit is {relation} from the previous state.",
                })
                addition = unit.get("_latest_output_addition")
                if (relation == "modified" and addition and addition["operation_id"] == operation["operation_id"]
                        and all(addition.get(key) == unit.get(key) for key in ("global_semantic_key", "label", "tool_name"))):
                    links[-1]["source_output_refs"] = clone(addition["refs"])
                observed_change = unit.get("_change_input_observation")
                if relation == "modified" and observed_change and observed_change["operation_id"] == f"O{state_index}":
                    links[-1].update({
                        "change_basis": "input_observation",
                        "observed_in_operation_id": observed_change["operation_id"],
                        "source_input_refs": clone(observed_change["refs"]),
                        "description": f"The same local identity has updated content observed in the input of {observed_change['operation_id']}.",
                    })
            else:
                changes["added_unit_ids"].append(state_uid)
                source_ids = unit.get("_source_state_unit_ids", [])
                source_refs = unit.get("_source_output_refs", [])
                input_observation = unit.get("_input_observation")
                relation = unit.get("_source_relation") or "reasoned_from"
                links.append({
                    "link_id": f"S{state_index}-L{len(links)}",
                    "operation_id": operation["operation_id"],
                    "relation": relation,
                    "source_state_unit_ids": source_ids,
                    "source_output_refs": source_refs,
                    "target_state_unit_id": state_uid,
                    "description": f"The unit is added by {operation['operation_id']} as {relation}.",
                })
                if input_observation:
                    links[-1].update({
                        "change_basis": "input_observation",
                        "observed_in_operation_id": input_observation["operation_id"],
                        "source_input_refs": clone(input_observation["refs"]),
                        "description": (
                            f"The unit is first observed in the input of {input_observation['operation_id']}; "
                            "the preceding operation is not established as its creator."
                        ),
                    })
            link = links[-1]
            if link["relation"] != "unchanged" and link.get("observed_in_operation_id") == f"O{state_index}":
                observed = self.operations[state_index] if state_index < len(self.operations) else None
                traced_refs = self.output_lineage.references_for_input(operation, observed, unit, agent_id)
                by_position = {output_position(ref): ref for ref in link["source_output_refs"]}
                for ref in traced_refs:
                    by_position.setdefault(output_position(ref), ref)
                link["source_output_refs"] = list(by_position.values())
        for uid in sorted(set(previous_by_uid) - set(current_by_uid)):
            changes["removed_unit_ids"].append(f"S{state_index - 1}{uid}")
        if self.qualified:
            for link in links:
                uid = link["target_state_unit_id"].removeprefix(f"S{state_index}")
                qualify_link(link, current_by_uid[uid], state_index)
        for values in changes.values():
            values.sort()
        return changes, links

    def _coverage(self, state_index: int, snapshot: dict[str, dict[str, dict[str, Any]]]) -> dict[str, Any]:
        if state_index >= len(self.operations):
            return {"covered_content_ids": [], "uncovered_content_ids": [], "uncovered_spans": []}
        operation = self.operations[state_index]
        actor_id = operation["actor"]["agent_id"]
        if actor_id not in self.agents:
            return {"covered_content_ids": [], "uncovered_content_ids": [], "uncovered_spans": []}
        return input_coverage(operation, list(snapshot.get(actor_id, {}).values()))

    def iter_states(self) -> Iterator[dict[str, Any]]:
        if not self.operations:
            raise ValueError("Cannot reconstruct states without operations")
        initial: dict[str, dict[str, dict[str, Any]]] = {}
        first = self.operations[0]
        if first["actor"]["agent_id"] in self.agents:
            initial[first["actor"]["agent_id"]] = {}
        self._reconcile_before_operation(0, initial, first)
        self.snapshots.append(initial)
        for state_index in range(len(self.operations) + 1):
            if state_index:
                operation = self.operations[state_index - 1]
                after = self._apply_operation(self.snapshots[-1], operation)
                if state_index < len(self.operations):
                    self._reconcile_before_operation(state_index, after, self.operations[state_index])
                self.snapshots.append(after)
            snapshot = self.snapshots[-1]
            state_id = f"S{state_index}"
            global_record = self._build_global(state_index, snapshot)
            agent_records = []
            state_links: list[dict[str, Any]] = []
            for agent_id in self.agent_order:
                if agent_id not in snapshot:
                    continue
                changes, links = self._local_changes_and_links(state_index, agent_id, snapshot[agent_id])
                state_links.extend(links)
                units = []
                for unit in sorted(snapshot[agent_id].values(), key=lambda value: int(value["unit_id"].split("U")[-1])):
                    record = {key: clone(value) for key, value in unit.items() if not key.startswith("_")}
                    record["state_unit_id"] = f"{state_id}{unit['unit_id']}"
                    units.append(record)
                agent = self.agents[agent_id]
                agent_records.append({
                    "agent_id": agent_id,
                    "agent_name": agent["agent_name"],
                    "information_units": units,
                    "next_operation_input": self._next_operation_input(state_index, agent_id, snapshot),
                    "changes_from_previous_state": changes,
                })
                if self.qualified:
                    agent_records[-1]["observation"] = observation_summary(units)
            _reindex_state_links(state_id, state_links)
            state = {
                "schema_version": STATE_SCHEMA,
                "run_id": self.normalized["run_id"],
                "state_id": state_id,
                "state_index": state_index,
                "after_operation_id": f"O{state_index - 1}" if state_index > 0 else None,
                "before_operation_id": f"O{state_index}" if state_index < len(self.operations) else None,
                "global": {key: clone(value) for key, value in global_record.items() if not key.startswith("_")},
                "agents": agent_records,
                "raw_content_coverage": self._coverage(state_index, snapshot),
                "links_from_previous_state": state_links,
            }
            if self.qualified:
                state["observation"] = {"mode": "qualified", "pool_complete": False, "order_basis": self.normalized["canonical_order"]}
            yield state

    def _shared_states(self):
        # Published records are read-only. Share equal nested evidence across
        # adjacent snapshots, keeping every state-specific ID and change distinct.
        previous = {}
        for state in self.iter_states():
            current = {}
            for pool in [state["global"], *state["agents"]]:
                for unit in pool["information_units"]:
                    key = unit.get("global_unit_id") or unit["unit_id"]
                    old = previous.get(key, {})
                    for field, value in unit.items():
                        if isinstance(value, (dict, list)) and value == old.get(field):
                            unit[field] = old[field]
                    current[key] = unit
            previous = current
            if len(self.operations) > 150 and state["state_index"] % 100 == 0:
                print("Built", state["state_id"], flush=True)
            yield state

    def build(self) -> dict[str, Any]:
        return {
            "schema_version": STATE_SCHEMA,
            "run_id": self.normalized["run_id"],
            "states": list(self._shared_states()),
        }


def build_states(normalized: dict[str, Any], unit_analysis: dict[str, Any]) -> dict[str, Any]:
    return StateBuilder(normalized, unit_analysis).build()
