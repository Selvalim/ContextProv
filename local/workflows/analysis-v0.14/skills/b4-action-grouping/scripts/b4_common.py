"""Shared helpers for Stage B4 action grouping (`analysis-v0.14`)."""
from __future__ import annotations

import json
import re
import sys
from collections import defaultdict
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
sys.path.insert(0, str(Path(__file__).resolve().parents[3] / "scripts"))  # shared workflow scripts
from common import CONFIDENCE, TAG, load_json  # noqa: E402, F401

START_REASONS = {"initial", "new_task", "goal_revised", "subgoal_switch", "resumed"}
END_TYPES = {"reported", "blocked", "failed", "superseded", "trace_end"}
ACTIVITY_REASONS = {"initial", "new_request", "goal_revised"}
STATUS_OF_END = {
    "reported": "completed",
    "failed": "failed",
    "blocked": "in-progress",
    "superseded": "in-progress",
    "trace_end": "in-progress",
}


def clean(text: str, limit: int) -> str:
    text = re.sub(r"\s+", " ", TAG.sub("", text)).strip()
    return text if len(text) <= limit else text[: limit - 1].rstrip() + "…"


def texts(value) -> list[str]:
    out: list[str] = []
    if isinstance(value, str):
        inner = re.sub(r"</?subagent_notification>", "", value).strip()
        if inner[:1] in "{[":
            try:
                return texts(json.loads(inner)) or [inner]
            except json.JSONDecodeError:
                pass
        out.append(inner)
    elif isinstance(value, dict):
        for key in ("text", "output", "message", "content", "parts", "arguments", "payload", "response_item", "status", "completed", "blocked", "failed", "errored"):
            if key in value:
                out += texts(value[key])
    elif isinstance(value, list):
        for v in value:
            out += texts(v)
    return out


def arguments(value) -> dict:
    raw = None
    if isinstance(value, dict):
        raw = (value.get("payload") or {}).get("arguments") if isinstance(value.get("payload"), dict) else value.get("arguments")
    if isinstance(raw, str):
        try:
            parsed = json.loads(raw)
            return parsed if isinstance(parsed, dict) else {}
        except json.JSONDecodeError:
            return {}
    return raw if isinstance(raw, dict) else {}


def is_rewording(previous: dict | None, current: dict | None) -> bool:
    """A modified unit whose role and authored version stay the same: only its wording changed (state schema v0.6)."""
    if not previous or not current or "file" in (previous.get("kind"), current.get("kind")):
        return False
    version = current.get("semantic_version_id")
    return isinstance(version, str) and previous.get("semantic_version_id") == version and previous.get("role") == current.get("role")


class Run:
    def __init__(self, guide: Path):
        self.guide = Path(guide).resolve()
        self.operations = load_json(self.guide / "operations.provenance.json")["operations"]
        self.op = {o["operation_id"]: o for o in self.operations}
        self.index = {o["operation_id"]: i for i, o in enumerate(self.operations)}
        self.description = load_json(self.guide / "run_description.json")
        self.agents = [a["agent_id"] for a in self.description["agents"]]
        self.agent_label = {a["agent_id"]: a.get("description") or a["agent_id"] for a in self.description["agents"]}
        self.states = load_json(self.guide / "context_states.json")
        analysis_path = self.guide.parent / "unit_analysis.json"
        self.ref_of_global: dict[str, tuple[str, str]] = {}
        if analysis_path.exists():
            for u in load_json(analysis_path)["units"]:
                for v in u["versions"]:
                    if v.get("global_semantic_key"):
                        self.ref_of_global[v["global_semantic_key"]] = (u["semantic_key"], v["version_id"])
        self._goal_timeline()

    def _goal_timeline(self) -> None:
        tracked: dict[str, dict[str, dict]] = defaultdict(dict)
        self.goal_changes: dict[tuple[int, str], list[tuple]] = {}
        self.goals_at: dict[tuple[int, str], dict[str, tuple]] = {}
        self.handle_of: dict[tuple[str, str], str] = {}
        self.handles: dict[str, dict] = {}
        self.first_seen: dict[tuple[str, str], tuple[int, str]] = {}
        self.added_any: dict[tuple[int, str], list[tuple]] = {}
        for i, state in enumerate(self.states):
            for agent in state["agents"]:
                a, delta = agent["agent_id"], agent["state_delta"]
                units = tracked[a]
                before = {m["previous_unit_id"]: units.get(m["previous_unit_id"].split(":")[-1]) for m in delta["modified_units"]}
                for u in agent.get("units") or []:
                    units[u["unit_id"]] = u
                for rid in delta["removed_unit_ids"]:
                    units.pop(rid.split(":")[-1], None)
                # A same-version rewording is shown as modified (decision 3.1) but is not a change of goal or information.
                changed = [(uid, "added") for uid in delta["added_unit_ids"]] + [
                    (m["current_unit_id"], "changed") for m in delta["modified_units"]
                    if not is_rewording(before[m["previous_unit_id"]], units.get(m["current_unit_id"].split(":")[-1]))
                ]
                for uid, _kind in changed:
                    u = units.get(uid.split(":")[-1])
                    if u:
                        ref = self.ref(u)
                        self.first_seen.setdefault(ref, (i, a))
                        self.added_any.setdefault((i, a), []).append((ref, u["summary"], u["role"]))
                rows = []
                for uid, kind in changed:
                    u = units.get(uid.split(":")[-1])
                    if u and u["role"] == "c_goal":
                        rows.append((u["unit_id"], *self.ref(u), u["summary"], kind))
                if rows:
                    self.goal_changes[(i, a)] = rows
                self.goals_at[(i, a)] = {
                    uid: (*self.ref(u), u["summary"], u.get("content") or "")
                    for uid, u in units.items()
                    if u["role"] == "c_goal"
                }
        for key in sorted(self.goal_changes, key=lambda k: k[0]):
            for _, gkey, version, title, _ in self.goal_changes[key]:
                self.handle((gkey, version), title)
        for (_i, _a), goals in self.goals_at.items():
            for gkey, version, title, _ in goals.values():
                self.handle((gkey, version), title)

    def ref(self, unit: dict) -> tuple[str, str]:
        key = (unit.get("global_semantic_key") or unit["unit_id"]).removeprefix("analysis:global:")
        if key in self.ref_of_global:
            return self.ref_of_global[key]
        return re.sub(r"\.v\d+$", "", key), unit.get("semantic_version_id") or "-"

    def handle(self, ref: tuple[str, str], title: str) -> str:
        if ref not in self.handle_of:
            h = f"U{len(self.handle_of) + 1}"
            self.handle_of[ref] = h
            self.handles[h] = {"semantic_key": ref[0], "version_id": ref[1], "title": title}
        return self.handle_of[ref]

    def held_goals(self, agent: str) -> dict[str, list[list[int]]]:
        """Goal handle -> runs `[first, last]` of the state indexes at which `agent` holds that goal unit in context."""
        held: dict[str, list[list[int]]] = {}
        for i in range(len(self.states)):
            for k, v, _, _ in self.goals_at.get((i, agent), {}).values():
                runs = held.setdefault(self.handle_of[(k, v)], [])
                if runs and runs[-1][1] >= i - 1:
                    runs[-1][1] = i
                else:
                    runs.append([i, i])
        return held

    def own_ops(self, agent: str) -> list[str]:
        return [o["operation_id"] for o in self.operations if o["actor"]["agent_id"] == agent]

    def targets(self, o: dict, agent: str) -> bool:
        return any(r.get("agent_id") == agent for r in o.get("receivers", [])) or any(
            e.get("target_agent_id") == agent and e.get("effect_type") == "add_information_to_agent" and o["actor"]["agent_id"] != agent
            for e in o.get("effects", [])
        )

    def incoming(self, agent: str) -> list[str]:
        out = {
            o["operation_id"]
            for o in self.operations
            if o["actor"]["agent_id"] != agent and o["operation_type"] == "message_send" and self.targets(o, agent)
        }
        out |= set(self.handoffs(agent))
        return sorted(out, key=lambda oid: self.index[oid])

    def handoffs(self, agent: str) -> dict[str, list[str]]:
        out: dict[str, list[str]] = {}
        if any(o["actor"]["agent_id"] != agent and o["operation_type"] == "message_send" and self.targets(o, agent) for o in self.operations):
            return out
        for (i, a), rows in self.added_any.items():
            if a != agent or i == 0 or self.operations[i - 1]["actor"]["agent_id"] != agent:
                continue
            for ref, title, role in rows:
                j, owner = self.first_seen.get(ref, (None, None))
                if j and owner != agent and j < i and self.operations[j - 1]["actor"]["agent_id"] not in {agent}:
                    label = f'{self.handle_of[ref]} "{title}"' if ref in self.handle_of else f'"{title}" ({role[2:]})'
                    out.setdefault(self.operations[j - 1]["operation_id"], []).append(label)
        return out

    def turn(self, oid: str):
        return self.op[oid].get("codex_turn_id")

    def describe(self, oid: str, limit: int = 220) -> str:
        o = self.op[oid]
        kind, sub = o["operation_type"], o.get("operation_subtype")
        status = "" if o["status"] == "completed" else f" [status: {o['status']}]"
        if kind == "model_call":
            said, calls = [], []
            for item in o["output"]:
                c = item["content"]
                if isinstance(c, dict) and c.get("type") == "function_call":
                    args = arguments(c)
                    target = args.get("target") or args.get("task_name") or args.get("cmd") or ""
                    calls.append(f"{c.get('name')}({clean(str(target), 60)})" if target else f"{c.get('name')}()")
                elif isinstance(c, dict) and c.get("type") == "message":
                    said += texts(c.get("content"))
                elif isinstance(c, str):
                    said.append(c)
                elif isinstance(c, dict) and isinstance(c.get("message"), dict):
                    said += texts(c["message"].get("content"))
            parts = []
            if said:
                parts.append(f'says "{clean(" ".join(said), limit)}"')
            if calls:
                parts.append("calls " + ", ".join(calls[:4]) + (" …" if len(calls) > 4 else ""))
            return "model call: " + ("; ".join(parts) or "no output") + status
        if kind == "tool_call":
            args: dict = {}
            for item in o["input"]:
                args = arguments(item["content"]) or args
            what = args.get("cmd") or args.get("command") or args.get("input") or args.get("targets") or ""
            out = " ".join(texts([i["content"] for i in o["output"]]))
            code = re.search(r"exited with code (\d+)", out)
            result = f" -> exit {code.group(1)}" if code else ""
            body = re.sub(r"^.*?Output:\s*", "", out, flags=re.S) if "Output:" in out else out
            body = clean(body, 90)
            return f"tool {sub}: {clean(str(what), limit // 2)}{result}{(' | ' + body) if body else ''}{status}"
        if kind == "message_send":
            to = ", ".join(r.get("agent_id") or r.get("requested_name") or "?" for r in o.get("receivers", [])) or "-"
            body = " ".join(texts([i["content"] for i in o["output"]][:1]))
            return f'message to {to} [{sub}]: "{clean(body, limit)}"{status}'
        return f"{kind} {sub}{status}"


def baseline(run: Run) -> dict[str, list[dict]]:
    out: dict[str, list[dict]] = {}
    if all(o.get("codex_turn_id") is None for o in run.operations):
        return out
    for agent in run.agents:
        own = run.own_ops(agent)
        if not own:
            continue
        inc = run.incoming(agent)
        starts = []
        for k, oid in enumerate(own):
            if k == 0:
                starts.append((oid, None))
                continue
            if run.turn(oid) is None or run.turn(oid) == run.turn(own[k - 1]):
                continue
            trig = [m for m in inc if run.index[own[k - 1]] < run.index[m] < run.index[oid]]
            changes = any(run.goal_changes.get((run.index[m] + 1, agent)) for m in trig)
            if changes:
                starts.append((oid, trig[-1] if trig else None))
        actions = []
        for j, (oid, trig) in enumerate(starts):
            end = starts[j + 1][0] if j + 1 < len(starts) else None
            ops = own[own.index(oid): own.index(end) if end else len(own)]
            actions.append({"operation_ids": ops, "trigger": trig})
        out[agent] = actions
    return out
