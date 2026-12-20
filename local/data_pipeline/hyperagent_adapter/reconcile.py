"""Occurrence-aware conversation alignment, without treating log order as causality."""
from __future__ import annotations

import json
from dataclasses import dataclass, field
from typing import Any

from .bundle import HyperAgentBundle
from .types import AgentName, ApiRecord, BundlePath, EvidenceBasis, ScopeKind, SourceRef


def signature(value: Any) -> str:
    return json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(",", ":"))


def message_body(message: dict[str, Any]) -> Any:
    return message.get("content")


@dataclass
class MessageOccurrence:
    identity: str
    message: dict[str, Any]
    source: SourceRef
    producer: str | None = None
    publication: SourceRef | None = None


@dataclass
class ConversationScope:
    identity: str
    kind: ScopeKind
    owner: AgentName | None
    anchor: str
    messages: list[MessageOccurrence] = field(default_factory=list)
    next_occurrence: int = 0
    owning_scope_id: str | None = None

    def metadata(self) -> dict[str, Any]:
        return {"scope_id": self.identity, "kind": self.kind.value, "basis": EvidenceBasis.RECONSTRUCTED.value, "owning_scope_id": self.owning_scope_id}


@dataclass
class ModelObservation:
    record: ApiRecord
    owner: AgentName | None
    attribution: dict[str, Any]
    scope: ConversationScope
    messages: list[MessageOccurrence]

    @property
    def key(self) -> str:
        return f"api:{self.record.line}"


@dataclass
class InterpreterBatch:
    key: str
    owner: AgentName
    scope: ConversationScope
    action: MessageOccurrence
    observation: MessageOccurrence
    first_observer: str | None
    position: int
    extra_refs: list[SourceRef] = field(default_factory=list)


class Reconciler:
    def __init__(self, bundle: HyperAgentBundle):
        self.bundle = bundle
        self.agents: list[AgentName] = []
        self.models: list[ModelObservation] = []
        self.batches: list[InterpreterBatch] = []
        self.limitations: list[dict[str, Any]] = []
        self.scopes: list[ConversationScope] = []
        self.current_workers: dict[AgentName, ConversationScope] = {}
        self.outputs: list[tuple[AgentName | None, str, Any, str, str]] = []
        self.output_publications: dict[str, SourceRef] = {}
        self.seen_batches: set[tuple[str, str]] = set()

    def _register(self, name: AgentName | None) -> None:
        if name is not None and name not in self.agents:
            self.agents.append(name)

    def _owner(self, record: ApiRecord) -> tuple[AgentName | None, str]:
        messages = record.messages
        system = str(messages[0].get("content", "")) if messages else ""
        query = str(messages[-1].get("content", "")) if messages else ""
        if system == "You're a helpful assistant":
            if query.startswith("Contexts:") and "Selectively choose the right context" in query:
                return self._summary_owner("Navigator", query), "navigator_summary_prompt"
            if query.startswith("Summarize the bash code execution for following"):
                return self._summary_owner("Executor", query), "executor_summary_prompt"
        prompts = (
            ("Devise a detailed plan to delegate tasks", "Planner"),
            ("expert in finding all relevant information", "Navigator"),
            ("expert in edit existing codebase", "Editor"),
            ("supporting agent in running bash commandlines", "Executor"),
        )
        for marker, role in prompts:
            if marker not in system:
                continue
            # Inner component/dispatch names can identify a concrete worker.
            # The prompt identifies a role, not an interchangeable instance.
            matching = [AgentName.from_component(m.get("name", "")) for m in messages[1:]]
            matching = [name for name in matching if name is not None and (name.value == role or name.value.startswith(role + "-"))]
            return (matching[-1] if matching else AgentName.parse(role)), "system_prompt_and_component_names"
        inner = {AgentName.from_component(m.get("name", "")) for m in messages if str(m.get("name", "")).startswith("Inner-")}
        inner.discard(None)
        if len(inner) == 1:
            return next(iter(inner)), "inner_component_names"
        return None, "unresolved_caller"

    def _summary_owner(self, role: str, query: str) -> AgentName | None:
        candidates = [name for name in self.current_workers if name.value == role or name.value.startswith(role + "-")]
        matched = {
            owner for owner, scope, body, _, _ in self.outputs
            if owner in candidates and scope == self.current_workers[owner].identity
            and isinstance(body, str) and body and body in query
        }
        if len(matched) == 1:
            return next(iter(matched))
        # A role-specific prompt with one recorded invocation supports a
        # qualified owner. Multiple named instances must remain unresolved.
        return candidates[0] if len(candidates) == 1 else None

    def _scope(self, record: ApiRecord, owner: AgentName | None, method: str) -> ConversationScope:
        if method.endswith("summary_prompt"):
            kind = ScopeKind.SUMMARY
            anchor = f"summary:{record.line}"
        elif owner is None:
            kind, anchor = ScopeKind.UNRESOLVED, f"unresolved:{record.line}"
        elif owner.value == "Planner":
            kind, anchor = ScopeKind.OUTER, "planner_outer"
        else:
            kind = ScopeKind.WORKER
            prefix = []
            for message in record.messages:
                if str(message.get("name", "")).startswith("Inner-") or str(message.get("name", "")).endswith(" Interpreter"):
                    break
                prefix.append(message)
            anchor = signature(prefix)
        if owner is not None and kind != ScopeKind.SUMMARY:
            previous = self.current_workers.get(owner)
            if previous and previous.anchor == anchor and previous.kind == kind:
                return previous
        scope = ConversationScope(f"C{len(self.scopes)}", kind, owner, anchor)
        if kind == ScopeKind.SUMMARY and owner in self.current_workers:
            scope.owning_scope_id = self.current_workers[owner].identity
        self.scopes.append(scope)
        if owner is not None and kind not in {ScopeKind.SUMMARY, ScopeKind.UNRESOLVED}:
            self.current_workers[owner] = scope
        return scope

    def _messages(self, record: ApiRecord, scope: ConversationScope) -> list[MessageOccurrence]:
        previous = scope.messages
        result = []
        outer_cursor = 0
        used_outputs: set[str] = set()
        prefix_continues = True
        for index, message in enumerate(record.messages):
            ref = record.source.child("request", "messages", index)
            publication = None
            for outer_index in range(outer_cursor, len(self.bundle.outer_messages)):
                outer = self.bundle.outer_messages[outer_index]
                if (outer.get("name"), message_body(outer)) == (message.get("name"), message_body(message)):
                    publication = SourceRef(BundlePath.parse("outer_groupchat.json")).child(outer_index)
                    outer_cursor = outer_index + 1
                    break
            if prefix_continues and index < len(previous) and previous[index].message == message:
                old = previous[index]
                occurrence = MessageOccurrence(old.identity, message, ref, old.producer, publication or old.publication)
            else:
                prefix_continues = False
                identity = f"{scope.identity}:M{scope.next_occurrence}"
                scope.next_occurrence += 1
                producer = None
                name = message.get("name", "")
                if str(name).startswith("Inner-"):
                    matches = [entry for entry in self.outputs if entry[0] == scope.owner and entry[1] == scope.identity and entry[2] == message_body(message) and entry[3] not in used_outputs]
                    if len(matches) == 1:
                        _, _, _, identity, producer = matches[0]
                    elif len(matches) > 1:
                        self.limitations.append({"code": "ambiguous_equal_model_outputs", "source": ref.to_dict()})
                if publication is not None:
                    identity = f"outer:{publication.pointer}"
                    publisher = AgentName.from_component(message.get("name", ""))
                    matches = [entry for entry in self.outputs if publisher is not None and entry[0] == publisher and entry[2] == message_body(message)]
                    if len(matches) == 1:
                        producer = matches[0][4]
                    elif len(matches) > 1:
                        self.limitations.append({"code": "ambiguous_publication_producer", "source": ref.to_dict()})
                occurrence = MessageOccurrence(identity, message, ref, producer, publication)
            used_outputs.add(occurrence.identity)
            result.append(occurrence)
        scope.messages = result
        return result

    def _batches(self, observation: ModelObservation) -> None:
        for index in range(1, len(observation.messages)):
            action, result = observation.messages[index - 1:index + 1]
            name = str(result.message.get("name", ""))
            owner = AgentName.from_component(name)
            if not name.endswith(" Interpreter") or owner is None:
                continue
            if action.message.get("role") != "assistant" or not str(action.message.get("name", "")).startswith("Inner-"):
                continue
            if AgentName.from_component(action.message.get("name", "")) != owner:
                self.limitations.append({"code": "interpreter_owner_mismatch", "source": result.source.to_dict()})
                continue
            key = (action.identity, result.identity)
            if key in self.seen_batches:
                continue
            self.seen_batches.add(key)
            self._register(owner)
            scope = observation.scope
            if owner != observation.owner:
                matches = [batch for batch in self.batches if batch.owner == owner and batch.action.message == action.message and batch.observation.message == result.message]
                if len(matches) == 1:
                    matches[0].extra_refs.append(result.source)
                    continue
                if len(matches) > 1:
                    self.limitations.append({"code": "ambiguous_imported_batch_occurrence", "source": result.source.to_dict()})
                    continue
                scope = ConversationScope(f"C{len(self.scopes)}", ScopeKind.WORKER, owner, result.source.locator)
                self.scopes.append(scope)
                self.limitations.append({"code": "batch_invocation_reconstructed_from_imported_history", "source": result.source.to_dict()})
            self.batches.append(InterpreterBatch(f"batch:{len(self.batches)}", owner, scope, action, result, observation.key, index))

    def _dump_batches(self) -> None:
        def walk(value: Any, ref: SourceRef):
            if isinstance(value, dict):
                for key, child in value.items():
                    yield from walk(child, ref.child(key))
            elif isinstance(value, list):
                if all(isinstance(m, dict) and "role" in m for m in value):
                    yield value, ref
                else:
                    for index, child in enumerate(value):
                        yield from walk(child, ref.child(index))
        root = SourceRef(BundlePath.parse("agent_chat_messages.json"))
        for messages, ref in walk(self.bundle.documents.get(root.path.value, {}), root):
            used_batches: set[str] = set()
            for index in range(1, len(messages)):
                action, result = messages[index - 1:index + 1]
                owner = AgentName.from_component(str(result.get("name", "")))
                if owner is None or not str(result.get("name", "")).endswith(" Interpreter") or not str(action.get("name", "")).startswith("Inner-") or action.get("role") != "assistant":
                    continue
                if AgentName.from_component(str(action.get("name", ""))) != owner:
                    self.limitations.append({"code": "interpreter_owner_mismatch", "source": ref.child(index).to_dict()})
                    continue
                matches = [batch for batch in self.batches if batch.key not in used_batches and batch.owner == owner and batch.action.message == action and batch.observation.message == result]
                if len(matches) == 1:
                    matches[0].extra_refs.append(ref.child(index))
                    used_batches.add(matches[0].key)
                    continue
                if matches:
                    self.limitations.append({"code": "ambiguous_dump_batch_occurrence", "source": ref.child(index).to_dict()})
                    continue
                self._register(owner)
                scope = ConversationScope(f"C{len(self.scopes)}", ScopeKind.WORKER, owner, ref.locator)
                self.scopes.append(scope)
                a = MessageOccurrence(f"{scope.identity}:M{index - 1}", action, ref.child(index - 1))
                b = MessageOccurrence(f"{scope.identity}:M{index}", result, ref.child(index))
                self.batches.append(InterpreterBatch(f"batch:{len(self.batches)}", owner, scope, a, b, None, index))
                used_batches.add(self.batches[-1].key)
                self.limitations.append({"code": "dump_only_batch_order_unknown", "source": ref.child(index).to_dict()})

    def reconcile(self) -> Reconciler:
        for record in self.bundle.records:
            if not record.is_generation:
                continue
            owner, method = self._owner(record)
            self._register(owner)
            scope = self._scope(record, owner, method)
            messages = self._messages(record, scope)
            attribution = {"basis": EvidenceBasis.RECONSTRUCTED.value if owner else EvidenceBasis.UNKNOWN.value, "method": method, "evidence_refs": [record.source.child("request", "messages").to_dict()]}
            observation = ModelObservation(record, owner, attribution, scope, messages)
            self.models.append(observation)
            self._batches(observation)
            response = record.value.get("response")
            choices = response.get("choices", []) if isinstance(response, dict) else []
            for index, choice in enumerate(choices):
                if isinstance(choice, dict) and isinstance(choice.get("message"), dict):
                    self.outputs.append((owner, scope.identity, choice["message"].get("content"), f"api:{record.line}:choice:{index}", observation.key))
        self._dump_batches()
        for index, message in enumerate(self.bundle.outer_messages):
            owner = AgentName.from_component(message.get("name", ""))
            matches = [entry for entry in self.outputs if owner is not None and entry[0] == owner and entry[2] == message_body(message)]
            ref = SourceRef(BundlePath.parse("outer_groupchat.json")).child(index)
            if len(matches) == 1 and matches[0][3] not in self.output_publications:
                self.output_publications[matches[0][3]] = ref
            elif len(matches) > 1:
                self.limitations.append({"code": "ambiguous_publication_producer", "source": ref.to_dict()})
        return self
