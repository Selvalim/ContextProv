"""Checked offline semantic identities; runtime materialization never infers meaning."""
from __future__ import annotations

from collections import defaultdict
from typing import Any

from .common import digest
from .source_inventory import (
    OccurrenceId,
    SourceDocument,
    SourceId,
    UnitAnalysisError,
    build_source_inventory,
    content_views,
    inventory_fingerprint,
    operations_source_fingerprint,
)
from .unit_analysis_model import (
    AgentId, BoundOccurrence, ContentId, ContentPart, GlobalSemanticKey, InputLabel,
    ObservationContext, OperationId, RawVariant, Realization, ScopeId,
    SemanticKey, SemanticUnit, SemanticVersion, ToolName, VariantId, VersionId,
    exact_fields, require_array, require_limitations, require_text, uncovered_ranges,
)
from .state_invalidations import StateInvalidation

INPUT_LABELS = frozenset(label.value for label in InputLabel)
SCHEMA_VERSION = "unit-analysis-v0.2"


def _parse_units(value: Any, documents: dict[SourceId, SourceDocument]) -> dict[SemanticKey, SemanticUnit]:
    units: dict[SemanticKey, SemanticUnit] = {}
    global_roles: dict[GlobalSemanticKey, tuple[InputLabel, ToolName | None]] = {}
    for index, raw in enumerate(require_array(value, "analysis.units")):
        path = f"analysis.units[{index}]"
        exact_fields(raw, {"semantic_key", "label", "title", "tool_name", "identity_rationale", "versions"}, path)
        key = SemanticKey.parse(raw["semantic_key"])
        if key in units:
            raise UnitAnalysisError(f"{path}: duplicate semantic identity {key.value}")
        label = InputLabel.parse(raw["label"], f"{path}.label")
        title = require_text(raw["title"], f"{path}.title")
        rationale = require_text(raw["identity_rationale"], f"{path}.identity_rationale")
        tool = ToolName.parse(raw["tool_name"]) if label == InputLabel.TOOL else None
        if label != InputLabel.TOOL and raw["tool_name"] is not None:
            raise UnitAnalysisError(f"{path}.tool_name: only tool definitions may name a tool")
        versions: dict[VersionId, SemanticVersion] = {}
        version_global_keys: set[GlobalSemanticKey] = set()
        for version_index, version_raw in enumerate(require_array(raw["versions"], f"{path}.versions", nonempty=True)):
            vpath = f"{path}.versions[{version_index}]"
            exact_fields(version_raw, {"version_id", "global_semantic_key", "rationale", "variants"}, vpath)
            version_id = VersionId.parse(version_raw["version_id"])
            if version_id in versions:
                raise UnitAnalysisError(f"{vpath}: duplicate semantic version {version_id.value}")
            global_key = GlobalSemanticKey.parse(version_raw["global_semantic_key"])
            if global_key in version_global_keys:
                raise UnitAnalysisError(f"{vpath}: distinct versions of one identity cannot reuse a global equivalence key; use raw variants for equivalent expressions")
            version_global_keys.add(global_key)
            role = (label, tool)
            if global_key in global_roles and global_roles[global_key] != role:
                raise UnitAnalysisError(f"{vpath}: global semantic equivalence cannot cross roles or tool names")
            global_roles[global_key] = role
            version_rationale = require_text(version_raw["rationale"], f"{vpath}.rationale")
            variants: dict[VariantId, RawVariant] = {}
            seen_parts: set[tuple[ContentPart, ...]] = set()
            for variant_index, variant_raw in enumerate(require_array(version_raw["variants"], f"{vpath}.variants", nonempty=True)):
                rpath = f"{vpath}.variants[{variant_index}]"
                exact_fields(variant_raw, {"variant_id", "parts", "rationale"}, rpath)
                variant_id = VariantId.parse(variant_raw["variant_id"])
                if variant_id in variants:
                    raise UnitAnalysisError(f"{rpath}: duplicate raw variant {variant_id.value}")
                parts = tuple(ContentPart.parse(part, documents, f"{rpath}.parts[{i}]") for i, part in enumerate(require_array(variant_raw["parts"], f"{rpath}.parts", nonempty=True)))
                if not any(part.text.strip() for part in parts):
                    raise UnitAnalysisError(f"{rpath}: a semantic block cannot contain only whitespace")
                if parts in seen_parts:
                    raise UnitAnalysisError(f"{rpath}: duplicate variant parts; bind the existing variant to each occurrence")
                seen_parts.add(parts)
                variants[variant_id] = RawVariant(variant_id, parts, require_text(variant_raw["rationale"], f"{rpath}.rationale"))
            versions[version_id] = SemanticVersion(version_id, global_key, variants, version_rationale)
        units[key] = SemanticUnit(key, label, title, tool, versions, rationale)
    return units


def _occurrence_index(normalized: dict[str, Any], documents: dict[SourceId, SourceDocument]) -> dict[OccurrenceId, BoundOccurrence]:
    operations = {OperationId.parse(operation["operation_id"]): operation for operation in normalized["operations"]}
    agents = {AgentId.parse(agent["agent_id"]) for agent in normalized["agents"]}
    result: dict[OccurrenceId, BoundOccurrence] = {}
    for source_id, document in documents.items():
        for raw in document.occurrences:
            occurrence_id = OccurrenceId.parse(raw["occurrence_id"])
            context = ObservationContext.parse(raw["operation_id"], raw["location"], raw["agent_id"], raw["scope_id"])
            operation = operations.get(context.operation_id)
            if operation is None or context.agent_id not in agents:
                raise UnitAnalysisError(f"inventory: occurrence {occurrence_id.value} has unknown operation or agent")
            expected_scope = (operation.get("conversation_scope") or {}).get("scope_id")
            if raw["scope_id"] != expected_scope:
                raise UnitAnalysisError(f"inventory: occurrence {occurrence_id.value} has inconsistent scope")
            if occurrence_id in result:
                raise UnitAnalysisError(f"inventory: duplicate occurrence {occurrence_id.value}")
            result[occurrence_id] = BoundOccurrence(occurrence_id, source_id, context, ContentId.parse(raw["content_id"]), raw["field_path"], raw)
    return result


def _parse_bindings(value: Any, units: dict[SemanticKey, SemanticUnit], occurrences: dict[OccurrenceId, BoundOccurrence]) -> list[Realization]:
    result: list[Realization] = []
    seen: set[tuple[SemanticKey, VersionId, VariantId, tuple[OccurrenceId, ...]]] = set()
    versions_at_boundary: dict[tuple[ObservationContext, SemanticKey], VersionId] = {}
    used: set[tuple[SemanticKey, VersionId, VariantId]] = set()
    for index, raw in enumerate(require_array(value, "analysis.bindings")):
        path = f"analysis.bindings[{index}]"
        exact_fields(raw, {"semantic_key", "version_id", "variant_id", "agent_id", "scope_id", "occurrence_groups", "rationale", "reuse_rationale"}, path)
        key, version_id, variant_id = SemanticKey.parse(raw["semantic_key"]), VersionId.parse(raw["version_id"]), VariantId.parse(raw["variant_id"])
        unit = units.get(key)
        if unit is None or version_id not in unit.versions or variant_id not in unit.versions[version_id].variants:
            raise UnitAnalysisError(f"{path}: unknown semantic identity, version, or raw variant")
        version = unit.versions[version_id]
        variant = version.variants[variant_id]
        agent_id = AgentId.parse(raw["agent_id"])
        scope_id = ScopeId.parse(raw["scope_id"]) if raw["scope_id"] is not None else None
        rationale = require_text(raw["rationale"], f"{path}.rationale")
        reuse_rationale = require_text(raw["reuse_rationale"], f"{path}.reuse_rationale") if raw["reuse_rationale"] is not None else None
        for group_index, group in enumerate(require_array(raw["occurrence_groups"], f"{path}.occurrence_groups", nonempty=True)):
            gpath = f"{path}.occurrence_groups[{group_index}]"
            refs = tuple(OccurrenceId.parse(ref) for ref in require_array(group, gpath, nonempty=True))
            if len(refs) != len(variant.parts):
                raise UnitAnalysisError(f"{gpath}: require one occurrence per composed content part")
            if any(ref not in occurrences for ref in refs):
                raise UnitAnalysisError(f"{gpath}: unknown occurrence in independently verified inventory")
            bound = tuple(occurrences[ref] for ref in refs)
            context = bound[0].context
            if context.agent_id != agent_id or context.scope_id != scope_id:
                raise UnitAnalysisError(f"{gpath}: binding agent/scope does not match actual occurrence")
            if any(occurrence.context != context for occurrence in bound):
                raise UnitAnalysisError(f"{gpath}: composition must use one operation, location, agent, and scope")
            for part, occurrence in zip(variant.parts, bound, strict=True):
                if part.source_id != occurrence.source_id:
                    raise UnitAnalysisError(f"{gpath}: source part does not belong to its bound occurrence")
            spans: dict[OccurrenceId, list[tuple[int, int]]] = defaultdict(list)
            for part, occurrence in zip(variant.parts, bound, strict=True):
                previous = spans[occurrence.occurrence_id]
                if previous and part.start < previous[-1][1]:
                    raise UnitAnalysisError(f"{gpath}: parts from one occurrence must be ordered and cannot overlap")
                previous.append((part.start, part.end))
            signature = key, version_id, variant_id, refs
            if signature in seen:
                raise UnitAnalysisError(f"{gpath}: duplicate occurrence realization is not a second input")
            seen.add(signature)
            boundary = context, key
            if boundary in versions_at_boundary and versions_at_boundary[boundary] != version_id:
                raise UnitAnalysisError(f"{gpath}: incompatible simultaneous versions of {key.value}; explicitly bind retained old observations as separate historical information")
            versions_at_boundary[boundary] = version_id
            used.add((key, version_id, variant_id))
            result.append(Realization(unit, version, variant, bound, rationale, reuse_rationale))
    for key, unit in units.items():
        for version_id, version in unit.versions.items():
            for variant_id in version.variants:
                if (key, version_id, variant_id) not in used:
                    raise UnitAnalysisError(f"analysis.bindings: unsupported reuse or unbound raw variant {key.value}/{version_id.value}/{variant_id.value}")
    return result


def _check_coverage(documents: dict[SourceId, SourceDocument], occurrences: dict[OccurrenceId, BoundOccurrence], realizations: list[Realization]) -> None:
    spans: dict[OccurrenceId, list[tuple[int, int, Realization]]] = defaultdict(list)
    for realization in realizations:
        for part, occurrence in zip(realization.variant.parts, realization.occurrences, strict=True):
            spans[occurrence.occurrence_id].append((part.start, part.end, realization))
    for occurrence_id, occurrence in occurrences.items():
        intervals = sorted(spans[occurrence_id], key=lambda entry: (entry[0], entry[1]))
        active: list[tuple[int, int, Realization]] = []
        for start, end, realization in intervals:
            active = [entry for entry in active if entry[1] > start]
            for _, _, other in active:
                if other.unit.semantic_key == realization.unit.semantic_key:
                    raise UnitAnalysisError(f"analysis.bindings: overlapping reuse within one identity at occurrence {occurrence_id.value}; bind one complete realization")
                if not realization.reuse_rationale or not other.reuse_rationale:
                    raise UnitAnalysisError(f"analysis.bindings: unsupported span reuse at occurrence {occurrence_id.value}; both bindings require reuse_rationale")
            active.append((start, end, realization))
        missing = uncovered_ranges(documents[occurrence.source_id].text, [(start, end) for start, end, _ in intervals])
        if missing:
            raise UnitAnalysisError(f"analysis.bindings: uncovered source text at occurrence {occurrence_id.value} ({occurrence.content_id.value}), spans {missing[:8]}")


def _operation_fingerprint(operation: dict[str, Any]) -> str:
    return digest({key: value for key, value in operation.items() if key != "derived"}, length=32)


class UnitAnalysisIndex:
    """Compile once, then resolve explicitly bound candidates without semantic inference."""

    def __init__(self, normalized: dict[str, Any], analysis: Any, inventory: Any = None):
        fields = {"schema_version", "run_id", "source_fingerprint", "inventory_fingerprint", "units", "bindings", "limitations"}
        if isinstance(analysis, dict) and "state_invalidations" in analysis:
            fields.add("state_invalidations")
        exact_fields(analysis, fields, "analysis")
        if analysis["schema_version"] != SCHEMA_VERSION:
            raise UnitAnalysisError(f"analysis.schema_version: expected {SCHEMA_VERSION}")
        if analysis["run_id"] != normalized["run_id"]:
            raise UnitAnalysisError("analysis.run_id: does not match normalized operations")
        if analysis["source_fingerprint"] != operations_source_fingerprint(normalized):
            raise UnitAnalysisError("analysis.source_fingerprint: source facts changed; reanalyse before materialization")
        expected = build_source_inventory(normalized)
        expected_fingerprint = inventory_fingerprint(expected)
        if expected.get("schema_version") != "unit-source-inventory-v0.2" or expected.get("inventory_fingerprint") != expected_fingerprint:
            raise UnitAnalysisError("inventory: independently built inventory must have a valid v0.2 fingerprint")
        if inventory is not None:
            if not isinstance(inventory, dict) or inventory.get("inventory_fingerprint") != inventory_fingerprint(inventory) or inventory_fingerprint(inventory) != expected_fingerprint:
                raise UnitAnalysisError("inventory_fingerprint: stale or altered inventory fields/body do not match independently decoded operations")
        if analysis["inventory_fingerprint"] != expected_fingerprint:
            raise UnitAnalysisError("analysis.inventory_fingerprint: stale inventory; reanalyse the independently decoded source")
        require_limitations(analysis["limitations"], "analysis.limitations")
        self.documents = {SourceId.parse(source["source_id"]): SourceDocument(SourceId.parse(source["source_id"]), source["text"], source["occurrences"]) for source in expected["sources"]}
        self.occurrences = _occurrence_index(normalized, self.documents)
        if any(occurrence.raw.get("format") == "opaque" for occurrence in self.occurrences.values()) and not analysis["limitations"]:
            raise UnitAnalysisError("analysis.limitations: opaque content requires an explicit interpretation limitation")
        self.units = _parse_units(analysis["units"], self.documents)
        self.realizations = _parse_bindings(analysis["bindings"], self.units, self.occurrences)
        _check_coverage(self.documents, self.occurrences, self.realizations)
        self.state_invalidations = StateInvalidation.parse_all(
            analysis["state_invalidations"] if "state_invalidations" in analysis else [],
            normalized=normalized, units=self.units, occurrences=self.occurrences, documents=self.documents,
        )
        self._by_context: dict[ObservationContext, list[Realization]] = defaultdict(list)
        self._by_item: dict[tuple[ObservationContext, ContentId], set[tuple[SourceId, str | None]]] = defaultdict(set)
        for realization in self.realizations:
            self._by_context[realization.context].append(realization)
        for occurrence in self.occurrences.values():
            self._by_item[(occurrence.context, occurrence.content_id)].add((occurrence.source_id, occurrence.field_path))
        self._item_fingerprints = {
            (OperationId.parse(operation["operation_id"]), location, ContentId.parse(item["content_id"])): digest(item, length=32)
            for operation in normalized["operations"] for location in ("input", "output") for item in operation[location]
        }
        # Later in-place mutations must not rewrite the indexed operation facts.
        self._operation_fingerprints = {OperationId.parse(operation["operation_id"]): _operation_fingerprint(operation) for operation in normalized["operations"]}
        self._operation_contexts = {
            OperationId.parse(operation["operation_id"]): (
                AgentId.parse(operation["actor"]["agent_id"]),
                ScopeId.parse(scope) if (scope := (operation.get("conversation_scope") or {}).get("scope_id")) is not None else None,
            ) for operation in normalized["operations"]
        }
        self._agents = {AgentId.parse(agent["agent_id"]) for agent in normalized["agents"]}

    def _context(self, operation_id: Any, location: Any, agent_id: Any, scope_id: Any) -> ObservationContext:
        context = ObservationContext.parse(operation_id, location, agent_id, scope_id)
        recorded_context = self._operation_contexts.get(context.operation_id)
        if recorded_context is None or context.agent_id not in self._agents:
            raise UnitAnalysisError("Candidate request references an unknown operation or agent")
        if context.scope_id != recorded_context[1]:
            raise UnitAnalysisError("Candidate request scope does not match the recorded operation")
        if location == "input" and context.agent_id != recorded_context[0]:
            raise UnitAnalysisError("Candidate input request agent is not the recorded actor")
        return context

    def candidates_for_operation(self, operation: dict[str, Any], location: str, *, agent_id: str, scope_id: str | None) -> list[dict[str, Any]]:
        context = self._context(operation["operation_id"], location, agent_id, scope_id)
        if _operation_fingerprint(operation) != self._operation_fingerprints[context.operation_id]:
            raise UnitAnalysisError("Candidate operation source facts differ from the indexed operation")
        return _materialize(self._by_context.get(context, []))

    def candidates(self, item: dict[str, Any], location: str, *, operation_id: str, agent_id: str, scope_id: str | None) -> list[dict[str, Any]]:
        context = self._context(operation_id, location, agent_id, scope_id)
        content_id = ContentId.parse(item["content_id"])
        requested = {(SourceId.from_text(view.text), view.field_path) for view in content_views(item)}
        actual = self._by_item.get((context, content_id), set())
        if requested != actual or not actual:
            raise UnitAnalysisError(f"{content_id.value}: unknown occurrence or changed body/field path in candidate request")
        if digest(item, length=32) != self._item_fingerprints[(context.operation_id, location, content_id)]:
            raise UnitAnalysisError(f"{content_id.value}: changed raw item or source/transport provenance in candidate request")
        selected = [realization for realization in self._by_context.get(context, []) if any(occurrence.content_id == content_id for occurrence in realization.occurrences)]
        if any(any(occurrence.content_id != content_id for occurrence in realization.occurrences) for realization in selected):
            raise UnitAnalysisError("Cross-item composition requires candidates_for_operation; an item cannot stand in for all of its evidence")
        return _materialize(selected)


def _materialize(realizations: list[Realization]) -> list[dict[str, Any]]:
    by_key: dict[SemanticKey, list[Realization]] = defaultdict(list)
    for realization in realizations:
        by_key[realization.unit.semantic_key].append(realization)
    result: list[dict[str, Any]] = []
    for grouped in by_key.values():
        first = grouped[0]
        variants: dict[VariantId, RawVariant] = {}
        mappings: list[dict[str, Any]] = []
        evidence: list[dict[str, Any]] = []
        for realization in grouped:
            variants[realization.variant.variant_id] = realization.variant
            evidence.append({"variant_id": realization.variant.variant_id.value, "occurrence_ids": [occurrence.occurrence_id.value for occurrence in realization.occurrences]})
            for index, (part, occurrence) in enumerate(zip(realization.variant.parts, realization.occurrences, strict=True)):
                trace_ids = occurrence.raw["trace_content_ids"]
                mappings.append({
                    "content_id": occurrence.content_id.value, "content_location": occurrence.context.location,
                    "mapping_type": "span", "span": {"start": part.start, "end": part.end}, "field_path": occurrence.field_path,
                    "trace_content_id": trace_ids[0] if len(trace_ids) == 1 else None,
                    "source_id": part.source_id.value, "occurrence_id": occurrence.occurrence_id.value,
                    "variant_id": realization.variant.variant_id.value, "part_index": index,
                })
        variant = first.variant
        result.append({
            "semantic_key": f"analysis:identity:{first.unit.semantic_key.value}",
            "global_semantic_key": f"analysis:global:{first.version.global_semantic_key.value}",
            "semantic_version_id": first.version.version_id.value,
            "label": first.unit.label.value, "subtype": "analyst_semantic_block", "title": first.unit.title,
            "content": variant.content, "resource_name": None, "tool_name": first.unit.tool_name.value if first.unit.tool_name else None,
            "content_parts": [part.to_dict() for part in variant.parts],
            "raw_variants": [raw.to_dict() for raw in variants.values()], "occurrence_evidence": evidence,
            "raw_content_mappings": mappings, "mas_attributes": {},
        })
    return result


def validate_unit_analysis(normalized: dict[str, Any], analysis: Any, inventory: Any = None) -> list[str]:
    try:
        UnitAnalysisIndex(normalized, analysis, inventory)
    except UnitAnalysisError as error:
        return [str(error)]
    return []


def require_valid_unit_analysis(normalized: dict[str, Any], analysis: Any, inventory: Any = None) -> None:
    UnitAnalysisIndex(normalized, analysis, inventory)


def input_coverage(operation: dict[str, Any], units: list[dict[str, Any]]) -> dict[str, Any]:
    """Check complete observed raw variants, not just a unit's chosen expression."""
    from .unit_analysis_coverage import input_coverage as check

    return check(operation, units)
