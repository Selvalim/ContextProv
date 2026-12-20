"""Display qualifications for resource activity; never change admission facts."""
from __future__ import annotations

from enum import Enum
from typing import Any

from .resource_observation import unavailable_file_read_reason
from .shell_access import _command_segments, _extract_heredoc, classify_command_access


class ReadDisplay(Enum):
    CONTENT = "content"
    METADATA = "metadata"
    INDIRECT = "indirect"
    LISTING = "listing"
    VALIDATION = "validation"
    UNAVAILABLE_RESULT = "unavailable_result"
    UNCONFIRMED = "unconfirmed"


def read_display(operation: dict[str, Any], access: dict[str, Any]) -> ReadDisplay:
    """Keep command semantics separate from a frozen completed read access.

    The existing shell classifier supplies operand bindings and segment indexes;
    filenames and terminal prose are never used to guess a command's purpose.
    A counter in the same pipeline returns metadata, even if cat reads its input.
    A copy reads bytes for another file without exposing them to the agent.
    This is a bounded qualification, not a general shell execution interpreter.
    """
    detail = access.get("detail") or {}
    if detail.get("result_available") is False:
        return ReadDisplay.UNAVAILABLE_RESULT
    if access.get("access_type") == "list":
        return ReadDisplay.LISTING
    if unavailable_file_read_reason(operation, access) is not None:
        return ReadDisplay.UNCONFIRMED
    command = detail.get("command")
    if operation.get("operation_subtype") != "exec_command" or not isinstance(command, str):
        return ReadDisplay.CONTENT
    shell_command, _ = _extract_heredoc(command)
    segments = _command_segments(shell_command)
    bindings = [
        candidate for candidate in classify_command_access(command, None)
        if candidate["access_type"] == "read"
    ]
    observations = []
    for binding in bindings:
        index = binding["segment_index"]
        tokens = segments[index]["tokens"]
        name = tokens[0].rsplit("/", 1)[-1]
        end = index + 1
        while end < len(segments) and segments[end]["connector_before"] == "|":
            end += 1
        pipeline_names = {segment["tokens"][0].rsplit("/", 1)[-1] for segment in segments[index:end]}
        if "wc" in pipeline_names:
            kind = ReadDisplay.METADATA
        elif name == "git" and tokens[1:2] == ["status"]:
            kind = ReadDisplay.METADATA
        elif name.startswith("python") and tokens[1:3] == ["-m", "json.tool"] and any(
            tokens[position:position + 2] == [">", "/dev/null"]
            for position in range(len(tokens) - 1)
        ):
            kind = ReadDisplay.VALIDATION
        elif name == "cp":
            kind = ReadDisplay.INDIRECT
        else:
            kind = ReadDisplay.CONTENT
        observations.append((binding["resource_name"], kind))
    matching = [kind for name, kind in observations if name == access["resource_name"]]
    if not matching and observations:
        # Frozen paths may be scenario-relative while the command contains a
        # longer path. Qualify only when every read binding has the same kind;
        # never select a binding by suffix or filename resemblance.
        kinds = {kind for _, kind in observations}
        if len(kinds) == 1:
            return next(iter(kinds))
    # Another actual content read of this resource still supplies inspection
    # evidence. With no resolvable binding retain the existing read qualification.
    if not matching or ReadDisplay.CONTENT in matching:
        return ReadDisplay.CONTENT
    for kind in (ReadDisplay.METADATA, ReadDisplay.VALIDATION, ReadDisplay.INDIRECT):
        if kind in matching:
            return kind
    return ReadDisplay.CONTENT
