# Operation Summary and Modified-Link Explanation Guide (`v0.14`, Stage B3)

You author evidence-bound operation summaries and modified-link explanations (`explanation-analysis-v0.1`) for a recorded multi-agent trace. These summaries are **UI usability features** that help human analysts scan operations and modified Context Units in the frontend; they do not alter provenance topology or unit identities and are never used as evidence in downstream rule extraction or diagnosis evaluation.

Read only the files listed in `direct_reads` on your task card: the isolation protocol, the stage `SKILL.md`, this guide, and your assigned batch packet (`work/b3/packets/batch-<name>.json`). Write UTF-8 JSON to your assigned output path (`work/b3/outputs/batch-<name>.json`) and run the prescribed `b3_explanations.py check` command until it reports `0 error(s)`.

## What the Packet Shows

- **Outputs of an operation** are shown whole. Only a very long output is cut, in the middle, with a marker that says how many characters were omitted; its beginning and end are both there.
- **Inputs and state units** are shown as previews of their first 400 characters, ending in `...` when cut. An input usually appeared earlier as another operation's output.
- **Before and after texts of a modified link** start shortly before the first place where they differ (a leading `...` marks skipped text), so the change itself is visible. Each is at most 1,200 characters long and ends in `...` when more text follows.
- **`actor_before_units`** lists at most the first 40 units the actor held before the operation; `actor_before_units_total` gives the full count.

Add a `limitations` note about cut text only when the part you could not see matters for what you wrote.

## 1. Operation Rows (`operations`)

Cover every operation in your assigned batch packet exactly once:

```json
{
  "operation_id": "O900",
  "summary": "To inspect the configuration, A900 reads the configuration file; the tool returns its contents.",
  "purpose": "inspect the configuration",
  "purpose_source": "direct_instruction",
  "behavior": "A900 reads the configuration file",
  "result": "the tool returns its contents",
  "purpose_evidence": [{"kind": "content", "content_id": "O900I0"}],
  "behavior_evidence": [{"kind": "content", "content_id": "O900I0"}],
  "result_evidence": [{"kind": "content", "content_id": "O900O0"}],
  "limitations": []
}
```

### Field & Formatting Contract

- `purpose` (nullable string) and `result` (nullable string) are concise English clause fragments **without** terminal punctuation (`.`, `!`, `?`) or newlines; `behavior` (required string) has the same clause format.
- `summary` **must** equal exact deterministic composition:
  - Both `purpose` and `result` non-null: `"To {purpose}, {behavior}; {result}."`
  - `purpose` non-null, `result` null: `"To {purpose}, {behavior}."`
  - `purpose` null, `result` non-null: `"{behavior}; {result}."`
  - Both null: `"{behavior}."`
- `purpose_source` must be one of:
  - `"direct_instruction"`: supported by an explicit user instruction
  - `"message_instruction"`: supported by an incoming agent delegation or message instruction
  - `"resource_operation"`: supported by an explicit resource request in inputs
  - `"inferred"`: bounded interpretation from prior evidence (requires non-empty `limitations` explaining the inference)
  - `"unknown"`: used **only** when `purpose` is `null` (requires non-empty `limitations`)
- **Evidence rules (strictly checked):**
  - Every non-null semantic field (`purpose`, `behavior`, `result`) requires a non-empty evidence array with no duplicate items; every `null` field requires `[]`.
  - Valid evidence item shapes (use only exact IDs provided in your packet):
    - `{"kind": "content", "content_id": "<content_id>"}`
    - `{"kind": "state_unit", "state_unit_id": "<state_unit_id>"}`
    - `{"kind": "effect", "operation_id": "<operation_id>", "effect_id": "<effect_id>"}`
    - `{"kind": "status", "operation_id": "<operation_id>"}`
  - `purpose_evidence` may cite prior operation inputs/outputs, current operation inputs, or state units at or before the operation's before-state; never cite current outputs, current effects/status, or future operations.
  - `behavior_evidence` may cite current operation inputs/outputs or current recorded effects/status.
  - `result_evidence` may cite **only** current operation outputs or current recorded effects/status (never state units). Record observed execution outcomes neutrally without asserting unverified external success.

## 2. Modified-Link Rows (`modified_links`)

Cover every agent-local `modified` provenance link listed in your batch packet exactly once, copying `link_id`, `operation_id`, `source_state_unit_ids`, and `target_state_unit_id` verbatim from the packet:

```json
{
  "link_id": "S1-L0",
  "operation_id": "O900",
  "source_state_unit_ids": ["S0A900U0"],
  "target_state_unit_id": "S1A900U0",
  "description": "The goal unit narrows the audit target to the authentication module while keeping the read-only constraint.",
  "limitations": []
}
```

- `description` must be concise, non-empty English prose stating what changed between the before-state unit(s) and the after-state unit. The packet lists every `modified` link except same-version rewordings: Stage B2 already describes those, so they never appear here.
- `limitations` is an array of non-empty strings (`[]` when both before and after texts are clear).

## 3. Batch Output Envelope

```json
{
  "operations": [...],
  "modified_links": [...]
}
```
