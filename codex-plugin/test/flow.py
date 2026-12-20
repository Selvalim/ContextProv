"""Run the production path with a synthetic rollout and authored fixture answers."""

import json
import os
import shutil
import sys
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from run import run
from src.capture import select

fixture, report = map(Path, sys.argv[1:])
pool = dict(type="agent_information_pool", agentId="A0", operationId="O1", stateId="S1")
rule = dict(
    ruleId="R1",
    concern="should_have",
    matcher=dict(type="reasoning", query="service readiness", roles=["c_goal"]),
    locationScopes=[dict(type="agent_information_pools", agentIds=["A0"])],
    temporalScope=dict(type="point", query="Before the health check"),
    statement="The agent should receive the service readiness goal.",
    rationale="The check must follow the request.",
    source=dict(
        type="analyst",
        authority="analyst",
        reference="O0",
        content="Check whether the service is ready.",
    ),
)
evaluation = dict(
    evaluationId="E1",
    ruleId="R1",
    concern="should_have",
    verdict="unknown",
    resolvedTemporalScope=dict(
        type="point",
        coverage="complete",
        boundaries=[
            dict(
                operationId="O1", locations=[pool], explanation="Recorded health check"
            )
        ],
    ),
    scopeResolutionFailures=[],
    supportingEvidence=[],
    summary="Retention could not be verified.",
    explanation="The goal was delivered, but the local pool was not fully observed.",
    limitations=["Model inputs are not observed."],
    result=dict(
        type="point",
        matches=[],
        unknownAt=[
            dict(pool=pool, explanation="No complete observation of retained context.")
        ],
        missingAt=[],
    ),
)


def generate(folder, stage, filename, feedback):
    assert not feedback, feedback
    if stage == "rules":
        index = json.loads((folder / "diagnostic_index.json").read_text())
        assert set(index) == {"A0"}
        (folder / filename).write_text(
            json.dumps(dict(rules=[rule], review={"A0": "O0 health check"}))
        )
    elif stage == "diagnosis":
        from src.diagnose import policies

        assert json.loads((folder / "diagnostic_rules.json").read_text()) == [
            rule,
            *policies(["A0"]),
        ]
        checkpoints = json.loads((folder / "diagnostic_checkpoints.json").read_text())
        assert len(checkpoints) == 1 and checkpoints[0]["operation"] == "O1"
        assert checkpoints[0]["local"] and checkpoints[0]["inputs"]
        defaults = [
            dict(
                ruleId=r["ruleId"],
                evaluationId=r["ruleId"],
                concern=r["concern"],
                scopeResolutionFailures=[],
                supportingEvidence=[],
                verdict="unknown",
                limitations=["Partial trace."],
                summary="Reviewed recorded context.",
                explanation="The trace omits model inputs.",
                result={key: []},
            )
            for r, key in zip(policies(["A0"]), ["groups", "conflicts"])
        ]
        (folder / filename).write_text(
            json.dumps(dict(evaluations=[evaluation, *defaults]))
        )
    else:
        shutil.copyfile(fixture / filename, folder / filename)


home = fixture / "codex"
sessions = home / "sessions"
sessions.mkdir(parents=True)
shutil.copyfile(fixture / "raw/t0.jsonl", sessions / "rollout-example-t0.jsonl")
with patch.dict(os.environ, {"CODEX_HOME": str(home)}):
    run("t0", report, generate)
    for name, parent, cwd in [
        ("t1", "t0", "/fixture"),
        ("t2", "t1", "/fixture"),
        ("other", "t0", "/elsewhere"),
        ("sibling", "t3", "/fixture"),
    ]:
        meta = dict(
            id=name,
            cwd=cwd,
            source=dict(subagent=dict(thread_spawn=dict(parent_thread_id=parent))),
        )
        (sessions / f"rollout-example-{name}.jsonl").write_text(
            json.dumps(dict(type="session_meta", payload=meta))
        )
    assert [m["id"] for _, m in select("t0")] == ["t0", "t1", "t2"]
    assert len(select(str(fixture / "raw/t0.jsonl"))) == 1
    # A live session can be captured while the command starting the report is pending.
    from src.capture import capture
    from normalize_history import normalize

    for i in (1, 2):
        path = sessions / f"rollout-example-t{i}.jsonl"
        with path.open("a") as stream:
            event = dict(
                type="response_item",
                timestamp=f"2026-01-01T00:00:0{2 + i}Z",
                payload=dict(
                    type="function_call", call_id=f"c{i}", name="check", arguments="{}"
                ),
            )
            stream.write("\n" + json.dumps(event) + "\n" + '{"type":')
    live = fixture / "live"
    live.mkdir()
    document, _, coverage, _ = normalize(capture("t0", live), live / "raw")
    assert [a["agent_path"] for a in document["agents"]] == [
        "/root",
        "/root/A1",
        "/root/A1/A2",
    ]
    assert [op["status"] for op in document["operations"][-2:]] == [
        "unobserved",
        "unobserved",
    ]
    assert (
        sum(item["code"] == "missing_tool_result" for item in coverage["limitations"])
        == 2
    )

    # A child can identify a route but have no readable task body.
    child_path = sessions / "rollout-example-t1.jsonl"
    meta = json.loads(child_path.read_text().splitlines()[0])
    meta["payload"]["source"]["subagent"]["thread_spawn"]["agent_path"] = "/root/reader"
    header = (
        "Message Type: NEW_TASK\nTask name: /root/reader\nSender: /root\nPayload:\n"
    )
    message = dict(
        type="response_item",
        timestamp="2026-01-01T00:00:03Z",
        payload=dict(
            type="agent_message",
            author="/root",
            recipient="/root/reader",
            content=[
                dict(type="input_text", text=header),
                dict(type="encrypted_content", encrypted_content="PRIVATE_FIXTURE"),
            ],
        ),
    )
    child_path.write_text(json.dumps(meta) + "\n" + json.dumps(message) + "\n")
    routed = fixture / "routed"
    routed.mkdir()
    doc, inv, coverage, _ = normalize(capture("t0", routed), routed / "raw")
    sent = next(
        o
        for o in doc["operations"]
        if o["operation_subtype"] == "recorded_agent_message"
    )
    assert (
        sent["actor"]["agent_id"] == "A0" and sent["receivers"][0]["agent_id"] == "A1"
    )
    assert sent["raw_operation_ref"]["partial_content"]
    assert "PRIVATE_FIXTURE" not in json.dumps([doc, inv])
    assert any(s["text"] == header for s in inv["sources"])

import gzip

states = json.loads(gzip.decompress((fixture / "context_states.json").read_bytes()))

# The one-pass runner must produce the same report as the staged Guide pipeline.
from src.live import Session
from run import prepare, read, check

single = fixture / "single"
single.mkdir()
base = single / "guide"
base.mkdir()
prepare(
    base,
    {
        "id": "t0",
        "traces": [{"thread": {"id": "t0", "cwd": "/fixture", "agent": "root"}}],
    },
    fixture / "raw",
)
for stage, accept in Session().stages().items():
    accept(base, read(fixture / (stage + "_analysis.json")))
validated = check(base, dict(rules=[rule], evaluations=[evaluation]))
one = json.loads(gzip.decompress(validated.read_bytes()))
assert one["states"] == json.loads((base / "snapshots.json").read_bytes())["states"]
assert one["operations"] == read(fixture / "operations.json")
assert one["actions"] == read(fixture / "actions.provenance.json")
for state in one["states"]:
    for snapshot_pool in [state["global"], *state["agents"]]:
        for key in ("units", "snapshot_units"):
            if key in snapshot_pool:
                snapshot_pool[key] = [one["unitTable"][i] for i in snapshot_pool[key]]
assert one["states"] == states

# Limited positive matches must not be published as confirmed passes.
from copy import deepcopy

uncertain = deepcopy(evaluation)
uncertain["verdict"] = "pass"
check(base, dict(rules=[rule], evaluations=[uncertain]))
assert (
    uncertain["verdict"] == "unknown"
    and uncertain["limitations"] == evaluation["limitations"]
)

# A later child thread cannot silently disappear from requirement review.
from src.diagnose import inventory, accept_rules, recover, unresolved, policies
from src.live import write

ops, by_agent = inventory(base)
write(base, "diagnostic_index", {**by_agent, "A1": []})
try:
    accept_rules(base, dict(rules=[rule], review={"A0": "O0 request"}))
    raise AssertionError("omitted child accepted")
except ValueError as error:
    assert "A1" in str(error)
write(base, "diagnostic_index", by_agent)
bad_source = deepcopy(rule)
bad_source["source"]["content"] = "not in the trace"
try:
    accept_rules(base, dict(rules=[bad_source], review={"A0": "O0 request"}))
    raise AssertionError("invented quote accepted")
except ValueError as error:
    assert "exact output" in str(error)

# Only the invalid evaluation is replaced on the final recovery path.
second = dict(rule, ruleId="R2")
broken = dict(evaluation, ruleId="R2", evaluationId="E2", verdict="issue")
repaired = recover(base, [rule, second], [evaluation, broken])
assert repaired[0] == evaluation
assert repaired[1]["verdict"] == "unknown" and "failed" in repaired[1]["summary"]
check(base, dict(rules=[rule, second], evaluations=repaired))
for concern in ("should_have", "should_not_have", "should_be_preserved"):
    item = dict(rule, concern=concern)
    check(
        base,
        dict(rules=[item], evaluations=[unresolved(item, "Incomplete evaluation.")]),
    )
assert [item["concern"] for item in policies()] == [
    "should_not_be_redundant",
    "should_not_contradict",
]

# Delivery proves presence in recorded history, never a memory guarantee.
assigned = next(
    u
    for u in states[1]["agents"][0]["units"]
    if u["content"] == rule["source"]["content"]
)
ref = dict(type="agent_unit", agentId="A0", unitId=assigned["unit_id"])
observed = dict(rule, localEvidence="reconstructed")
match = dict(unit=ref, observedAt=[pool], explanation="Recorded user delivery")
success = dict(
    evaluation,
    verdict="pass",
    limitations=[],
    summary="Goal delivered.",
    result=dict(type="point", matches=[match], unknownAt=[], missingAt=[]),
)
check(base, dict(rules=[observed], evaluations=[success]))


def must_reject(candidate, decision, reason):
    try:
        check(base, dict(rules=[candidate], evaluations=[decision]))
        raise AssertionError("invalid decision accepted")
    except ValueError as exc:
        assert reason in str(exc), str(exc)


must_reject(rule, success, "does not contain or explicitly project")
absent = dict(
    success,
    verdict="issue",
    result=dict(
        type="point",
        matches=[],
        unknownAt=[],
        missingAt=[dict(pool=pool, explanation="Not found")],
    ),
)
must_reject(observed, absent, "incompletely observed pool")

# Exposure needs only positive evidence at the restricted location.
ban = dict(observed, concern="should_not_have")
breach = dict(
    success,
    concern=ban["concern"],
    verdict="issue",
    result=dict(occurrences=[dict(match, relatedOperations=[])]),
)
check(base, dict(rules=[ban], evaluations=[breach]))

# An argument belongs to its operation; it cannot double as a local delivery.
arg = next(
    u
    for u in states[1]["agents"][0]["units"]
    if u["membership_evidence"]["basis"] == "observed_input"
)
as_local = dict(match, unit=dict(ref, unitId=arg["unit_id"]))
must_reject(
    dict(observed, matcher=dict(rule["matcher"], roles=[arg["role"]])),
    dict(success, result=dict(success["result"], matches=[as_local])),
    "does not contain or explicitly project",
)
inp = ops[1]["input"]["input_units"][0]
ip = dict(type="operation_input", operationId="O1", agentId="A0")
ir = dict(type="input_unit", operationId="O1", unitId=inp["input_unit_id"])
direct = dict(
    rule,
    matcher=dict(rule["matcher"], roles=[inp["role"]]),
    locationScopes=[dict(type="operation_input")],
)
checked = dict(
    success,
    resolvedTemporalScope=dict(
        type="point",
        coverage="complete",
        boundaries=[dict(operationId="O1", locations=[ip], explanation="Tool request")],
    ),
    result=dict(success["result"], matches=[dict(match, unit=ir, observedAt=[ip])]),
)
check(base, dict(rules=[direct], evaluations=[checked]))

# A recorded delivery and actual tool input can serve as separate endpoints
# at the same operation, while a local-only scope cannot certify the relay.
relay_rule = dict(
    observed,
    concern="should_be_preserved",
    matcher=dict(
        rule["matcher"], roles=list(dict.fromkeys([assigned["role"], inp["role"]]))
    ),
    locationScopes=rule["locationScopes"] + direct["locationScopes"],
)
relay = dict(
    success,
    concern=relay_rule["concern"],
    resolvedTemporalScope=dict(
        type="point",
        coverage="complete",
        boundaries=[
            dict(
                operationId="O1",
                locations=[pool, ip],
                explanation="Delivery and request",
            )
        ],
    ),
    result=dict(
        comparisons=[
            dict(
                before=dict(pool=pool, unit=ref),
                after=dict(pool=ip, unit=ir),
                transitionOperationId="O1",
                outcome="preserved",
                explanation="The request carries out the stated check.",
            )
        ]
    ),
)
check(base, dict(rules=[relay_rule], evaluations=[relay]))
must_reject(
    dict(relay_rule, locationScopes=rule["locationScopes"]),
    relay,
    "does not permit operation_input",
)

# A request-only unit is not a second unit in the reconstructed snapshot.
for concern, field in [
    ("should_not_be_redundant", "groups"),
    ("should_not_contradict", "conflicts"),
]:
    pair = [ref, as_local["unit"]]
    group = dict(pool=pool, explanation="Two candidate units")
    if field == "groups":
        group.update(groupId="G1", evidence=dict(type="distinct_units", units=pair))
    else:
        group.update(conflictId="C1", units=pair)
    candidate = dict(
        observed,
        concern=concern,
        matcher=dict(rule["matcher"], roles=policies()[0]["matcher"]["roles"]),
    )
    must_reject(
        candidate,
        dict(success, concern=concern, verdict="issue", result={field: [group]}),
        "not in the declared concrete pool",
    )

# Equal output is a review candidate, never a verdict. Two deliveries can be
# carried across many checkpoints without becoming many findings.
from src.redundancy import material, repetitions, require_reviews


def output_unit(uid, oid, time):
    return dict(
        unit_id=uid,
        origin=dict(raw_ref=oid + "O0"),
        content=f"Script completed\nWall time {time} seconds\nOutput:\n"
        + json.dumps(
            dict(chunk_id=uid, wall_time_seconds=time, output="4 tests passed")
        ),
        membership_evidence=dict(last_observed_operation_id=oid),
    )


outputs = [output_unit("A0U1", "O0", 0.1), output_unit("A0U2", "O1", 1.2)]
points = [
    dict(operation=f"O{i}", actor="A0", local=[0] if i == 1 else [0, 1])
    for i in (1, 2, 3)
]
fake_ops = [dict(operation_id=f"O{i}", input=dict(input_units=[])) for i in range(4)]
repeats = repetitions(points, fake_ops, outputs)
assert repeats == [
    dict(checkpoint="O2", agent="A0", ids=["A0U1", "A0U2"], operationIds=["O0", "O1"])
]
assert not material("Message Type: NEW_TASK Task name: x Payload:")
assert material("PASS 20") != material("PASS 30")
try:
    require_reviews(repeats, dict(result=dict(groups=[])))
    raise AssertionError("unreviewed pair accepted")
except ValueError as exc:
    assert "Missing provenance review" in str(exc)
require_reviews(repeats, dict(result=dict(groups=[], reviews=repeats)))

# Synthetic repeated input positions exercise the same validator as the viewer.
other = dict(inp, input_unit_id="O1IU1", position=1)
ops[1]["input"]["input_units"].append(other)
write(base, "operations", ops)
other_ref = dict(ir, unitId=other["input_unit_id"])
rr = dict(direct, ruleId="DEFAULT-NO-REDUNDANCY", concern="should_not_be_redundant")
review = dict(
    checkpoint="O1",
    ids=[ir["unitId"], other_ref["unitId"]],
    operationIds=["O1"],
    source="same",
    conditions="same",
    gain="none",
    explanation="A second copy of the same input adds nothing.",
)
dup = dict(
    groupId="D1",
    pool=ip,
    explanation=review["explanation"],
    evidence=dict(type="distinct_units", units=[ir, other_ref]),
)
flag = dict(
    checked,
    ruleId=rr["ruleId"],
    concern=rr["concern"],
    verdict="issue",
    result=dict(groups=[dup], reviews=[review]),
)
check(base, dict(rules=[rr], evaluations=[flag]))
for change in (
    dict(conditions="changed"),
    dict(source="independent"),
    dict(gain="verification"),
    dict(gain="reminder"),
    dict(gain="qualification"),
    dict(conditions="unknown"),
):
    must_reject(
        rr,
        dict(flag, result=dict(groups=[dup], reviews=[dict(review, **change)])),
        "needs a review",
    )
must_reject(rr, dict(flag, result=dict(groups=[dup])), "needs a review")
must_reject(
    rr,
    dict(flag, result=dict(groups=[dup], reviews=[dict(review, operationIds=["O0"])])),
    "producing operations",
)
