# Context Unit Escalation Review Guide (`v0.14`, Stage B1)

You independently review escalated or anchor Context Unit attribution decisions. Read the isolation protocol, `attribution-guide.md`, this guide, and the assigned source timelines specified in your task card. All example IDs below are synthetic.

Follow the two-phase source-first protocol strictly:
- **Phase 1 (source-first):** Read only the source-only packet(s) and guides listed in your phase-1 task card. For an escalation review, your scope file (`work/review_scope.json`, or the partition scope named on your task card) lists the target IDs to study; it deliberately does not say which segments of a target were escalated or why. Record independent expectations for atom boundaries, information objects, roles, direct upstream contributors, relations, scope, and genuine ambiguities in your assigned `source-first.md` notes file. Compute and report its SHA-256 digest and stop without opening any candidate output or `work/packets/review.md`.
- **Phase 2 (candidate comparison):** Only after explicit orchestrator release, verify the frozen phase-1 notes hash, read the assigned candidate review packet (`work/packets/review.md` or an assigned partition), compare every escalated segment against your source-first notes and the source timeline, and emit your structured review JSON.

## Audit Checklist for Every Escalated Segment

1. **Source meaning and complete objects:** Read the full target and relevant earlier timeline before judging a relation. Original `<mas ...>` tags are shown in the review packet: tag IDs do not establish semantic identity, but attributes such as `paths=...`, `to=...`, and `role=...` carry real scope or recipient semantics. The author saw the same tags without the `id` and `units` attributes, so never fault the author for not using a tag ID.
2. **Relations and contributors:**
   - `restates` and `revises` must cite **exactly one** upstream unit of the **same role**. Shared topic words or tags alone do not establish equivalence.
   - Check `new` against the earlier timeline: if an earlier prompt, delegation, specification, or tool result supplied the content, correct it to the supported relation and closest direct citation. Never cite future or invisible sources.
   - Check `revises` vs `restates` vs `derives`: wording differences without a semantic shift in actor, modality, scope, polarity, or condition must be `restates` (with `"change": null`). Extracting one narrow constraint from a multi-duty upstream bundle whose other duties remain active is `derives`, unless a separately segmented upstream unit already represents that exact constraint. Reserve `revises` on a bundle for explicit replacement or supersession of its workflow.
   - A citation of an unsegmented unit with a quote is judged against the **quoted statement**, not the whole block: equal in meaning to the complete quoted statement is `restates`, a changed qualifier or a dropped or added step of that one requirement is `revises`, and keeping only some of several different duties or combining several statements is `derives`. Other statements in the same block do not turn a faithful repetition into `derives`.
   - Preserve `goal` when a propagated objective still functions as an objective; delegation alone does not turn a goal into `instruction` + `derives`.
   - Empirical execution outcomes must cite the observed tool-result candidate rather than outgoing tool-call arguments.
   - **Propose only citations the author can write.** An author sees one batch. It may cite a segment ID (`S<nnn>.<k>`) only for user-message segments and for earlier segments of its own batch. Your packet shows segments of every batch, but text that another batch segmented reaches the author as one unsegmented unit. To point at part of it, cite the unit with a quote: `{"unit": "S241", "quote": "5 to 25 exact words"}`, never `{"unit": "S241.8", "quote": null}`. The resolver maps the quote to the right segment. The checker rejects a correction the author could not apply.
   - User-authored segments in `--anchors` must never use `derives`: co-issued distinct premises are `new`, equivalent repetitions are `restates`, and later-turn explicit updates are `revises`.
3. **Boundary defects (`Boundary:` trigger convention):**
   - Escalation review JSON cannot directly edit `"atoms"`; it confirms or overrides `role`, `title`, `relation`, `targets`, `change`, `fields`, and `confidence`.
   - Flag both merged independent obligations and detached dependent fragments (such as a heading or "Preserve this behavior" split from its referent).
   - Whenever a target genuinely requires re-segmentation, add a `"boundary"` object to that segment's review row: `{"defect": "merged" | "detached", "note": "..."}`. Use `"merged"` when the segment joins independent information objects, and `"detached"` when a dependent fragment was split from its referent. `note` says in one sentence which atoms are affected and what should change (e.g., `"Atoms 1-4 merge two independent goals and an exclusion rule that need separate units."`). The whole target, and every later target whose `restates` or `revises` citation depends on it, is then scheduled for re-segmentation.
   - Omit `"boundary"` (or set it to `null`) when the boundaries are sound. The `reason` text is never parsed, so write it freely. A row may carry `"boundary"` with either verdict.
4. **Quotes, fields, and confidence:** Verify verbatim quotes (`5` to `25` words for partial coarse units, or a whole standalone line when it is shorter than five words; `null` for whole coarse units or segmented `S<nnn>.<k>` units), complete `fields` on `goal`/`instruction` (`null` on `state`/`memory`), `"change": null` whenever `relation != "revises"`, and calibrated `confidence`.

## Output Schema (Escalation Review Pass)

Write UTF-8 JSON to your assigned review output path (`work/outputs/review.json` or partition path):

```json
{
  "segments": [
    {
      "id": "S901.1",
      "verdict": "confirm",
      "reason": "Concise evidence-grounded justification."
    },
    {
      "id": "S901.3",
      "verdict": "confirm",
      "reason": "Role and relation are right for the text as cut, but the cut itself is wrong.",
      "boundary": {"defect": "merged", "note": "Atoms 5-8 join a deliverable goal and a separate source restriction."}
    },
    {
      "id": "S901.2",
      "verdict": "correct",
      "reason": "Concise evidence-grounded explanation of the correction.",
      "role": "instruction",
      "title": "Updated short title",
      "relation": "revises",
      "targets": [{"unit": "S900.7", "quote": null}],
      "change": "Exact semantic change description",
      "fields": {
        "actor": "...",
        "action": "...",
        "object": "...",
        "modality": "must not",
        "scope": null
      },
      "confidence": "high"
    }
  ]
}
```

- Cover every segment in your assigned escalation list (or partition) exactly once, with no extra IDs.
- When `"verdict"` is `"correct"`, provide all corrected keys (`role`, `title`, `relation`, `targets`, `change`, `fields`, `confidence`), explicitly setting `"change": null` when `relation != "revises"` and `"fields": null` when `role` is `state` or `memory`.
- Run the prescribed `b1_review.py` checker command from your task card until it prints `0 error(s)`.

## Report-Only Reviews (Anchor Review and Re-segmentation Review)

The anchor review and the re-segmentation review follow the same two phases and the same audit checklist, but they end in a Markdown report instead of JSON, and no checker runs on them. Your task card names the notes file and the report file.

- **Phase 1 notes** must cover every target in the source-only packet: where you expect segment boundaries (by atom range), the role and relation of each expected segment, the upstream unit you expect it to cite, and, for the anchor review, the expected `anchor` flag. Mark genuine ambiguities as such.
- **Phase 2 report** must start with one line, `Verdict: accept` or `Verdict: repair`. For every target, state whether the candidate matches your notes. For every disagreement, give the segment ID, what the candidate did, what the source supports, and the atom numbers or quoted text that show it. Under `repair`, list the exact changes the author must make. For a re-segmentation review, also confirm that every `NEEDS RE-REVIEW` citation now points to a segment that exists in the repaired packet, as `reseg-guide.md` requires.
- Never edit the candidate file yourself.
