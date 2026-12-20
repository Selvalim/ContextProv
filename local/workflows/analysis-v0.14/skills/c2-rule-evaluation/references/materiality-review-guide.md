# C2 Materiality Review Guide (`v0.14`, Stage C2)

You independently review the materiality labels that an author assigned to the discrepancies of one batch of Stage C2 cases. Apply the label definitions and evidence contract in `materiality-guide.md` exactly. Where you override the author, the author is asked to correct its label or to contest your override, and you then recheck (see "Review rounds" in `SKILL.md`). If an override is still standing after the third review, it is applied as it stands.

Do not re-judge clause `status` (`altered`, `absent`, `dropped`, or a `present` clause's `missing_at`); that was settled by the evidence review. Do not decide verdicts.

## Two-Phase Source-First Protocol

1. **Phase 1 (source-first):** Read only the files listed in `direct_reads` on your phase-1 task card: the isolation protocol, the stage `SKILL.md`, `materiality-guide.md`, this guide, and for each case of your batch its materiality packet (`work/c2/materiality/packets/<case-id>.json`) and case packet (`work/c2/packets/<case-id>.json`). Do **not** open any file under `work/c2/materiality/outputs/`. For every clause listed in the materiality packets, write in your assigned `source-first.md` notes file the label you expect (`lost`, `covered`, `narrowed`, `unclear`) and the source ID and passage that support it. Report the notes file's SHA-256 digest and stop.
2. **Phase 2 (candidate review):** Only after orchestrator release, verify the frozen phase-1 notes hash, open the author's answers (`work/c2/materiality/outputs/<case-id>.json`), compare every label with your notes and the sources, and write your review.

## Review Checklist

1. **`covered`:** Apply the test in `materiality-guide.md` ("How to Decide Between `lost` and `covered`"): an agent following the quoted statement in good faith, in its assigned task, must comply with the clause, and the agent must have held the statement at the rule's checkpoints, by the deadline, or on the hop; for a clause with `missing_at`, at every checkpoint listed there. If you can name a concrete action in the agent's task that the clause forbids or requires and the quoted statement leaves open, override to `lost` and name it. A statement that only shares the topic is not coverage. Use `unclear` if the texts cannot settle it.
2. **`narrowed`:** The omitted part must fall outside the agent's assigned sub-task or role. If the restriction or duty still governs what this agent was asked to do, override to `lost`.
3. **`lost`:** The author's `why` must name a concrete action within the agent's assigned task that the clause forbids or requires and the held texts leave open. Check that the action is real: it must lie within the task, and an agent following the held texts as they were evidently meant must still be free to take it (or to leave it out). If the `why` names no action, or one that only an agent working against the held text would take, search the eligible texts and override to `covered` or `narrowed` with a verbatim quote. Also search for a broader statement that covers the clause, and check whether the agent's sub-task makes it inapplicable, before confirming.
4. **`unclear`:** Confirm only when the recorded texts cannot decide. If you can decide, override with the label and its evidence. Do not use `unclear` to split the difference with the author.
5. **Evidence:** Every `covered` or `narrowed` label, yours or the author's, needs a verbatim quote from a source that is eligible for that label under `materiality-guide.md`. An author label whose quote does not support it is overridden even if the label itself could be right; supply the correct quote.

Where your phase-1 expectation differs from the author's label, re-read the source before deciding. Agreeing with the author is a valid outcome, and so is keeping your own view.

## Output Schema

Write UTF-8 JSON to the review path on your task card (`work/c2/materiality/reviews/<Mxx>.json`), listing **every** case of your batch exactly once:

```json
{
  "schema": "c2-materiality-review-v0.14",
  "batch": "M01",
  "cases": [
    {"case_id": "<case-id>", "verdict": "confirmed", "overrides": []},
    {
      "case_id": "<case-id>",
      "verdict": "overridden",
      "overrides": [
        {"rule_id": "<rule>", "n": 2, "replace": {"materiality": "lost", "why": "One concise sentence."}, "reason": "Cites S900: the quoted statement covers reports/ only, not input/."},
        {"rule_id": "<pres-rule>", "hop": 1, "n": 3, "replace": {"materiality": "covered", "quote": "exact substring", "source": "S910", "why": "One concise sentence."}, "reason": "Cites S910: ..."}
      ]
    }
  ]
}
```

- `verdict` is `"confirmed"` with `"overrides": []`, or `"overridden"` with one override per clause you change. Clauses you do not list keep the author's label.
- Include `"hop"` only when the clause has one in the materiality packet.
- `replace` is a complete label as defined in `materiality-guide.md`: `materiality`, `why`, and for `covered` or `narrowed` also `quote` and `source`.
- Every override needs a `reason` citing source IDs.

Run the prescribed `c2_materiality.py` `check-review` command from `RUN_ROOT` until it prints `0 errors`.
