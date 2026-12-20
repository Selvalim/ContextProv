"""Inventory all recorded participants before extracting task-specific rules."""

import json
import re
import subprocess

from src.live import write
from src.redundancy import repetitions
from src.report import DIST, pack


def inventory(folder):
    operations = json.loads((folder / "operations.json").read_text())
    native = json.loads((folder / "operations.provenance.json").read_text())[
        "operations"
    ]
    index = {}
    for op, raw in zip(operations, native, strict=True):
        oid = op["operation_id"]
        if oid != raw["operation_id"]:
            raise ValueError("Mismatched diagnosis evidence")
        actor = op["actor_agent_id"]
        recipients = [
            r["agent_id"] for r in raw.get("receivers", []) if r.get("agent_id")
        ]
        for agent in dict.fromkeys([actor, *recipients]):
            if not re.fullmatch(r"A\d+", agent):
                continue
            index.setdefault(agent, []).append(
                {
                    "operation": oid,
                    "actor": actor,
                    "recipients": recipients,
                    "kind": raw.get("operation_subtype") or op["operation_type"],
                    "partial": bool(
                        raw.get("raw_operation_ref", {}).get("partial_content")
                    ),
                    "summary": op.get("summary", ""),
                }
            )
    write(folder, "diagnostic_index", index)
    return operations, index


def accept_rules(folder, value):
    review, rules = value["review"], value["rules"]
    expected = set(json.loads((folder / "diagnostic_index.json").read_text()))
    if (
        not isinstance(review, dict)
        or set(review) != expected
        or not all(isinstance(note, str) and note.strip() for note in review.values())
    ):
        raise ValueError(
            "Review every agent in diagnostic_index.json: "
            + ", ".join(sorted(expected))
        )
    operations = json.loads((folder / "operations.json").read_text())
    result = subprocess.run(
        ["node", DIST / "validate.mjs", "--rules"],
        input=json.dumps(
            dict(
                rules=rules,
                description=json.loads((folder / "run_description.json").read_text()),
                operations=[dict(operation_id=o["operation_id"]) for o in operations],
            )
        ),
        capture_output=True,
        text=True,
    )
    if result.returncode:
        raise ValueError(result.stderr[:1400])
    outputs = {
        op["operation_id"]: " ".join(op["output"]["content"].split())
        for op in operations
    }
    seen = set()
    for rule in rules:
        rid, source = rule["ruleId"], rule["source"]
        if rid in seen or rid.startswith("DEFAULT-"):
            raise ValueError(f"Duplicate or reserved rule ID {rid}")
        seen.add(rid)
        quote = " ".join(source["content"].split())
        if (
            source["type"] != "analyst"
            or not quote
            or quote not in outputs.get(source.get("reference"), "")
        ):
            raise ValueError(
                f"{rid}: cite exact output.content with an operation ID and analyst attribution"
            )
    return rules


def checkpoints(folder, operations):
    """Bind co-presence to the acting agent's history and actual requests separately."""
    snapshots = json.loads((folder / "snapshots.json").read_text())
    states = {s["state_id"]: s for s in snapshots["states"]}
    table = snapshots["unitTable"]
    candidates, boundaries = [], []
    for op in operations:
        actor, oid = op["actor_agent_id"], op["operation_id"]
        if not re.fullmatch(r"A\d+", actor):
            continue
        sid = op["before_state_id"]
        pool = next((a for a in states[sid]["agents"] if a["agent_id"] == actor), None)
        locations = []
        indices = []
        if pool is not None:
            indices = [
                i
                for i in pool.get("snapshot_units", pool["units"])
                if table[i].get("membership_evidence", {}).get("pool_membership")
                in ("recorded_delivery", "tracked_resource")
            ]
            locations.append(
                dict(
                    type="agent_information_pool",
                    agentId=actor,
                    operationId=oid,
                    stateId=sid,
                )
            )
        if op["input"]["input_units"] or op["input"].get("input_occurrences"):
            locations.append(
                dict(type="operation_input", agentId=actor, operationId=oid)
            )
        if not locations:
            continue
        candidates.append(
            dict(
                operation=oid,
                actor=actor,
                state=sid,
                local=indices,
                inputs=[u["input_unit_id"] for u in op["input"]["input_units"]],
            )
        )
        boundaries.append(
            dict(
                operationId=oid,
                locations=locations,
                explanation=f"Recorded context for {actor} at {oid}.",
            )
        )
    write(folder, "diagnostic_checkpoints", candidates)
    write(folder, "redundancy_candidates", repetitions(candidates, operations, table))
    if not boundaries:
        return None
    return dict(
        type="persistent",
        coverage="complete",
        checkpoints=boundaries,
        startOperationId=boundaries[0]["operationId"],
        end=dict(type="trace_end", operationId=operations[-1]["operation_id"]),
        explanation="Every agent action with recorded local history or input. Each location is checked separately.",
    )


def policies(agents=()):
    """Default policies on observed units, never hypothetical model inputs."""
    result = []
    for key, concern, name, statement, rationale in [
        (
            "REDUNDANCY",
            "should_not_be_redundant",
            "context-economy",
            "Repeated units should add information or verification evidence.",
            "Check co-present units against their producing operations. Flag only equivalent content from the same source under unchanged conditions when removing a copy would lose no information or evidence.",
        ),
        (
            "CONTRADICTION",
            "should_not_contradict",
            "context-consistency",
            "A single recorded context should not contain conflicting instructions or claims.",
            "Check incompatible units in one local snapshot or one operation input. Exclude explicit updates, superseded instructions and acknowledged conflicts.",
        ),
    ]:
        result.append(
            dict(
                ruleId="DEFAULT-NO-" + key,
                concern=concern,
                statement=statement,
                rationale=rationale,
                matcher=dict(
                    type="reasoning",
                    query=rationale,
                    roles=[
                        "c_goal",
                        "c_instr",
                        "c_tools",
                        "c_know",
                        "c_artifact",
                        "c_state",
                        "c_mem",
                    ],
                ),
                localEvidence="reconstructed",
                locationScopes=(
                    [dict(type="agent_information_pools", agentIds=list(agents))]
                    if agents
                    else []
                )
                + [dict(type="operation_input")],
                temporalScope=dict(
                    type="persistent",
                    startQuery="First recorded agent action",
                    checkpointQuery="Each acting agent’s reconstructed local context and recorded operation input, separately",
                    end=dict(type="trace_end"),
                ),
                source=dict(
                    type="built_in",
                    authority="default_policy",
                    name=name,
                    content=statement,
                ),
            )
        )
    return result


def unresolved(rule, reason):
    point = rule["temporalScope"]["type"] == "point"
    scope = (
        dict(type="point", coverage="partial", boundaries=[])
        if point
        else dict(
            type="persistent",
            coverage="partial",
            startOperationId=None,
            end=None,
            checkpoints=[],
            explanation=reason,
        )
    )
    empty = {
        "should_have": dict(
            type=scope["type"],
            matches=[],
            unknownAt=[],
            **({"missingAt": []} if point else {"missingEpisodes": []}),
        ),
        "should_not_have": dict(occurrences=[]),
        "should_be_preserved": dict(comparisons=[]),
        "should_not_be_redundant": dict(groups=[]),
        "should_not_contradict": dict(conflicts=[]),
    }
    return dict(
        ruleId=rule["ruleId"],
        evaluationId="unresolved-" + rule["ruleId"],
        concern=rule["concern"],
        verdict="unknown",
        resolvedTemporalScope=scope,
        scopeResolutionFailures=[dict(type="temporal_scope", explanation=reason)],
        supportingEvidence=[],
        summary=reason,
        explanation=rule["rationale"],
        limitations=[reason],
        result=empty[rule["concern"]],
    )


def recover(folder, rules, evaluations):
    verified = {}
    if evaluations:
        path = folder.parent / "recovery.gz"
        pack(folder, path, dict(rules=rules, evaluations=evaluations))
        result = subprocess.run(
            ["node", DIST / "validate.mjs", "--recover", path],
            capture_output=True,
            text=True,
        )
        if result.returncode == 0:
            valid = set(json.loads(result.stdout))
            verified = {
                item["ruleId"]: item
                for item in evaluations
                if isinstance(item, dict)
                and isinstance(item.get("ruleId"), str)
                and item["ruleId"] in valid
            }
    return [
        verified.get(rule["ruleId"])
        or unresolved(rule, "Evaluation failed. This rule has not been verified.")
        for rule in rules
    ]
