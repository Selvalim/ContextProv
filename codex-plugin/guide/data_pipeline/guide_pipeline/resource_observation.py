"""Qualify frozen file-read facts using recorded terminal results and probes."""
from __future__ import annotations

import re
from typing import Any

from .common import normalize_resource_name
from .shell_access import _command_segments
from .source_inventory import content_views

_TERMINAL_OUTPUT = re.compile(
    r"\A(?:Chunk ID: [^\n]+\n)?Wall time: [^\n]+\nProcess exited with code (?P<exit_code>-?\d+)\n"
    r"(?:Original token count: \d+\n)?Output:\n(?P<body>[\s\S]*)\Z"
)
_READ_COMMANDS = {"cat", "sed", "head", "tail", "wc", "nl", "less", "rg", "grep", "awk"}


def _literal_fallback(tokens: list[str]) -> str | None:
    if any("$" in token or "`" in token for token in tokens):
        return None
    if tokens in (["true"], [":"]):
        return ""
    if len(tokens) == 2 and tokens[0] == "printf" and "%" not in tokens[1]:
        # Only these literal escapes are admitted; this never executes shell code.
        value = tokens[1]
        if re.search(r"\\(?![nrt\\])", value):
            return None
        return re.sub(r"\\([nrt\\])", lambda match: {"n": "\n", "r": "\r", "t": "\t", "\\": "\\"}[match[1]], value)
    if len(tokens) >= 2 and tokens[0] == "echo" and not tokens[1].startswith("-") and not any("\\" in token for token in tokens[1:]):
        return " ".join(tokens[1:]) + "\n"
    return None


def unavailable_file_read_reason(operation: dict[str, Any], access: dict[str, Any]) -> str | None:
    """A completed compound command need not have read its tested file.

    This does not mutate normalized accesses. A frozen operation's completed
    status cannot confirm inferred reads when its actual terminal result says
    the command failed. Individually completed accesses of a correctly marked
    failed operation retain their separately established completion evidence.
    Metadata-only probes and ambiguous guarded reads also cannot admit files.
    """
    if access.get("access_type") != "read" or access.get("resource_type") != "file":
        return None
    views = [view for item in operation["output"] for view in content_views(item)]
    if operation.get("operation_subtype") == "exec_command" and operation.get("status") == "completed":
        for view in views:
            result = _TERMINAL_OUTPUT.fullmatch(view.text)
            if result is not None and int(result["exit_code"]) != 0:
                return (
                    f"The terminal result reports exit code {result['exit_code']} despite the frozen completed status; "
                    "the inferred file read is not independently confirmed."
                )
    command = (access.get("detail") or {}).get("command")
    if not isinstance(command, str):
        return None
    segments = _command_segments(command)
    resource = access["resource_name"]
    probes = []
    metadata_predicates = []
    readers = []
    for index, segment in enumerate(segments):
        tokens = segment["tokens"]
        name = tokens[0].rsplit("/", 1)[-1]
        operands = tokens[1:-1] if name == "[" and tokens[-1] == "]" else tokens[1:]
        if name in {"test", "["} and len(operands) == 2 and operands[0] in {"-e", "-f", "-r", "-s"}:
            metadata_predicates.append(index)
            if normalize_resource_name(operands[1]) == resource:
                probes.append(index)
        elif name in _READ_COMMANDS and any(normalize_resource_name(token) == resource for token in operands):
            readers.append(index)
    if not probes:
        return None
    if not readers:
        return "The command only tests file metadata; it does not return a file read."
    fallbacks = [segment for index, segment in enumerate(segments) if index > min(probes) and segment["connector_before"] == "||"]
    if not fallbacks:
        return None
    # A single recorded terminal body and one literal final alternative are
    # required to distinguish the observed read body from that alternative.
    if len(views) != 1 or len(fallbacks) != 1 or fallbacks[0] is not segments[-1]:
        return "The guarded read has no independently attributable terminal result."
    if len(readers) != 1 or any(index not in metadata_predicates and index != readers[0] for index in range(len(segments) - 1)):
        return "Other commands may have produced the guarded read's combined terminal output."
    fallback = _literal_fallback(fallbacks[0]["tokens"])
    result = _TERMINAL_OUTPUT.fullmatch(views[0].text)
    if fallback is None or result is None or int(result["exit_code"]) != 0:
        return "The guarded read result cannot be distinguished from its shell alternative."
    body = result["body"]
    if not body.strip() or (fallback and body.rstrip().endswith(fallback.rstrip())):
        return "The guarded read returned no file body or its alternative output."
    return None
