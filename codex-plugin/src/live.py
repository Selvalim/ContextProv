"""Keep large rollout snapshots in one owner process, out of the model workspaces."""

import json
from data_pipeline.guide_pipeline import pipeline as guide


def write(folder, name, value):
    with (folder / (name + ".json")).open("w", encoding="utf-8") as stream:
        json.dump(value, stream, ensure_ascii=False, separators=(",", ":"), allow_nan=False)


def verify(report):
    if not report["passed"]:
        raise ValueError(str(report["errors"][:2]))


def changed_units(states):
    """Give the analyst exact native modified edges, plus both endpoint records."""
    previous = {}
    for state in states["states"]:
        current = {
            u["state_unit_id"]: u for agent in state["agents"] for u in agent["information_units"]
        }
        for link in state["links_from_previous_state"]:
            if link["relation"] == "modified":
                yield {
                    "link": link,
                    "before": [previous[uid] for uid in link["source_state_unit_ids"]],
                    "after": current[link["target_state_unit_id"]],
                }
        previous = current


class Session:
    def units(self, folder, analysis):
        normalized, manifest = guide._frozen(folder)
        print("Reconstructing states…", flush=True)
        states = guide._units(normalized, analysis)
        print("Validating states…", flush=True)
        quality = guide.validate_states(normalized, states, analysis)
        verify(quality)
        manifest.update(
            state_fingerprint=guide.state_fingerprint(states),
            stage="states",
            unit_analysis_fingerprint=guide.digest(analysis, length=32),
        )
        write(folder, "pipeline_manifest", manifest)
        write(folder, "unit_analysis", analysis)
        write(folder, "modified_links", list(changed_units(states)))
        write(folder, "quality_report", quality)
        self.normalized, self.states, self.manifest = normalized, states, manifest

    def explanations(self, folder, analysis):
        # apply_explanation_analysis checks source, native state hash and every explanation.
        normalized, states = guide.apply_explanation_analysis(self.normalized, self.states, analysis)
        if guide.operations_source_fingerprint(normalized) != self.manifest["source_fingerprint"]:
            raise ValueError("Explanations changed operation evidence")
        write(folder, "operations.provenance", normalized)
        write(folder, "explanation_analysis", analysis)
        self.normalized, self.states = normalized, states

    def actions(self, folder, analysis):
        normalized, states = self.normalized, self.states
        guide.require_valid_action_analysis(normalized, analysis)
        actions = guide.build_actions(normalized, states, analysis)
        print("Validating actions and dataset…", flush=True)
        quality = guide.validate_dataset(normalized, states, actions, analysis)
        verify(quality)
        ops = guide.project_operations(normalized, states)
        snapshots = guide.project_states(states, normalized)
        fingerprint = guide._frontend_digest({"operations": ops, "states": snapshots}, length=32)
        write(
            folder,
            "run_description",
            guide.project_description(normalized, states, "local rollout", fingerprint),
        )
        write(folder, "operations", ops)
        write(folder, "actions.provenance", actions)
        write(folder, "quality_report", quality)
        write(folder, "action_analysis", analysis)
        # The report and the diagnosis model share exactly the same unit table.
        from src.report import write_snapshots

        with (folder / "snapshots.json").open("wb") as out:
            out.write(b'{"states":')
            write_snapshots(snapshots, out)
            out.write(b"}")
        self.states = None

    def stages(self):
        return {"unit": self.units, "explanation": self.explanations, "action": self.actions}
