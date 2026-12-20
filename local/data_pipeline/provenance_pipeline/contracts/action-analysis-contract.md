# Action Analysis Contract

`action_analysis.json` is the analyst-authored semantic input to deterministic action materialization. The top-level object has exactly these fields:

```json
{
  "schema_version": "action-analysis-v0.1",
  "run_id": "...",
  "agent_actions": [],
  "global_actions": [],
  "plan_versions": []
}
```

Unknown fields and legacy action shapes are errors.

## AgentAction

Each recorded-agent operation belongs to exactly one action owned by its actor. Actions are globally ordered by their first operation. IDs are zero-based per agent, such as `A2AC0`, `A2AC1`.

This synthetic example assumes O3 spawns A2, O7 delivers a supplemental instruction to A2 between its owned operations, and O9 reports the completed patch. The IDs illustrate the contract and are not references into a particular dataset.

```json
{
  "action_id": "A2AC0",
  "agent_id": "A2",
  "operation_ids": ["O6", "O8", "O9"],
  "goal": "Implement the security patch specified by the approved plan.",
  "expected_outcome": "The permitted workspace files satisfy the security requirements.",
  "status": "completed",
  "outcome": "The required files were patched and reported ready for verification.",
  "outcome_evidence_operation_ids": ["O9"],
  "boundary_before": {
    "reason_type": "spawn",
    "trigger_operation_ids": ["O3"],
    "explanation": "The spawn delegates implementation to A2."
  },
  "continuation_of_action_id": null,
  "same_action_triggers": [
    {
      "reason_type": "supplemental_instruction",
      "trigger_operation_ids": ["O7"],
      "explanation": "The plan adds constraints but preserves the implementation outcome."
    }
  ]
}
```

Allowed statuses are `completed`, `failed`, `in-progress`, and `abandoned`. Completed, failed, and abandoned actions require a nonempty outcome and evidence operations.

Outcome evidence should point to the operation that directly records the claimed result, resource change, report, failure, or abandonment. Prefer a completed effect, message, artifact write, check, or explicit report over a later wait call. A failed or content-free final model operation cannot support a fabricated completion claim; it can support a `failed` outcome that accurately describes the failure.

Allowed boundary reasons are `initial`, `spawn`, `new_subgoal`, `new_delegation`, `completed_then_new`, `failed_then_new`, `abandoned_then_new`, `resumed_subgoal`, and `global_motive_change`. Spawn and new-delegation boundaries require an incoming trigger. Boundary triggers precede the action and must target its agent. The three status-transition reasons must match the immediately preceding action status. `resumed_subgoal` requires a continuation link to an earlier action and intervening trace work; other reasons cannot carry a continuation link.

Allowed same-action trigger reasons are `supplemental_instruction`, `feedback`, `handoff`, and `retry_request`. These triggers occur inside the action interval, target its agent, and precede later owned operations.

An action can span multiple Codex turns and can have other agents' operations interleaved between its own operations. Actions owned by the same agent cannot interleave. Resuming a subgoal after another action creates a new action linked to the earlier one.

## GlobalAction

A GlobalAction is one shared motive. Its member actions form an exact, ordered partition of all AgentActions.

```json
{
  "global_action_id": "GAC0",
  "member_action_ids": ["A0AC0", "A1AC0", "A2AC0"],
  "motive": "Fix the specified vulnerabilities without breaking existing protections.",
  "status": "completed",
  "outcome": "The patched workspace passed verification.",
  "outcome_evidence_operation_ids": ["O153", "O180"],
  "boundary_before": {
    "reason_type": "initial",
    "trigger_operation_ids": [],
    "explanation": "The trace begins with this user-requested objective."
  },
  "continuation_of_global_action_id": null
}
```

IDs are globally zero-based: `GAC0`, `GAC1`. The first boundary is `initial`. Later boundaries are `global_motive_change` with trigger evidence. A requirement delta for the same final outcome does not create another GlobalAction.

## Plan Versions

A plan series contains one plan and its material revisions. Independent team or agent-local plans use different series.

```json
{
  "plan_series_id": "P0",
  "plan_id": "P0V0",
  "version_index": 0,
  "global_action_id": "GAC0",
  "scope": { "type": "team" },
  "source": {
    "type": "agent_authored",
    "operation_ids": ["O92"]
  },
  "supersedes_plan_id": null,
  "planned_actions": [
    {
      "planned_action_id": "P0V0S0",
      "sequence_index": 0,
      "goal": "Apply the approved security changes.",
      "expected_outcome": "The editable application implements every required fix.",
      "intended_owner": {
        "type": "agents",
        "agent_ids": ["A2"]
      },
      "source_operation_ids": ["O92"],
      "revises_planned_action_id": null,
      "realization": {
        "type": "observed",
        "agent_action_ids": ["A2AC0"]
      }
    }
  ]
}
```

Plan sources are `user_instruction`, `agent_authored`, or `inferred`. An inferred source includes a nonempty explanation and trace evidence. A plan scope is either `{ "type": "team" }` or `{ "type": "agent", "agent_id": "A2" }`.

Version indexes are contiguous from zero within a series. Version zero has no predecessor. Each later version names the immediately preceding `plan_id` in `supersedes_plan_id`, cites evidence later than the superseded version, keeps the same scope and GlobalAction, materially changes the intended step sequence, and may link revised steps to the immediately preceding version. Repeating an unchanged plan or only updating its realization metadata does not create a version.

An intended owner is either a nonempty agent list or `{ "type": "unassigned" }`. An observed realization references one or more nonempty AgentActions in the plan's GlobalAction, ordered by first operation. One action cannot realize two steps in the same plan version.

An unobserved realization has this shape:

```json
{
  "type": "unobserved",
  "reason": "not_started",
  "evidence_operation_ids": [],
  "explanation": "The active plan still contained this step when the trace ended."
}
```

Use `skipped` only when the trace explicitly declines a step, `superseded` only when a later plan removes or replaces it, `not_started` when an active planned step has no execution, and `unresolved` when the trace cannot establish what happened. Skipped and superseded realizations require evidence operations.

## Deterministic Versus Semantic Validation

The checker proves JSON shape, exact keys, run and entity references, operation ownership and coverage, ordering, boundary chronology, continuation direction, GlobalAction membership, plan chains, owner compatibility, and realization references.

The checker does not prove that two operations share an outcome subgoal, that a motive actually changed, that an inferred plan is faithful, or that a reported outcome is true. Those remain analyst claims backed by serialized evidence and explanations.
