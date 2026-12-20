"""Validated identities and locators at the HyperAgent import boundary."""
from __future__ import annotations

import re
from dataclasses import dataclass
from enum import StrEnum
from pathlib import PurePosixPath
from typing import Any


class HyperAgentTraceError(ValueError):
    """The supplied recording cannot be interpreted without losing evidence."""


class EvidenceBasis(StrEnum):
    CAPTURED = "captured"
    RECONSTRUCTED = "reconstructed"
    UNKNOWN = "unknown"


class ScopeKind(StrEnum):
    OUTER = "outer_conversation"
    WORKER = "worker_invocation"
    SUMMARY = "summarization"
    UNRESOLVED = "unresolved"


@dataclass(frozen=True, order=True)
class BundlePath:
    value: str

    @classmethod
    def parse(cls, value: str) -> BundlePath:
        if not isinstance(value, str) or not value or "\\" in value or "\x00" in value:
            raise HyperAgentTraceError("Expected a bundle-relative POSIX path")
        path = PurePosixPath(value)
        if path.is_absolute() or any(part in {"", ".", ".."} for part in value.split("/")) or ":" in value:
            raise HyperAgentTraceError(f"Unsafe bundle path: {value!r}")
        return cls(value)


@dataclass(frozen=True, order=True)
class AgentName:
    value: str

    @classmethod
    def parse(cls, value: str) -> AgentName:
        if not isinstance(value, str) or not re.fullmatch(r"(?:Planner|Navigator|Editor|Executor|Monitor)(?:-[A-Za-z0-9_]+)?", value):
            raise HyperAgentTraceError(f"Unsupported recorded agent name: {value!r}")
        return cls(value)

    @classmethod
    def from_component(cls, value: str) -> AgentName | None:
        if not isinstance(value, str):
            return None
        match = re.fullmatch(r"Inner-(.+)-Assistant|(.+) (?:Interpreter|Manager)|((?:Planner|Navigator|Editor|Executor|Monitor)(?:-[A-Za-z0-9_]+)?)", value)
        if not match:
            return None
        candidate = next(part for part in match.groups() if part is not None)
        try:
            return cls.parse(candidate)
        except HyperAgentTraceError:
            return None


@dataclass(frozen=True)
class SourceRef:
    path: BundlePath
    pointer: str = ""
    line: int | None = None

    def __post_init__(self) -> None:
        if not isinstance(self.pointer, str) or (self.pointer and not self.pointer.startswith("/")) or re.search(r"~(?![01])", self.pointer):
            raise HyperAgentTraceError("A source pointer must be a JSON pointer")
        if self.line is not None and (type(self.line) is not int or self.line < 1):
            raise HyperAgentTraceError("JSONL source lines are one-based")
        if self.line is not None and not self.path.value.endswith(".jsonl"):
            raise HyperAgentTraceError("Only JSONL evidence may specify a source line")

    def child(self, *parts: str | int) -> SourceRef:
        pointer = self.pointer + "".join("/" + str(part).replace("~", "~0").replace("/", "~1") for part in parts)
        return SourceRef(self.path, pointer, self.line)

    def to_dict(self) -> dict[str, Any]:
        return {"path": self.path.value, "line": self.line, "pointer": self.pointer}

    @property
    def locator(self) -> str:
        line = f"line={self.line};" if self.line is not None else ""
        return f"{self.path.value}#{line}{self.pointer}"


@dataclass(frozen=True)
class ApiRecord:
    line: int
    value: dict[str, Any]

    @property
    def source(self) -> SourceRef:
        return SourceRef(BundlePath.parse("api_calls.jsonl"), line=self.line)

    @property
    def request(self) -> dict[str, Any]:
        value = self.value.get("request")
        return value if isinstance(value, dict) else {}

    @property
    def is_generation(self) -> bool:
        return self.value.get("method") == "POST" and str(self.value.get("path", "")).rstrip("/").endswith("/chat/completions")

    @property
    def messages(self) -> list[dict[str, Any]]:
        value = self.request.get("messages")
        if not isinstance(value, list) or any(not isinstance(m, dict) for m in value):
            raise HyperAgentTraceError(f"api_calls.jsonl:{self.line}: expected a complete messages array")
        return value
