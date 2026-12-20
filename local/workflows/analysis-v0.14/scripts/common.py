"""Shared utilities and path conventions for the ContextDiagnoser analysis-v0.14 workflow."""
from __future__ import annotations

import ast
import hashlib
import json
import os
import re
import sys
from pathlib import Path
from typing import Any

SCRIPTS_DIR = Path(__file__).resolve().parent
WORKFLOW_ROOT = SCRIPTS_DIR.parent
REPO_ROOT = WORKFLOW_ROOT.parents[1]
SKILLS_DIR = WORKFLOW_ROOT / "skills"

# Stage prefix of a script or task role (`b1_check.py`, `b1-batch`) -> the Agent Skill that owns that stage.
STAGE_SKILLS = {
    "b1": "b1-unit-attribution",
    "b3": "b3-operation-summary",
    "b4": "b4-action-grouping",
    "c1": "c1-rule-extraction",
    "c2": "c2-rule-evaluation",
}


def skill_dir(stage: str) -> Path:
    """Directory of the skill owning `stage` (any name starting with a stage prefix such as `b1`)."""
    return SKILLS_DIR / STAGE_SKILLS[stage[:2].lower()]


def script_path(name: str) -> Path:
    """Locate a workflow script: shared/orchestrator scripts live in `scripts/`, single-stage ones in `skills/<skill>/scripts/`."""
    shared = SCRIPTS_DIR / name
    if shared.is_file():
        return shared
    owned = skill_dir(name) / "scripts" / name if name[:2].lower() in STAGE_SKILLS else None
    if owned is None or not owned.is_file():
        raise FileNotFoundError(f"unknown workflow script `{name}`")
    return owned

def _resolve_import(module: str, level: int, importer: Path) -> list[Path]:
    """Repository files that `import module` could load from `importer` (empty for stdlib and third-party modules)."""
    parts = [x for x in module.split(".") if x]
    if level:  # relative import inside a package such as `data_pipeline`
        bases = [importer.parents[level - 1]]
    else:  # workflow scripts put their own directory, the shared scripts directory and the repo root on `sys.path`
        bases = [importer.parent, SCRIPTS_DIR, REPO_ROOT]
    hits: list[Path] = []
    for base in bases:
        target = base.joinpath(*parts)
        for cand in (target.with_suffix(".py") if parts else None, target / "__init__.py"):
            if cand is not None and cand.is_file():
                hits.append(cand)
                pkg = cand.parent  # importing a submodule also runs every enclosing package's `__init__.py`
                while pkg != base and (pkg / "__init__.py").is_file():
                    hits.append(pkg / "__init__.py")
                    pkg = pkg.parent
        if hits:
            break
    return hits


def import_closure(script: Path) -> list[Path]:
    """`script` plus every repository Python file it can import, transitively (function-level imports included).

    `render_task.py` registers this closure as a check command's `checker_only` scripts, so the allowlist and the
    recorded hashes cannot drift from what the checker really loads.
    """
    seen: dict[Path, None] = {}
    todo = [Path(script).resolve()]
    while todo:
        cur = todo.pop()
        if cur in seen:
            continue
        seen[cur] = None
        for node in ast.walk(ast.parse(cur.read_text(encoding="utf-8"))):
            if isinstance(node, ast.Import):
                requests = [(alias.name, 0) for alias in node.names]
            elif isinstance(node, ast.ImportFrom):
                base = node.module or ""
                # `from pkg import name` may bind a submodule, so try `pkg.name` as well as `pkg`.
                requests = [(base, node.level)] + [(f"{base}.{alias.name}".strip("."), node.level) for alias in node.names]
            else:
                continue
            for module, level in requests:
                todo.extend(p.resolve() for p in _resolve_import(module, level, cur))
    first, *rest = seen
    return [first, *sorted(rest)]


MIN_PYTHON = (3, 11)


def project_env_dir() -> Path:
    """The uv project environment: `$UV_PROJECT_ENVIRONMENT` when set (e.g. inside the devcontainer), else `<repo>/.venv`."""
    override = os.environ.get("UV_PROJECT_ENVIRONMENT")
    return (Path(override) if override else REPO_ROOT / ".venv").resolve()


def project_python() -> Path:
    """Interpreter every workflow command must use. It is the one named on task cards and recorded in the workflow lock.

    Refuses any other interpreter so that the orchestrator and all workers share one Python and one `uv.lock`.
    """
    env_dir = project_env_dir()
    if Path(sys.prefix).resolve() != env_dir or sys.version_info < MIN_PYTHON:
        raise SystemExit(
            f"this command must run with the project interpreter in `{env_dir}` (Python >= {'.'.join(map(str, MIN_PYTHON))}); "
            f"got `{sys.executable}` ({sys.version.split()[0]}). Run `uv sync --locked` in `{REPO_ROOT}`, then `uv run --locked python <script>`."
        )
    return env_dir / "bin" / "python"


def interpreter_facts() -> dict[str, str]:
    """Interpreter identity recorded in `workflow_lock.json` and compared by `bootstrap_run.py --verify-only`."""
    lock = REPO_ROOT / "uv.lock"
    return {
        "python": str(project_python()),
        "python_version": sys.version.split()[0],
        "uv_lock_sha256": sha256_file(lock) if lock.is_file() else "",
    }


TAG = re.compile(r"</?mas\b[^>]*>", re.IGNORECASE)
# Attributes of a `<mas ...>` tag that carry the trace authors' own unit labels. Stage B1 authors must not see them,
# because they would suggest unit boundaries and identities; every other attribute is part of what the model read.
TAG_ID_ATTR = re.compile(r"""\s+(?:id|units)\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)""", re.IGNORECASE)


def hide_tag_ids(text: str) -> tuple[str, list[int]]:
    """Text with the ID attributes of `<mas ...>` tags removed, and the original offset of every kept character."""
    out: list[str] = []
    idx: list[int] = []
    pos = 0
    for tag in TAG.finditer(text):
        for m in TAG_ID_ATTR.finditer(tag.group(0)):
            a, b = tag.start() + m.start(), tag.start() + m.end()
            out.append(text[pos:a])
            idx.extend(range(pos, a))
            pos = b
    out.append(text[pos:])
    idx.extend(range(pos, len(text)))
    return "".join(out), idx
ROLES = {"goal", "instruction", "state", "memory"}
RELATIONS = {"new", "restates", "revises", "derives"}
CONFIDENCE = {"high", "medium", "low"}
TOOL_RESULT_ROLES = {"goal", "instruction", "state", "memory"}
SEG_ID = re.compile(r"^(S\d{3,})\.(\d+)$")
UNIT_ID = re.compile(r"^S\d{3,}$")


def load_json(path: Path) -> Any:
    return json.loads(Path(path).read_text(encoding="utf-8"))


def dump_json(path: Path, data: Any, indent: int = 1) -> None:
    p = Path(path)
    p.parent.mkdir(parents=True, exist_ok=True)
    p.write_text(json.dumps(data, ensure_ascii=False, indent=indent) + "\n", encoding="utf-8")


def sha256_file(path: Path) -> str:
    return hashlib.sha256(Path(path).read_bytes()).hexdigest()


def rel_or_abs(path: Path, base: Path) -> str:
    p, b = Path(path).resolve(), Path(base).resolve()
    return str(p.relative_to(b)) if p.is_relative_to(b) else str(p)


def agent_sort_key(agent_id: str) -> tuple[int, str]:
    m = re.match(r"^A(\d+)$", agent_id)
    return (0, f"{int(m.group(1)):06d}") if m else (1, agent_id)


def pack_agent_batches(agent_weights: list[tuple[str, int]], target_bytes: int = 120_000) -> dict[str, list[str]]:
    """Group agents into deterministic size-bounded batches while keeping each agent whole."""
    bins: list[tuple[list[str], int]] = []
    for agent_id, weight in sorted(agent_weights, key=lambda item: agent_sort_key(item[0])):
        placed = False
        for members, total in bins:
            if total + weight <= target_bytes:
                members.append(agent_id)
                bins[bins.index((members, total))] = (members, total + weight)
                placed = True
                break
        if not placed:
            bins.append(([agent_id], weight))
    batches: dict[str, list[str]] = {}
    for idx, (members, _) in enumerate(bins, 1):
        name = members[0] if len(members) == 1 else f"B{idx:02d}-{'-'.join(members[:3])}" + (f"-plus{len(members) - 3}" if len(members) > 3 else "")
        batches[name] = members
    return batches


class Ctx:
    """Source-inventory and B1 atom/quote lookup bound to `<run_root>`."""

    def __init__(self, root: Path):
        self.root = Path(root).resolve()
        self.inv = load_json(self.root / "input/source_inventory.json")
        self.index = load_json(self.root / "work/packets/index.json")
        self.by_sid = {s["source_id"]: s for s in self.inv["sources"]}
        self.units = self.index["units"]

    def text(self, short: str) -> str:
        return self.by_sid[self.units[short]["source_id"]]["text"]

    def shown(self, short: str) -> tuple[str, list[int]]:
        """Text as the B1 author packet shows it (`<mas ...>` tag IDs hidden on non-user sources) and offset map."""
        text = self.text(short)
        if self.units[short]["kind"] == "user":
            return text, list(range(len(text)))
        return hide_tag_ids(text)

    def find_quote(self, short: str, quote: str) -> tuple[int, int] | None:
        """Locate a whitespace-normalized quote in `short` and return original `[start, end)` offsets.

        The author packet hides tag IDs and the review packet shows the original text, so both forms are accepted.
        A quote that leaves the tags out altogether is accepted too (answers written before tags were shown).
        A quote that occurs more than once resolves to its first occurrence. A citation carries no position, and the
        repeats are the same words (a status listing that repeats one message per agent, repeated code lines), so the
        first one, which the agent read first, is used, and every citation of those words resolves to the same span.
        """
        text = self.text(short)
        hit = self._find(*self.shown(short), quote) or self._find(text, list(range(len(text))), quote)
        if hit or self.units[short]["kind"] == "user":
            return hit
        keep: list[int] = []
        pos = 0
        for m in TAG.finditer(text):
            keep.extend(range(pos, m.start()))
            pos = m.end()
        keep.extend(range(pos, len(text)))
        return self._find("".join(text[i] for i in keep), keep, quote)

    @staticmethod
    def _find(shown: str, idx: list[int], quote: str) -> tuple[int, int] | None:
        norm: list[str] = []
        nmap: list[int] = []
        prev_space = False
        for i, ch in enumerate(shown):
            if ch.isspace():
                if prev_space:
                    continue
                norm.append(" ")
                nmap.append(i)
                prev_space = True
            else:
                norm.append(ch)
                nmap.append(i)
                prev_space = False
        hay = "".join(norm)
        needle = re.sub(r"\s+", " ", quote.strip())
        if not needle:
            return None
        pos = hay.find(needle)
        if pos < 0:
            return None
        start = idx[nmap[pos]]
        end = idx[nmap[pos + len(needle) - 1]] + 1
        return start, end

    def atoms(self, short: str) -> list[list[int]]:
        return self.units[short].get("atoms") or []
