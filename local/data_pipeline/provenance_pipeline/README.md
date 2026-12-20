# Provenance pipeline (trace to context provenance)

The deterministic code that turns a recorded trace into context provenance data. It makes no LLM calls.

> **Naming.** This package was called `guide_pipeline` until 2026-11-20, after the processing guide it implements (`docs/pipeline/trace_to_context_provenance_processing_guide.md`; it is not in this branch and remains on `main`). "Guide" survives in the names it writes into data and that frozen datasets depend on: the `output/guide/` directory, schema identifiers such as `guide-pipeline-manifest-v0.4`, functions such as `materialize_guide_units`, and the `scripts/*_guide_*.py` entry points. In all of them "guide" means "the output of this pipeline".

This package implements the three stages defined by that guide:

1. normalize the trace into `O0...Ok` operations;
2. inventory sources, validate offline unit analysis, deterministically reconstruct `S0...S(k+1)`, then validate and apply offline operation/modified-link explanations;
3. validate analyst-authored Activity, plan, and independently assessable AgentAction semantics, then deterministically materialize action provenance.

## Source formats and validated intermediate stages

The builder accepts an explicit `--source-format codex|hyperagent`, defaulting to `codex`.
Both importers emit `operation-normalization-v0.7` directly; HyperAgent does not pass through a synthetic Codex bundle or the historical CPDM adapter.
The shared state contract is `state-reconstruction-v0.6`, and stage quality reports use `guide-quality-report-v0.2` with `validation_scope: operations|operations_and_states|complete`.
Validators still accept `state-reconstruction-v0.4` and `v0.5` documents and check each with its original rule.

### State reconstruction v0.6

- **Unchanged means the same text (decision 3.1, 2026-11-22).** A continuing authored unit is `unchanged` only when its semantic identity, version, role and resource stay the same and its text is the same after normalization: JSON transport escapes decoded and whitespace collapsed, nothing else (`state_semantics.normalized_text`). A same-version rewording is `modified`; its link carries `change_kind: "rewording"` and a fixed description written by the builder ("Reworded within version v1: ..."). The Global layer applies the same rule. Tracked resources keep the exact content rule.
- **Earlier rules.** v0.5 classified an authored unit as `modified` only when its semantic version, role or tracked resource changed, so a rewording was `unchanged`; v0.4 classified any change of exact canonical text as `modified`. Documents of those versions keep their rule.
- **Readable wording.** The displayed wording is always an equivalent variant realized by the current evidence. Among those, the builder prefers the one with the fewest JSON transport escapes, then the previous wording, then the candidate's first variant.
- **Optional derivation analysis.** `materialize_guide_units.py --derivations <file>` accepts `derivation-analysis-v0.1`, bound to the unit analysis by `unit_analysis_fingerprint`. Its `revisions` supply the descriptions of version changes (`Revised to v2: ...`); its `derivations` name an output identity and the input identities it was derived from. The projection resolves each derivation to the actor's unit added or changed by that operation and its before-state sources, writes them to `operation.output.derivations`, and lists derivations it cannot place in `derivation_report.json` instead of guessing. Rematerializing units without the file removes the old derivation binding.
The `guide-pipeline-manifest-v0.4` binds frozen operation facts separately from the independently decoded `unit-source-inventory-v0.2` and its SHA-256 `inventory_fingerprint`.

For a HyperAgent bundle, require `manifest.json` and `api_calls.jsonl` and normalize into a new or empty output directory:

```bash
uv run --no-project data_pipeline/cli/build_guide_dataset.py \
  <hyperagent-run-directory> <guide-output-directory> \
  --source-format hyperagent --stop-after-operations
```

This writes immutable operations, the independent `source_inventory.json`, `coverage_report.json`, an operation-stage `quality_report.json`, and the pipeline manifest.
Author and validate `unit_analysis.json` against that inventory, then materialize states and projections from the frozen operations:

```bash
uv run --no-project python data_pipeline/cli/materialize_guide_units.py \
  <guide-output-directory> --analysis <unit-analysis.json>
```

The state command validates source binding and spans, writes a real operations-and-states quality report, and generates `states.provenance.json`, `operations.json`, `context_states.json`, and `run_description.json`.
It neither reloads the raw recording nor guesses missing semantic classifications.
The direct builder's `--stop-after-states --unit-analysis <file>` path uses the same analysis and validation requirements.
Rematerializing units invalidates explanations and actions and replaces complete-dataset quality with operations-and-states quality.
State-only projections have `summary_status: pending` and descriptive operation placeholders until offline explanation analysis is supplied.

`effective_input_complete` proves coverage of one call's input only.
Removal by omission requires a separate explicit `retained_pool_complete: true` observation for the matching `pool_scope_id`; complete input is not an implicit fallback for that field.
The Codex producer explicitly records its complete effective-conversation pool policy.
Existing HyperAgent requests establish no complete retained pool, so first-observed units carry `created_by_operation_id: null`, `membership_evidence`, and conversation scopes.
Subsequent membership is `inferred_carry_forward` until directly reconfirmed.
Temporary summary scopes retain a qualified `owning_scope_id` when supported and cannot replace ordinary worker state.
Native links distinguish `input_observation` from `operation_effect`, and `source_input_refs` identify the current call that first reveals content.
Global membership lists preserve each local observer and evidence basis with `shared_availability: not_established`.
Frontend projections and their loader preserve these qualifications, including current full snapshots when only evidence changes.

Codex input reconciliation also uses `observed_in_input` with `created_by_operation_id: null` when no operation effect or reorganization ancestor establishes creation.
The lineage references the current call's exact input mappings, including distinct serialized carriers of an earlier trace item, instead of borrowing an interleaved operation's output.
Validation checks the observer, actor, target mappings, and spans; initial harness assembly and the explicit Codex pool policy remain as described above.

Direct tool-result observations use `retrieved_from`, including runtime status and execution receipts without tracked resource accesses.
Non-model `runtime_information` and `error_information` effects also use `retrieved_from`; recorded model-call errors retain `reasoned_from`, so the effect label alone does not determine origin.
State updates retain their actual producing outputs alongside the preceding Local UID.
When the next input composes a complete unit from earlier content and a delivered fragment, `state_output_lineage.py` preserves the fragment through its recorded trace identity, decoded source, exact span, recipient, scope, and covering information effect.
The output fragment may have belonged to a differently segmented output candidate; the target's complete authored input realization establishes its contribution without inferred semantic equivalence or a fabricated intermediate state unit.
Validation rejects missing or unrelated fragment references, and identical text with a different trace item establishes no output ancestry.
Field correspondence retains sibling indices and only removes decoder-recorded outer serialization wrappers; equal sibling bodies remain distinct, and ambiguous correspondence fails explicitly.
Required output ancestry is checked independently of optional observation metadata on the submitted link.

Quality establishes structural validity, references, analysis binding, coverage, and state/effect consistency.
The separate coverage report describes missing recording files, attribution and ordering reconstruction, unobserved retention/delivery, unexecuted code proposals, and unresolved resource effects; passing quality does not establish complete observability.

State reconstruction also qualifies recorded shell file probes: a completed compound command can return an existence-test alternative without reading its file. Metadata-only predicates and guarded reads with absent or ambiguous returned bodies produce `resource_read_unobserved` quality warnings instead of new tracked file units. The frozen access and negative result remain available as operation and semantic evidence; successful content reads and explicit resource effects keep their normal behavior.
The same qualification applies when a frozen `exec_command` operation is marked completed but its actual terminal envelope reports a nonzero exit code, even if its access metadata omits the command.
Such inconsistent completion does not confirm inferred file reads; correctly marked failed operations can still retain individually confirmed earlier accesses, and failure text inside a successful read's body is ordinary source content.
See the [HyperAgent adapter](../hyperagent_adapter/README.md). Its evidence-rules document and the Sessionizer worked example are not in this branch.

## Codex normalization and shared semantic stages

For Codex model calls, normalization reconstructs effective model-visible input
from complete `request_item_ids` conversation bodies. A raw payload using
`previous_response_id` is treated as an increment, not as proof that inherited
history left the agent context.

Encoded `parts[].value` reasoning bodies are preserved verbatim with `format: opaque`. Resolving a conversation-item ID is not sufficient for `effective_input_complete: true`; the item's complete body must also be recoverable.

When a tool lacks its own completion record but the owning thread later terminates, normalization closes the tool as `failed` with `failure_type: incomplete_trace`. A genuinely active tool remains `in_progress`, which is only valid as the final normalized operation.

For `exec_command`, the linked terminal operation is authoritative over the outer tool wrapper for status, end time, and exit failure. When a legacy record has no linked terminal operation, an explicit nonzero process exit code embedded in the tool result still makes the operation fail. Shell accesses are parsed with quote-aware tokens and resolved from the recorded working directory, so quoted `>`, relative files, scripts, test binaries, and scenario-relative roots keep their actual meanings.

Heredoc bodies are separated from shell syntax before tokenization. A `cat` heredoc body is write content rather than a sequence of commands, while Python heredocs are parsed statically without execution to recover literal `open`, `PdfReader`, `os.walk`, and `Path` accesses; unresolved dynamic accesses remain unclaimed instead of becoming fabricated delimiter or source-code resources.

A failed compound shell operation can retain a completed access or resource effect only when terminal output identifies a later failing segment. Without that evidence, accesses from the failed command remain failed; state reconstruction applies only individually completed accesses and never lets a later same-operation read demote an artifact created earlier in that command.

Hosted `web_search_call` response items become explicit external accesses. If the response records only the action and omits the returned search/page body, the quality report records a warning and state reconstruction does not fabricate an external-knowledge unit.

When a spawned agent's complete harness workspace is first observable only in
its first complete model request, state reconstruction installs that initial
context at the agent's first non-empty activation state. Explicit messages or
results delivered after activation keep their actual effect time; they are not
backdated. This prevents a trace-observation delay from becoming a false
context change immediately before the first model call.

Known message transport is decoded into exact source bodies before semantic analysis, preserving explicit body paths and all semantic sibling fields.
Offline analysis decides whether direct effects, conversation envelopes and notifications express the same semantic identity; transport decoding alone does not decide identity or Global equivalence.
Equivalent realizations retain all actual occurrences while one continuous Local UID and a still-supported canonical wording remain stable.

The processing guide's Memory definition (section 2.4.7; the guide is not in this branch and remains on `main`) includes ordinary retained history, messages, tool results, and recorded reasoning results when no more specific type applies.
It requires no deliberate save, persistent store, or intent to reuse; raw-log presence alone does not establish agent-pool or operation-input membership.
Canonical reconstruction requires human/offline-agent `unit_analysis.json` against independent `source_inventory.json`; labels and boundaries are not inferred from tags, carrier names, or Memory fallbacks.
The `unit-analysis-v0.2` contract uses explicit semantic identities, versions, equivalent raw variants and agent/conversation-scope occurrence bindings; the obsolete null/source-origin identity path is rejected.
Its optional `state_invalidations` array binds an analyst-reviewed current State retirement to an actual output delivery, target agent/scope, and active identity/version.
The builder removes that State at the delivery boundary and rejects absent or already replaced targets; it never synthesizes historical Memory or acknowledgments from the retirement.
Later retained history requires its own occurrence bindings, and independent review establishes whether the cited receipt invalidates the current observation.
Each complete semantic block consists of exact Python Unicode spans, concatenated in authored order with no inserted delimiter, while alternate equivalent variants remain separate realizations.
All non-whitespace text of every inventory occurrence must be covered; justified shared spans require explicit reuse rationale and semantic review.
Do not exclude Memory or replace distinct events with a summary; equal text alone does not prove identity, and different sources alone do not require new identities.
Source mappings retain decoded body locators, exact spans, source and occurrence IDs; unknown generic JSON retains a complete canonical representation without discarding sibling fields.
Public operation inputs contain independently decoded `source_contents` keyed by the exact `(content_id, field_path)` pair and `input_occurrences` containing every complete physical realization, including multiple realizations of one Local UID.
Occurrence content is the ordered concatenation of its exact mapped spans with no invented newline, and same-input multiplicity is checked by distinct physical positions rather than arbitrary IDs.
Tracked resources preserve full recorded evidence; a diff or excerpt must not be presented as a full file.

Cross-state lineage is materialized-node strict: every `source_state_unit_id` must exist in the immediately preceding saved state, and every `source_output_ref` must belong to the preceding operation. Local lineage links use one state-wide deterministic ID sequence, `S_i-L0...S_i-Ln`, rather than restarting the sequence for each agent. If an operation output creates a transient candidate that the next complete model input immediately reorganizes before a snapshot can contain it, the replacement links directly to that producing output rather than to a fictitious state UID.

Tracked external knowledge and artifacts are advanced only by recorded successful resource accesses/effects.
Resource quotations and references in model or message input receive analyst-selected input-context roles; they cannot establish direct resource access or create, overwrite, reclassify, or delete a tracked resource unit.
A more specific function must retain its corresponding input-context role.
Successful modifications propagate to every existing tracker while preserving each agent's own local resource UID and lineage, and later readers track an already created, modified, or renamed resource as artifact.

The generated `*.provenance.json` files are the auditable source of truth. The
three legacy-named JSON files are projections for the current frontend and do
not replace the Guide-native records.

`action_analysis.json` is the analyst-authored semantic source. It defines one Activity-level GlobalAction per shared motive, first-class plan versions, and one AgentAction per independently assessable agent-owned outcome subgoal. Every real-agent operation belongs to exactly one AgentAction, and every AgentAction belongs to exactly one GlobalAction. Harness/system deliveries may be boundary or same-action evidence but are not action members.

A Codex turn, model call, tool loop, message, retry, or activation is evidence rather than an automatic boundary. One AgentAction can span several turns, while one turn can contain several AgentActions. Replanning and corrective deltas stay in the same GlobalAction while the shared top-level motive remains unchanged.

`actions.provenance.json` is the deterministic `action-aggregation-v0.4` materialization. The pipeline derives indexes, intervals, resources, effects, goal projections, participating agents, display summaries, and fingerprints; the analysis file contains only semantic judgments and evidence references. Legacy v0.3 action documents and turn-grouping fallbacks are rejected.

Action display text is retrospective. `AgentAction.purpose` contains the analyst-defined subgoal and `GlobalAction.purpose` contains the shared motive, while `activity_summary`, `title`, and `summary` describe what the agent or the whole MAS actually did and reported during the materialized operation interval.
Inspection summaries retain native states' recorded-read qualification and add display-only distinctions: `wc` counts and `git status` are metadata exposure, list accesses report listings, `python -m json.tool` with output redirected to `/dev/null` reports JSON validation, and copy inputs do not expose file prose. Execution targets remain requests rather than proof of content inspection, even when a pipeline exits zero; explicit `result_available: false` records remain external access requests without captured results. Another qualified content read in the action can still establish inspection of that resource.
Successful spawn, handoff, and result summaries require a completed message operation and its matching recipient delivery effect; failed and unconfirmed attempts are counted separately, and an error receipt at the sender does not establish delivery.
Shell directory-create accesses are described as creation requests because an idempotent `mkdir -p` or a compound command with a fallback does not establish that a new directory was created; completed create accesses use neutral write wording because an Add File receipt or `touch` does not independently prove that the path was new.
Reported results come only from recorded agent-result messages or model message outputs, never an analyst's `actual_outcome`; noncompleted model calls expose their native status and output presence separately, and a call without output does not establish a completed reasoning step.
These display qualifications preserve frozen operations, analyst-owned action judgments and plans, and resource associations that may include attempted targets.

Action purposes use the actual spawn, delegation, or global-goal payload when available. Titles and activity summaries describe observed operations and resource accesses, while a model's self-reported claim is retained separately as the reported outcome; a self-report cannot turn inspection-only provenance into an implementation claim.

For a new trace, first export frozen operations and the independent source inventory from the repository root:

```bash
uv run --no-project data_pipeline/cli/build_guide_dataset.py \
  data/datasets/<dataset-id>/raw/<trace-bundle> \
  data/datasets/<dataset-id>/guide \
  --scenario-root data/scenarios/<scenario-id> \
  --stop-after-operations
```

Author `unit_analysis.json` (in the current workflow this is Stage B1 of [`workflows/analysis-v0.14/`](../../workflows/analysis-v0.14/context-prov-stages.md); the earlier `semantic-provenance-reconstruction` skill is retired), validate it, then reconstruct states:

```bash
uv run --no-project python data_pipeline/validators/check-unit-analysis.py \
  --input data/datasets/<dataset-id>/guide/unit_analysis.json \
  --guide-dir data/datasets/<dataset-id>/guide
uv run --no-project python data_pipeline/cli/materialize_guide_units.py \
  data/datasets/<dataset-id>/guide \
  --analysis data/datasets/<dataset-id>/guide/unit_analysis.json
```

Author `explanation_analysis.json` (Stage B3 of the `analysis-v0.14` workflow), then validate and materialize explanations:

Native state reconstruction and validation retain complete snapshots in memory; the reader parses each snapshot once, and validators and projections reuse the document without mutating it.
Explanation application creates owned snapshot copies before editing annotations.
Validation reuses state lookup tables and collects local/global unit maxima during its existing state scan, avoiding repeated index construction inside mapping loops and extra snapshot scans for those metrics.
The state fingerprint and all evidence checks retain their existing semantics; only local and Global link descriptions are excluded from the fingerprint.
Native JSON input, fingerprinting, and publication operate one snapshot at a time to avoid additional whole-document text buffers.
The `uv run` entry points declare the `ijson` dependency inline; direct Python library callers must install `ijson>=3.5,<4` in their environment.
Memory holds the reconstructed and explained snapshots; temporary storage holds staged publication files and backups.

```bash
uv run --no-project data_pipeline/validators/check-explanation-analysis.py \
  --input data/datasets/<dataset-id>/guide/explanation_analysis.json \
  --guide-dir data/datasets/<dataset-id>/guide
uv run --no-project data_pipeline/cli/materialize_guide_explanations.py \
  --guide-dir data/datasets/<dataset-id>/guide \
  --analysis data/datasets/<dataset-id>/guide/explanation_analysis.json
```


Produce `action_analysis.json` (Stage B4 of the `analysis-v0.14` workflow), validate it, then materialize Step 3 without rebuilding operations or states:

```bash
uv run --no-project python \
  data_pipeline/validators/check-action-analysis.py \
  --input data/datasets/<dataset-id>/guide/action_analysis.json \
  --guide-dir data/datasets/<dataset-id>/guide
```

Then call `materialize_guide_actions(guide_root, analysis, dataset_manifest_path=...)` from this package. It has no command-line wrapper any more (removed 2026-11-20); in `analysis-v0.14` this step is `b4_materialize.py`.

The materializer validates and stages every action-related document before publishing it. It updates the quality report, pipeline manifest, catalog counts, analysis fingerprint, and action fingerprint together. Use `--allow-validation-errors` only for pipeline debugging, never for a released dataset.

The output directory must be absent or empty; existing nonempty directories are rejected without overwriting their files.
For reanalysis, prepare a separate candidate from the frozen Guide rather than rebuilding raw normalization or deleting canonical data:

```python
from data_pipeline.provenance_pipeline.pipeline import prepare_guide_reanalysis

prepare_guide_reanalysis(source_guide, candidate_guide, baseline_path=baseline_json, dataset_id="<dataset-id>")
```

(The command-line wrapper for this was removed on 2026-11-20.)

Preparation checks the frozen run, operation count, source format and source fingerprint against the baseline, existing pipeline manifest and coverage report.
It retains operation facts, source/coverage limitations and trace bindings, clears old operation-derived semantic text, independently rebuilds the inventory, and writes only the operations stage.
It does not read the old inventory or any old unit, explanation, action or diagnosis answers and never calls a raw trace parser.
The baseline's missing-raw-source fact remains explicit for runs that only retain normalized operations.
Run the unit, explanation and action materializers above against the candidate in dependency order, then freshly author its rules and evaluations; each materializer checks the current decoded inventory and invalidates semantic descendants.

Canonical datasets keep their manifest, raw traces, Guide, and diagnosis together under `data/datasets/<dataset-id>/`.
The action materializer does not publish partial frontend updates.
After validating the matching diagnosis, run `bun run --cwd frontend publish:data` from the repository root to publish all selected datasets and the generated registry together.
Run `bun run --cwd frontend publish:data --check` to check for unpublished changes.
To publish one independently accepted dataset, add `--dataset <catalog-dataset-id>` to either command.
Scoped publication runs the same strict validators on that dataset and preserves all other runtime files, archives, unrelated catalog entries and the existing default.
The public [Case 1 export](../../frontend/public/data/case-1/) contains the precomputed documents for the viewer.

## Analysis contracts and publication boundary

See the [unit contract](contracts/unit-analysis-contract.md), [explanation contract](contracts/explanation-analysis-contract.md), and bilingual Guide §2.1.1–2.1.2.
Explanation analysis covers every operation and every native agent-local modified link exactly once, except same-version rewordings (`change_kind: "rewording"`), which keep the builder's description; it uses full source/target content and the complete ordered link key.
Purpose uses evidence available at the operation-before boundary; observed results use current outputs/effects/status and distinguish self-reports from proven effects.
The deterministic data fixes modified relations; explanation prose changes neither status nor unit content, identity, mapping, or topology.
The source fingerprint excludes only operation `derived`; the state fingerprint excludes only local/global provenance-link `description`, not raw content fields with those names.
Structural validation checks binding, coverage, spans, and evidence chronology; semantic correctness, uncertainty, and truthful prose require analyst/human review.
Public description version is `0.8.0`; native operation facts remain `operation-normalization-v0.7`.
Before publication, the native producer independently reconstructs the decoded inventory and states, verifies all analysis bindings, validates and applies explanations, and compares the exact operation/state/description projections and action materialization.
The dataset manifest's `guide.inventory_fingerprint` must match the actual inventory, pipeline manifest and unit analysis; rebinding edited files to self-claimed hashes cannot substitute for reconstructing them from frozen operations.
Frontend operations require `summary`; local `state_delta.modified_units` records contain `previous_unit_id`, `current_unit_id`, and `description` from native modified links. Default filters are unchanged.
A fresh complete build requires all three analysis flags: `--unit-analysis`, `--explanation-analysis`, and `--action-analysis`; `--stop-after-states` requires unit analysis.
Unit rematerialization invalidates explanations/actions and replaces the quality report with operations-and-states validation; explanation rematerialization invalidates actions/quality. Revalidate downstream actions and diagnoses before publication.
Only the validated action stage updates dataset-manifest counts and fingerprints; do not pass `--dataset-manifest` to the incomplete explanation stage.
