"""Static candidate calls and result-backed resource accesses, never execution."""
from __future__ import annotations

import ast
import re
from dataclasses import dataclass
from pathlib import PurePosixPath
from typing import Any

from .types import BundlePath, HyperAgentTraceError


FENCES = re.compile(r"```([^\n`]*)\n(.*?)```", re.DOTALL)


@dataclass(frozen=True)
class RepositoryPath:
    value: str

    @classmethod
    def parse(cls, value: str, recorded_root: str | None) -> RepositoryPath:
        if not isinstance(value, str):
            raise HyperAgentTraceError("Repository resource path must be literal text")
        path = PurePosixPath(value)
        if path.is_absolute():
            if not recorded_root:
                raise HyperAgentTraceError("An absolute resource needs a recorded repository root")
            try:
                path = path.relative_to(PurePosixPath(recorded_root))
            except ValueError as error:
                raise HyperAgentTraceError("Resource is outside the recorded repository") from error
        return cls(BundlePath.parse(str(path)).value)


def _literal(node: ast.AST, bindings: dict[str, Any]) -> tuple[bool, Any]:
    if isinstance(node, ast.Name) and node.id in bindings:
        return True, bindings[node.id]
    try:
        return True, ast.literal_eval(node)
    except (ValueError, TypeError, SyntaxError, MemoryError, RecursionError):
        return False, None


def parse_calls(content: str) -> tuple[list[dict[str, Any]], list[dict[str, Any]]]:
    calls, blocks = [], []
    bindings: dict[str, Any] = {}
    for block_index, match in enumerate(FENCES.finditer(content)):
        language, source = match.groups()
        language = language.strip().lower()
        block = {"index": block_index, "language": language, "source": source, "span": {"start": match.start(2), "end": match.end(2)}}
        blocks.append(block)
        if language not in {"", "python", "py"}:
            continue
        try:
            tree = ast.parse(source)
        except (SyntaxError, ValueError, RecursionError):
            block["parse_status"] = "not_parseable_python"
            continue
        block["parse_status"] = "parsed"
        for statement in tree.body:
            for node in sorted((n for n in ast.walk(statement) if isinstance(n, ast.Call)), key=lambda n: (n.lineno, n.col_offset)):
                if not isinstance(node.func, ast.Attribute) or node.func.attr != "_run" or not isinstance(node.func.value, ast.Name):
                    continue
                literal_args, arguments, expressions = True, {}, {}
                for argument in node.keywords:
                    name = argument.arg or "**"
                    ok, value = _literal(argument.value, bindings)
                    if ok:
                        arguments[name] = value
                    else:
                        literal_args = False
                        expressions[name] = ast.get_source_segment(source, argument.value)
                positional = []
                for argument in node.args:
                    ok, value = _literal(argument, bindings)
                    positional.append(value if ok else {"expression": ast.get_source_segment(source, argument)})
                    literal_args &= ok
                calls.append({
                    "call_index": len(calls), "tool_name": node.func.value.id,
                    "source": ast.get_source_segment(source, node), "block_index": block_index,
                    "arguments": arguments, "argument_expressions": expressions,
                    "positional_arguments": positional, "literal_arguments_complete": literal_args,
                    "execution_basis": "not_independently_observed",
                    "control_flow_dependent": not isinstance(statement, (ast.Assign, ast.AnnAssign, ast.Expr)),
                })
            if isinstance(statement, ast.Assign):
                ok, value = _literal(statement.value, bindings)
                for target in statement.targets:
                    if isinstance(target, ast.Name):
                        if ok:
                            bindings[target.id] = value
                        else:
                            bindings.pop(target.id, None)
    return calls, blocks


def batch_status(observation: str) -> tuple[str, dict[str, Any] | None]:
    match = re.search(r"\bexitcode:\s*(-?\d+)", observation)
    if match and int(match.group(1)) != 0:
        return "failed", {"failure_type": "tool_error", "reason": f"Interpreter reports exit code {match.group(1)}.", "raw_status": match.group(0)}
    # An observation establishes a finished interpreter reply even when the
    # executor omitted its exit code. Nested tool success remains separate.
    return "completed", None


def resource_accesses(calls: list[dict[str, Any]], observation: str, recorded_root: str | None) -> tuple[list[dict[str, Any]], list[dict[str, Any]]]:
    accesses, limitations = [], []
    candidates: dict[RepositoryPath, list[dict[str, Any]]] = {}
    for call in calls:
        path = call["arguments"].get("relative_file_path")
        if path is None:
            limitations.append({"code": "nested_call_resource_effect_unresolved", "call_index": call["call_index"], "tool_name": call["tool_name"]})
            continue
        try:
            resource = RepositoryPath.parse(path, recorded_root)
        except HyperAgentTraceError:
            limitations.append({"code": "unresolved_resource_path", "call_index": call["call_index"]})
            continue
        candidates.setdefault(resource, []).append(call)
    for resource, matches in candidates.items():
        escaped = re.escape(resource.value)
        read_matches = list(re.finditer(r"The content of " + escaped + r" is:\s*(.*?)(?=\nThe content of |\nSuccessfully edited the file |\Z)", observation, re.DOTALL))
        write_matches = list(re.finditer(r"Successfully edited the file " + escaped + r" from line (\d+) to (\d+)", observation))
        read_calls = [call for call in matches if call["tool_name"] in {"open_file", "open_file_gen"}]
        write_calls = [call for call in matches if call["tool_name"] == "editor"]
        if read_matches and read_calls:
            for observed in read_matches:
                accesses.append({
                    "access_id": "", "access_type": "read", "resource_type": "file",
                    "resource_name": resource.value, "status": "completed",
                    "detail": {"result_content": observed.group(1), "result_span": {"start": observed.start(), "end": observed.end()}, "candidate_call_indices": [call["call_index"] for call in read_calls], "basis": "result_identifies_resource", "complete_file": False},
                })
        if write_matches and write_calls:
            # Multiple writes to one file share one resource transition for
            # this interpreter boundary; no intermediate version is invented.
            unique_patches = {call["arguments"].get("patch") for call in write_calls if isinstance(call["arguments"].get("patch"), str)}
            detail = {"result_content": "\n".join(match.group(0) for match in write_matches), "result_spans": [{"start": match.start(), "end": match.end()} for match in write_matches], "candidate_call_indices": [call["call_index"] for call in write_calls], "basis": "result_identifies_resource", "write_count": len(write_matches)}
            if len(unique_patches) == 1 and len(write_calls) == 1:
                detail["patch_fragment"] = next(iter(unique_patches))
            accesses.append({"access_id": "", "access_type": "update", "resource_type": "file", "resource_name": resource.value, "status": "completed", "detail": detail})
        if not ((read_matches and read_calls) or (write_matches and write_calls)):
            limitations.append({"code": "resource_result_unresolved", "resource_name": resource.value, "candidate_call_indices": [call["call_index"] for call in matches]})
    return accesses, limitations


def bind_resource_evidence(operation: dict[str, Any], accesses: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Assign contract references to result-backed accesses and modifications."""
    effects = []
    operation_id = operation["operation_id"]
    output = operation["output"][0]
    for index, access in enumerate(accesses):
        access["access_id"] = f"{operation_id}A{index}"
        access["evidence_refs"] = [output["evidence_ref"]]
        if access["access_type"] == "update" and access["status"] == "completed":
            effects.append({
                "effect_id": f"{operation_id}E{len(effects)}", "effect_type": "update_external_resource",
                "summary": f"Recorded modification of {access['resource_name']}.",
                "resource_update": {"resource_name": access["resource_name"], "change_type": "modify", "old_name": None, "new_name": None, "before_content": None, "after_content": None, "diff": None, "update_content": {"observed_result": access["detail"]["result_content"], "operation_id": operation_id}},
                "source_output_refs": [{"content_id": output["content_id"], "mapping_type": "full", "span": None, "field_path": None}],
                "evidence": {"basis": "captured", "refs": access["evidence_refs"]},
            })
    return effects
