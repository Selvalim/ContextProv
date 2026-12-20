# Explanation analysis v0.1

The authoritative checker is `data_pipeline/provenance_pipeline/explanation_analysis.py`.
All objects have exactly the listed fields; additional fields, including model-selected status, are invalid.
Arrays require exact coverage of operations and native agent-local `relation=modified` links, with no duplicates. A link with `change_kind: "rewording"` (a same-version rewording, state schema v0.6) is excluded and keeps the description written by state reconstruction.
Global links are excluded from explanation coverage.

## Root

- `schema_version`: `explanation-analysis-v0.1`.
- `run_id`: exact normalized and reconstructed run ID.
- `source_fingerprint`: `source_fingerprint(normalized)`.
- `state_fingerprint`: `state_fingerprint(state_data)`.
- `operations`: operation rows below.
- `modified_links`: modified-link rows below.

Fingerprints use SHA-256 of sorted-key compact UTF-8 JSON, with Unicode preserved.
The source helper is an alias of `source_inventory.operations_source_fingerprint`, returning its canonical 32-character digest; the state helper returns a full 64-character digest and forbids NaN.
The source fingerprint binds the entire normalized artifact except each operation's `derived` object.
The state fingerprint binds the entire state artifact except descriptions on native local and global provenance links.
Do not remove raw content fields named `derived` or `description`: exclusions apply only at the specific schema locations.
Applying explanations therefore preserves both fingerprints; content, identities, status, topology, mappings, and unit boundaries remain bound.

## Operation row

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

Use actual source IDs; the example IDs are illustrative.
`purpose` and `result` are nullable; `behavior` is required.
These values are English clauses without terminal punctuation or newlines.
`summary` must equal `To {purpose}, {behavior}; {result}.`, omitting the prefix when purpose is null and omitting the semicolon/result when result is null.
The validator checks this composition and basic clause shape, not natural-language truth or fluency.
`purpose_source` is exactly `direct_instruction`, `message_instruction`, `resource_operation`, `inferred`, or `unknown`.
Only null purpose uses `unknown`; no shared-goal or generic execution fallback is permitted.
Use direct_instruction for explicit user instructions, message_instruction for incoming agent instructions, resource_operation for an explicit resource request, and inferred only for a bounded interpretation supported by prior evidence.
`limitations` is an array of nonempty strings; it must be nonempty for an inferred or null purpose.
The optional result may be null when no result materially helps explain the operation; omission alone is not evidence uncertainty and needs no artificial limitation.
Each non-null semantic field requires nonempty evidence, and null fields require empty evidence arrays.

Evidence references are exact tagged objects:

- Content: `{"kind":"content","content_id":"<native content ID>"}`.
- State unit: `{"kind":"state_unit","state_unit_id":"<native state-unit ID>"}`.
- Recorded effect: `{"kind":"effect","operation_id":"O0","effect_id":"<native effect ID>"}`.
- Recorded status: `{"kind":"status","operation_id":"O0"}`.

Purpose may reference prior operation input/output content, current inputs, and state units at or before the operation's before-state.
Purpose cannot reference current outputs, effects, status, or future units/content.
Behavior references current inputs/outputs or current recorded effects/status.
Results reference only current outputs or current recorded effects/status; state units do not prove operation outcomes because reconstruction can include next-input reconciliation.
A source reference establishes inspectable provenance, not that a claim within its content is true.
Duplicate references within an evidence array are invalid.

## Modified-link row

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

The ordered tuple `(link_id, target_state_unit_id, source_state_unit_ids)` is the complete key, copied exactly from the native link.
`operation_id` must also match; sources must be same-agent units in that operation's before-state and the target must be in its after-state.
These source and target IDs are the mandatory full-content evidence references, not snippets or derived summaries.
`description` is nonempty English prose explaining the observed before/after difference; `limitations` records uncertainty or missing content explicitly.
No relation/status field is accepted from the analyst.

## Python integration

```python
source_fingerprint(normalized) -> str
state_fingerprint(state_data) -> str
validate_explanation_analysis(normalized, state_data, analysis) -> list[str]
require_valid_explanation_analysis(normalized, state_data, analysis) -> None
apply_explanation_analysis(normalized, state_data, analysis) -> tuple[dict, dict]
```

Native normalized/state inputs must already satisfy their own schemas.
The required-validation helper raises `ExplanationAnalysisValidationError` with `.errors` on invalid analysis.
Apply validates before making deep clones and changes only operation `derived` fields and local modified-link `description`.
It refreshes the whole semantic signature, clears stale shared_goal/expected_outcome, sets purpose/behavior/actual_outcome from validated analysis, and computes resource targets and progress from native facts using the existing deterministic convention.
Evidence and limitations are retained under `derived.explanation_evidence`; modified-link limitations remain in the analysis artifact.
No LLM-selected status, progress, identities, content, or topology is materialized.
The CLI accepts either positional `guide_root` or `--guide-dir`, with required `--analysis`, and calls `pipeline.materialize_guide_explanations(guide_root.resolve(), analysis, analysis_path=<resolved analysis path>)`.
An optional `--dataset-manifest` is forwarded as `dataset_manifest_path=<resolved manifest path>`.
