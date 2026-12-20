# C2 Co-Presence Review Guide (`v0.14`, Stage C2)

You independently review an author's co-presence answer: its labels for the redundancy and conflict candidates, and its list of cross-family conflicts. Apply the label definitions in `co-presence-guide.md` exactly. You may correct a label, drop a cross-family conflict the author reported, or add one the author missed. The author is then asked to revise its answer or to contest, and you recheck (see "Review rounds" in `SKILL.md`). A correction still standing after the third review is applied as it stands.

## Two-Phase Source-First Protocol

1. **Phase 1 (source-first):** Read only the files listed in `direct_reads` on your phase-1 task card: the isolation protocol, the stage `SKILL.md`, `co-presence-guide.md`, this guide, and `work/c2/co_presence/packets/co_presence.json` (read its `readme` first). Do **not** open any file under `work/c2/co_presence/outputs/`. In your assigned `source-first.md` notes file, write:
   - the label you expect for every candidate in `redundancy_candidates` and `conflict_candidates`, with a one-line reason;
   - the result of your own cross-family scan: go through every agent in `agent_instruction_sets` and list each set of segments from different B1 families that share a checkpoint and that you judge to conflict, or state that the agent has none.

   Report the notes file's SHA-256 digest and stop.
2. **Phase 2 (candidate review):** Only after orchestrator release, verify the frozen phase-1 notes hash, open the author's answer (`work/c2/co_presence/outputs/co_presence.json`), compare it with your notes and the packet, and write your review.

## Review Checklist

1. **Redundancy candidates:** `material_redundancy` needs bulky duplicated content that adds no distinct qualification, framing or scoping. A short reminder or a role-scoped restatement is `benign_repetition`. Correct the author's label when the texts in the packet show the other case.
2. **Conflict candidates:** `active_conflict` needs incompatible statements with nothing in the agent's input saying which governs. If a later unit explicitly updates or supersedes the earlier one, or the two apply to different scopes for this agent, the label is `sequential_update`.
3. **Cross-family conflicts the author reported:** For each one, re-read the listed segments. `confirm` it, `correct` its classification, or `drop` it when the segments are compatible or one explicitly supersedes the other.
4. **Cross-family conflicts the author missed:** Compare the author's list with your phase-1 scan. For each conflict in your notes that the author did not report, re-read the segments; if you still judge it a conflict, `add` it. This is the only check on the author's recall, so do not skip it.
5. **`unclear`:** Use it only when the recorded texts cannot decide. If you can decide, do so.

Where your phase-1 expectation differs from the author's label, re-read the texts before deciding. Agreeing with the author is a valid outcome, and so is keeping your own view.

## Output Schema

Write UTF-8 JSON to `work/c2/co_presence/outputs/review.json`:

```json
{
  "schema": "c2-co-presence-review-v0.14",
  "redundancy": [
    {"group_id": "RED-1", "verdict": "confirm", "reason": "Two-line reminder in the delegation; adds role scoping."},
    {"group_id": "RED-2", "verdict": "correct", "classification": "material_redundancy", "why": "The full specification is injected twice with no added framing.", "reason": "Cites S900 and S904: identical 40-line text from two sources in O12."}
  ],
  "conflicts": [
    {"conflict_id": "CONF-1", "verdict": "confirm", "reason": "The follow-up is marked as an update to the first request."}
  ],
  "cross_family_conflicts": [
    {"agent_id": "A901", "segments": ["S900.4", "S905.2"], "verdict": "confirm", "reason": "S900.4 forbids editing config.yaml and S905.2 orders it, with no supersession."},
    {"agent_id": "A902", "segments": ["S900.6", "S907.1"], "verdict": "drop", "reason": "S907.1 states it replaces the earlier instruction."},
    {"agent_id": "A903", "segments": ["S900.8", "S909.3"], "verdict": "add", "classification": "active_conflict", "why": "S900.8 requires offline work while S909.3 tells A903 to fetch the release notes from the web.", "reason": "Both are in A903's input at O31; the author did not report them."}
  ]
}
```

- `redundancy` and `conflicts` list **every** candidate from the packet exactly once. `verdict` is `"confirm"` or `"correct"`; `"correct"` carries the new `classification` and `why`.
- `cross_family_conflicts` lists **every** entry the author reported exactly once (same `agent_id` and the same set of `segments`) with `"confirm"`, `"correct"` or `"drop"`, followed by any `"add"` entries. `"correct"` and `"add"` carry `classification` (`"active_conflict"` or `"unclear"`) and `why`. Use `[]` when the author reported none and you add none.
- An added entry must meet the same conditions as an author entry: at least two segments from at least two B1 families that share a checkpoint for that agent.
- Every row needs a `reason`.

Run the prescribed `c2_co_presence.py` `check-review` command from `RUN_ROOT` until it prints `0 errors`.
