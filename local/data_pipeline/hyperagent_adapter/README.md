# HyperAgent Guide importer

This package implements the source-specific boundary for the shared [provenance pipeline](../provenance_pipeline/README.md).
It reads recordings only and never imports or executes HyperAgent harness code or code from messages.

- `types.py` defines validated recorded agent identities, bundle paths, source references, and observation enums.
- `bundle.py` reads confined flat source files, preserves exact-byte fingerprints and JSONL line positions, and reports recoverable final truncation.
- `reconcile.py` aligns occurrences, agents, invocation/summary scopes, publication evidence, and observed Interpreter batches.
- `resources.py` statically parses candidate calls and matches explicit results to resource accesses and modifications.
- `normalize.py` emits native operations, source metadata, supported ordering dependencies, and a coverage report.
- `validate.py` resolves source references, checks exact payload preservation, and recomputes candidate calls, batch status, and resource effects against recorded evidence.

The public entry points are `HyperAgentBundle.load(Path)` and `normalize_hyperagent(bundle)`.
The shared dispatch validates raw evidence and binds coverage to the normalized source fingerprint before stage validation.
Use `data_pipeline/cli/build_guide_dataset.py --source-format hyperagent --stop-after-operations`, then supply explicit reviewed unit analysis to `data_pipeline/cli/materialize_guide_units.py`.
The evidence rules (`docs/adapters/hyperagent-trace-adapter.md`) and the worked example (`data/examples/hyperagent-sessionizer-luna/`) are not in this branch.
