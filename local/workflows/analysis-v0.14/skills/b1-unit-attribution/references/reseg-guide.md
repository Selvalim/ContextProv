# Boundary Re-segmentation Guide (`v0.14`, Stage B1)

You re-segment whole `TARGET` texts whose atom boundaries a Stage B1 escalation reviewer flagged with a `boundary` request, together with downstream targets whose `restates` or `revises` citations depend transitively on those targets.

Read the isolation protocol, `attribution-guide.md`, this guide, and your assigned re-segmentation packet (`work/packets/reseg.md`) plus referenced batch timelines (`work/packets/batch-<batch>.md`). All segmentation, role, relation, quote, field, and confidence rules from `attribution-guide.md` apply unchanged.

## Re-segmentation Rules

1. **Full atom coverage in packet order:** Re-segment every target listed in `work/packets/reseg.md` in the exact target order shown, covering atoms `1..N` contiguously with segment IDs `<target>.1`, `<target>.2`, ... numbered from `1`.
2. **Repair flagged boundary defects:** Split merged independent obligations (e.g., separate goals, role assignments, and file/source constraints) into distinct segments, and re-attach detached headings, qualifiers, or anaphoric lines to their referent block.
3. **Preserve unflagged decisions where valid:** Keep boundaries and semantic attributes (`role`, `title`, `relation`, `targets`, `change`, `fields`, `confidence`) unchanged on parts of the target unaffected by the boundary repair, updating only their sequential `<target>.<k>` IDs.
4. **Update `NEEDS RE-REVIEW` citations:** For segments marked `NEEDS RE-REVIEW` because an upstream target was split or merged in this packet:
   - Cite **your new `<target>.<k>` IDs** for any earlier target re-segmented in this packet.
   - Remember `restates` and `revises` must cite **exactly 1** upstream unit of the **same role**; if a segment now draws from two split upstream segments, either split the downstream segment correspondingly (when it also contains two distinct objects) or use `derives` citing both.
5. **Original `<mas ...>` tags:** As in escalation review, original `<mas ...>` tags are visible (the first author saw them without the `id` and `units` attributes); ignore tag IDs as identity proof, but preserve real scope/recipient semantics carried in attributes such as `paths=` or `to=`.

## Output Schema

Write UTF-8 JSON with `{"sources": [...]}` (omit `tool_result_roles`) to `work/outputs/reseg.json`, and run the prescribed `b1_reseg.py` check command from `RUN_ROOT` until it exits with `0 error(s)`.
