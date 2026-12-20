"""Resolve exact input parts back to recorded, target-specific output deliveries."""
from __future__ import annotations

from collections import defaultdict
from collections.abc import Iterable
from dataclasses import dataclass
from typing import Any

from .common import clone
from .source_inventory import OccurrenceId, SourceDocument, SourceId, UnitAnalysisError
from .unit_analysis_model import AgentId, OperationId


@dataclass(frozen=True)
class DecodedFieldIdentity:
    path: str
    decoding: tuple[str, ...]

    @classmethod
    def from_occurrence(cls, occurrence: dict[str, Any]) -> DecodedFieldIdentity:
        """Remove only outer serialization wrappers proven by the decoder.

        Preserve message-part indices and every inner field. Equal sibling
        bodies in the same trace item remain distinct recorded occurrences.
        """
        path = occurrence["field_path"] or "$"
        decoding = tuple(occurrence["decoding"])
        prefixes = {"direct_response": "$.response_item", "json_carrier": "$::decoded"}
        while decoding and (prefix := prefixes.get(decoding[0])):
            if not path.startswith(prefix):
                raise UnitAnalysisError("Recorded decoding does not match its output-lineage field path")
            path = "$" + path[len(prefix):]
            decoding = decoding[1:]
        return cls(path, decoding)


def output_position(ref: dict[str, Any]) -> tuple:
    return ref["content_id"], ref.get("field_path"), ref["span"]["start"], ref["span"]["end"]


def effect_covers_ref(operation: dict[str, Any], agent_id: str, ref: dict[str, Any]) -> bool:
    for effect in operation.get("effects", []):
        if effect.get("effect_type") != "add_information_to_agent" or effect.get("target_agent_id") != agent_id:
            continue
        for content in effect.get("added_content", []):
            for source in content.get("source_output_refs", []):
                if source.get("content_id") != ref["content_id"]:
                    continue
                # Source inventory admits only complete recorded output items.
                # The lineage reference may select a span inside that body.
                if source.get("mapping_type") == "full" and source.get("field_path") is None and source.get("span") is None:
                    return True
    return False


class OutputLineageIndex:
    """Body equality is insufficient: require the same recorded trace item too.

    A target's authored input part may be only a fragment of a differently
    segmented output candidate. Its exact source and delivery establish that
    fragment's origin without asserting equivalence of the two whole units.
    """

    def __init__(self, documents: Iterable[SourceDocument]):
        self.occurrences: dict[OccurrenceId, tuple[SourceDocument, dict[str, Any]]] = {}
        self.outputs: dict[tuple[OperationId, AgentId, SourceId], list[dict[str, Any]]] = defaultdict(list)
        for document in documents:
            for occurrence in document.occurrences:
                self.occurrences[OccurrenceId.parse(occurrence["occurrence_id"])] = document, occurrence
                if occurrence["location"] == "output":
                    key = OperationId.parse(occurrence["operation_id"]), AgentId.parse(occurrence["agent_id"]), document.source_id
                    self.outputs[key].append(occurrence)

    def references_for_input(
        self, operation: dict[str, Any], observed: dict[str, Any] | None,
        unit: dict[str, Any], agent_id: str,
    ) -> list[dict[str, Any]]:
        if observed is None or observed["operation_index"] != operation["operation_index"] + 1 or observed["actor"]["agent_id"] != agent_id:
            return []
        scope = (observed.get("conversation_scope") or {}).get("scope_id")
        if scope != (operation.get("conversation_scope") or {}).get("scope_id"):
            return []
        output_operation = OperationId.parse(operation["operation_id"])
        target_agent = AgentId.parse(agent_id)
        references: dict[tuple, dict[str, Any]] = {}
        for mapping in unit.get("raw_content_mappings", []):
            if mapping.get("content_location") != "input":
                continue
            record = self.occurrences.get(OccurrenceId.parse(mapping.get("occurrence_id")))
            if record is None:
                raise UnitAnalysisError("Input lineage references an unknown recorded occurrence")
            document, source = record
            if source["operation_id"] != observed["operation_id"]:
                continue
            if (source["agent_id"] != agent_id or source["scope_id"] != scope
                    or source["location"] != "input" or source["content_id"] != mapping.get("content_id")
                    or source["field_path"] != mapping.get("field_path")
                    or document.source_id.value != mapping.get("source_id")):
                raise UnitAnalysisError("Input lineage does not match its recorded observer and decoded source")
            span = mapping.get("span")
            if (mapping.get("mapping_type") != "span" or not isinstance(span, dict)
                    or type(span.get("start")) is not int or type(span.get("end")) is not int
                    or not 0 <= span["start"] < span["end"] <= len(document.text)):
                raise UnitAnalysisError("Input lineage requires an exact valid source span")
            trace_ids = set(source["trace_content_ids"])
            field_identity = DecodedFieldIdentity.from_occurrence(source)
            matches = []
            for output in self.outputs.get((output_operation, target_agent, document.source_id), []):
                if output["scope_id"] != scope or not trace_ids.intersection(output["trace_content_ids"]):
                    continue
                if DecodedFieldIdentity.from_occurrence(output) != field_identity:
                    continue
                output_traces = output["trace_content_ids"]
                ref = {
                    "content_id": output["content_id"], "content_location": "output",
                    "mapping_type": "span", "span": clone(span), "field_path": output["field_path"],
                    "trace_content_id": output_traces[0] if len(output_traces) == 1 else None,
                    "source_id": document.source_id.value, "occurrence_id": output["occurrence_id"],
                }
                if effect_covers_ref(operation, agent_id, ref):
                    matches.append(ref)
            if len(matches) > 1:
                raise UnitAnalysisError("Recorded input part has ambiguous producing-output occurrences")
            for ref in matches:
                references.setdefault(output_position(ref), ref)
        return list(references.values())
