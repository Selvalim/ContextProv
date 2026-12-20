---
name: contextprov
description: Analyze and visualize context provenance for a local Codex session when the user requests ContextProv or an interactive Codex trace report.
---

Use the bundled [runner](../../run.py). Resolve its absolute path relative to this SKILL.md.
Briefly mention that analysis uses the configured Codex model and the interactive report stays on disk.

Run `uv run --script "/absolute/path/to/run.py"` for the current thread.
For a user-specified thread ID or rollout JSONL, append that single target as a safely quoted argument.
If the current thread ID is unavailable and the user supplied no target, ask for an ID or path.
Do not substitute another session or paste trace contents into chat.

Wait for completion. The runner opens the report. Link the printed HTML path in the reply.
If a stage fails, report its concise error, including any unavailable diagnosis.
