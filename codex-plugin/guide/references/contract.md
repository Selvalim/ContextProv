# Semantic Provenance Reconstruction Contract

Follow the contract for the requested stage. The runner handles materialization and validation.

## Versions And Artifact Ownership

| Layer | Version | Owner |
| --- | --- | --- |
| Normalized operations | `operation-normalization-v0.7` | deterministic adapter |
| Independent source inventory | `unit-source-inventory-v0.2` | deterministic decoder |
| Unit analysis | `unit-analysis-v0.2` | semantic analyst |
| Reconstructed states | `state-reconstruction-v0.4` | deterministic materializer |
| Explanation analysis | `explanation-analysis-v0.1` | semantic analyst |
| Action analysis | `action-analysis-v0.1` | semantic analyst |
| Materialized actions | `action-aggregation-v0.4` | deterministic materializer |
| Pipeline manifest | `guide-pipeline-manifest-v0.4` | deterministic pipeline |
| Frontend provenance projection | `0.8.0` | deterministic projection |

Analysts never author deterministic IDs, state transitions, resource effects, projection membership, action intervals, display summaries, or fingerprints merely to make an analysis validate.

## Frozen Input Boundary

`operations.provenance.json` is the frozen semantic-analysis source. Its source fingerprint excludes only each operation's designated `derived` metadata; all recorded operation facts remain immutable.
`source_inventory.json` must equal an independent decode of those operations, and its fingerprint must match the pipeline manifest.
Do not accept a self-consistent replacement inventory or fingerprint that does not reconstruct from the frozen operations.

Fresh unit analysis must not use old units, states, summaries, actions, rules, or evaluations as answers.
Fresh explanation analysis uses the newly materialized operations/states but treats existing derived summaries and link descriptions as non-evidence.
Fresh action analysis may use authoritative scenario context, operation/message facts, and reconstructed states, but existing action groupings and diagnosis results are non-evidence.

## Unit Analysis Shape

The root object has exactly:

```json
{
  "schema_version": "unit-analysis-v0.2",
  "run_id": "...",
  "source_fingerprint": "...",
  "inventory_fingerprint": "...",
  "units": [],
  "bindings": [],
  "limitations": []
}
```

`state_invalidations` is the only optional root field. If present it is an array; `null` is invalid.

### Semantic unit

```json
{
  "semantic_key": "preserve-tests",
  "label": "instruction",
  "title": "Preserve the tests",
  "tool_name": null,
  "identity_rationale": "...",
  "versions": []
}
```

`semantic_key` is a reviewed information identity, not a body hash, source ID, or segment number. It is unique within the analysis and is interpreted separately for each bound agent/scope.
The analyst-authored labels are `goal`, `instruction`, `tool`, `state`, and `memory`. Tracked external knowledge/artifact units arise from successful resource accesses/effects during reconstruction rather than from quoted text in unit analysis. `tool_name` is non-null only for Tool units.

### Semantic version

```json
{
  "version_id": "v1",
  "global_semantic_key": "preserve-tests-v1",
  "rationale": "...",
  "variants": []
}
```

A version denotes changed semantic content under one continuing identity. Equivalent wordings are variants of one version, not separate versions. Distinct versions of one identity cannot share one Global semantic key. A Global key asserts semantic equivalence, not shared visibility.

### Exact source variant

```json
{
  "variant_id": "literal",
  "parts": [
    {"source_id": "SRC-...", "start": 0, "end": 11}
  ],
  "rationale": "..."
}
```

Offsets are zero-based Python Unicode codepoint offsets with exclusive `end`. Variant content is exactly the ordered concatenation of its source slices with no inserted text. Multiple `parts` compose one realization; multiple variants are alternative equivalent realizations and are never concatenated together.

### Occurrence binding

```json
{
  "semantic_key": "preserve-tests",
  "version_id": "v1",
  "variant_id": "literal",
  "agent_id": "A0",
  "scope_id": null,
  "occurrence_groups": [["OCC-..."]],
  "rationale": "...",
  "reuse_rationale": null
}
```

Each occurrence group contains one actual occurrence per variant part in the same order. All members of a group belong to the same operation, input/output location, agent, and conversation scope. Repeated physical occurrences remain separate groups even when they map to one Local identity.

The union of bound spans covers every non-whitespace character of every inventory occurrence, not merely every deduplicated source body. Shared span support across distinct units requires nonempty reuse rationale. Unknown/opaque evidence is preserved completely and described in limitations.

### State invalidation

```json
{
  "operation_id": "O12",
  "agent_id": "A2",
  "scope_id": null,
  "semantic_key": "executor-waiting-for-plan",
  "version_id": "v1",
  "evidence_occurrence_ids": ["OCC-..."],
  "rationale": "..."
}
```

Use this only when an actual output delivered at that operation invalidates the named current State for the exact agent/scope and does not itself replace it. Evidence must be delivered output occurrence evidence from that operation. Invalidation retires the current State; it does not create an acknowledgment, replacement State, or historical Memory.

## Unit Identity And Reconstruction Semantics

- One continuing Local identity requires the same information object, role, applicability, and meaning within an agent/scope. Source changes and equivalent wording alone do not break continuity.
- Independent events, different objects/scopes/conditions, contradictions, and simultaneously retained incompatible versions stay distinct.
- Evidence-only refresh of an equivalent variant is unchanged. Changed canonical meaning or substantive role under a continuing identity is modified.
- A removed identity is retired; later re-entry receives a new UID unless the earlier removal itself was an analysis error that is repaired consistently through history.
- For State, elapsed time alone does not imply replacement. A separately retained old observation becomes Memory only when the trace supports that separate historical retention.
- A first observed input with no creation evidence uses observation lineage with null creation operation; never borrow an unrelated preceding output.
- Real split/merge/reorganization links cite the exact contributing sources. Do not connect every removed unit to every new unit.
- `effective_input_complete` proves one operation input only. It does not prove retained local/Global completeness. Qualified carry-forward and unknown membership cannot establish removal by omission.
- Public `input.source_contents` is resolved by exact `(content_id, field_path)`; `field_path` is an opaque decoded-body locator, not a path to traverse in the projected JSON.

State materialization derives Local and Global snapshots, stable UIDs, current versions, mappings, provenance links, transitions, resource units, and qualified membership from the validated analysis plus recorded operations/effects.

## Explanation Analysis Shape

The root object has exactly:

```json
{
  "schema_version": "explanation-analysis-v0.1",
  "run_id": "...",
  "source_fingerprint": "...",
  "state_fingerprint": "...",
  "operations": [],
  "modified_links": []
}
```

The arrays cover every operation and every native agent-local `relation=modified` link exactly once. Global links are not explanation rows.

### Operation explanation

```json
{
  "operation_id": "O0",
  "summary": "To inspect the configuration, A0 reads the configuration file; the tool returns its contents.",
  "purpose": "inspect the configuration",
  "purpose_source": "direct_instruction",
  "behavior": "A0 reads the configuration file",
  "result": "the tool returns its contents",
  "purpose_evidence": [{"kind": "content", "content_id": "O0I0"}],
  "behavior_evidence": [{"kind": "content", "content_id": "O0I0"}],
  "result_evidence": [{"kind": "content", "content_id": "O0O0"}],
  "limitations": []
}
```

`purpose` and `result` are nullable; `behavior` is required. `purpose`, `behavior`, and non-null `result` are English clauses without terminal punctuation or newlines. `summary` is composed exactly as `To {purpose}, {behavior}; {result}.`, omitting the `To ...` prefix when purpose is null and omitting the semicolon/result when result is null. `purpose_source` is one of `direct_instruction`, `message_instruction`, `resource_operation`, `inferred`, or `unknown`. Only null purpose uses `unknown`; inferred or null purpose requires a limitation. Every non-null semantic field requires evidence and every null semantic field requires an empty evidence array.

Evidence references are exact tagged objects:

- `{"kind":"content","content_id":"..."}`
- `{"kind":"state_unit","state_unit_id":"..."}`
- `{"kind":"effect","operation_id":"O0","effect_id":"..."}`
- `{"kind":"status","operation_id":"O0"}`

Purpose can use prior content, current input, or state evidence available by the operation-before boundary. It cannot use current output/effect/status or future evidence. Behavior uses current input/output/effect/status. Result uses current output/effect/status only; reconstructed state units cannot prove the operation's result.

### Modified-link explanation

```json
{
  "link_id": "S1-L0",
  "operation_id": "O0",
  "source_state_unit_ids": ["S0A0U0"],
  "target_state_unit_id": "S1A0U0",
  "description": "The configuration unit now includes the returned timeout value while retaining the existing host setting.",
  "limitations": []
}
```

The ordered source IDs and target identify an existing deterministic modified link. The analyst describes the observed before/after change but cannot change relation, status, content, identity, mappings, or topology.

Applying explanation analysis may update only operation `derived` explanation fields and native local modified-link descriptions. Source/state fingerprints remain bound to the same semantic reconstruction.

## Action Analysis Shape

The root object has exactly:

```json
{
  "schema_version": "action-analysis-v0.1",
  "run_id": "...",
  "agent_actions": [],
  "global_actions": [],
  "plan_versions": []
}
```

Unknown or materialized fields are invalid.

### AgentAction

```json
{
  "action_id": "A2AC0",
  "agent_id": "A2",
  "operation_ids": ["O6", "O8", "O9"],
  "goal": "...",
  "expected_outcome": "...",
  "status": "completed",
  "outcome": "...",
  "outcome_evidence_operation_ids": ["O9"],
  "boundary_before": {
    "reason_type": "spawn",
    "trigger_operation_ids": ["O3"],
    "explanation": "..."
  },
  "continuation_of_action_id": null,
  "same_action_triggers": []
}
```

Every operation owned by a recorded agent belongs to exactly one AgentAction. IDs are zero-based per agent. Status is `completed`, `failed`, `in-progress`, or `abandoned`; every terminal non-in-progress status requires nonempty outcome and direct evidence operations.

Boundary reasons are `initial`, `spawn`, `new_subgoal`, `new_delegation`, `completed_then_new`, `failed_then_new`, `abandoned_then_new`, `resumed_subgoal`, and `global_motive_change`. `resumed_subgoal` requires a valid continuation link. Same-action trigger reasons are `supplemental_instruction`, `feedback`, `handoff`, and `retry_request`.

Incoming triggers are evidence, not action members. Spawn and new-delegation boundaries require an incoming trigger that precedes the action and targets its agent. Status-transition boundary reasons must agree with the immediately preceding action status. Same-action triggers occur inside the action interval and before later owned work. Actions for one agent cannot interleave, although other agents' operations can occur inside the same global interval.

### GlobalAction

```json
{
  "global_action_id": "GAC0",
  "member_action_ids": ["A0AC0", "A1AC0", "A2AC0"],
  "motive": "...",
  "status": "completed",
  "outcome": "...",
  "outcome_evidence_operation_ids": ["O153"],
  "boundary_before": {
    "reason_type": "initial",
    "trigger_operation_ids": [],
    "explanation": "..."
  },
  "continuation_of_global_action_id": null
}
```

GlobalActions form an ordered exact partition of AgentActions. The first boundary is `initial`; later GlobalAction boundaries require an evidenced `global_motive_change`. Replanning or extra constraints for the same requested outcome do not create another GlobalAction.

### Plan version

```json
{
  "plan_series_id": "P0",
  "plan_id": "P0V0",
  "version_index": 0,
  "global_action_id": "GAC0",
  "scope": {"type": "team"},
  "source": {"type": "agent_authored", "operation_ids": ["O92"]},
  "supersedes_plan_id": null,
  "planned_actions": []
}
```

Plan scope is team-wide or one agent. Source is `user_instruction`, `agent_authored`, or `inferred`; inferred plans include an explanation plus operation evidence. Versions are contiguous within a series and later versions materially revise intended steps while naming the immediately preceding version.

A planned step has exactly:

```json
{
  "planned_action_id": "P0V0S0",
  "sequence_index": 0,
  "goal": "...",
  "expected_outcome": "...",
  "intended_owner": {"type": "agents", "agent_ids": ["A2"]},
  "source_operation_ids": ["O92"],
  "revises_planned_action_id": null,
  "realization": {"type": "observed", "agent_action_ids": ["A2AC0"]}
}
```

Intended owner can also be `{"type":"unassigned"}`. An observed realization references one or more nonempty AgentActions in the same GlobalAction, ordered by first operation; one AgentAction cannot realize two steps in the same plan version. An unobserved realization uses reason `not_started`, `skipped`, `superseded`, or `unresolved`, plus evidence operations where required and a nonempty explanation. `skipped` and `superseded` require evidence. Never materialize an empty AgentAction solely because a plan step exists.

The action materializer derives operation/state intervals, resources, effects, goal projections, participants, display text, fingerprints, and `actions.provenance.json` from these semantic judgments.

## Cross-Stage Fingerprints And Invalidation

- Unit materialization binds `unit_analysis_fingerprint`, reconstructs `state_fingerprint`, and produces the frontend state/operation projection. It invalidates explanations and actions.
- Explanation materialization requires the exact current unit/state reconstruction, binds source/state/explanation fingerprints, and invalidates actions. It cannot update the dataset manifest as a complete build.
- Action materialization requires the exact bound explanation, validates complete operation/action coverage, writes action fingerprints, complete quality, and may update the dataset manifest.
- Any upstream semantic repair requires rebuilding affected descendants. Do not manually rebind stale files by editing their claimed hashes.
- Diagnosis sidecars are separate downstream artifacts. After reconstruction changes, revalidate or regenerate diagnosis against the new provenance before publication.

## Validation Boundary

The stage checkers can establish exact shape, schema version, known references, coverage, fingerprint binding, chronology, operation ownership, and deterministic consistency. They cannot establish semantic correctness of complete-block segmentation, identity continuity, operation purpose, modification prose, action/subgoal boundaries, inferred plans, motives, or outcome interpretations. Those require independent semantic review against the recorded evidence.
