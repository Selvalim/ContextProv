"""HyperAgent records to native Guide operations and an evidence coverage report."""
from __future__ import annotations

import heapq
from collections import Counter
from datetime import datetime, timedelta
from typing import Any

from data_pipeline.provenance_pipeline.operation_contract import OPERATION_SCHEMA, content_item, reindex_items

from .bundle import HyperAgentBundle
from .reconcile import InterpreterBatch, MessageOccurrence, ModelObservation, Reconciler
from .resources import batch_status, bind_resource_evidence, parse_calls, resource_accesses
from .types import AgentName, BundlePath, HyperAgentTraceError, SourceRef

ADAPTER_VERSION = "hyperagent-guide-v1"


def _item(content: Any, source_type: str, name: str, ref: SourceRef, trace_id: str | None = None) -> dict[str, Any]:
    item = content_item("", content, source_type, name)
    item["raw_payload_ref"] = ref.path.value
    item["raw_item_ref"] = ref.pointer
    item["source"]["trace_ref"] = ref.locator
    item["evidence_ref"] = ref.to_dict()
    if trace_id is not None:
        item["trace_content_id"] = trace_id
    return item


def _message(occurrence: MessageOccurrence, actors: dict[AgentName, str]) -> dict[str, Any]:
    message = occurrence.message
    name, role = message.get("name", ""), message.get("role", "unknown")
    owner = AgentName.from_component(name)
    content = message.get("content")
    if role in {"system", "developer"}:
        source_type = role
    elif name == "Admin":
        source_type = "user"
    elif str(name).endswith(" Interpreter"):
        source_type = "tool"
    elif isinstance(content, str) and content.startswith("Use the following format:"):
        source_type = "runtime"
    elif owner is not None:
        source_type = "agent"
    else:
        source_type = "user" if role == "user" else "agent"
    ref = occurrence.source.child("content") if "content" in message else occurrence.source
    item = _item(content if "content" in message else message, source_type, str(name or role), ref, occurrence.identity)
    item["message_metadata"] = {key: value for key, value in message.items() if key != "content"}
    item["source"]["agent_id"] = actors.get(owner) if source_type in {"agent", "tool"} else None
    item["source"]["attribution_basis"] = "recorded_component_name" if str(name).startswith("Inner-") or str(name).endswith(" Interpreter") else "recorded_transport_name"
    if occurrence.publication:
        item["publication_evidence"] = occurrence.publication.to_dict()
    return item


def _base(key: str, actor: dict[str, Any], operation_type: str, subtype: str, refs: list[SourceRef]) -> dict[str, Any]:
    return {
        "raw_operation_ref": {"type": "hyperagent_record", "id": key, "start_seq": None},
        "operation_type": operation_type, "operation_subtype": subtype, "actor": actor,
        "receivers": [], "timing": {"started_at": None, "ended_at": None},
        "status": "completed", "failure": None, "input": [], "output": [],
        "external_accesses": [], "effects": [],
        "derived": {"summary": "", "semantic_signature": {"purpose": None, "purpose_source": "unknown", "actual_outcome": None, "progress": "unknown"}},
        "evidence": {"basis": "captured", "refs": [ref.to_dict() for ref in refs]},
    }


def _model(observation: ModelObservation, actors: dict[AgentName, str], publications: dict[str, SourceRef]) -> dict[str, Any]:
    record = observation.record
    actor = {"agent_id": actors.get(observation.owner, "UNRESOLVED"), "agent_name": observation.owner.value if observation.owner else "unresolved", "thread_id": None}
    op = _base(observation.key, actor, "model_call", "summarization" if observation.scope.kind.value == "summarization" else "inference", [record.source])
    op["attribution"] = observation.attribution
    op["conversation_scope"] = observation.scope.metadata()
    op["input"] = [_message(message, actors) for message in observation.messages]
    config = {key: value for key, value in record.request.items() if key != "messages"}
    if config:
        op["input"].append(_item(config, "harness", "model request configuration", record.source.child("request")))
        op["input"][-1]["source_field_exclusions"] = ["messages"]
    response = record.value.get("response")
    if isinstance(response, dict):
        choices = response.get("choices", [])
        if not isinstance(choices, list):
            raise HyperAgentTraceError(f"api_calls.jsonl:{record.line}: response choices must be an array")
        for index, choice in enumerate(choices):
            op["output"].append(_item(choice, "model", "model response choice", record.source.child("response", "choices", index), f"api:{record.line}:choice:{index}"))
            publication = publications.get(f"api:{record.line}:choice:{index}")
            if publication is not None:
                op["output"][-1]["publication_evidence"] = publication.to_dict()
        metadata = {key: value for key, value in response.items() if key != "choices"}
        if metadata:
            op["output"].append(_item(metadata, "runtime", "model response metadata", record.source.child("response")))
            op["output"][-1]["source_field_exclusions"] = ["choices"]
    elif response is not None:
        op["output"].append(_item(response, "runtime", "unstructured model response", record.source.child("response")))
    status, error = record.value.get("status"), record.value.get("error")
    if type(status) is not int:
        raise HyperAgentTraceError(f"api_calls.jsonl:{record.line}: missing HTTP status")
    if status >= 400 or error:
        op["status"] = "failed"
        op["failure"] = {"failure_type": "provider_error", "reason": str(error or f"Model request returned HTTP {status}."), "raw_status": status}
    elif not isinstance(response, dict) or not response.get("choices"):
        raise HyperAgentTraceError(f"api_calls.jsonl:{record.line}: successful generation has no recorded choices")
    op["http_status"] = status
    op["input_assembly"] = {
        "raw_request_mode": "self_contained", "previous_response_id": None,
        "effective_input_complete": True, "effective_input_source": "captured_chat_messages",
        "effective_conversation_item_ids": [message.identity for message in observation.messages],
        "retained_pool_complete": False, "pool_scope_id": observation.scope.identity,
        "pool_observation_basis": "effective_input_only",
    }
    op["timing"]["ended_at"] = record.value.get("timestamp")
    elapsed = record.value.get("elapsed_seconds")
    op["timing"]["elapsed_seconds"] = elapsed
    op["timing"]["start_basis"] = "unknown"
    if isinstance(elapsed, (float, int)) and elapsed >= 0 and isinstance(record.value.get("timestamp"), str):
        try:
            estimated = datetime.fromisoformat(record.value["timestamp"].replace("Z", "+00:00")) - timedelta(seconds=elapsed)
            op["timing"]["estimated_started_at"] = estimated.isoformat()
            op["timing"]["estimate_basis"] = "completion_timestamp_minus_elapsed"
        except ValueError as error:
            raise HyperAgentTraceError(f"api_calls.jsonl:{record.line}: invalid timestamp") from error
    return op


def _batch(batch: InterpreterBatch, actors: dict[AgentName, str], bundle: HyperAgentBundle) -> tuple[dict[str, Any], list[dict[str, Any]]]:
    actor = {"agent_id": actors[batch.owner], "agent_name": batch.owner.value, "thread_id": None}
    op = _base(batch.key, actor, "tool_call", "interpreter_batch", [batch.action.source, batch.observation.source, *batch.extra_refs])
    op["attribution"] = {"basis": "reconstructed", "method": "paired_inner_assistant_and_interpreter", "evidence_refs": [batch.action.source.to_dict(), batch.observation.source.to_dict()]}
    op["conversation_scope"] = batch.scope.metadata()
    op["input"] = [_message(batch.action, actors)]
    op["output"] = [_message(batch.observation, actors)]
    op["input"][0]["carrier"] = {"type": "tool_request", "name": "assistant message submitted to interpreter"}
    text = batch.action.message.get("content")
    result = batch.observation.message.get("content")
    if not isinstance(text, str) or not isinstance(result, str):
        raise HyperAgentTraceError("Interpreter batch evidence must contain text")
    op["status"], op["failure"] = batch_status(result)
    calls, blocks = parse_calls(text)
    op["execution_batch"] = {"candidate_calls": calls, "code_blocks": blocks, "input_basis": "associated_assistant_message", "result_granularity": "interpreter_batch", "first_observed_in": batch.first_observer}
    op["external_accesses"], limitations = resource_accesses(calls, result, bundle.manifest.get("repository"))
    return op, [{**limitation, "raw_operation_id": batch.key} for limitation in limitations]


def _verification(name: str, value: Any) -> dict[str, Any]:
    if not isinstance(value, dict) or type(value.get("exit_code")) is not int or "command" not in value or "output" not in value:
        raise HyperAgentTraceError(f"{name}: expected command, exit_code, and output")
    source = SourceRef(BundlePath.parse(name))
    op = _base(name, {"agent_id": "HARNESS", "agent_name": "harness", "thread_id": None}, "tool_call", "harness_verification", [source])
    op["input"] = [_item(value["command"], "harness", "verification command", source.child("command"))]
    op["output"] = [_item({"exit_code": value["exit_code"], "output": value["output"]}, "runtime", "harness verification result", source)]
    op["output"][0]["source_field_exclusions"] = [key for key in value if key not in {"exit_code", "output"}]
    op["attribution"] = {"basis": "captured", "method": "runner_verification_artifact", "evidence_refs": [source.to_dict()]}
    op["conversation_scope"] = {"scope_id": None, "kind": "harness", "basis": "captured"}
    if value["exit_code"] != 0:
        op["status"] = "failed"
        op["failure"] = {"failure_type": "verification_failure", "reason": f"Harness verification exited with code {value['exit_code']}.", "raw_status": value["exit_code"]}
    return op


def _ordered(candidates: dict[str, dict[str, Any]], priorities: dict[str, tuple[int, int]], dependencies: dict[str, set[str]]) -> list[str]:
    outgoing = {key: set() for key in candidates}
    degrees = {key: len(dependencies[key]) for key in candidates}
    for key, parents in dependencies.items():
        for parent in parents:
            if parent not in candidates:
                raise HyperAgentTraceError(f"Missing operation dependency: {parent}")
            outgoing[parent].add(key)
    ready = [(priorities[key], key) for key in candidates if degrees[key] == 0]
    heapq.heapify(ready)
    result = []
    while ready:
        _, key = heapq.heappop(ready)
        result.append(key)
        for child in sorted(outgoing[key]):
            degrees[child] -= 1
            if degrees[child] == 0:
                heapq.heappush(ready, (priorities[child], child))
    if len(result) != len(candidates):
        raise HyperAgentTraceError("Recorded operation dependencies contain a cycle")
    return result


def normalize_hyperagent(bundle: HyperAgentBundle) -> tuple[dict[str, Any], dict[str, Any]]:
    reconciler = Reconciler(bundle).reconcile()
    actors = {name: f"A{index}" for index, name in enumerate(reconciler.agents)}
    candidates, priorities, dependencies = {}, {}, {}
    limitations = [*bundle.limitations, *reconciler.limitations]
    for observation in reconciler.models:
        key = observation.key
        candidates[key] = _model(observation, actors, reconciler.output_publications)
        priorities[key] = (observation.record.line, 100000)
        dependencies[key] = {m.producer for m in observation.messages if m.producer is not None}
    last_line = max(record.line for record in bundle.records)
    for batch in reconciler.batches:
        op, issues = _batch(batch, actors, bundle)
        candidates[batch.key] = op
        limitations.extend(issues)
        line = int(batch.first_observer.split(":")[1]) if batch.first_observer else last_line + 1
        priorities[batch.key] = (line, batch.position)
        dependencies[batch.key] = {batch.action.producer} if batch.action.producer else set()
        if batch.first_observer:
            dependencies[batch.first_observer].add(batch.key)
    for name, priority in (("baseline_test.json", -1), ("final_test.json", last_line + 2)):
        if name in bundle.documents:
            candidates[name] = _verification(name, bundle.documents[name])
            priorities[name] = (priority, 0)
            dependencies[name] = set()
    if "baseline_test.json" in candidates:
        for key in candidates:
            if key != "baseline_test.json":
                dependencies[key].add("baseline_test.json")
    if "final_test.json" in candidates:
        dependencies["final_test.json"] = set(candidates) - {"final_test.json"}
    keys = _ordered(candidates, priorities, dependencies)
    ids = {key: f"O{index}" for index, key in enumerate(keys)}
    operations = []
    for index, key in enumerate(keys):
        op = {"schema_version": OPERATION_SCHEMA, "run_id": bundle.run_id, "operation_id": ids[key], "operation_index": index, **candidates[key]}
        op["ordering"] = {"basis": "evidence_constrained_reconstruction", "predecessor_operation_ids": sorted((ids[parent] for parent in dependencies[key]), key=lambda value: int(value[1:])), "tie_breaker": "source_record_position", "run_boundary_inferred": key in {"baseline_test.json", "final_test.json"}}
        reindex_items(op)
        if op["external_accesses"]:
            op["effects"] = bind_resource_evidence(op, op["external_accesses"])
        operations.append(op)
    observed_actions = {batch.action.identity for batch in reconciler.batches}
    proposed_without_result = []
    for model in reconciler.models:
        for owner, scope, body, trace_id, producer in reconciler.outputs:
            if producer != model.key or trace_id in observed_actions or not isinstance(body, str):
                continue
            _, blocks = parse_calls(body)
            if blocks:
                proposed_without_result.append({"operation_id": ids[producer], "trace_content_id": trace_id, "code_block_count": len(blocks)})
    first_uses, publications_seen = [], set()
    for observation in reconciler.models:
        for message in observation.messages:
            if message.publication and observation.owner:
                key = (message.publication.locator, observation.owner.value)
                if key not in publications_seen:
                    publications_seen.add(key)
                    first_uses.append({"source": message.publication.to_dict(), "agent_id": actors[observation.owner], "first_observed_input_operation_id": ids[observation.key], "producer_operation_id": ids.get(message.producer), "input_source": message.source.to_dict(), "delivery_time": None, "basis": "reconstructed_occurrence_alignment"})
    source = {"format": "hyperagent", "harness": "HyperAgent", "adapter_version": ADAPTER_VERSION, "recorded_manifest": bundle.manifest, "files": [{"path": name, "sha256": sha} for name, sha in sorted(bundle.fingerprints.items())]}
    normalized = {
        "schema_version": OPERATION_SCHEMA, "run_id": bundle.run_id, "trace_id": None,
        "source": source, "canonical_order": "evidence_constrained_reconstruction",
        "state_observation": {"mode": "qualified", "initial_context_placement": "first_observation", "retention": "unknown"},
        "agents": [{"agent_id": actors[name], "agent_index": index, "agent_name": name.value, "agent_path": name.value, "agent_role": name.value.split("-")[0], "thread_id": None, "parent_thread_id": None, "parent_agent_id": None} for index, name in enumerate(reconciler.agents)],
        "operations": operations, "communication_observations": first_uses,
    }
    coverage = {
        "schema_version": "trace-coverage-v0.1", "run_id": bundle.run_id,
        "source_format": "hyperagent", "adapter_version": ADAPTER_VERSION,
        "recording_complete": bool(bundle.manifest.get("finished_at") and "final_test.json" in bundle.documents and not any(item["code"] == "truncated_jsonl_tail" for item in limitations)),
        "counts": {"generation_records": len(reconciler.models), "excluded_api_records": len(bundle.records) - len(reconciler.models), "interpreter_batches": len(reconciler.batches), "parsed_nested_calls": sum(len(op.get("execution_batch", {}).get("candidate_calls", [])) for op in operations), "model_calls_by_attribution": dict(Counter(op["attribution"]["basis"] for op in operations if op["operation_type"] == "model_call")), "complete_effective_inputs": len(reconciler.models), "complete_retained_pools": 0, "resource_accesses": sum(len(op["external_accesses"]) for op in operations)},
        "excluded_records": [record.source.to_dict() for record in bundle.records if not record.is_generation],
        "code_without_execution_observation": proposed_without_result,
        "communication_observations": first_uses,
        "limitations": limitations + [
            {"code": "retained_pool_unobserved", "message": "Captured effective inputs do not prove complete retained pools or forgetting."},
            {"code": "delivery_times_unobserved", "message": "Outer publications and later input occurrences do not establish delivery times."},
            {"code": "reconstructed_operation_order", "message": "Dependencies constrain a deterministic order; completion-log order is not a global start sequence."},
            {"code": "harness_revision_not_proven", "message": "The recorded manifest is retained; the separately supplied source checkout does not prove historical configuration."},
        ],
        "capabilities": {"effective_model_inputs": "captured", "operation_outcomes": "captured_where_recorded", "retained_context": "qualified_reconstruction", "absence_diagnosis": "unsupported_without_scope_evidence", "exact_delivery_timing": "unsupported", "intermediate_repository_versions": "partial"},
    }
    return normalized, coverage
