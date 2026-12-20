# Global Activities Guide (`v0.14`, Stage B4)

You divide the multi-agent team's overall execution into top-level **Global Activities** when the trace contains external user messages after the initial start. Read only the files listed in `direct_reads` on your task card: the isolation protocol, the stage `SKILL.md`, this guide, and `work/b4/packets/activities.md`.

## Grouping Rules

- A Global Activity is a stretch during which the team pursues one top-level user request.
- Activity `1` always starts at the beginning of the trace with `"reason": "initial"` and `"trigger": []`.
- Start a new Global Activity **only** when a later external user message to a root agent either introduces a genuinely new top-level request (`"new_request"`) or revises the team's top-level goal (`"goal_revised"`), setting `"trigger": ["O..."]` to that single user-message operation ID in chronological order.
- User clarifications or status nudges that keep the same top-level goal do **not** start a new Global Activity.
- You choose only where Global Activities start and their top-level goal (`<= 3` root goal unit handles `"U..."`, or `"title"` `<= 10` words if no handle fits); deterministic resolution assigns every agent action to the Global Activity active at that action's first operation.

## Output Schema

Write UTF-8 JSON to `work/b4/outputs/activities.json`:

```json
{
  "activities": [
    {
      "start": {
        "reason": "initial",
        "trigger": [],
        "why": "Initial top-level user request starts the team task."
      },
      "goal": {
        "units": ["U1"],
        "title": null
      },
      "confidence": "high"
    }
  ]
}
```

Run the prescribed `b4_resolve.py` `check-activities` command from `RUN_ROOT` until it prints `0 error(s)`.
