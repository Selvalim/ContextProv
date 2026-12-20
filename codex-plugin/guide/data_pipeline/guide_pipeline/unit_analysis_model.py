"""Typed, source-exact values for the offline unit-analysis-v0.2 contract."""
from __future__ import annotations

import re
from dataclasses import dataclass
from enum import Enum
from typing import Any, Self

from .source_inventory import OccurrenceId, SourceDocument, SourceId, UnitAnalysisError


def exact_fields(value: Any, fields: set[str], path: str) -> None:
    if not isinstance(value, dict) or set(value) != fields:
        raise UnitAnalysisError(f"{path}: expected exactly {sorted(fields)}")


def require_text(value: Any, path: str) -> str:
    if not isinstance(value, str) or not value.strip():
        raise UnitAnalysisError(f"{path}: expected nonempty text")
    return value


def require_limitations(value: Any, path: str) -> None:
    if not isinstance(value, list):
        raise UnitAnalysisError(f"{path}: expected an array")
    for index, text in enumerate(value):
        require_text(text, f"{path}[{index}]")


def require_array(value: Any, path: str, *, nonempty: bool = False) -> list[Any]:
    if not isinstance(value, list) or (nonempty and not value):
        raise UnitAnalysisError(f"{path}: expected {'a nonempty' if nonempty else 'an'} array")
    return value


def uncovered_ranges(text: str, spans: list[tuple[int, int]]) -> list[dict[str, int]]:
    """Return missing non-whitespace runs; never infer role or boundary semantics."""
    cursor = 0
    missing: list[dict[str, int]] = []
    for start, end in sorted(spans) + [(len(text), len(text))]:
        if start > cursor:
            for match in re.finditer(r"\S+", text[cursor:start]):
                missing.append({"start": cursor + match.start(), "end": cursor + match.end()})
        cursor = max(cursor, end)
    return missing


@dataclass(frozen=True, order=True)
class StableId:
    value: str

    @classmethod
    def parse(cls, value: Any) -> Self:
        if not isinstance(value, str) or not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9._:/-]{0,199}", value):
            raise UnitAnalysisError(f"Invalid {cls.__name__}: {value!r}")
        return cls(value)


class SemanticKey(StableId):
    """An authored information identity; never derived from a body or its origin."""


class GlobalSemanticKey(StableId):
    """An authored equivalence class of semantic versions across local contexts."""


class VersionId(StableId):
    pass


class VariantId(StableId):
    pass


class AgentId(StableId):
    pass


class ScopeId(StableId):
    pass


class OperationId(StableId):
    pass


class ContentId(StableId):
    pass


@dataclass(frozen=True)
class ToolName:
    value: str

    @classmethod
    def parse(cls, value: Any) -> ToolName:
        text = require_text(value, "tool_name")
        if text != text.strip() or any(character.isspace() for character in text):
            raise UnitAnalysisError("tool_name: expected a stable tool name without whitespace")
        return cls(text)


class InputLabel(str, Enum):
    GOAL = "goal"
    INSTRUCTION = "instruction"
    TOOL = "tool"
    STATE = "state"
    MEMORY = "memory"

    @classmethod
    def parse(cls, value: Any, path: str) -> InputLabel:
        if not isinstance(value, str):
            raise UnitAnalysisError(f"{path}: expected an input-context semantic role")
        try:
            return cls(value)
        except ValueError as error:
            raise UnitAnalysisError(f"{path}: expected an input-context semantic role; tracked resources come from effects") from error


@dataclass(frozen=True)
class ContentPart:
    source_id: SourceId
    start: int
    end: int
    text: str

    @classmethod
    def parse(cls, value: Any, documents: dict[SourceId, SourceDocument], path: str) -> ContentPart:
        exact_fields(value, {"source_id", "start", "end"}, path)
        source_id = SourceId.parse(value["source_id"])
        if source_id not in documents:
            raise UnitAnalysisError(f"{path}: unknown source {source_id.value}")
        text = documents[source_id].text
        start, end = value["start"], value["end"]
        if type(start) is not int or type(end) is not int or not 0 <= start < end <= len(text):
            raise UnitAnalysisError(f"{path}: invalid source span [{start!r}, {end!r})")
        return cls(source_id, start, end, text[start:end])

    def to_dict(self) -> dict[str, Any]:
        return {"source_id": self.source_id.value, "span": {"start": self.start, "end": self.end}, "text": self.text}


@dataclass(frozen=True)
class RawVariant:
    variant_id: VariantId
    parts: tuple[ContentPart, ...]
    rationale: str

    @property
    def content(self) -> str:
        return "".join(part.text for part in self.parts)

    def to_dict(self) -> dict[str, Any]:
        return {"variant_id": self.variant_id.value, "content": self.content, "content_parts": [part.to_dict() for part in self.parts]}


@dataclass(frozen=True)
class SemanticVersion:
    version_id: VersionId
    global_semantic_key: GlobalSemanticKey
    variants: dict[VariantId, RawVariant]
    rationale: str


@dataclass(frozen=True)
class SemanticUnit:
    semantic_key: SemanticKey
    label: InputLabel
    title: str
    tool_name: ToolName | None
    versions: dict[VersionId, SemanticVersion]
    identity_rationale: str


@dataclass(frozen=True)
class ObservationContext:
    operation_id: OperationId
    location: str
    agent_id: AgentId
    scope_id: ScopeId | None

    @classmethod
    def parse(cls, operation_id: Any, location: Any, agent_id: Any, scope_id: Any) -> ObservationContext:
        if location not in ("input", "output"):
            raise UnitAnalysisError(f"Invalid occurrence location: {location!r}")
        return cls(OperationId.parse(operation_id), location, AgentId.parse(agent_id), ScopeId.parse(scope_id) if scope_id is not None else None)


@dataclass(frozen=True)
class BoundOccurrence:
    occurrence_id: OccurrenceId
    source_id: SourceId
    context: ObservationContext
    content_id: ContentId
    field_path: str | None
    raw: dict[str, Any]


@dataclass(frozen=True)
class Realization:
    unit: SemanticUnit
    version: SemanticVersion
    variant: RawVariant
    occurrences: tuple[BoundOccurrence, ...]
    rationale: str
    reuse_rationale: str | None

    @property
    def context(self) -> ObservationContext:
        return self.occurrences[0].context
