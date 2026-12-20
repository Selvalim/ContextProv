"""Admit explicit analyst State invalidations against recorded output deliveries.

The caller supplies independently checked unit and source indexes. Omission of
the optional analysis field is represented by an empty array; null is invalid.
Meaning and current-version retirement belong to the analyst and StateBuilder,
respectively. This module never derives an invalidation from source text.
"""
from __future__ import annotations

from collections import defaultdict
from dataclasses import dataclass, field
from typing import Any

from .source_inventory import (
    OccurrenceId, SourceDocument, SourceId, UnitAnalysisError,
    content_views, effect_item, item_trace_ids,
)
from .unit_analysis_model import (
    AgentId, BoundOccurrence, ContentId, InputLabel, OperationId, ScopeId,
    SemanticKey, SemanticUnit, VersionId, exact_fields, require_array, require_text,
)


@dataclass(frozen=True)
class StateInvalidation:
    """One authored target at an operation's post-effect boundary."""

    operation_id: OperationId
    agent_id: AgentId
    scope_id: ScopeId | None
    semantic_key: SemanticKey
    version_id: VersionId
    evidence_occurrences: tuple[BoundOccurrence, ...]
    rationale: str
    _body_lengths: tuple[int, ...] = field(repr=False)

    @classmethod
    def parse_all(
        cls, value: Any, *, normalized: dict[str, Any],
        units: dict[SemanticKey, SemanticUnit],
        occurrences: dict[OccurrenceId, BoundOccurrence],
        documents: dict[SourceId, SourceDocument],
    ) -> tuple[StateInvalidation, ...]:
        records = require_array(value, "analysis.state_invalidations")
        if not records:
            return ()
        operations: dict[OperationId, dict[str, Any]] = {}
        for operation in normalized["operations"]:
            operation_id = OperationId.parse(operation["operation_id"])
            if operation_id in operations:
                raise UnitAnalysisError(f"analysis.state_invalidations: duplicate operation {operation_id.value}")
            operations[operation_id] = operation
        agents = {AgentId.parse(agent["agent_id"]) for agent in normalized["agents"]}
        targets: set[tuple[OperationId, AgentId, ScopeId | None, SemanticKey]] = set()
        deliveries: dict[tuple[OperationId, AgentId], dict[ContentId, list[dict[str, Any]]]] = {}
        result: list[StateInvalidation] = []
        for index, raw in enumerate(records):
            path = f"analysis.state_invalidations[{index}]"
            exact_fields(raw, {
                "operation_id", "agent_id", "scope_id", "semantic_key", "version_id",
                "evidence_occurrence_ids", "rationale",
            }, path)
            operation_id = OperationId.parse(raw["operation_id"])
            agent_id = AgentId.parse(raw["agent_id"])
            scope_id = ScopeId.parse(raw["scope_id"]) if raw["scope_id"] is not None else None
            semantic_key = SemanticKey.parse(raw["semantic_key"])
            version_id = VersionId.parse(raw["version_id"])
            rationale = require_text(raw["rationale"], f"{path}.rationale")
            operation = operations.get(operation_id)
            if operation is None:
                raise UnitAnalysisError(f"{path}: unknown operation {operation_id.value}")
            if agent_id not in agents:
                raise UnitAnalysisError(f"{path}: unknown agent {agent_id.value}")
            recorded_scope = (operation.get("conversation_scope") or {}).get("scope_id")
            if raw["scope_id"] != recorded_scope:
                raise UnitAnalysisError(f"{path}: scope does not match the recorded operation")
            unit = units.get(semantic_key)
            if unit is None:
                raise UnitAnalysisError(f"{path}: unknown semantic identity {semantic_key.value}")
            if unit.label != InputLabel.STATE:
                raise UnitAnalysisError(f"{path}: semantic identity {semantic_key.value} is not State")
            if version_id not in unit.versions:
                raise UnitAnalysisError(f"{path}: unknown version {version_id.value} for {semantic_key.value}")
            target = operation_id, agent_id, scope_id, semantic_key
            if target in targets:
                raise UnitAnalysisError(f"{path}: duplicate invalidation target {semantic_key.value} at this boundary")
            targets.add(target)
            refs = tuple(OccurrenceId.parse(ref) for ref in require_array(
                raw["evidence_occurrence_ids"], f"{path}.evidence_occurrence_ids", nonempty=True,
            ))
            if len(refs) != len(set(refs)):
                raise UnitAnalysisError(f"{path}.evidence_occurrence_ids: duplicate evidence receipt")
            boundary = operation_id, agent_id
            if boundary not in deliveries:
                delivered: dict[ContentId, list[dict[str, Any]]] = defaultdict(list)
                for effect in operation.get("effects", []):
                    if effect.get("effect_type") != "add_information_to_agent" or effect.get("target_agent_id") != agent_id.value:
                        continue
                    for content in effect.get("added_content", []):
                        try:
                            output = effect_item(content, operation)
                        except UnitAnalysisError as error:
                            raise UnitAnalysisError(f"{path}: {error}") from error
                        delivered[ContentId.parse(output["content_id"])].append(output)
                deliveries[boundary] = delivered
            admitted = tuple(cls._admit_receipt(
                ref, operation_id=operation_id, agent_id=agent_id, scope_id=scope_id,
                occurrences=occurrences, documents=documents, delivered=deliveries[boundary],
                path=f"{path}.evidence_occurrence_ids[{ref_index}]",
            ) for ref_index, ref in enumerate(refs))
            result.append(cls(
                operation_id, agent_id, scope_id, semantic_key, version_id,
                tuple(occurrence for occurrence, _ in admitted), rationale,
                tuple(length for _, length in admitted),
            ))
        return tuple(result)

    @staticmethod
    def _admit_receipt(
        occurrence_id: OccurrenceId, *, operation_id: OperationId, agent_id: AgentId,
        scope_id: ScopeId | None, occurrences: dict[OccurrenceId, BoundOccurrence],
        documents: dict[SourceId, SourceDocument],
        delivered: dict[ContentId, list[dict[str, Any]]], path: str,
    ) -> tuple[BoundOccurrence, int]:
        occurrence = occurrences.get(occurrence_id)
        if occurrence is None:
            raise UnitAnalysisError(f"{path}: unknown occurrence {occurrence_id.value}")
        context = occurrence.context
        if context.location != "output":
            raise UnitAnalysisError(f"{path}: invalidation evidence must be an output occurrence, not {context.location}")
        if context.operation_id != operation_id:
            raise UnitAnalysisError(f"{path}: evidence is from a different operation, {context.operation_id.value}")
        if context.agent_id != agent_id:
            raise UnitAnalysisError(f"{path}: evidence was delivered to a different agent, {context.agent_id.value}")
        if context.scope_id != scope_id:
            raise UnitAnalysisError(f"{path}: evidence belongs to a different conversation scope")
        outputs = delivered.get(occurrence.content_id, [])
        if not outputs:
            raise UnitAnalysisError(f"{path}: output receipt is not covered by an actual add_information_to_agent effect for {agent_id.value}")
        if len(outputs) != 1:
            raise UnitAnalysisError(f"{path}: duplicate effect receipts for output {occurrence.content_id.value} and target {agent_id.value}")
        output = outputs[0]
        document = documents.get(occurrence.source_id)
        if document is None:
            raise UnitAnalysisError(f"{path}: unknown source {occurrence.source_id.value}")
        if document.source_id != occurrence.source_id or SourceId.from_text(document.text) != occurrence.source_id:
            raise UnitAnalysisError(f"{path}: source document does not match its recorded source identifier")
        expected_id = OccurrenceId.from_location(
            operation_id.value, occurrence.content_id.value, "output", agent_id.value, occurrence.field_path,
        )
        if occurrence.occurrence_id != occurrence_id or occurrence_id != expected_id or occurrence.raw not in document.occurrences:
            raise UnitAnalysisError(f"{path}: evidence does not match its registered source occurrence")
        views = [view for view in content_views(output) if view.field_path == occurrence.field_path]
        if len(views) != 1 or views[0].text != document.text:
            raise UnitAnalysisError(f"{path}: source body/field path does not match the recorded output")
        if occurrence.raw.get("trace_content_ids") != item_trace_ids(output):
            raise UnitAnalysisError(f"{path}: trace content identifiers do not match the recorded output")
        return occurrence, len(document.text)

    def output_refs(self) -> list[dict[str, Any]]:
        """Return full decoded-body evidence spans without semantic variant IDs."""
        refs: list[dict[str, Any]] = []
        for occurrence, length in zip(self.evidence_occurrences, self._body_lengths, strict=True):
            trace_ids = occurrence.raw["trace_content_ids"]
            refs.append({
                "content_id": occurrence.content_id.value, "content_location": "output",
                "mapping_type": "span", "span": {"start": 0, "end": length},
                "field_path": occurrence.field_path,
                "source_id": occurrence.source_id.value,
                "occurrence_id": occurrence.occurrence_id.value,
                "trace_content_id": trace_ids[0] if len(trace_ids) == 1 else None,
            })
        return refs
