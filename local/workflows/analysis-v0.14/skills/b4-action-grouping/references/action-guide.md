# Action Grouping Guide (`v0.14`, Stage B4)

You analyze a recorded multi-agent execution trace. Each agent performed a chronological sequence of operations (model calls, tool calls, messages). Your job is to group each agent's own operations into **actions**: consecutive stretches of work pursuing **one assigned goal**. Downstream visualization renders one card per action in the Action Overview, so boundaries must be conservative and faithful to recorded goal changes.

Read only the files listed in `direct_reads` on your task card: the isolation protocol, the stage `SKILL.md`, this guide, and your assigned packet (`work/b4/packets/batch-<name>.md` or `work/b4/packets/sample.md`). Write to your assigned output path and run the prescribed `b4_check.py` command until it reports `0 error(s)`.

## What You Are Given

A packet per agent lists, in chronological order:
- `[k] Oxx ...`: the agent's **own** operations, numbered `1..n`. Only these are grouped into `"ops"`.
- `<- Oxx from A? ...`: messages or harness-mediated handoffs the agent **received** (task assignments, follow-ups, handoffs, reports, user requests). These are evidence and potential triggers; they are **not** grouped into `"ops"`.
- `goals:` lines: goal units (`role = goal` from Stage B1) that entered or changed in the agent's context at that step, with handles (`U1`, `U2`, ...), titles, and whether they were `added`, `already present`, or `new version of a goal it had` (`changed`).
- `(harness marker: new turn begins)`: framework turn hints. Treat them as supporting context, **never as automatic split rules**: an agent woken up by an unblocking message or worker report to continue the same goal stays in the **same** action.

## 1. Grouping Rules

1. Each action covers a contiguous range of the agent's own operations (`"ops": [first, last]`), covering `1..n` in order without gaps or overlaps.
2. Start a new action **only** when the agent begins work on a **different or revised goal**:
   - `initial`: the agent's first action when no received message from another agent assigned it (e.g., a root coordinator starting from the initial user request).
   - `new_task`: a received message assigns the agent a task (e.g., a worker's spawn task, or a later delegation assigning a genuinely different goal).
   - `goal_revised`: a received message updates or revises the goal the agent is pursuing (e.g., a user follow-up or parent delegation carrying a `new version of a goal it had`).
   - `subgoal_switch`: without a new received message, the agent finishes one self-contained goal and begins an independent piece of work with a separate goal. Use **very sparingly**: spawning workers, waiting for results, inspecting outputs, verifying, and writing the final synthesis toward one request is **one** coordinator action; inspecting files, applying fixes, writing required artifacts in the same plan, testing, and reporting back is **one** worker action.
   - `resumed`: the agent returns to the goal of an earlier action after working on a different goal in between; set `"continues"` to that earlier 1-based action number (`null` for all other start reasons).
3. **Do NOT start a new action** when an incoming message keeps the same goal:
   - Interim waiting/standby reports followed later by unblocking handoffs or relayed plans that repeat the same goal units (`already present`, with no new or revised goal).
   - Verification feedback, retries, status checks, or failed intermediate message deliveries after which the agent reports to a fallback recipient for the same task.
4. Waiting calls (`wait`, polling) belong to the action they serve.

## 2. Goal of Each Action

- Cite up to **3** goal unit handles (`"U..."`) that the action works toward: `"goal": {"units": ["U3", "U5"], "title": null}`.
- Cite **only** goal units present in that agent's context during the action (typically introduced at the start or carried by the triggering message). The checker rejects a handle the agent does not hold at any point from just before the action's first operation to just after its last.
- **Prefer specific role/deliverable goals:** when an agent holds both specific role/deliverable goals and a broad team-wide goal, prioritize the specific role/deliverable goal handles (up to 3).
- Only if **no** goal unit handle in the packet fits the action, set `"units": []` and write a concise `"title"` (`<= 10` words); never provide both `"units"` and `"title"`.

## 3. How the Action Ended

Record how the action ended in the trace (never judge whether the agent's substantive work was factually correct):
- `reported`: the agent delivered its result or final response for that goal (via a message to its parent/peer or a final turn response for a root agent), even if an earlier intermediate send attempt in the same action failed before the final report succeeded.
- `blocked`: the agent's final operation in the action reports that it is blocked/waiting and the action never resumes later in the same goal.
- `failed`: the agent's final operation(s) failed with an error and it stopped without reporting a result.
- `superseded`: a new task or revised goal arrived before the agent reported on the previous goal.
- `trace_end`: the trace ends before the agent reports.

Provide `"evidence"`: the list of operation IDs (`["O..."]`) demonstrating that ending (`[]` only for `trace_end`).

## 4. Confidence Calibration

Do **not** mark every action `"high"` automatically:
- `"high"`: start trigger, single-vs-multi-action boundary, specific goal handles, and ending are all unambiguous.
- `"medium"`: another careful analyst could reasonably choose an alternative boundary or goal-handle subset (e.g., interim standby message before an unblocking relay, failed intermediate send, multi-deliverable coordination, or multiple candidate goal handles).
- `"low"`: boundary or goal is genuinely uncertain.

## 5. Output Schema

Write UTF-8 JSON to your assigned output path (`work/b4/outputs/batch-<name>.json` or `work/b4/outputs/sample.json`). Synthetic IDs below illustrate schema only:

```json
{
  "agents": [
    {
      "agent": "A901",
      "actions": [
        {
          "ops": [1, 2],
          "start": {
            "reason": "new_task",
            "trigger": ["O901"],
            "why": "A900 assigns A901 a catalog summary."
          },
          "goal": {
            "units": ["U3", "U5"],
            "title": null
          },
          "end": {
            "type": "reported",
            "evidence": ["O907"],
            "why": "Delivers the summary back to A900."
          },
          "continues": null,
          "confidence": "high"
        }
      ]
    }
  ]
}
```

- `"trigger"`: received message operation IDs (`["O..."]`) that started the action. By start reason:
  - `new_task`, `goal_revised`: required (each ID must appear in the agent's incoming messages at or before the action's first own operation).
  - `initial`, `subgoal_switch`: always `[]`. A `subgoal_switch` is by definition not started by a received message; if a message did start the work, the reason is `new_task` or `goal_revised`.
  - `resumed`: the message that sent the agent back to the earlier goal when there is one, otherwise `[]`.
- `"why"` fields: one concise sentence each.
- Run the prescribed `b4_check.py` command from `RUN_ROOT` until it prints `0 error(s)`.
