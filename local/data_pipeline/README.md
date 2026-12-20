# data_pipeline

Deterministic code that turns a recorded trace into context provenance data. It makes no LLM calls. The `analysis-v0.14` workflow imports it (`b2_reconstruct.py`, `b3_explanations.py`, `b4_materialize.py`, `bootstrap_run.py`).

| Path | What it is |
| --- | --- |
| [`provenance_pipeline/`](provenance_pipeline/README.md) | The shared pipeline for Codex and HyperAgent traces: normalization, source inventory, state reconstruction, validation and frontend projection. Its file-format contracts are in `provenance_pipeline/contracts/` |
| [`hyperagent_adapter/`](hyperagent_adapter/README.md) | Reads a recorded HyperAgent run and normalizes it into the same operation format |
| `cli/` | Command-line entry points of the pipeline: `build_guide_dataset.py`, `materialize_guide_units.py`, `materialize_guide_explanations.py`, and `check_guide_publication.py`. The v0.14 workflow calls the package functions directly and does not use these |
| `validators/` | Structural checkers for `unit_analysis.json`, `explanation_analysis.json` and `action_analysis.json`. Run from the repository root with the project interpreter: `uv run --locked python data_pipeline/validators/check-unit-analysis.py --help` |
