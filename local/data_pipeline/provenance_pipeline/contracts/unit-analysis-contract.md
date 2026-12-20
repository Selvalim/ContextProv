# Unit Analysis Contract

The source of truth is `data_pipeline/provenance_pipeline/unit_analysis.py` and its closely related typed model and coverage modules.
Classification-independent source construction belongs to `source_inventory.py`.
This is an offline authoring contract; the runtime compiler validates and materializes explicit decisions and never infers labels, identities, versions, or equivalence from substrings, carrier names, timestamps, or text hashes.
The current schema is `unit-analysis-v0.2`; v0.1 and its null/source-origin identity defaults are rejected.

## Complete semantic blocks

Use the smallest block that preserves independently understandable meaning.
Keep a conclusion with its conditions, an instruction with its object, and a complete code structure with the declarations, necessary comments, members, and closing syntax needed to understand it.
Do not create standalone units such as `Projection to use:`, a dependent `assuming...` clause, or a class's `};`.
A related sequence of steps can be one Instruction; a code comment containing imperative wording does not by itself justify splitting a declaration into separate roles.
Different tasks, independent observations, different objects, different applicability conditions, negations, and incompatible statements retain distinct identities.
Short complete requirements and independent tool definitions remain valid.

Each unit has one primary role: `goal`, `instruction`, `tool`, `state`, or `memory`.
Tracked external knowledge and artifacts are created from successful resource accesses/effects, never by this analysis merely quoting a resource.
Goals, prohibitions, tool definitions, and still-current state information keep their roles when retained in history.
An old State observation separately retained as historical information must be explicitly bound to a distinct Memory identity at the relevant occurrences; elapsed time alone is not reclassification evidence.

## Exact JSON schema

Every object has exactly the listed fields, including explicitly nullable fields and the one optional top-level field described below.
No implicit IDs, wildcard occurrence selectors, inferred defaults, or analyst-authored replacement content are accepted.

The top-level object has these required fields:

```json
{
  "schema_version": "unit-analysis-v0.2",
  "run_id": "the frozen normalized run ID",
  "source_fingerprint": "the unchanged operations source fingerprint",
  "inventory_fingerprint": "the independently generated inventory SHA-256",
  "units": [],
  "bindings": [],
  "limitations": []
}
```

`source_fingerprint` is `operations_source_fingerprint(normalized)`, which excludes operation `derived` metadata but preserves all other normalized facts.
`inventory_fingerprint` is independently recomputed from `build_source_inventory(normalized)`, including exact decoded bodies, field paths, occurrences, scopes, decoding rules, and transport metadata references.
Its digest excludes only the inventory's own `inventory_fingerprint` field.
A submitted inventory with a self-consistent replacement digest is still rejected if it differs from independently decoded operations.

A unit definition has exactly:

```json
{
  "semantic_key": "preserve-tests",
  "label": "instruction",
  "title": "Preserve the tests",
  "tool_name": null,
  "identity_rationale": "Explain the information object, applicability, and continuity decision using source evidence.",
  "versions": []
}
```

`semantic_key` is required, non-null, and unique within the analysis.
It denotes an explicitly reviewed information identity within each bound agent and conversation scope; sharing this authored key does not share Local UIDs or visibility between agents.
It must not be a mechanically generated source/body hash or a default based on segment order.
Identical bodies provide reusable exact content templates, not automatic identity decisions.
Uncertain equivalence is represented by separate explicitly named identities and a limitation.

Each version has exactly:

```json
{
  "version_id": "v1",
  "global_semantic_key": "preserve-tests-v1",
  "rationale": "Explain this semantic version and its cross-agent equivalence, or its singleton status.",
  "variants": []
}
```

`version_id` is unique within its unit and denotes a semantic information version, not a spelling.
`global_semantic_key` explicitly names this version's Global equivalence class across local representations.
Distinct versions of the same identity cannot share that key; equivalent wordings belong in one version's raw variants.
A shared Global key cannot cross primary roles or tool names.
Global alignment preserves each agent's actual local wording, scope, and occurrence evidence and never asserts shared visibility.

Each raw variant has exactly:

```json
{
  "variant_id": "literal",
  "parts": [
    {"source_id": "SRC-51bad5967eca0b076ed29532e4ba7655", "start": 0, "end": 11}
  ],
  "rationale": "This complete source body states the requirement Keep tests."
}
```

The example part extracts the exact text `Keep tests.`.
Each part has exactly `source_id`, `start`, and `end`.
Offsets are zero-based Python Unicode character offsets into the inventory's exact `text`, with exclusive `end`, including full-body parts.
They are not UTF-8 bytes, JavaScript UTF-16 offsets, decoded previews, or offsets into a guessed public-object path.
All spans have `0 <= start < end <= len(source.text)`; booleans, empty spans, null spans, and out-of-bounds offsets fail.

A variant is one complete textual realization.
Its content is exactly `"".join(source_text[part.start:part.end] for part in parts)`, in authored part order, with no invented newline, delimiter, ellipsis, normalized whitespace, or paraphrase.
Multiple parts compose ONE block; multiple variants are ALTERNATIVE equivalent expressions and are never concatenated together.
Use one contiguous part when it already contains the whole block.
Multipart composition can preserve a heading and its finding, a declaration with supporting comments, or separate decoded fields, provided the evidence groups below bind every part.
The compiler checks exact source extraction, not the author's claim that discontiguous parts form a meaningful block.
Independent review must reject compositions that lose necessary conditions or join unrelated events.

A binding has exactly:

```json
{
  "semantic_key": "preserve-tests",
  "version_id": "v1",
  "variant_id": "literal",
  "agent_id": "A0",
  "scope_id": null,
  "occurrence_groups": [
    ["OCC-999f4a4ca64905106934b860abebfef1"]
  ],
  "rationale": "Explain why these observed occurrences express this identity and version for this agent.",
  "reuse_rationale": null
}
```

Occurrence IDs must be copied from the independently generated inventory; the example is illustrative for the matching `O0/O0I0/input/A0/null field` location.
A binding's `scope_id` equals `operation.conversation_scope.scope_id`, or null when absent.
`input_assembly.pool_scope_id` concerns admission of pool-absence evidence and is not this semantic binding scope.

Each occurrence group is one complete realization of the selected variant.
Its list contains one actual occurrence ID per content part, in the same order; the selected occurrence's source must equal that part's source.
A two-part variant requires a two-element group, even when both parts use the same occurrence.
All members of a group must have the same operation, input/output location, agent, and conversation scope.
Composition across raw items or decoded views at that boundary is allowed; composition across different operations, agents, locations, or scopes is rejected.
Repeated occurrences of one template are separate groups and preserve separate input evidence.
Duplicate groups are not additional inputs and are rejected.

The union of bound spans must cover every non-whitespace character of EVERY inventory occurrence, not just each deduplicated source body.
No unused identity version or raw variant is accepted.
A reused span supporting different units requires nonempty `reuse_rationale` on both bindings; its semantic justification remains a review responsibility.
Parts within one occurrence must retain source order without overlap.
Overlapping duplicate realizations of the same identity are rejected; use a single complete realization.
One identity cannot have incompatible versions simultaneously bound in the same operation/location/agent/scope.
A newer State can replace that identity's version at a later boundary while a separately retained historical observation uses a distinct Memory identity.

### Explicit State invalidations

The optional top-level `state_invalidations` array records analyst-reviewed retirement of current State at an actual output-delivery boundary.
Omission or an empty array declares no such events; null and unknown fields are rejected.
Each record has exactly:

```json
{
  "operation_id": "O12",
  "agent_id": "A2",
  "scope_id": null,
  "semantic_key": "executor-waiting-for-plan",
  "version_id": "v1",
  "evidence_occurrence_ids": ["<actual output occurrence ID from the inventory>"],
  "rationale": "The plan is delivered to this observer at O12, ending its current waiting status."
}
```

The target must name an existing State identity and version, active for that agent in the operation's exact conversation scope before the operation.
Every evidence occurrence must be an actual decoded output of that same operation, delivered to the named agent by a covering `add_information_to_agent` effect; input occurrences, later observations, other recipients, and other scopes are invalid.
Evidence IDs and target tuples must be unique within their respective lists and boundary.
The builder retires only the named unchanged current version after applying that operation's effects; an absent target, wrong active version, or target already replaced by the same operation is an error.
The retirement appears in the native removed-unit delta and public invalidated-unit list; the analysis record retains its source-bound cause, without inventing a lineage target for a removed unit.
Receiving contrary evidence can establish immediate invalidation even when the old statement next appears only in a later model input.
Retirement does not invent a replacement status, acknowledgment, or historical Memory; each needs its own actual occurrence binding, and a later re-entry uses a new Local UID.
The compiler validates the boundary and applies the authored decision, while independent semantic review must establish why the evidence invalidates that exact current State.

Known transport envelopes are decoded by the inventory, not by this analysis.
Encoded JSON with duplicate object members or nonfinite constants is ambiguous and remains intact; decoding must not silently discard an earlier constraint, including inside nested schemas or invocation arguments.
An exact known `type: "namespace"` tool declaration exposes one shared context view at `$::namespace_context` and one complete child definition at each `$.tools[i]::canonical_json`, with enclosing decoded paths retained when nested.
The context view contains the original namespace name, description, and type exactly once; each callable's Tool variant composes that shared occurrence followed by its own complete child view, with explicit reuse rationale for shared context.
The ordered `join('')` is a representation of two complete components, not a claim that they form one JSON document; do not invent separators, duplicate physical namespace headers, or create punctuation-only units for container syntax.
Unknown namespace siblings, malformed or duplicate callable declarations, and empty namespaces retain their complete existing representation.
Transport fields remain original evidence; meaningful dates, paths, statuses, constraints, quoted metadata, and unknown structures must retain source coverage.
If any inventory occurrence is opaque, `limitations` must explicitly describe the inability to interpret that evidence.
Opaque text is preserved completely; no recovered payload or semantic annotation may be invented.

Stable identifier strings use `[A-Za-z0-9][A-Za-z0-9._:/-]{0,199}` and are parsed into distinct domain types.
Source and occurrence identifiers use their stricter inventory types.
Roles are parsed as an enum; tool names are explicit nonempty names with no whitespace and are only permitted for Tool units.
Reasoning fields and every limitations entry are nonempty text.

## Compiler and candidate APIs

```python
index = UnitAnalysisIndex(normalized, analysis, inventory=None)
errors = validate_unit_analysis(normalized, analysis, inventory=None)
require_valid_unit_analysis(normalized, analysis, inventory=None)

index.candidates_for_operation(
    operation, "input", agent_id=operation["actor"]["agent_id"], scope_id=scope_id,
)
index.candidates(
    item, "input", operation_id=operation_id, agent_id=agent_id, scope_id=scope_id,
)
```

Initialization independently verifies both fingerprints and all coverage/binding invariants once.
Candidate lookup uses indexes and does not rebuild the inventory.
Operation lookup compares immutable recorded facts, excluding only derived annotations; item lookup binds the complete raw item, including inner author, recipient, role, and transport fields even when those fields are excluded from semantic prose.
For output additions, pass the actual effect target agent and the producing operation's conversation scope.
Operation-wide lookup supports cross-item composition; item-level lookup rejects a composition requiring another raw item.
The caller must admit only complete output occurrence groups supported by the actual effect being applied.

Each candidate includes:

- `semantic_key`: `analysis:identity:<authored semantic_key>`, to be used within the actual agent and scope.
- `global_semantic_key`: `analysis:global:<authored version global_semantic_key>`.
- `semantic_version_id`, `label`, `title`, `tool_name`, `content`, `subtype=analyst_semantic_block`, `resource_name=null`, and `mas_attributes={}`.
- `content_parts`: the selected raw variant's ordered `[{source_id, span:{start,end}, text}]`.
- `raw_variants`: all currently supported equivalent expressions as `[{variant_id, content, content_parts}]`.
- `occurrence_evidence`: complete groups as `[{variant_id, occurrence_ids:[one ID per part]}]`.
- `raw_content_mappings`: exact mappings containing `content_id`, `content_location`, `mapping_type="span"`, `span`, `field_path`, `trace_content_id`, `source_id`, `occurrence_id`, `variant_id`, and `part_index`.

The first bound currently supported variant is the deterministic initial canonical expression.
State reconstruction may retain another currently supported equivalent variant to avoid unnecessary canonical rewrites.
It must preserve the full variant and occurrence evidence, and cannot claim source coverage by inserting an unmapped invented canonical expression.
Input coverage independently checks actual decoded `(content_id, field_path)`, exact source text, complete variant composition, and occurrence-to-part mappings.
Every mapping and canonical part must use integer span endpoints; repeated or reordered overlapping parts within one occurrence cannot manufacture an apparently covered concatenated unit.
It distinguishes equivalent raw variants from multipart composition and does not require every raw slice to equal the canonical whole.
Every authored input realization is a complete semantic variant, so its local-to-input mapping is `inclusion="full"` with `included_part=null` even when its source mappings use character spans.
Source-span shape does not determine semantic inclusion; path-only references to tracked resource units may remain partial.

Local UID lifecycle, observed-input versus operation-creation provenance, effect admission, current-version mapping replacement, Global membership, and modified/unchanged transitions remain state-reconstruction responsibilities.
The compiler never invents a creation operation or all-to-all `reorganized_from` links.

Direct `tool_result` additions use `retrieved_from` without requiring a tracked external-resource access; message and reasoning additions retain their own relations.
Modified identities retain their actual producing-output evidence as well as the preceding Local UID.
Refreshing an equivalent input expression does not erase complete authored output support for that same scoped identity and current semantic version; superseded versions and other identities remain excluded.
An input-composed target can cite an exact delivered output fragment even when the output was originally segmented as another complete unit.
This requires an authored complete input realization, the same recorded trace item and decoded source body, exact spans, matching recipient/scope, and an actual information effect covering the fragment.
The two carrier field paths may differ, but both must resolve the same source body; text equality alone or a neighboring output is insufficient.
Decoded field identity preserves sibling indices and removes only decoder-recorded outer `direct_response` and JSON serialization wrappers; identical sibling bodies cannot supply each other's ancestry, and ambiguous correspondence is an error.
Validation derives required output contributions from recorded operations and target evidence even when optional observation metadata has been removed from a submitted link.
This evidence preserves the existing analysis and observation boundary rather than inferring new semantic equivalence, creating a transient state-unit ID, or attributing whole-unit creation to a partial output.

## Authoring and validation

Read the full frozen inventory and occurrence context before writing decisions.
Author no classifications from previous unit labels, summaries, action analyses, rules, or evaluations.
A final owner reconciles identities, versions, provisional boundaries, and Global equivalence across batches before whole-document validation.
New independent reviewers check semantic completeness, State/history context, identity continuity, and cross-agent equivalence against source evidence and the unit-quality audit.
A structural pass proves source binding and coverage, not semantic correctness.

The checker requires `operations.provenance.json` and `source_inventory.json` in the Guide directory:

```bash
uv run --no-project python data_pipeline/validators/check-unit-analysis.py --input path/to/unit_analysis.json --guide-dir path/to/guide
```

The checker independently rebuilds the inventory and rejects stale, altered, or unsupported analysis.
It reports semantic identities, complete realizations, and covered source occurrences.
Repair the source references or the authored semantic decisions; do not weaken validation to accept uncovered or contradictory data.
