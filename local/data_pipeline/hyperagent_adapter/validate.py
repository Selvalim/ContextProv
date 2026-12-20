"""Verify normalized evidence against the loaded recording, not generated claims."""
from __future__ import annotations

from typing import Any

from .bundle import HyperAgentBundle
from .resources import batch_status, bind_resource_evidence, parse_calls, resource_accesses
from .types import BundlePath, HyperAgentTraceError, SourceRef


def _ref(value: dict[str, Any]) -> SourceRef:
    return SourceRef(BundlePath.parse(value["path"]), value["pointer"], value["line"])


def validate_source_evidence(normalized: dict[str, Any], bundle: HyperAgentBundle) -> None:
    files = {item["path"]: item["sha256"] for item in normalized["source"]["files"]}
    if files != bundle.fingerprints:
        raise HyperAgentTraceError("Recorded source fingerprints no longer match the bundle")
    for operation in normalized["operations"]:
        references = [*operation["evidence"]["refs"], *operation["attribution"]["evidence_refs"]]
        for item in [*operation["input"], *operation["output"]]:
            ref = _ref(item["evidence_ref"])
            try:
                original = bundle.resolve(ref)
            except (KeyError, IndexError, ValueError) as error:
                raise HyperAgentTraceError(f"Unresolvable evidence: {ref.locator}") from error
            exclusions = item.get("source_field_exclusions")
            expected = {key: value for key, value in original.items() if key not in exclusions} if exclusions is not None else original
            if item["content"] != expected:
                raise HyperAgentTraceError(f"{item['content_id']} does not preserve {ref.locator}")
            if "publication_evidence" in item:
                references.append(item["publication_evidence"])
                published = bundle.resolve(_ref(item["publication_evidence"]))
                content = item["content"]
                body = content["message"].get("content") if isinstance(content, dict) and isinstance(content.get("message"), dict) else content
                if body != published.get("content"):
                    raise HyperAgentTraceError(f"{item['content_id']}: publication differs from recorded content")
        for reference in references:
            ref = _ref(reference)
            try:
                bundle.resolve(ref)
            except (KeyError, IndexError, ValueError) as error:
                raise HyperAgentTraceError(f"Unresolvable evidence: {ref.locator}") from error
        if operation["operation_subtype"] == "interpreter_batch":
            original_input = bundle.resolve(_ref(operation["input"][0]["evidence_ref"]))
            original_output = bundle.resolve(_ref(operation["output"][0]["evidence_ref"]))
            calls, blocks = parse_calls(original_input)
            if calls != operation["execution_batch"]["candidate_calls"] or blocks != operation["execution_batch"]["code_blocks"]:
                raise HyperAgentTraceError(f"{operation['operation_id']}: candidate code differs from recorded input")
            accesses, _ = resource_accesses(calls, original_output, bundle.manifest.get("repository"))
            effects = bind_resource_evidence(operation, accesses)
            if accesses != operation["external_accesses"] or effects != operation["effects"]:
                raise HyperAgentTraceError(f"{operation['operation_id']}: resource effects lack matching execution evidence")
            status, failure = batch_status(original_output)
            if (status, failure) != (operation["status"], operation["failure"]):
                raise HyperAgentTraceError(f"{operation['operation_id']}: status differs from Interpreter observation")
        elif operation["external_accesses"] or operation["effects"]:
            raise HyperAgentTraceError(f"{operation['operation_id']}: unsupported effects outside an Interpreter batch")
    for observation in normalized.get("communication_observations", []):
        try:
            publication = bundle.resolve(_ref(observation["source"]))
            consumed = bundle.resolve(_ref(observation["input_source"]))
        except (KeyError, IndexError, ValueError) as error:
            raise HyperAgentTraceError("Unresolvable communication evidence") from error
        if (publication.get("name"), publication.get("content")) != (consumed.get("name"), consumed.get("content")):
            raise HyperAgentTraceError("Publication does not match its observed input occurrence")
