"""Independent v0.4 evidence checks against decoded, immutable operation facts."""
from __future__ import annotations

from collections import defaultdict
from dataclasses import dataclass
from typing import Any, Callable

from .common import canonical_text
from .observations import ACCEPTED_STATE_SCHEMAS, CONTINUITY_RULE_BY_SCHEMA, scoped_candidate
from .source_inventory import (
    SourceId,
    UnitAnalysisError,
    content_views,
    source_documents,
)
from .unit_analysis import UnitAnalysisIndex
from .unit_analysis_coverage import _raw_variants
from .state_semantics import EXACT_TEXT, NORMALIZED_TEXT, REWORDING, is_rewording, same_local_information
from .state_output_lineage import OutputLineageIndex, effect_covers_ref

ErrorSink = Callable[[str, str], None]
SEMANTIC_FIELDS = (
    "semantic_key", "global_semantic_key", "semantic_version_id", "content",
    "content_parts", "raw_variants", "occurrence_evidence", "mas_attributes",
)


@dataclass(frozen=True)
class SourcePosition:
    content_id: str
    field_path: str | None
    start: int
    end: int

    @classmethod
    def parse(cls, raw: Any) -> SourcePosition:
        if not isinstance(raw, dict) or raw.get("mapping_type") != "span":
            raise UnitAnalysisError("Exact semantic evidence requires a span mapping")
        content_id, field_path, span = raw.get("content_id"), raw.get("field_path"), raw.get("span")
        if not isinstance(content_id, str) or not content_id or "field_path" not in raw or (field_path is not None and not isinstance(field_path, str)):
            raise UnitAnalysisError("Exact semantic evidence requires a content ID and explicit decoded field path")
        if not isinstance(span, dict) or set(span) != {"start", "end"}:
            raise UnitAnalysisError("Exact semantic evidence requires an explicit start/end span")
        start, end = span["start"], span["end"]
        if type(start) is not int or type(end) is not int or not 0 <= start < end <= 2**53 - 1:
            raise UnitAnalysisError("Exact semantic evidence requires safe integer Python Unicode offsets")
        return cls(content_id, field_path, start, end)

    def overlaps(self, other: SourcePosition) -> bool:
        return (self.content_id, self.field_path) == (other.content_id, other.field_path) and self.start < other.end and other.start < self.end

    def contains(self, other: SourcePosition) -> bool:
        return (self.content_id, self.field_path) == (other.content_id, other.field_path) and self.start <= other.start and other.end <= self.end


@dataclass(frozen=True)
class RealizedVariant:
    variant_id: str
    operation_id: str
    location: str
    positions: tuple[SourcePosition, ...]
    content: str


class SourceEvidenceIndex:
    def __init__(self, normalized: dict[str, Any], analysis: UnitAnalysisIndex | None = None) -> None:
        self.analysis = analysis
        self.qualified = normalized.get("state_observation", {}).get("mode") == "qualified"
        self.operations = {operation["operation_id"]: operation for operation in normalized["operations"]}
        self.first_models: dict[str, dict[str, Any]] = {}
        for operation in normalized["operations"]:
            if operation["operation_type"] == "model_call":
                self.first_models.setdefault(operation["actor"]["agent_id"], operation)
        self.bodies: dict[tuple[str, str | None], tuple[str, str, str, str]] = {}
        for operation in normalized["operations"]:
            for location in ("input", "output"):
                for item in operation[location]:
                    for view in content_views(item):
                        self.bodies[(item["content_id"], view.field_path)] = (view.text, operation["operation_id"], location, SourceId.from_text(view.text).value)
        self.documents = {source_id.value: document for source_id, document in source_documents(normalized).items()}
        self.output_lineage = OutputLineageIndex(self.documents.values())
        self.occurrences = {
            occurrence["occurrence_id"]: (document.source_id.value, occurrence)
            for document in self.documents.values() for occurrence in document.occurrences
        }
        self._later_delivery_cache: dict[tuple[str, int, int], set[str]] = {}

    def later_delivery_trace_ids(self, agent_id: str, activation_index: int, observation_index: int) -> set[str]:
        key = agent_id, activation_index, observation_index
        if key not in self._later_delivery_cache:
            self._later_delivery_cache[key] = {
                trace_id
                for _, occurrence in self.occurrences.values()
                if occurrence["location"] == "output" and occurrence["agent_id"] == agent_id
                and activation_index <= self.operations[occurrence["operation_id"]]["operation_index"] < observation_index
                for trace_id in occurrence["trace_content_ids"]
            }
        return self._later_delivery_cache[key]

    def extract(self, mapping: Any, *, operation_id: str | None = None, location: str | None = None) -> tuple[SourcePosition, str]:
        position = SourcePosition.parse(mapping)
        body = self.bodies.get((position.content_id, position.field_path))
        if body is None:
            raise UnitAnalysisError("Evidence does not resolve an actual decoded operation body")
        text, actual_operation, actual_location, source_id = body
        if operation_id is not None and operation_id != actual_operation:
            raise UnitAnalysisError("Evidence resolves another operation")
        if location is not None and location != actual_location:
            raise UnitAnalysisError("Evidence resolves the wrong input/output location")
        if mapping.get("content_location") != actual_location:
            raise UnitAnalysisError("Evidence does not preserve its actual content_location")
        if position.end > len(text):
            raise UnitAnalysisError("Evidence span exceeds the decoded source body")
        if mapping.get("source_id") != source_id:
            raise UnitAnalysisError("Evidence source_id does not match the actual decoded body")
        return position, text[position.start:position.end]

    def output_relevance(self, unit: dict[str, Any], operation: dict[str, Any], refs: list[dict[str, Any]], traced_refs: list[dict[str, Any]]) -> None:
        """Creation sources survive independently of the current input mappings.

        Dataset-only checks establish exact source and actual delivery. When an
        analysis is supplied, support must be a complete equivalent output
        candidate or an exact part replayed through the same recorded trace
        item into the target's authored input realization.
        """
        authorized_ids = {
            ref["content_id"]
            for effect in operation["effects"]
            if effect.get("effect_type") == "add_information_to_agent" and effect.get("target_agent_id") == unit["agent_id"]
            for content in effect.get("added_content", []) for ref in content.get("source_output_refs", [])
        }
        claimed = set()
        for ref in refs:
            self.extract(ref, operation_id=operation["operation_id"], location="output")
            occurrence = self.occurrences.get(ref.get("occurrence_id"))
            if ref["content_id"] not in authorized_ids or occurrence is None or occurrence[1]["agent_id"] != unit["agent_id"] or occurrence[1]["location"] != "output" or occurrence[1]["content_id"] != ref["content_id"] or occurrence[1]["field_path"] != ref["field_path"] or not effect_covers_ref(operation, unit["agent_id"], ref):
                raise UnitAnalysisError("Output lineage lacks an actual target-specific information effect and decoded occurrence")
            marker = canonical_text(ref)
            if marker in claimed:
                raise UnitAnalysisError("Output lineage repeats the same support mapping")
            claimed.add(marker)
        if self.analysis is not None:
            supported = claimed.intersection(canonical_text(ref) for ref in traced_refs)
            for candidate in self.analysis.candidates_for_operation(operation, "output", agent_id=unit["agent_id"], scope_id=(operation.get("conversation_scope") or {}).get("scope_id")):
                if candidate["global_semantic_key"] != unit["global_semantic_key"] or candidate["label"] != unit["label"] or candidate.get("tool_name") != unit.get("tool_name"):
                    continue
                mappings = {canonical_text(ref) for ref in candidate["raw_content_mappings"]}
                if mappings <= claimed:
                    supported.update(mappings)
            if supported != claimed:
                raise UnitAnalysisError("Output lineage is neither a complete equivalent output candidate nor an exact recorded input-part delivery")

    def unit(self, unit: dict[str, Any], *, state_index: int, activation_index: int) -> list[RealizedVariant]:
        for field in ("semantic_key", "global_semantic_key", "semantic_version_id"):
            if not isinstance(unit.get(field), str) or not unit[field]:
                raise UnitAnalysisError(f"Semantic unit lacks {field}")
        if not unit["global_semantic_key"].startswith("analysis:global:"):
            raise UnitAnalysisError("Semantic unit lacks an authored Global version key")
        variants = _raw_variants(unit)
        for variant in variants.values():
            for part in variant["content_parts"]:
                document = self.documents.get(part["source_id"])
                if document is None or document.text[part["span"]["start"]:part["span"]["end"]] != part["text"]:
                    raise UnitAnalysisError("Raw variant part is not its exact independently decoded source slice")
        raw_mappings = unit.get("raw_content_mappings")
        evidence = unit.get("occurrence_evidence")
        if not isinstance(raw_mappings, list) or not isinstance(evidence, list) or not evidence:
            raise UnitAnalysisError("Semantic unit lacks actual occurrence mappings/evidence")
        mappings: dict[tuple[str, int, str], list[tuple[int, dict[str, Any]]]] = defaultdict(list)
        for index, mapping in enumerate(raw_mappings):
            if not isinstance(mapping, dict) or not isinstance(mapping.get("variant_id"), str) or type(mapping.get("part_index")) is not int or not isinstance(mapping.get("occurrence_id"), str):
                raise UnitAnalysisError("Semantic mapping lacks variant, occurrence, or part identity")
            mappings[(mapping["variant_id"], mapping["part_index"], mapping["occurrence_id"])].append((index, mapping))
        consumed: set[int] = set()
        seen_groups: set[tuple[str, tuple[str, ...]]] = set()
        supported_variants: set[str] = set()
        result: list[RealizedVariant] = []
        for group in evidence:
            if not isinstance(group, dict) or set(group) != {"variant_id", "occurrence_ids"}:
                raise UnitAnalysisError("Invalid occurrence_evidence shape")
            variant_id, occurrence_ids = group["variant_id"], group["occurrence_ids"]
            if not isinstance(variant_id, str) or variant_id not in variants or not isinstance(occurrence_ids, list) or any(not isinstance(ref, str) for ref in occurrence_ids):
                raise UnitAnalysisError("Occurrence evidence references an unknown variant or occurrence")
            parts = variants[variant_id]["content_parts"]
            if len(occurrence_ids) != len(parts):
                raise UnitAnalysisError("Occurrence realization does not preserve every ordered content part")
            signature = variant_id, tuple(occurrence_ids)
            if signature in seen_groups:
                raise UnitAnalysisError("Duplicate occurrence support is not a second physical realization")
            seen_groups.add(signature)
            boundary = None
            positions: list[SourcePosition] = []
            for part_index, (part, occurrence_id) in enumerate(zip(parts, occurrence_ids, strict=True)):
                resolved = self.occurrences.get(occurrence_id)
                if resolved is None:
                    raise UnitAnalysisError("Occurrence evidence is absent from the independent source inventory")
                source_id, occurrence = resolved
                observed = self.operations[occurrence["operation_id"]]
                observation_index = observed["operation_index"] + (occurrence["location"] == "output")
                if observation_index > state_index:
                    first_model = self.first_models.get(unit["agent_id"])
                    if (self.qualified or occurrence["location"] != "input" or first_model is None
                            or observed["operation_id"] != first_model["operation_id"]
                            or (first_model.get("input_assembly") or {}).get("effective_input_complete") is not True
                            or unit.get("first_seen_state_id") != f"S{activation_index}"):
                        raise UnitAnalysisError("Unit cites future evidence outside a proven delayed initial harness assembly")
                    later_trace_ids = self.later_delivery_trace_ids(unit["agent_id"], activation_index, observed["operation_index"])
                    if later_trace_ids & set(occurrence["trace_content_ids"]):
                        raise UnitAnalysisError("Delayed assembly moves later-delivered information before its actual delivery")
                current_boundary = (occurrence["operation_id"], occurrence["location"], occurrence["agent_id"], occurrence["scope_id"])
                if boundary is not None and boundary != current_boundary:
                    raise UnitAnalysisError("A realization crosses operation, location, agent, or scope boundaries")
                boundary = current_boundary
                if occurrence["agent_id"] != unit["agent_id"] or source_id != part["source_id"]:
                    raise UnitAnalysisError("Occurrence does not belong to the local observer or composed source")
                scope = unit.get("conversation_scope")
                if scope is not None and scope.get("scope_id") != occurrence["scope_id"]:
                    raise UnitAnalysisError("Occurrence does not belong to the unit conversation scope")
                matches = mappings.get((variant_id, part_index, occurrence_id), [])
                if len(matches) != 1:
                    raise UnitAnalysisError("Every composed part requires exactly one matching occurrence mapping")
                mapping_index, mapping = matches[0]
                position, text = self.extract(mapping, operation_id=occurrence["operation_id"], location=occurrence["location"])
                if mapping.get("span") != part["span"] or mapping.get("content_id") != occurrence["content_id"] or mapping.get("field_path") != occurrence["field_path"] or text != part["text"]:
                    raise UnitAnalysisError("Occurrence mapping does not preserve its exact source slice")
                if any(position.overlaps(other) for other in positions):
                    raise UnitAnalysisError("A realization duplicates or overlaps a physical source position")
                positions.append(position)
                consumed.add(mapping_index)
            supported_variants.add(variant_id)
            if boundary is None:
                raise UnitAnalysisError("An occurrence realization is empty")
            result.append(RealizedVariant(variant_id, boundary[0], boundary[1], tuple(positions), variants[variant_id]["content"]))
        if set(variants) != supported_variants or consumed != set(range(len(raw_mappings))):
            raise UnitAnalysisError("Unit contains an unsupported raw variant or mapping outside its current occurrence evidence")
        return result


def _input_occurrences(index: SourceEvidenceIndex, state: dict[str, Any], agent: dict[str, Any], operation: dict[str, Any], realizations: dict[str, list[RealizedVariant]]) -> None:
    next_input = agent.get("next_operation_input")
    if not isinstance(next_input, dict) or next_input.get("operation_id") != operation["operation_id"]:
        raise UnitAnalysisError("Actual actor before-state lacks its canonical operation input")
    occurrences = next_input.get("input_occurrences")
    if not isinstance(occurrences, list):
        raise UnitAnalysisError("Canonical operation input requires input_occurrences")
    units = {unit["unit_id"]: unit for unit in agent["information_units"]}
    by_state_id = {unit["state_unit_id"]: unit for unit in units.values()}
    by_local: dict[str, set[SourcePosition]] = defaultdict(set)
    for mapping in next_input.get("local_to_input_mappings", []):
        local_id = mapping.get("source_local_state_unit_id")
        if mapping.get("operation_id") != operation["operation_id"]:
            raise UnitAnalysisError("Local-to-input mapping belongs to another operation")
        local = by_state_id.get(local_id)
        if local is not None and not local.get("resource_name") and (mapping.get("inclusion") != "full" or mapping.get("included_part") is not None):
            raise UnitAnalysisError("A complete authored input realization requires full semantic inclusion, regardless of source span shape")
        for ref in mapping.get("input_content_refs", []):
            if ref.get("mapping_type") == "span":
                by_local[local_id].add(SourcePosition.parse(ref))
    expected = {
        (unit_id, realization.positions, realization.content)
        for unit_id in units for realization in realizations.get(unit_id, [])
        if realization.operation_id == operation["operation_id"] and realization.location == "input"
    }
    seen_ids: set[str] = set()
    seen: set[tuple[str, tuple[SourcePosition, ...], str]] = set()
    occupied: dict[str, list[SourcePosition]] = defaultdict(list)
    for occurrence in occurrences:
        if not isinstance(occurrence, dict) or set(occurrence) != {"occurrence_id", "source_unit_id", "content", "raw_content_mappings"}:
            raise UnitAnalysisError("Canonical input occurrence has invalid fields")
        occurrence_id, unit_id = occurrence["occurrence_id"], occurrence["source_unit_id"]
        if not isinstance(occurrence_id, str) or not occurrence_id or occurrence_id in seen_ids:
            raise UnitAnalysisError("Input occurrence IDs must be nonempty and unique")
        seen_ids.add(occurrence_id)
        if not isinstance(unit_id, str) or unit_id not in units or units[unit_id].get("agent_id") != operation["actor"]["agent_id"]:
            raise UnitAnalysisError("Input occurrence must name the actual actor's stable Local UID at this before-state")
        unit = units[unit_id]
        refs = occurrence["raw_content_mappings"]
        if not isinstance(refs, list) or not refs:
            raise UnitAnalysisError("Input occurrence requires its exact ordered source mappings")
        positions: list[SourcePosition] = []
        fragments: list[str] = []
        for ref in refs:
            position, fragment = index.extract(ref, operation_id=operation["operation_id"], location="input")
            if ref not in unit["raw_content_mappings"] or position not in by_local[unit["state_unit_id"]]:
                raise UnitAnalysisError("Input occurrence is not bound by the current unit and local-to-input membership")
            if any(position.overlaps(other) for other in [*positions, *occupied[unit_id]]):
                raise UnitAnalysisError("Input occurrences duplicate or overlap physical positions for one local identity")
            positions.append(position)
            fragments.append(fragment)
        if occurrence["content"] != "".join(fragments):
            raise UnitAnalysisError("Input occurrence content is not the exact ordered concatenation of decoded source slices")
        signature = unit_id, tuple(positions), occurrence["content"]
        if signature not in expected or signature in seen:
            raise UnitAnalysisError("Input occurrence is not a unique complete currently supported raw realization")
        seen.add(signature)
        occupied[unit_id].extend(positions)
    if seen != expected:
        raise UnitAnalysisError("Canonical input occurrences omit a real directly observed realization")


def global_identity(unit: dict[str, Any]) -> tuple[Any, ...]:
    if unit.get("resource_name"):
        return "resource", unit["resource_name"]
    if unit.get("tool_name"):
        return "tool", unit["tool_name"]
    return unit.get("label"), unit.get("global_semantic_key")


def _global_evidence(state: dict[str, Any], error: ErrorSink) -> None:
    local = {unit["state_unit_id"]: unit for agent in state["agents"] for unit in agent["information_units"]}
    globals_by_id = {unit["state_global_unit_id"]: unit for unit in state["global"]["information_units"]}
    groups: dict[tuple[Any, ...], str] = {}
    for mapping in state["global"]["global_to_local_mappings"]:
        target = globals_by_id.get(mapping["state_global_unit_id"])
        members = [local[ref] for ref in mapping["local_state_unit_ids"] if ref in local]
        if target is None or not members:
            continue  # Totality has its own native check.
        identities = {global_identity(member) for member in members}
        if len(identities) != 1:
            error("global_semantic_identity", f"{target['state_global_unit_id']} merges incompatible authored version keys or resources.")
            continue
        identity = next(iter(identities))
        if identity in groups:
            error("global_semantic_identity", f"{target['state_global_unit_id']} duplicates the semantic equivalence group {groups[identity]}.")
        groups[identity] = target["state_global_unit_id"]
        expected_raw = {canonical_text(ref) for member in members for ref in member["raw_content_mappings"]}
        actual_raw = target.get("raw_content_mappings")
        if not isinstance(actual_raw, list) or len(actual_raw) != len(expected_raw) or {canonical_text(ref) for ref in actual_raw} != expected_raw:
            error("global_source_aggregation", f"{target['state_global_unit_id']} does not preserve exactly its members' raw source mappings.")
        if target.get("resource_name") or target.get("tool_name"):
            continue
        if target.get("global_semantic_key") != members[0].get("global_semantic_key"):
            error("global_semantic_identity", f"{target['state_global_unit_id']} loses its authored version equivalence key.")
        expected = [{field: member[field] for field in ("unit_id", "agent_id", *SEMANTIC_FIELDS) if field in member} for member in members]
        actual = target.get("member_representations")
        if not isinstance(actual, list) or any(not isinstance(value, dict) or not isinstance(value.get("agent_id"), str) or not isinstance(value.get("unit_id"), str) for value in actual) or sorted(actual, key=lambda value: (value["agent_id"], value["unit_id"])) != sorted(expected, key=lambda value: (value["agent_id"], value["unit_id"])):
            error("global_member_representations", f"{target['state_global_unit_id']} does not preserve each actual local semantic representation.")
        if not any(target.get("raw_variants") == member.get("raw_variants") and any(
            target.get("content") == variant["content"] and target.get("content_parts") == variant["content_parts"]
            for variant in member.get("raw_variants", [])
        ) for member in members):
            error("global_canonical_variant", f"{target['state_global_unit_id']} canonical content is not one supported local representation.")


def _lineage(index: SourceEvidenceIndex, previous: dict[str, Any], current: dict[str, Any], operation: dict[str, Any], error: ErrorSink) -> None:
    # Each document keeps the continuity rule of its own schema version.
    rule = CONTINUITY_RULE_BY_SCHEMA.get(current.get("schema_version"), EXACT_TEXT)
    basis = {EXACT_TEXT: "exact canonical content", NORMALIZED_TEXT: "semantic version and normalized text"}.get(rule, "semantic version")
    old = {unit["state_unit_id"]: unit for agent in previous["agents"] for unit in agent["information_units"]}
    new = {unit["state_unit_id"]: unit for agent in current["agents"] for unit in agent["information_units"]}
    old_by_uid = {unit["unit_id"]: unit for unit in old.values()}
    if index.analysis is not None:
        new_uids = {unit["unit_id"] for unit in new.values()}
        for invalidation in index.analysis.state_invalidations:
            if invalidation.operation_id.value != operation["operation_id"]:
                continue
            key = scoped_candidate(
                {"semantic_key": f"analysis:identity:{invalidation.semantic_key.value}"}, operation, index.qualified,
            )["semantic_key"]
            targets = [unit for unit in old.values() if unit["agent_id"] == invalidation.agent_id.value and unit.get("semantic_key") == key]
            if len(targets) != 1 or targets[0]["label"] != "state" or targets[0].get("semantic_version_id") != invalidation.version_id.value:
                error("state_invalidation", f"{operation['operation_id']} lacks the exact active State version named by its authored invalidation.")
            elif targets[0]["unit_id"] in new_uids:
                error("state_invalidation", f"{current['state_id']} retains {targets[0]['unit_id']} after its source-bound invalidation boundary.")
    for agent in current["agents"]:
        changes = agent["changes_from_previous_state"]
        classified = [ref for name in ("added_unit_ids", "modified_unit_ids", "unchanged_unit_ids") for ref in changes[name]]
        if len(classified) != len(set(classified)):
            error("local_delta_partition", f"{current['state_id']} {agent['agent_id']} classifies a current unit more than once.")
        for unit in agent["information_units"]:
            prior = old_by_uid.get(unit["unit_id"])
            if prior is None:
                expected = "added_unit_ids"
            else:
                same = same_local_information(prior, unit, rule=rule)
                expected = "unchanged_unit_ids" if same else "modified_unit_ids"
                if prior.get("semantic_key") != unit.get("semantic_key") and not unit.get("resource_name"):
                    error("stable_local_identity", f"{unit['state_unit_id']} silently changes its authored semantic identity.")
            if unit["state_unit_id"] not in changes[expected]:
                error("local_delta_content", f"{unit['state_unit_id']} must be {expected.removesuffix('_unit_ids')} according to its {basis} and role.")
        current_uids = {unit["unit_id"] for unit in agent["information_units"]}
        removed = {unit["state_unit_id"] for unit in old.values() if unit["agent_id"] == agent["agent_id"] and unit["unit_id"] not in current_uids}
        if len(changes["removed_unit_ids"]) != len(removed) or set(changes["removed_unit_ids"]) != removed:
            error("local_delta_partition", f"{current['state_id']} {agent['agent_id']} removed delta disagrees with the previous local pool.")
    for link in current["links_from_previous_state"]:
        target = new.get(link.get("target_state_unit_id"))
        if target is None or target.get("resource_name"):
            continue
        sources = [old[ref] for ref in link.get("source_state_unit_ids", []) if ref in old]
        relation = link.get("relation")
        if relation == "reorganized_from":
            error("unit_lineage_relevance", f"{link['link_id']} invents reorganization without an authored ancestry contract.")
        if relation in {"unchanged", "modified"}:
            if len(sources) != 1 or sources[0]["unit_id"] != target["unit_id"]:
                error("unit_lineage_relevance", f"{link['link_id']} does not continue its own previous Local UID.")
            elif relation != ("unchanged" if same_local_information(sources[0], target, rule=rule) else "modified"):
                error("unit_lineage_relevance", f"{link['link_id']} relation disagrees with the {basis} change.")
            elif (link.get("change_kind") == REWORDING) != (rule == NORMALIZED_TEXT and relation == "modified" and is_rewording(sources[0], target)):
                error("unit_lineage_relevance", f"{link['link_id']} must carry change_kind {REWORDING!r} exactly when it is a same-version rewording.")
        elif sources and any(global_identity(source) != global_identity(target) for source in sources):
            error("unit_lineage_relevance", f"{link['link_id']} attributes creation to an unrelated source unit.")
        output_refs = link.get("source_output_refs", [])
        traced_refs: list[dict[str, Any]] = []
        if relation != "unchanged":
            try:
                # Required evidence comes from the recorded boundary, not from
                # optional lineage fields in the document being validated.
                traced_refs = index.output_lineage.references_for_input(
                    operation, index.operations.get(current.get("before_operation_id")), target, target["agent_id"],
                )
                required_refs = list(traced_refs)
                if relation == "modified":
                    if index.analysis is not None:
                        # An equivalent input variant can replace every raw
                        # output mapping without superseding the delivered
                        # semantic version. Keep its authored output support.
                        for candidate in index.analysis.candidates_for_operation(
                            operation, "output", agent_id=target["agent_id"],
                            scope_id=(operation.get("conversation_scope") or {}).get("scope_id"),
                        ):
                            scoped = scoped_candidate(candidate, operation, index.qualified)
                            if all(scoped.get(key) == target.get(key) for key in (
                                "semantic_key", "semantic_version_id", "global_semantic_key", "label", "tool_name",
                            )):
                                required_refs.extend(scoped["raw_content_mappings"])
                    required_refs.extend(
                        ref for ref in target.get("raw_content_mappings", [])
                        if ref.get("content_location") == "output"
                        and (body := index.bodies.get((ref.get("content_id"), ref.get("field_path"))))
                        and body[1] == operation["operation_id"]
                    )
                positions = [SourcePosition.parse(ref) for ref in output_refs]
                for expected_ref in required_refs:
                    expected_position = SourcePosition.parse(expected_ref)
                    if not any(position.contains(expected_position) for position in positions):
                        raise UnitAnalysisError("State transition lost an exact recorded producing-output contribution")
            except UnitAnalysisError as failure:
                error("unit_lineage_exact_source", f"{link['link_id']}: {failure}.")
        if sources and relation not in {"unchanged", "modified"} and not output_refs:
            error("unit_lineage_relevance", f"{link['link_id']} claims a new derived unit without actual output evidence.")
        if output_refs:
            try:
                index.output_relevance(target, operation, output_refs, traced_refs)
            except UnitAnalysisError as failure:
                error("unit_lineage_exact_source", f"{link['link_id']}: {failure}.")
            if relation in {"retrieved_from", "reasoned_from", "delivered_from"}:
                content_ids = {ref["content_id"] for ref in output_refs}
                additions = {
                    effect.get("addition_type") for effect in operation.get("effects", [])
                    if effect.get("effect_type") == "add_information_to_agent" and effect.get("target_agent_id") == target["agent_id"]
                    and any(ref["content_id"] in content_ids for content in effect.get("added_content", []) for ref in content.get("source_output_refs", []))
                }
                runtime_relation = "reasoned_from" if operation["operation_type"] == "model_call" else "retrieved_from"
                expected_relation = {
                    "tool_result": "retrieved_from", "reasoning_result": "reasoned_from", "message": "delivered_from",
                    "runtime_information": runtime_relation, "error_information": runtime_relation,
                }
                if len(additions) == 1 and (expected := expected_relation.get(next(iter(additions)))) and relation != expected:
                    error("unit_lineage_relation", f"{link['link_id']} must use {expected} for its recorded information effect.")
        if target["unit_id"] not in old_by_uid and target.get("created_by_operation_id") is not None and not output_refs and relation != "assembled_from_harness":
            error("unit_lineage_creator", f"{link['link_id']} assigns an operation creator without exact output evidence.")


def validate_state_evidence(normalized: dict[str, Any], state_data: dict[str, Any], error: ErrorSink, analysis: UnitAnalysisIndex | None = None) -> None:
    index = SourceEvidenceIndex(normalized, analysis)
    operations = normalized["operations"]
    states = state_data["states"]
    activated: dict[str, int] = {}
    ever_local_ids: set[str] = set()
    previous_local_ids: set[str] = set()
    known_agents = {agent["agent_id"] for agent in normalized["agents"]}
    for state_index, state in enumerate(states):
        if state.get("schema_version") not in ACCEPTED_STATE_SCHEMAS or state.get("run_id") != normalized["run_id"]:
            error("state_schema_version", f"{state.get('state_id')} must bind the current run and one of {', '.join(ACCEPTED_STATE_SCHEMAS)}.")
        if state_index < len(operations):
            actor_id = operations[state_index]["actor"]["agent_id"]
            if actor_id in known_agents and not any(agent["agent_id"] == actor_id for agent in state["agents"]):
                error("input_occurrence_evidence", f"{state['state_id']} lacks the actual next operation actor's before-state.")
        for agent in state["agents"]:
            if agent["information_units"]:
                activated.setdefault(agent["agent_id"], state_index)
            realized: dict[str, list[RealizedVariant]] = {}
            for unit in agent["information_units"]:
                if unit.get("agent_id") != agent["agent_id"] or unit.get("state_unit_id") != state["state_id"] + unit["unit_id"] or not unit["unit_id"].startswith(agent["agent_id"] + "U"):
                    error("local_unit_owner", f"{unit.get('state_unit_id')} does not bind its enclosing actor and stable Local UID.")
                if unit.get("first_seen_state_id") not in {f"S{index}" for index in range(state_index + 1)}:
                    error("local_unit_lifecycle", f"{unit.get('state_unit_id')} has an invalid or future first-observation state.")
                if unit["unit_id"] in ever_local_ids and unit["unit_id"] not in previous_local_ids:
                    error("stable_local_lifecycle", f"{unit['state_unit_id']} revives a previously removed Local UID.")
                if unit.get("resource_name"):
                    continue
                try:
                    realized[unit["unit_id"]] = index.unit(unit, state_index=state_index, activation_index=activated[agent["agent_id"]])
                except UnitAnalysisError as failure:
                    error("unit_exact_evidence", f"{unit.get('state_unit_id')}: {failure}.")
            if state_index < len(operations) and operations[state_index]["actor"]["agent_id"] == agent["agent_id"]:
                try:
                    _input_occurrences(index, state, agent, operations[state_index], realized)
                except UnitAnalysisError as failure:
                    error("input_occurrence_evidence", f"{state['state_id']} {agent['agent_id']}: {failure}.")
            elif agent.get("next_operation_input") is not None:
                error("input_occurrence_evidence", f"{state['state_id']} {agent['agent_id']} carries another actor's or a nonexistent next input.")
        _global_evidence(state, error)
        if 0 < state_index <= len(operations):
            _lineage(index, states[state_index - 1], state, operations[state_index - 1], error)
        previous_local_ids = {unit["unit_id"] for agent in state["agents"] for unit in agent["information_units"]}
        ever_local_ids.update(previous_local_ids)


def validate_authored_state_bindings(analysis: UnitAnalysisIndex, normalized: dict[str, Any], state_data: dict[str, Any], error: ErrorSink) -> None:
    """Raw source fidelity cannot substitute for the authored identity decision."""
    expected: dict[tuple[str, str, str, str, tuple[str, ...]], dict[str, Any]] = {}
    scoped = normalized.get("state_observation", {}).get("mode") == "qualified"
    for realization in analysis.realizations:
        context = realization.context
        semantic_key = f"analysis:identity:{realization.unit.semantic_key.value}"
        if scoped and context.scope_id is not None:
            semantic_key = f"scope:{context.scope_id.value}:{semantic_key}"
        key = (
            context.agent_id.value, semantic_key, realization.version.version_id.value,
            realization.variant.variant_id.value, tuple(occurrence.occurrence_id.value for occurrence in realization.occurrences),
        )
        expected[key] = {
            "label": realization.unit.label.value,
            "title": realization.unit.title,
            "tool_name": realization.unit.tool_name.value if realization.unit.tool_name is not None else None,
            "global_semantic_key": f"analysis:global:{realization.version.global_semantic_key.value}",
            "variant": realization.variant.to_dict(),
        }
    for state in state_data["states"]:
        for agent in state["agents"]:
            for unit in agent["information_units"]:
                if unit.get("resource_name"):
                    continue
                raw_variants, occurrence_evidence = unit.get("raw_variants"), unit.get("occurrence_evidence")
                if not isinstance(raw_variants, list) or not isinstance(occurrence_evidence, list) or any(not isinstance(unit.get(field), str) for field in ("semantic_key", "semantic_version_id")):
                    continue
                variants = {variant.get("variant_id"): variant for variant in raw_variants if isinstance(variant, dict) and isinstance(variant.get("variant_id"), str)}
                for evidence in occurrence_evidence:
                    if not isinstance(evidence, dict) or not isinstance(evidence.get("variant_id"), str) or not isinstance(evidence.get("occurrence_ids"), list) or any(not isinstance(ref, str) for ref in evidence["occurrence_ids"]):
                        continue  # The independent exact-evidence validator reports malformed groups.
                    key = agent["agent_id"], unit.get("semantic_key"), unit.get("semantic_version_id"), evidence.get("variant_id"), tuple(evidence["occurrence_ids"])
                    authored = expected.get(key)
                    if authored is None or any(unit.get(field) != authored[field] for field in ("label", "title", "tool_name", "global_semantic_key")) or variants.get(evidence.get("variant_id")) != authored["variant"]:
                        error("unit_authored_binding", f"{unit.get('state_unit_id')} changes an authored identity, version, role, Global equivalence, or raw variant binding.")
