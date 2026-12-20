# C2 Independent Verifier Guide (`v0.14`, Stage C2)

You independently verify clause-level evidence across selected Stage C2 cases, applying the exact status and evidence definitions in `eval-guide.md`.

## Two-Phase Source-First Protocol

1. **Phase 1 (source-first):** Read only the files listed in `direct_reads` on your phase-1 task card: the isolation protocol, the stage `SKILL.md`, `eval-guide.md`, this guide, and the source-only case packets (`work/c2/packets/<case-id>.json`) listed in your phase-1 assignment. Record independent clause expectations and uncertainties in your assigned `source-first.md` notes file, report its SHA-256 digest, and stop without opening `work/c2/packets/review.json` or any file under `work/c2/outputs/`.
2. **Phase 2 (candidate verification):** After orchestrator release, verify the frozen phase-1 notes hash, open `work/c2/packets/review.json` (or your assigned partition), inspect every candidate answer and any `term_hits`, and write `work/c2/outputs/review.json` (or your partition output).

## Verification Checklist

1. **`present` / `preserved` quotes:** Confirm the quote states the clause's complete meaning (actor, modality, specific object, polarity, and scope). Downgrade broader unnamed implications or changed qualifiers to `altered` with a clear `change` sentence, or to `absent`/`dropped` when topic-only.
2. **`altered` quotes:** Confirm the quote genuinely addresses or implies the clause and `change` states the exact discrepancy.
3. **`absent` / `dropped` + `term_hits`:** Inspect every reported term hit in context; upgrade to `present`/`preserved` or `altered` with exact `quote` and `source` when supported. Request an allowlisted full-source slice from the orchestrator if `text_omitted` snippets are insufficient.
4. **Handoff timing & conditions:** Verify `condition` against timed evidence, `produced` against producer authorship/sending, and `received` + `clauses` strictly within the consumer's deadline window. Never invent deadlines for unresolved events.
5. **Preservation (`not_passed` vs. `dropped`):** Confirm `not_passed` is used only when no text on the hop carries the unit at all.
6. **Cases flagged `inconsistent`:** A reason starting with `inconsistent:` names a rule clause that two cases judge differently against the same source (kept, meaning `present` or `preserved`, in one case and `altered` in the other). The two cases may belong to different rules that carry the same clause text, for example a delivery rule and a preservation rule made from one requirement; the reason then names both. Different authors wrote those cases. The source text is the same in both, so the status must be the same in both. Decide from the source which reading is right and override the clause in the case that has it wrong; both cases are in your packet.

## Output Schema

Write UTF-8 JSON listing **every** case in your assigned review packet (or partition):

```json
{
  "schema": "c2-review-v0.14",
  "cases": [
    {"case_id": "<case-id>", "verdict": "confirmed", "overrides": []},
    {
      "case_id": "<case-id>",
      "verdict": "overridden",
      "overrides": [
        {"rule_id": "<rule>", "clause": 2, "replace": {"status": "altered", "quote": "exact quote", "source": "S900", "change": "..."}, "reason": "Cites S900: ..."},
        {"rule_id": "<pres-rule>", "hop": 1, "clause": 2, "replace": {"status": "dropped", "search_terms": ["..."]}, "reason": "Cites hop 1: ..."},
        {"rule_id": "<handoff-rule>", "replace": {"rule_id": "<handoff-rule>", "produced": [...], "received": [...], "clauses": [...]}, "reason": "Cites S901: ..."}
      ]
    }
  ]
}
```

In an override, `"clause"` is the clause number that the case answer calls `"n"`; the replacement object under `"replace"` therefore carries no `"n"` of its own. Every override requires a `reason` citing source IDs. Run the prescribed `c2_check.py` command from `RUN_ROOT` until it prints `0 errors`.
