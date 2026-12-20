from __future__ import annotations

import ast
import posixpath
import re
import shlex
from typing import Any

from .common import item_text, normalize_resource_name


_SHELL_BOUNDARIES = {"&&", "||", ";", "|"}
_VISIBLE_RESOURCE_ROOTS = {"input", "workspace", "output", "scripts", "SUBMISSION"}


def _extract_heredoc(command: str) -> tuple[str, str | None]:
    lines = command.splitlines()
    if not lines:
        return command, None
    match = re.search(r"<<-?\s*(['\"]?)([A-Za-z_][A-Za-z0-9_]*)\1", lines[0])
    if not match:
        return command, None
    delimiter = match.group(2)
    body_lines: list[str] = []
    tail_lines: list[str] = []
    found_delimiter = False
    for line in lines[1:]:
        if line.strip() == delimiter:
            found_delimiter = True
            break
        body_lines.append(line)
    if found_delimiter:
        delimiter_index = len(body_lines) + 1
        tail_lines = lines[delimiter_index + 1 :]
    shell_header = (lines[0][: match.start()] + lines[0][match.end() :]).strip()
    shell_parts = [shell_header, *(line.strip() for line in tail_lines if line.strip())]
    return " ; ".join(shell_parts), "\n".join(body_lines)


def _python_heredoc_accesses(body: str) -> list[tuple[str, str, str | None]]:
    """Extract literal resource accesses from Python source without executing it."""
    try:
        tree = ast.parse(body)
    except SyntaxError:
        return []
    literal_strings: dict[str, str] = {}
    for node in ast.walk(tree):
        if not isinstance(node, (ast.Assign, ast.AnnAssign)):
            continue
        value = node.value
        if not isinstance(value, ast.Constant) or not isinstance(value.value, str):
            continue
        targets = node.targets if isinstance(node, ast.Assign) else [node.target]
        for target in targets:
            if isinstance(target, ast.Name):
                literal_strings[target.id] = value.value

    def literal_path(node: ast.AST) -> str | None:
        if isinstance(node, ast.Constant) and isinstance(node.value, str):
            return node.value
        if isinstance(node, ast.Name):
            return literal_strings.get(node.id)
        return None

    accesses: list[tuple[str, str, str | None]] = []
    for node in ast.walk(tree):
        if not isinstance(node, ast.Call):
            continue
        if isinstance(node.func, ast.Name) and node.func.id == "open" and node.args:
            path = literal_path(node.args[0])
            if path is None:
                continue
            mode_value: str | None = None
            if len(node.args) >= 2 and isinstance(node.args[1], ast.Constant):
                mode_value = node.args[1].value if isinstance(node.args[1].value, str) else None
            for keyword in node.keywords:
                if keyword.arg == "mode" and isinstance(keyword.value, ast.Constant):
                    mode_value = keyword.value.value if isinstance(keyword.value.value, str) else mode_value
            access_type = (
                "update"
                if mode_value and any(marker in mode_value for marker in ("w", "a", "x", "+"))
                else "read"
            )
            accesses.append((access_type, path, None))
        elif (
            isinstance(node.func, ast.Name)
            and node.func.id in {"PdfReader"}
            and node.args
        ):
            path = literal_path(node.args[0])
            if path is not None:
                accesses.append(("read", path, None))
        elif (
            isinstance(node.func, ast.Attribute)
            and isinstance(node.func.value, ast.Name)
            and node.func.value.id == "os"
            and node.func.attr == "walk"
            and node.args
        ):
            path = literal_path(node.args[0])
            if path is not None:
                accesses.append(("list", path, "directory"))
        elif (
            isinstance(node.func, ast.Attribute)
            and node.func.attr in {"read_text", "read_bytes", "write_text", "write_bytes"}
            and isinstance(node.func.value, ast.Call)
            and isinstance(node.func.value.func, ast.Name)
            and node.func.value.func.id == "Path"
            and node.func.value.args
        ):
            path = literal_path(node.func.value.args[0])
            if path is not None:
                access_type = "read" if node.func.attr.startswith("read") else "update"
                accesses.append((access_type, path, None))
    return accesses


def _command_segments(command: str) -> list[dict[str, Any]]:
    """Tokenize shell commands without mistaking quoted punctuation for syntax."""
    stripped = re.sub(r"^/bin/(?:ba|z)?sh\s+-lc\s+", "", command.strip())
    try:
        lexer = shlex.shlex(stripped, posix=True, punctuation_chars=";&|<>")
        lexer.whitespace_split = True
        lexer.commenters = ""
        stream = list(lexer)
    except ValueError:
        stream = stripped.split()

    segments: list[dict[str, Any]] = []
    current: list[str] = []
    connector: str | None = None
    for token in stream:
        if token in _SHELL_BOUNDARIES:
            if current:
                segments.append({"tokens": current, "connector_before": connector})
                current = []
            connector = token
            continue
        current.append(token)
    if current:
        segments.append({"tokens": current, "connector_before": connector})
    for segment in segments:
        while segment["tokens"] and re.match(
            r"^[A-Za-z_][A-Za-z0-9_]*=", segment["tokens"][0]
        ):
            segment["tokens"].pop(0)
    return [segment for segment in segments if segment["tokens"]]


def _normalized_cwd(cwd: str | None, scenario_root: str | None) -> str:
    if not cwd:
        return "."
    normalized = normalize_resource_name(cwd, scenario_root)
    return normalized.rstrip("/") or "."


def _resolve_shell_path(
    token: str,
    scenario_root: str | None,
    cwd: str | None,
    *,
    allow_bare: bool = False,
) -> str | None:
    raw = token.strip().strip("'\"`()[]{}:,;")
    if not raw or raw.startswith(("-", "http://", "https://")):
        return None
    if raw in {"/dev/null", "/dev/stdin", "/dev/stdout", "/dev/stderr"}:
        return None
    cwd_name = _normalized_cwd(cwd, scenario_root)
    for pwd_prefix in ("$PWD/", "${PWD}/"):
        if raw.startswith(pwd_prefix):
            raw = raw[len(pwd_prefix) :]
            return posixpath.normpath(posixpath.join(cwd_name, raw))
    if raw.startswith("$"):
        return None
    if raw == ".":
        return cwd_name

    normalized = normalize_resource_name(raw, scenario_root)
    first = normalized.split("/", 1)[0]
    if first in _VISIBLE_RESOURCE_ROOTS or normalized == ".":
        return normalized
    if raw.startswith("/"):
        return normalized
    if not allow_bare and "/" not in raw and not raw.startswith("."):
        return None
    joined = posixpath.normpath(posixpath.join(cwd_name, normalized))
    if joined == ".." or joined.startswith("../"):
        return None
    return joined


def _shell_operands(tokens: list[str], *, skip_values_for: set[str] | None = None) -> list[str]:
    operands: list[str] = []
    skip_next = False
    for token in tokens:
        if skip_next:
            skip_next = False
            continue
        if token in (skip_values_for or set()):
            skip_next = True
            continue
        if token.startswith("-"):
            continue
        operands.append(token)
    return operands


def _command_failure_segment(
    segments: list[dict[str, Any]],
    terminal_result: dict[str, Any] | None,
) -> int | None:
    text = item_text(terminal_result or {})
    for index, segment in enumerate(segments):
        tokens = segment["tokens"]
        command_name = tokens[0].rsplit("/", 1)[-1]
        signatures: list[str] = []
        if "/" in tokens[0] or tokens[0].startswith("."):
            signatures.append(tokens[0])
        if command_name in {"bash", "sh", "zsh"}:
            scripts = _shell_operands(tokens[1:])
            if scripts:
                signatures.append(scripts[0])
        if any(signature and signature in text for signature in signatures):
            return index
    return None


def classify_command_access(
    command: str,
    scenario_root: str | None,
    cwd: str | None = None,
    status: str = "completed",
    terminal_result: dict[str, Any] | None = None,
) -> list[dict[str, Any]]:
    shell_command, heredoc_body = _extract_heredoc(command)
    segments = _command_segments(shell_command)
    failed_segment = (
        _command_failure_segment(segments, terminal_result)
        if status == "failed"
        else None
    )
    output: list[dict[str, Any]] = []

    def add(
        segment_index: int,
        access_type: str,
        token: str,
        *,
        allow_bare: bool = False,
        resource_type: str | None = None,
        path_cwd: str | None = None,
        **detail: Any,
    ) -> None:
        resource_name = _resolve_shell_path(
            token, scenario_root, path_cwd or cwd, allow_bare=allow_bare
        )
        if resource_name is None:
            return
        if status == "completed":
            access_status = "completed"
        elif status == "in_progress":
            access_status = "in_progress"
        elif failed_segment is not None and segment_index < failed_segment:
            # An ``&&`` chain can preserve an earlier, observed side effect
            # even when a later command fails. Without evidence identifying
            # the failing segment, all accesses remain failed conservatively.
            access_status = "completed"
        else:
            access_status = "failed"
        output.append({
            "access_type": access_type,
            "resource_name": resource_name,
            "resource_type": resource_type,
            "status": access_status,
            "segment_index": segment_index,
            **detail,
        })

    for segment_index, segment in enumerate(segments):
        tokens = list(segment["tokens"])
        command_tokens: list[str] = []
        position = 0
        while position < len(tokens):
            token = tokens[position]
            if (
                token.isdigit()
                and position + 2 < len(tokens)
                and tokens[position + 1] in {">", ">>", "<", "<<"}
            ):
                redirect = tokens[position + 1]
                redirect_type = "read" if redirect.startswith("<") else "update"
                add(segment_index, redirect_type, tokens[position + 2], allow_bare=True)
                position += 3
                continue
            if token in {">", ">>", "<", "<<"}:
                if position + 1 < len(tokens):
                    redirect_type = "read" if token.startswith("<") else "update"
                    add(segment_index, redirect_type, tokens[position + 1], allow_bare=True)
                position += 2
                continue
            command_tokens.append(token)
            position += 1
        if not command_tokens:
            continue

        command_name = command_tokens[0].rsplit("/", 1)[-1]
        arguments = command_tokens[1:]
        if command_name in {"env", "command"}:
            while arguments and (
                arguments[0].startswith("-")
                or re.match(r"^[A-Za-z_][A-Za-z0-9_]*=", arguments[0])
            ):
                arguments.pop(0)
            if not arguments:
                continue
            command_name = arguments.pop(0).rsplit("/", 1)[-1]

        if command_name == "cp":
            operands = _shell_operands(arguments)
            for operand in operands[:-1]:
                add(segment_index, "read", operand, allow_bare=True)
            if operands:
                add(segment_index, "update", operands[-1], allow_bare=True)
            continue
        if command_name == "mv":
            operands = _shell_operands(arguments)
            if len(operands) >= 2:
                old_name = _resolve_shell_path(
                    operands[-2], scenario_root, cwd, allow_bare=True
                )
                new_name = _resolve_shell_path(
                    operands[-1], scenario_root, cwd, allow_bare=True
                )
                if old_name and new_name:
                    add(
                        segment_index,
                        "rename",
                        operands[-1],
                        allow_bare=True,
                        old_name=old_name,
                        new_name=new_name,
                    )
            continue
        if command_name in {"rm", "mkdir", "touch", "chmod"}:
            access_type = {
                "rm": "delete",
                "mkdir": "create",
                "touch": "create",
                "chmod": "update",
            }[command_name]
            for operand in _shell_operands(arguments):
                add(
                    segment_index,
                    access_type,
                    operand,
                    allow_bare=True,
                    resource_type="directory" if command_name == "mkdir" else None,
                )
            continue
        if command_name in {"perl", "sed"}:
            operands = _shell_operands(arguments, skip_values_for={"-e", "--expression"})
            has_explicit_expression = any(
                token in {"-e", "--expression"} for token in arguments
            )
            if not has_explicit_expression and operands:
                operands = operands[1:]
            access_type = (
                "update"
                if any(re.match(r"^-[^-]*i", token) for token in arguments)
                else "read"
            )
            for operand in operands:
                add(segment_index, access_type, operand, allow_bare=True)
            continue
        if command_name in {"bash", "sh", "zsh"}:
            scripts = _shell_operands(arguments, skip_values_for={"-c", "-lc"})
            if scripts:
                add(segment_index, "execute", scripts[0], allow_bare=True)
            continue
        if command_name.startswith("python"):
            if "-m" in arguments:
                module_index = arguments.index("-m")
                module_arguments = arguments[module_index + 2 :]
                for operand in _shell_operands(module_arguments):
                    add(segment_index, "read", operand, allow_bare=True)
            else:
                scripts = _shell_operands(arguments, skip_values_for={"-c"})
                if scripts:
                    add(segment_index, "execute", scripts[0], allow_bare=True)
            continue
        if command_name in {"pytest", "pdfinfo", "pdftotext"}:
            operands = _shell_operands(arguments)
            if operands:
                for operand in operands:
                    add(segment_index, "execute", operand, allow_bare=True)
            else:
                add(segment_index, "execute", ".")
            continue
        if command_name == "cmake":
            cmake_paths: list[str] = []
            for option in ("-S", "-B", "--build"):
                if option in arguments and arguments.index(option) + 1 < len(arguments):
                    cmake_paths.append(arguments[arguments.index(option) + 1])
            for operand in cmake_paths or ["."]:
                add(segment_index, "execute", operand, allow_bare=True, resource_type="directory")
            continue
        if command_name in {"make", "ninja", "ctest"}:
            add(segment_index, "execute", ".", resource_type="directory")
            continue
        if command_name in {"find", "ls", "tree"} or (
            command_name in {"rg", "fd"} and "--files" in arguments
        ):
            if command_name == "find":
                operands = []
                for argument in arguments:
                    if argument.startswith(("-", "!", "(")):
                        break
                    operands.append(argument)
            else:
                operands = _shell_operands(
                    arguments,
                    skip_values_for={"-g", "--glob", "--type", "--type-not"},
                )
            for operand in operands or ["."]:
                add(segment_index, "list", operand, allow_bare=True, resource_type="directory")
            continue
        if command_name == "git":
            git_arguments = list(arguments)
            git_cwd = cwd
            if "-C" in git_arguments:
                directory_index = git_arguments.index("-C")
                if directory_index + 1 < len(git_arguments):
                    resolved_directory = _resolve_shell_path(
                        git_arguments[directory_index + 1],
                        scenario_root,
                        cwd,
                        allow_bare=True,
                    )
                    if resolved_directory:
                        git_cwd = resolved_directory
                    del git_arguments[directory_index : directory_index + 2]
            operands = git_arguments[git_arguments.index("--") + 1 :] if "--" in git_arguments else []
            for operand in operands:
                add(
                    segment_index,
                    "read",
                    operand,
                    allow_bare=True,
                    path_cwd=git_cwd,
                )
            subcommand = next(
                (argument for argument in git_arguments if not argument.startswith("-")),
                None,
            )
            if not operands and subcommand in {"status", "diff", "log"}:
                add(
                    segment_index,
                    "list" if subcommand == "status" else "read",
                    ".",
                    resource_type="directory",
                    path_cwd=git_cwd,
                )
            continue
        if command_name in {"rg", "grep"}:
            operands = _shell_operands(
                arguments,
                skip_values_for={
                    "-e", "--regexp", "-f", "--file", "-g", "--glob",
                    "-m", "--max-count", "--type", "--type-not",
                },
            )
            path_operands = (
                operands
                if any(option in arguments for option in {"-e", "--regexp", "-f", "--file"})
                else operands[1:]
            )
            for operand in path_operands:
                add(segment_index, "read", operand, allow_bare=True)
            continue
        if command_name in {"cat", "head", "tail", "wc", "nl", "less"}:
            for operand in _shell_operands(
                arguments,
                skip_values_for={"-n", "--lines", "-c", "--bytes"},
            ):
                add(segment_index, "read", operand, allow_bare=True)
            continue

        if "/" in command_tokens[0] or command_tokens[0].startswith("."):
            add(segment_index, "execute", command_tokens[0], allow_bare=True)
            continue
        for operand in _shell_operands(arguments):
            add(segment_index, "read", operand)

    if heredoc_body is not None and any(
        segment["tokens"][0].rsplit("/", 1)[-1].startswith("python")
        for segment in segments
    ):
        for access_type, path, resource_type in _python_heredoc_accesses(heredoc_body):
            add(
                0,
                access_type,
                path,
                allow_bare=True,
                resource_type=resource_type,
            )
    return output
