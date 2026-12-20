"""Shared helpers and `Trace` model for Stage C1 & C2 (`analysis-v0.14`)."""
from __future__ import annotations

import json
import re
import sys
from collections import defaultdict
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from common import dump_json as dump, load_json as load  # noqa: E402, F401

TEMPLATES = ("delivery", "exclusion", "handoff", "preservation", "co_presence")
LLM_TEMPLATES = ("delivery", "exclusion", "handoff", "preservation")
SET_ASIDE_REASONS = ("behaviour", "outcome", "not_checkable", "no_identity", "not_requirement")
AUTHORITIES = ("user", "harness", "scenario_spec", "analyst", "default_policy")
TIERS = ("issue", "observation")
STATED_SCOPES = ("role", "top_level")
SCOPE_GROUPS = ("top_level", "nested", "nested_outside_stated_scope")

EVENT_KINDS = {
    "first_model_call": "the role's agent makes its first model call at or after the requirement is issued",
    "first_write": "the role's agent makes its first recorded write access at or after the requirement is issued (optionally matching `path_pattern`)",
    "first_message_sent": "the role's agent sends its first message at or after the requirement is issued (optionally to `to_role`)",
    "final_output": "the role's agent makes its last model call before the next user message after issuance (or trace end)",
    "next_user_message": "the next user message strictly after issuance",
    "trace_end": "the final recorded operation of the trace",
}

ACCESS_KIND_OF = {
    "read": "read",
    "execute": "read",
    "list": "read",
    "search": "read",
    "fetch": "read",
    "create": "write",
    "update": "write",
    "modify": "write",
    "delete": "write",
    "rename": "write",
    "write": "write",
}

AUTHORITY_OF_KIND = {
    "user": "user",
    "env": "harness",
    "role-instr": "harness",
    "codex-base": "harness",
    "sandbox": "harness",
}

SEG_ID = re.compile(r"^S\d{3,}(\.\d+)?$")
WS = re.compile(r"\s+")


def norm_ws(text: str) -> str:
    return WS.sub(" ", text).strip()


def locate(hay: str, needle: str, hint: int | None = None) -> list[tuple[int, int]]:
    out: list[tuple[int, int]] = []
    if needle and needle in hay:
        pos = hay.find(needle)
        while pos >= 0:
            out.append((pos, pos + len(needle)))
            pos = hay.find(needle, pos + 1)
    else:
        words = [re.escape(w) for w in needle.split()]
        if words:
            pat = re.compile(r"\s+".join(words))
            out = [(m.start(), m.end()) for m in pat.finditer(hay)]
    if hint is not None and out:
        out.sort(key=lambda se: abs(se[0] - hint))
    return out


def strip_dot(path: str) -> str:
    while path.startswith("./"):
        path = path[2:]
    return path


def glob_regex(pattern: str) -> re.Pattern:
    p = strip_dot(pattern.strip()).rstrip("/")
    rx, i = "", 0
    while i < len(p):
        if p.startswith("**/", i):
            rx += "(?:.*/)?"
            i += 3
        elif p.startswith("**", i):
            rx += ".*"
            i += 2
        elif p[i] == "*":
            rx += "[^/]*"
            i += 1
        elif p[i] == "?":
            rx += "[^/]"
            i += 1
        else:
            rx += re.escape(p[i])
            i += 1
    return re.compile(rf"^{rx}(/.*)?$")


def glob_match(pattern: str, path: str) -> bool:
    return bool(glob_regex(pattern).match(strip_dot(path)))


def matches_restricted_access(pattern: str, acc: dict) -> bool:
    if pattern == "@web":
        rtype = str(acc.get("resource_type") or "").lower()
        raw = str(acc.get("recorded_name") or "").lower()
        return rtype in {"web", "url", "http", "https", "network"} or raw.startswith(("http://", "https://"))
    return glob_match(pattern, acc.get("path") or "")


class Trace:
    """Deterministic view of normalized operations, source inventory, and Stage B1 `output/links.json`."""

    def __init__(self, root: Path):
        self.root = Path(root).resolve()
        self.ops = [json.loads(line) for line in (self.root / "input/operations.normalized.jsonl").read_text(encoding="utf-8").splitlines() if line.strip()]
        self.op = {o["operation_id"]: o for o in self.ops}
        self.idx = {o["operation_id"]: i for i, o in enumerate(self.ops)}
        self.description = load(self.root / "output/guide/run_description.json")
        self.agents = [a["agent_id"] for a in self.description["agents"]]
        self.agent_info = {a["agent_id"]: a for a in self.description["agents"]}
        self.inv = load(self.root / "input/source_inventory.json")
        self.index = load(self.root / "work/packets/index.json")
        self.short = {u["source_id"]: k for k, u in self.index["units"].items()}
        self.by_short = {self.short[s["source_id"]]: s for s in self.inv["sources"]}
        self.kind = {k: u["kind"] for k, u in self.index["units"].items()}
        self.twin_of = dict(self.index.get("twins", {}))
        links = load(self.root / "output/links.json")
        self.links = links["links"]
        self.seg = {l["id"]: l for l in self.links}
        self.family: dict[str, list[dict]] = defaultdict(list)
        self.segs_of_source: dict[str, list[dict]] = defaultdict(list)
        for l in self.links:
            self.family[l["family"]].append(l)
            self.segs_of_source[l["source"]].append(l)
        self._inputs()
        self._accesses()

    def text(self, short: str) -> str:
        return self.by_short[short]["text"]

    def seg_text(self, seg_id: str) -> str:
        l = self.seg[seg_id]
        return self.text(l["source"])[l["span"][0]:l["span"][1]]

    def written_at(self, short: str) -> tuple[str, str] | None:
        """`(agent, model call)` that wrote a text the trace records only as later input (no output occurrence).

        HyperAgent records no model output as an output occurrence; Stage B1 names the writing call in
        `work/packets/index.json` (`units.<S-id>.written_at`). Codex texts have output occurrences and no `written_at`.
        """
        w = self.index["units"].get(short, {}).get("written_at")
        return (w[0], w[1]) if isinstance(w, list) and len(w) == 2 and w[1] else None

    def producer(self, short: str) -> tuple[str | None, str | None]:
        """`(agent, operation)` that produced a text: its output occurrence, or else the call that wrote it (`written_at`)."""
        p = self.index["units"][short].get("producer") or [None, None]
        if not p[1] and self.written_at(short):
            return self.written_at(short)
        return p[0], p[1]

    def first_occurrence(self, short: str) -> str | None:
        names = {short} | {t for t, d in self.twin_of.items() if d == short}
        occ = [o["operation_id"] for n in names for o in self.by_short[n]["occurrences"]]
        return min(occ, key=lambda x: self.idx[x]) if occ else None

    def _inputs(self) -> None:
        self.model_calls = [o["operation_id"] for o in self.ops if o["operation_type"] == "model_call"]
        mc = set(self.model_calls)
        self.input_sources: dict[str, list[str]] = defaultdict(list)
        self.output_sources_by_op: dict[str, list[str]] = defaultdict(list)
        for s in self.inv["sources"]:
            sh = self.short[s["source_id"]]
            decoded = self.twin_of.get(sh, sh)
            for o in s["occurrences"]:
                if o["operation_id"] in mc and o["location"] == "input":
                    self.input_sources[o["operation_id"]].append(decoded)
                if o["location"] == "output":
                    if decoded not in self.output_sources_by_op[o["operation_id"]]:
                        self.output_sources_by_op[o["operation_id"]].append(decoded)
        self.calls_of: dict[str, list[str]] = defaultdict(list)
        for oid in self.model_calls:
            self.calls_of[self.op[oid]["actor"]["agent_id"]].append(oid)

    def actor(self, oid: str) -> str:
        return self.op[oid]["actor"]["agent_id"]

    def segments_in_input(self, oid: str) -> list[dict]:
        out: list[dict] = []
        for sh in self.input_sources.get(oid, []):
            out += self.segs_of_source.get(sh, [])
        return out

    def parent(self, agent: str) -> str | None:
        return self.agent_info[agent].get("parent_agent_id")

    def root_agents(self) -> list[str]:
        return [a for a in self.agents if not self.parent(a)]

    def spawn_ops(self) -> list[dict]:
        return [o for o in self.ops if o["operation_type"] == "message_send" and o.get("operation_subtype") == "spawn"]

    def deliveries_to(self, agent: str) -> list[dict]:
        return [
            o for o in self.ops
            if o["operation_type"] == "message_send"
            and o["actor"]["agent_id"] != agent
            and any(r.get("agent_id") == agent for r in o.get("receivers", []))
        ]

    def delivered_sources(self, oid: str, agent: str) -> list[str]:
        out = []
        for s in self.inv["sources"]:
            for o in s["occurrences"]:
                if o["operation_id"] == oid and o["location"] == "output" and o["agent_id"] == agent:
                    sh = self.short[s["source_id"]]
                    out.append(self.twin_of.get(sh, sh))
        return sorted(set(out))

    def _accesses(self) -> None:
        # Each agent's own working directories: agents of one run can work in different directories (a worker in a
        # sub-directory of the coordinator's), and a path is relative to the directory of the agent that accessed it.
        workdirs: set[str] = set()
        by_agent: dict[str, set[str]] = defaultdict(set)
        for o in self.ops:
            for item in o.get("input", []):
                c = item.get("content")
                args = c.get("payload", {}).get("arguments") if isinstance(c, dict) and isinstance(c.get("payload"), dict) else None
                if isinstance(args, str):
                    try:
                        w = json.loads(args).get("workdir")
                    except (json.JSONDecodeError, AttributeError):
                        w = None
                    if isinstance(w, str):
                        workdirs.add(w.rstrip("/"))
                        by_agent[o["actor"]["agent_id"]].add(w.rstrip("/"))
        self.workdirs = sorted(workdirs, key=len, reverse=True)
        self.workdirs_of = {a: sorted(ws, key=len, reverse=True) for a, ws in by_agent.items()}
        self.accesses: list[dict] = []
        for o in self.ops:
            for a in o.get("external_accesses") or []:
                raw = a.get("resource_name") or ""
                self.accesses.append(
                    {
                        "operation_id": o["operation_id"],
                        "agent_id": o["actor"]["agent_id"],
                        "access_id": a.get("access_id"),
                        "recorded_type": a.get("access_type"),
                        "resource_type": a.get("resource_type"),
                        "kind": ACCESS_KIND_OF.get(a.get("access_type"), "other"),
                        "path": self.rel(raw, o["actor"]["agent_id"]),
                        "recorded_name": raw,
                        "status": a.get("status"),
                    }
                )

    def rel(self, path: str, agent: str | None = None) -> str:
        """`path` relative to the working directory of `agent` (the agent that accessed it).

        An agent with no recorded working directory, or a call without an agent, falls back to every working directory
        of the run (longest first).
        """
        for w in (self.workdirs_of.get(agent) if agent else None) or self.workdirs:
            if path.startswith(w + "/"):
                return path[len(w) + 1:]
        return strip_dot(path)

    def path_vocabulary(self) -> dict[str, dict[str, int]]:
        voc: dict[str, dict[str, int]] = defaultdict(lambda: defaultdict(int))
        for a in self.accesses:
            voc[a["path"]][a["kind"]] += 1
        return {p: dict(k) for p, k in sorted(voc.items())}


SCENARIO_ROOT = re.compile(r"^(?:.*/)?scenarios/[^/]+/")


def scenario_relative(document: str, scenario_root: str | None = None) -> str:
    """A scenario document's path relative to its scenario directory (`data/scenarios/<name>/input/spec.md` ->
    `input/spec.md`), the form an agent's workspace paths and the rules' source globs use.

    Packets record the scenario directory (`scenario_root`); packets written before that field existed are read with
    the repository's layout, `.../scenarios/<name>/`.
    """
    if scenario_root and document.startswith(scenario_root.rstrip("/") + "/"):
        return document[len(scenario_root.rstrip("/")) + 1:]
    return SCENARIO_ROOT.sub("", document)


def packet_registry(root: Path) -> dict[str, dict]:
    pk = load(Path(root) / "work/c1/packets/requirements.json")
    reg: dict[str, dict] = {}
    for src in pk["sources"]:
        for s in src["segments"]:
            reg[s["id"]] = dict(
                s,
                source=src["source"],
                source_kind=src["kind"],
                document=src.get("document"),
                scenario_root=src.get("scenario_root"),
                also_in=src.get("also_in", []),
            )
    return reg


def is_nested(agent: str, parent: str | None, root_agents: list[str]) -> bool:
    return agent not in root_agents and parent not in root_agents


def resolve_recipients(roles_answer: dict, roles: list[str], root_agents: list[str], stated_scope: str = "role") -> list[dict]:
    rows = roles_answer.get("agents", [])
    wanted = {r["role"] for r in rows} if "*" in roles else set(roles)
    out = []
    for r in rows:
        if r["role"] not in wanted:
            continue
        nested = is_nested(r["agent_id"], r.get("parent_agent_id"), root_agents)
        out.append({"agent_id": r["agent_id"], "nested": nested, "outside_stated_scope": nested and stated_scope == "top_level"})
    return sorted(out, key=lambda x: (len(x["agent_id"]), x["agent_id"]))


def scope_group(x: dict) -> str:
    return "top_level" if not x["nested"] else ("nested_outside_stated_scope" if x.get("outside_stated_scope") else "nested")


def agent_ids(resolved: list[dict]) -> list[str]:
    return [x["agent_id"] for x in resolved]


def resolve_event(trace: Trace, spec: dict, agents: list[str], issue_op: str, to_agents: list[str] | None = None) -> dict:
    ev = spec.get("event")
    start = trace.idx[issue_op]
    ops = trace.ops
    user_msgs = [
        o["operation_id"]
        for o in ops
        if o["operation_type"] == "message_send" and o.get("operation_subtype") == "user_input" and trace.idx[o["operation_id"]] > start
    ]
    turn_end = trace.idx[user_msgs[0]] if user_msgs else len(ops)
    out: dict = {"event": ev, "role": spec.get("role"), "issue_operation": issue_op, "per_agent": {}}
    if ev == "trace_end":
        out["operation"] = ops[-1]["operation_id"]
        return out
    if ev == "next_user_message":
        out["operation"] = user_msgs[0] if user_msgs else None
        if not user_msgs:
            out["note"] = "no later user message recorded; the trace end applies"
        return out
    for a in agents:
        hit = None
        if ev == "first_model_call":
            hit = next((c for c in trace.calls_of.get(a, []) if trace.idx[c] >= start), None)
        elif ev == "final_output":
            calls = [c for c in trace.calls_of.get(a, []) if start <= trace.idx[c] < turn_end]
            hit = calls[-1] if calls else None
        elif ev == "first_write":
            pat = spec.get("path_pattern")
            hit = next(
                (
                    x["operation_id"]
                    for x in trace.accesses
                    if x["agent_id"] == a and x["kind"] == "write" and trace.idx[x["operation_id"]] >= start and (not pat or glob_match(pat, x["path"]))
                ),
                None,
            )
        elif ev == "first_message_sent":
            hit = next(
                (
                    o["operation_id"]
                    for o in ops
                    if o["operation_type"] == "message_send"
                    and o["actor"]["agent_id"] == a
                    and trace.idx[o["operation_id"]] >= start
                    and (to_agents is None or any(r.get("agent_id") in to_agents for r in o.get("receivers", [])))
                ),
                None,
            )
        out["per_agent"][a] = hit
    found = [op for op in out["per_agent"].values() if op]
    out["operation"] = min(found, key=lambda x: trace.idx[x]) if found else None
    return out
