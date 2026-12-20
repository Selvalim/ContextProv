"""Real producer integration fixture: no model, no synthetic model input."""

import json, sys, tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
RUNTIME = ROOT / "guide"
sys.path.insert(0, str(RUNTIME))
from normalize_history import normalize
from data_pipeline.guide_pipeline.pipeline import (
    _operations_manifest,
    materialize_guide_units,
    materialize_guide_explanations,
    materialize_guide_actions,
)
from data_pipeline.guide_pipeline.source_inventory import operations_source_fingerprint
from data_pipeline.guide_pipeline.explanation_analysis import state_fingerprint
from data_pipeline.guide_pipeline.state_storage import read_states

out = Path(sys.argv[1]) if len(sys.argv) > 1 else Path(tempfile.mkdtemp())
out.mkdir(parents=True, exist_ok=True)
(out / "raw").mkdir(exist_ok=True)
snapshot = {"id": "t0", "traces": [{"thread": {"id": "t0", "cwd": "/fixture", "agent": "root"}}]}
rows = [
    {"type": "session_meta", "payload": {"id": "t0", "cwd": "/fixture"}},
    {
        "type": "response_item",
        "timestamp": "2026-01-01T00:00:00Z",
        "payload": {
            "type": "message",
            "role": "user",
            "content": [{"type": "input_text", "text": "Check whether the service is ready."}],
        },
    },
    {
        "type": "response_item",
        "timestamp": "2026-01-01T00:00:01Z",
        "payload": {"type": "function_call", "call_id": "c1", "name": "health_check", "arguments": "{}"},
    },
    {
        "type": "response_item",
        "timestamp": "2026-01-01T00:00:02Z",
        "payload": {"type": "function_call_output", "call_id": "c1", "output": "Service ready ✓"},
    },
]
(out / "raw/t0.jsonl").write_text("".join(json.dumps(r, ensure_ascii=False) + "\n" for r in rows))
n, i, c, q = normalize(snapshot, out / "raw")
assert len(n["operations"]) == 2 and not any(
    o["operation_type"] == "model_call" for o in n["operations"]
)
assert n["state_observation"]["mode"] == "qualified"
manifest = _operations_manifest(
    n, i, out, trace_root=str(out), scenario_root=None, source_format="codex-rollout"
)
for file, data in {
    "operations.provenance.json": n,
    "source_inventory.json": i,
    "coverage_report.json": c,
    "pipeline_manifest.json": manifest,
    "quality_report.json": q,
}.items():
    (out / file).write_text(json.dumps(data, ensure_ascii=False))
a = {
    "schema_version": "unit-analysis-v0.2",
    "run_id": n["run_id"],
    "source_fingerprint": i["source_fingerprint"],
    "inventory_fingerprint": i["inventory_fingerprint"],
    "units": [],
    "bindings": [],
    "limitations": ["Fixture has no complete model inputs or retained pool."],
}
# Explicit judgments for these three authored fixture bodies, not a production classifier.
for s in i["sources"]:
    text = s["text"]
    if text == "Check whether the service is ready.":
        key, label, title = "check-service", "goal", "Check service readiness"
    elif "health_check" in text:
        key, label, title = "health-request", "memory", "Recorded health check invocation"
    elif text == "Service ready ✓":
        key, label, title = "ready-status", "state", "Service is ready"
    else:
        raise AssertionError("Unexpected decoded fixture source " + repr(text))
    a["units"].append(
        {
            "semantic_key": key,
            "label": label,
            "title": title,
            "tool_name": None,
            "identity_rationale": title + " in this one fixture event",
            "versions": [
                {
                    "version_id": "v1",
                    "global_semantic_key": key + "-v1",
                    "rationale": "Only observed version",
                    "variants": [
                        {
                            "variant_id": "literal",
                            "parts": [{"source_id": s["source_id"], "start": 0, "end": len(text)}],
                            "rationale": "Complete exact observed body",
                        }
                    ],
                }
            ],
        }
    )
    for o in s["occurrences"]:
        a["bindings"].append(
            {
                "semantic_key": key,
                "version_id": "v1",
                "variant_id": "literal",
                "agent_id": o["agent_id"],
                "scope_id": o["scope_id"],
                "occurrence_groups": [[o["occurrence_id"]]],
                "rationale": "One exact recorded fixture occurrence",
                "reuse_rationale": None,
            }
        )
materialize_guide_units(out, a)
states = read_states(out / "states.provenance.json")
e = {
    "schema_version": "explanation-analysis-v0.1",
    "run_id": n["run_id"],
    "source_fingerprint": operations_source_fingerprint(n),
    "state_fingerprint": state_fingerprint(states),
    "modified_links": [],
    "operations": [
        {
            "operation_id": "O0",
            "summary": "The harness records the user request to check service readiness; the request is delivered to A0.",
            "purpose": None,
            "purpose_source": "unknown",
            "behavior": "The harness records the user request to check service readiness",
            "result": "the request is delivered to A0",
            "purpose_evidence": [],
            "behavior_evidence": [{"kind": "content", "content_id": "O0O0"}],
            "result_evidence": [{"kind": "content", "content_id": "O0O0"}],
            "limitations": ["No earlier motive was recorded"],
        },
        {
            "operation_id": "O1",
            "summary": "To check service readiness, A0 invokes health_check; the tool reports that the service is ready.",
            "purpose": "check service readiness",
            "purpose_source": "direct_instruction",
            "behavior": "A0 invokes health_check",
            "result": "the tool reports that the service is ready",
            "purpose_evidence": [{"kind": "content", "content_id": "O0O0"}],
            "behavior_evidence": [{"kind": "content", "content_id": "O1I0"}],
            "result_evidence": [{"kind": "content", "content_id": "O1O0"}],
            "limitations": [],
        },
    ],
}
materialize_guide_explanations(out, e)
boundary = {
    "reason_type": "initial",
    "trigger_operation_ids": [],
    "explanation": "First recorded service-readiness task",
}
aa = {
    "schema_version": "action-analysis-v0.1",
    "run_id": n["run_id"],
    "plan_versions": [],
    "agent_actions": [
        {
            "action_id": "A0AC0",
            "agent_id": "A0",
            "operation_ids": ["O1"],
            "goal": "Check service readiness",
            "expected_outcome": "Obtain the service health response",
            "status": "completed",
            "outcome": "The health tool returned a ready status",
            "outcome_evidence_operation_ids": ["O1"],
            "boundary_before": boundary,
            "continuation_of_action_id": None,
            "same_action_triggers": [],
        }
    ],
    "global_actions": [
        {
            "global_action_id": "GAC0",
            "member_action_ids": ["A0AC0"],
            "motive": "Determine whether the service is ready",
            "status": "completed",
            "outcome": "Readiness was reported by the health tool",
            "outcome_evidence_operation_ids": ["O1"],
            "boundary_before": boundary,
            "continuation_of_global_action_id": None,
        }
    ],
}
final = materialize_guide_actions(out, aa)
quality = json.loads((out / "quality_report.json").read_text())
assert quality["passed"] and quality["validation_scope"] == "complete"
assert any(a["information_units"] for s in states["states"] for a in s["agents"])
print(json.dumps({"directory": str(out), "counts": final["counts"], "quality": quality["passed"]}))
from copy import deepcopy
from data_pipeline.guide_pipeline.observations import membership_errors

unit = next(
    u
    for s in states["states"]
    for ag in s["agents"]
    for u in ag["information_units"]
    if u.get("membership_evidence", {}).get("basis") == "observed_output"
)
state_index = int(unit["membership_evidence"]["last_observed_state_id"][1:])
assert not membership_errors(unit, state_index, n["operations"])
wrong = deepcopy(unit)
wrong["agent_id"] = "A9"
assert membership_errors(wrong, state_index, n["operations"])
wrong = deepcopy(unit)
wrong["membership_evidence"]["last_observed_state_id"] = "S999"
assert membership_errors(wrong, state_index, n["operations"])
wrong = deepcopy(unit)
wrong["membership_evidence"]["evidence_refs"][0]["content_id"] = "invented"
assert membership_errors(wrong, state_index, n["operations"])
from data_pipeline.guide_pipeline.frontend import project_states

projected = project_states(states, n)


def goal_origins(projected):
    return [
        u["origin"]["source_type"]
        for s in projected
        for a in s["agents"]
        for u in a["units"]
        if u["content"] == "Check whether the service is ready."
    ]


assert goal_origins(projected) and set(goal_origins(projected)) == {"user"}
quoted = deepcopy(n)
quoted["operations"][0]["actor"]["agent_id"] = "A0"
quoted["operations"][0]["operation_subtype"] = "recorded_assistant_message"
quoted["operations"][0]["output"][0]["source"]["type"] = "assistant"
assert "user" not in goal_origins(project_states(states, quoted))
wrong_target = deepcopy(n)
for effect in wrong_target["operations"][0]["effects"]:
    if effect.get("effect_type") == "add_information_to_agent":
        effect["target_agent_id"] = "A9"
assert "user" not in goal_origins(project_states(states, wrong_target))
child = deepcopy(n)
child["agents"][0]["agent_role"] = "subagent"
child["agents"][0]["parent_thread_id"] = "parent"
assert set(goal_origins(project_states(states, child))) == {"trace"}
# Streaming must preserve exact JSON bytes and original frontend fingerprints.
from data_pipeline.guide_pipeline.state_storage import json_chunks
from data_pipeline.guide_pipeline.pipeline import _frontend_digest
from data_pipeline.guide_pipeline.common import digest

for sample in [
    [],
    [{"z": "中文 ✓ 😀", "a": [-0.0, 1.25, None, True]}],
    {"z": 1, "states": [{"z": "中文", "a": [3, 2, 1]}], "operations": {"b": False, "a": "é"}},
]:
    for ordered in (False, True):
        assert b"".join(json_chunks(sample, sort_keys=ordered)) == json.dumps(
            sample, ensure_ascii=False, allow_nan=False, separators=(",", ":"), sort_keys=ordered
        ).encode("utf-8")
    if isinstance(sample, dict):
        assert _frontend_digest(sample) == digest(sample, length=32)
from data_pipeline.guide_pipeline.state_storage import read_state_array
import gzip

assert read_state_array(out / "context_states.json") == json.loads(
    gzip.decompress((out / "context_states.json").read_bytes())
)
# Hard-linked rollback backups must preserve originals after a partial replace.
from unittest.mock import patch
from data_pipeline.guide_pipeline import pipeline as pipeline_module

rollback = out / "rollback-check"
rollback.mkdir(exist_ok=True)
left, right = rollback / "left", rollback / "right"
left.write_bytes(b"old-left")
right.write_bytes(b"old-right")
original_replace = pipeline_module.os.replace
calls = 0


def fail_second(source, target):
    global calls
    calls += 1
    if calls == 2:
        raise OSError("simulated publication failure")
    return original_replace(source, target)


try:
    with patch.object(pipeline_module.os, "replace", side_effect=fail_second):
        pipeline_module._publish_documents([(left, b"new-left"), (right, b"new-right")])
except OSError:
    pass
else:
    raise AssertionError("Expected simulated failure")
assert left.read_bytes() == b"old-left" and right.read_bytes() == b"old-right"
assert {p.name for p in rollback.iterdir()} == {"left", "right"}
