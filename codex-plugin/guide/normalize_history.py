"""Adapt captured rollout observations into the existing Guide native contract.
No reconstructed API requests, retained-pool completeness, or inferred file writes.
"""

import json


def normalize(snapshot, raw_root):
    from data_pipeline.guide_pipeline.operation_contract import (
        OPERATION_SCHEMA,
        content_item,
        reindex_items,
    )
    from data_pipeline.guide_pipeline.operations import _populate_effects, _status_with_result_evidence
    from data_pipeline.guide_pipeline.source_inventory import (
        build_source_inventory,
        operations_source_fingerprint,
    )
    from data_pipeline.guide_pipeline.validate import validate_operations

    traces = snapshot["traces"]
    ids = {t["thread"]["id"]: f"A{i}" for i, t in enumerate(traces)}
    agents = []
    paths = {}
    for i, trace in enumerate(traces):
        thread = trace["thread"]
        name = thread.get("agent") or ("root" if i == 0 else ids[thread["id"]])
        parent = thread.get("parentId")
        path = thread.get("agentPath") or ("/root" if i == 0 else paths[parent] + "/" + name)
        paths[thread["id"]] = path
        agents.append(
            dict(
                agent_id=ids[thread["id"]],
                agent_index=i,
                agent_name=name,
                agent_path=path,
                agent_role="main" if i == 0 else "subagent",
                thread_id=thread["id"],
                parent_thread_id=parent,
                first_seen_seq=None,
            )
        )
    # Resolve message addresses only when explicitly recorded and unique.
    addresses = {}
    for trace, agent in zip(traces, agents):
        address = trace["thread"].get("agentPath")
        if address or not agent["parent_thread_id"]:
            addresses.setdefault(agent["agent_path"], []).append(agent)
    queues = []
    limitations = [
        {
            "code": "rollout_not_api_trace",
            "detail": "No model request boundaries or exact model-visible inputs are available. Recorded assistant messages are observations, not reconstructed model calls.",
        },
        {
            "code": "retention_unknown",
            "detail": "Recorded deliveries are observed; continued pool membership is qualified carry-forward, never a complete retained pool.",
        },
        {
            "code": "resource_effects_unresolved",
            "detail": "Commands and patches are preserved, but file contents and resource effects are not inferred from shell text.",
        },
        {
            "code": "display_order",
            "detail": "Each thread retains its record order. Cross-thread timestamp merge is a display order and does not establish causality. Tool effects appear at the recorded result boundary.",
        },
    ]
    for trace, agent in zip(traces, agents):
        tid = trace["thread"]["id"]
        path = raw_root / (tid + ".jsonl")
        rows = [json.loads(line) if line.strip() else {} for line in path.read_text().splitlines()]
        meta = next((r["payload"] for r in rows if r.get("type") == "session_meta"), {})
        if meta.get("id") != tid or meta.get("cwd") != trace["thread"]["cwd"]:
            raise ValueError("Rollout identity mismatch")
        pending = {}
        items = []
        actor = {key: agent[key] for key in ("agent_id", "agent_name", "thread_id")}

        def base(row, line, typ, subtype):
            return {
                "operation_type": typ,
                "operation_subtype": subtype,
                "actor": actor,
                "receivers": [],
                "timing": {"started_at": row.get("timestamp"), "ended_at": row.get("timestamp")},
                "status": "completed",
                "failure": None,
                "input": [],
                "output": [],
                "external_accesses": [],
                "effects": [],
                "raw_operation_ref": {
                    "type": "rollout_record",
                    "id": f"{tid}:{line}",
                    "start_seq": line,
                },
                "conversation_scope": {"scope_id": tid},
                "codex_turn_id": None,
                "_line": line,
                "_timestamp": row.get("timestamp") or "",
                "message_content": None,
            }

        def item(value, role, name, line):
            return content_item("", value, role, name, f"raw/{tid}.jsonl", f"line:{line}/payload")

        for line, row in enumerate(rows, 1):
            if row.get("type") != "response_item":
                continue
            p = row.get("payload", {})
            # Drop transport metadata. Keep recorded text, including tool definitions.
            p = {k: v for k, v in p.items() if k != "internal_chat_message_metadata_passthrough"}
            typ = p.get("type")
            if typ in ("function_call", "custom_tool_call"):
                if p.get("call_id"):
                    pending[p["call_id"]] = (row, line)
                else:
                    limitations.append({"code": "missing_call_id", "source": f"{tid}:{line}"})
            elif typ in ("function_call_output", "custom_tool_call_output"):
                pair = pending.pop(p["call_id"], None) if p.get("call_id") else None
                if not pair:
                    limitations.append({"code": "unmatched_tool_result", "source": f"{tid}:{line}"})
                    continue
                call, start = pair
                c = call["payload"]
                name = c.get("name", "unknown_tool").split(".")[-1]
                op = base(row, line, "tool_call", name)
                op["timing"]["started_at"] = call.get("timestamp")
                op["raw_operation_ref"]["call_id"] = p.get("call_id")
                op["raw_operation_ref"]["request_line"] = start
                op["input"] = [item(c, "tool", f"complete {name} request", start)]
                result = p.get("output")
                if isinstance(result, list) and all(
                    isinstance(part, dict)
                    and part.get("type")
                    in {"input_text", "output_text", "text", "input_image", "image_url"}
                    for part in result
                ):
                    # Binary attachments are not text. Keep text and document the gap.
                    texts = [part["text"] for part in result if isinstance(part.get("text"), str)]
                    if len(texts) != len(result):
                        limitations.append({"code": "image_not_processed", "source": f"{tid}:{line}"})
                    result = "\n".join(texts)
                op["output"] = [item(result, "tool", f"recorded {name} result", line)]
                op["status"], op["failure"] = _status_with_result_evidence(
                    name, "completed", None, p.get("output")
                )
                # Spawn requests are retained as requests. The child rollout's actual
                # delivered user message is separate evidence; no delivery is invented.
                items.append(op)
            elif typ == "agent_message":
                recipient = p.get("recipient")
                if recipient != agent["agent_path"]:
                    limitations.append({"code": "unresolved_recipient", "source": f"{tid}:{line}"})
                    continue
                senders = addresses.get(p.get("author"), [])
                parts = p.get("content", [])
                if isinstance(parts, str):
                    parts = [{"type": "input_text", "text": parts}]
                visible = [part["text"] for part in parts if isinstance(part.get("text"), str)]
                if len(visible) != len(parts) or not visible:
                    limitations.append({"code": "agent_payload_unavailable", "source": f"{tid}:{line}"})
                op = base(row, line, "message_send", "recorded_agent_message")
                op["actor"] = (
                    {key: senders[0][key] for key in actor}
                    if len(senders) == 1
                    else {"agent_id": "HARNESS", "agent_name": "harness", "thread_id": None}
                )
                op["receivers"] = [{**actor, "requested_name": recipient}]
                envelope = {
                    "author": p.get("author"),
                    "recipient": recipient,
                    "content": "".join(visible),
                }
                op["message_content"] = envelope
                op["output"] = [item(envelope, "message_function", "recorded agent message", line)]
                if len(visible) != len(parts):
                    op["raw_operation_ref"]["partial_content"] = True
                items.append(op)
            elif typ == "message":
                role = p.get("role")
                if role not in ("user", "developer", "system", "assistant"):
                    continue
                if "content" in p:
                    p = {key: p[key] for key in ("type", "id", "role", "phase", "content") if key in p}
                op = base(row, line, "message_send", "recorded_" + role + "_message")
                op["actor"] = (
                    actor
                    if role == "assistant"
                    else {"agent_id": "HARNESS", "agent_name": "harness", "thread_id": None}
                )
                op["receivers"] = [{**actor, "requested_name": agent["agent_path"]}]
                op["message_content"] = p
                op["input"] = []
                op["output"] = [item(p, role, "recorded conversation message output", line)]
                items.append(op)
            elif typ == "reasoning":
                # Opaque reasoning is preserved as raw evidence, not a semantic unit.
                limitations.append({"code": "reasoning_not_reconstructed", "source": f"{tid}:{line}"})
        for call, line in pending.values():
            p = call["payload"]
            name = p.get("name", "unknown_tool").split(".")[-1]
            op = base(call, line, "tool_call", name)
            op.update(status="unobserved")
            op["timing"]["ended_at"] = None
            limitations.append({"code": "missing_tool_result", "source": f"{tid}:{line}"})
            op["input"] = [item(p, "tool", f"complete {name} request", line)]
            items.append(op)
        items.sort(key=lambda o: o["_line"])
        queues.append(items)
    operations = []
    while any(queues):
        q = min((q for q in queues if q), key=lambda q: q[0]["_timestamp"])
        op = q.pop(0)
        op.pop("_timestamp")
        op.pop("_line")
        i = len(operations)
        op.update(
            schema_version=OPERATION_SCHEMA,
            run_id=snapshot["id"],
            operation_id=f"O{i}",
            operation_index=i,
            derived={"summary": "", "semantic_signature": {}},
        )
        reindex_items(op)
        _populate_effects(op)
        operations.append(op)
    normalized = {
        "schema_version": OPERATION_SCHEMA,
        "run_id": snapshot["id"],
        "trace_id": snapshot["id"],
        "canonical_order": "per_thread_record_order_timestamp_merge",
        "source": {"format": "codex-rollout", "harness": "Codex", "adapter_version": "rollout-guide-v1"},
        "state_observation": {"mode": "qualified", "initial_context_placement": "first_observation"},
        "agents": agents,
        "operations": operations,
    }
    quality = validate_operations(normalized)
    if not quality["passed"]:
        raise ValueError(quality["errors"])
    inventory = build_source_inventory(normalized)
    coverage = {
        "schema_version": "trace-coverage-v0.1",
        "run_id": snapshot["id"],
        "source_format": "codex-rollout",
        "source_fingerprint": operations_source_fingerprint(normalized),
        "limitations": limitations,
        "counts": {
            "operations": len(operations),
            "sources": len(inventory["sources"]),
            "model_calls": 0,
        },
    }
    return normalized, inventory, coverage, quality
