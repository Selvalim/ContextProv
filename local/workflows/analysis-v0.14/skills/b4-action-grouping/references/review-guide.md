# Action Grouping Escalation Review Guide (`v0.14`, Stage B4)

You independently review escalated agent action groupings produced in Stage B4. Read the isolation protocol, `action-guide.md`, this guide, and the timelines in your assigned packet.

Follow the two-phase source-first protocol:
- **Phase 1 (source-first):** Read `action-guide.md`, this guide, `work/b4/review_scope.json` (the IDs of the escalated agents, with no reasons), and the source-only timelines of those agents in the `work/b4/packets/batch-*.md` files on your task card. Record independent expectations for each escalated agent's action starts, triggers, goal handles, endings, and ambiguities in your assigned `source-first.md` notes file, report its SHA-256 digest, and stop before opening `work/b4/packets/review.md` or `work/b4/escalations.json`.
- **Phase 2 (candidate comparison):** After orchestrator release, verify the frozen phase-1 notes hash, read `work/b4/packets/review.md`, compare each escalated agent's candidate actions against the timeline and your source-first notes, and write `work/b4/outputs/review.json`.

## What to Check

1. **Goal-change boundaries:** Verify that actions split **only** on genuine new tasks, revised goals, clear independent subgoal switches, or resumptions. Harness turn markers, interim standby/waiting messages, unblocking handoffs continuing the same goal, and retry loops must not split a single goal-directed stretch of work.
2. **Rule baseline:** The escalation note may cite differences from the mechanical turn+goal baseline; treat that baseline strictly as a diagnostic cross-check, never as ground truth.
3. **Specific goal handles and endings:** Check that up to 3 specific role/deliverable goal handles present in the agent's context are cited (using `title` only when no handle fits), and that `end.type` and `end.evidence` match the recorded trace operations.

## Output Schema

Write UTF-8 JSON to `work/b4/outputs/review.json` covering every agent in `work/b4/review_scope.json` (the same agents that appear in the review packet) exactly once:

```json
{
  "agents": [
    {
      "agent": "A900",
      "verdict": "confirm",
      "reason": "Concise evidence-grounded justification."
    },
    {
      "agent": "A901",
      "verdict": "replace",
      "reason": "Concise explanation of why boundaries or goals were corrected.",
      "actions": [
        {
          "ops": [1, 4],
          "start": {"reason": "new_task", "trigger": ["O901"], "why": "..."},
          "goal": {"units": ["U3"], "title": null},
          "end": {"type": "reported", "evidence": ["O910"], "why": "..."},
          "continues": null,
          "confidence": "high"
        }
      ]
    }
  ]
}
```

Run the prescribed `b4_review.py` check command from `RUN_ROOT` until it prints `0 error(s)`.
