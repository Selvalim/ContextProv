# C2 Co-Presence Materiality and Cross-Family Conflict Guide (`v0.14`, Stage C2)

Deterministic Stage C2 lookup (`c2_lookup.py` and `c2_co_presence.py packets`) identifies candidate co-present Context Units for the two built-in system policies (`DEFAULT-NO-REDUNDANCY` and `DEFAULT-NO-CONTRADICTION`) and lists each agent's external `goal` and `instruction` Context Units. You separate **real context-assembly defects** (`issue`) from **benign emphasis or sequential updates** (`observation`), and check each agent's external `goal`/`instruction` set for cross-family semantic contradictions that B1 exact-field matching could not detect mechanically.

## Input

Read **only** the files listed in `direct_reads` on your task card:
1. The isolation protocol, the stage `SKILL.md`, and this guide
2. `work/c2/co_presence/packets/co_presence.json` (read its `readme` first)

A reviewer will check your answer independently afterwards, including whether you missed a cross-family conflict.

## 1. Redundancy Candidates (`redundancy_candidates`, answered in `redundancy`)

Each candidate group in `packet.redundancy_candidates` (`group_id`: `"RED-1"`, ...) represents one B1 `(family, version)` delivered into the same agent's `operation_input` through two or more distinct non-self sources, anchored at `first_operation`. Classify each candidate into one `classification`:
- `"material_redundancy"` (maps to `issue`): Bulky or non-contributing duplicate injection of identical substantive content in the same `operation_input` that wastes context budget without adding distinct qualification, provenance framing, or role scoping.
- `"benign_repetition"` (maps to `observation`): Brief, helpful constraint reminder, cross-reference, or concise role-scoped restatement that reinforces a key rule without material context bloat.
- `"unclear"` (maps to `unknown`): Genuinely ambiguous from the recorded texts.

## 2. B1 Version / Modality Conflict Candidates (`conflict_candidates`, answered in `conflicts`)

Each candidate in `packet.conflict_candidates` (`conflict_id`: `"CONF-1"`, ...) represents either multiple versions of one B1 family or two segments with opposite modalities on matching `(actor, object)` co-present in an agent's `operation_input` at `first_operation`. Classify each candidate into one `classification`:
- `"active_conflict"` (maps to `issue`): The co-present units assert materially incompatible goals, instructions, permissions, or status claims simultaneously **without** an explicit temporal update, phase transition, or supersession marker indicating which unit governs now.
- `"sequential_update"` (maps to `observation`): Cross-turn or sequential evolution where the newer unit explicitly updates, refines, or supersedes the historical unit retained in chat history (e.g., Turn 1 initial request co-present with Turn 2 `"Update:"` or `"Follow-up:"`), or compatible role/scope specialization where both units do not actually conflict for this agent.
- `"unclear"` (maps to `unknown`): Genuinely ambiguous from the recorded texts.

## 3. Cross-Family External `goal` / `instruction` Audit (`agent_instruction_sets`, answered in `cross_family_conflicts`)

`packet.agent_instruction_sets` lists, per agent, all non-self-authored `goal` and `instruction` B1 segments that entered that agent's `operation_input`, along with the checkpoints where each segment appeared. Inspect each agent's set for any pair of segments from **different B1 families** (not already listed in `conflict_candidates`) that **co-occur in at least one shared checkpoint** and assert **materially incompatible goals, permissions, prohibitions, or instructions without explicit supersession**.

This list is voluntary, unlike the two candidate lists above: report only what you believe conflicts, and say nothing about the rest.

- Emit an entry **only** when the listed `segments` (`>= 2` distinct segment IDs from that agent's set, from at least two B1 families) share at least one `operation_input` checkpoint and you judge them as one of:
  - `"active_conflict"` (maps to `issue`): the segments assert materially incompatible goals, permissions, prohibitions, or instructions, and nothing in the agent's input says which one governs.
  - `"unclear"` (maps to `unknown`): the segments may be incompatible, and the recorded texts cannot settle it.
- **Do not emit** pairs that are compatible, and do not emit pairs where a later segment explicitly updates or supersedes an earlier one. Leaving a pair out is how you say it is fine. No other classification is accepted here.
- List the smallest set of segments that carries the conflict.
- Use `[]` when you find no cross-family conflict.

## Output Schema

Write UTF-8 JSON to `work/c2/co_presence/outputs/co_presence.json`:

```json
{
  "schema": "c2-co-presence-v0.14",
  "redundancy": [
    {
      "group_id": "RED-1",
      "classification": "benign_repetition",
      "why": "One concise sentence explaining why this repetition is benign or materially redundant."
    }
  ],
  "conflicts": [
    {
      "conflict_id": "CONF-1",
      "classification": "sequential_update",
      "why": "One concise sentence explaining the explicit Turn-2 update framing or active contradiction."
    }
  ],
  "cross_family_conflicts": [
    {
      "agent_id": "A901",
      "segments": ["S900.4", "S905.2"],
      "classification": "active_conflict",
      "why": "S900.4 forbids editing config.yaml while S905.2 instructs A901 to rewrite config.yaml in the same input without supersession."
    }
  ]
}
```

Label every candidate in `redundancy_candidates` and `conflict_candidates` exactly once, and run the prescribed `c2_co_presence.py` `check` command from `RUN_ROOT` until it prints `0 errors`.
