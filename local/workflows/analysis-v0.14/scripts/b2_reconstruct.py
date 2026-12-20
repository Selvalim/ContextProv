#!/usr/bin/env python3
"""Stage B2 deterministic state & derivation reconstruction + `.zst` archival (`analysis-v0.14`).

Steps executed deterministically:
1. Validate `output/unit_analysis.json` against `input/{source_inventory.json, operations.provenance.json}`.
2. Build `output/derivation_analysis.json` (`derivation-analysis-v0.1`) and `eval/b2_derivation_skips.json` from `output/links.json`.
3. Materialize `output/guide/{context_states.json, operations.json, run_description.json, states.provenance.json, quality_report.json, pipeline_manifest.json}`.
4. Write compact `output/state_references.json`.
5. Compress `output/guide/states.provenance.json` into `output/guide/states.provenance.json.zst` (`3.12`) unless `--keep-uncompressed` is set.

Usage:
  python3 workflows/analysis-v0.14/scripts/b2_reconstruct.py <run_root> [--keep-uncompressed]
  python3 workflows/analysis-v0.14/scripts/b2_reconstruct.py <run_root> --archive-only
  python3 workflows/analysis-v0.14/scripts/b2_reconstruct.py <run_root> --unpack-states
"""
from __future__ import annotations

import argparse
import gzip
import shutil
import subprocess
import sys
from collections import defaultdict
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from common import REPO_ROOT, SEG_ID, Ctx, dump_json, load_json, sha256_file  # noqa: E402

sys.path.insert(0, str(REPO_ROOT))
from data_pipeline.provenance_pipeline import materialize_guide_units  # noqa: E402
from data_pipeline.provenance_pipeline.derivation_analysis import SCHEMA as DERIV_SCHEMA, unit_analysis_fingerprint  # noqa: E402
from data_pipeline.provenance_pipeline.unit_analysis import require_valid_unit_analysis  # noqa: E402


def find_zstd() -> str | None:
    for cand in (shutil.which("zstd"), "/opt/homebrew/bin/zstd", "/usr/local/bin/zstd"):
        if cand and Path(cand).is_file():
            return cand
    return None


def archive_states(guide_dir: Path) -> dict:
    raw = guide_dir / "states.provenance.json"
    if not raw.is_file():
        raise FileNotFoundError(f"missing {raw} to archive")
    raw_sha = sha256_file(raw)
    raw_bytes = raw.stat().st_size
    zstd_bin = find_zstd()
    if zstd_bin:
        dest = guide_dir / "states.provenance.json.zst"
        subprocess.run([zstd_bin, "-9", "-f", "--rm", str(raw), "-o", str(dest)], check=True)
        fmt = "zstd"
    else:
        dest = guide_dir / "states.provenance.json.gz"
        with raw.open("rb") as f_in, gzip.open(dest, "wb", compresslevel=6) as f_out:
            shutil.copyfileobj(f_in, f_out)
        raw.unlink()
        fmt = "gzip"
    meta = {
        "format": fmt,
        "archive_file": dest.name,
        "archive_bytes": dest.stat().st_size,
        "archive_sha256": sha256_file(dest),
        "uncompressed_bytes": raw_bytes,
        "uncompressed_sha256": raw_sha,
    }
    dump_json(guide_dir / "b2_archive_manifest.json", meta, indent=2)
    print(f"Archived states.provenance.json ({raw_bytes / 1e6:.1f} MB) -> {dest.name} ({meta['archive_bytes'] / 1e6:.1f} MB)")
    return meta


def unpack_states(guide_dir: Path) -> Path:
    raw = guide_dir / "states.provenance.json"
    if raw.is_file():
        return raw
    zst = guide_dir / "states.provenance.json.zst"
    gz = guide_dir / "states.provenance.json.gz"
    if zst.is_file():
        zstd_bin = find_zstd()
        if not zstd_bin:
            raise RuntimeError("zstd binary required to unpack states.provenance.json.zst")
        subprocess.run([zstd_bin, "-d", "-f", "-k", str(zst), "-o", str(raw)], check=True)
        return raw
    if gz.is_file():
        with gzip.open(gz, "rb") as f_in, raw.open("wb") as f_out:
            shutil.copyfileobj(f_in, f_out)
        return raw
    raise FileNotFoundError(f"no states.provenance.json(.zst|.gz) found in {guide_dir}")


def build_derivations(root: Path) -> dict:
    ctx = Ctx(root)
    analysis = load_json(root / "output/unit_analysis.json")
    sidecar = load_json(root / "output/links.json")
    operations = {op["operation_id"]: op for op in load_json(root / "input/operations.provenance.json")["operations"]}
    links = {row["id"]: row for row in sidecar["links"]}
    carves = sidecar.get("carves", {})
    # A delivered text can have several JSON copies (the harness wrapper and the follow-up call that sent it).
    copies_of: dict[str, list[str]] = defaultdict(list)
    for wrapper, decoded in ctx.index["twins"].items():
        copies_of[decoded].append(wrapper)

    parts: dict[str, list[tuple[int, int, str, str]]] = defaultdict(list)
    for unit in analysis["units"]:
        if unit["semantic_key"].endswith(".history"):
            continue
        for version in unit["versions"]:
            for variant in version["variants"]:
                for part in variant["parts"]:
                    parts[part["source_id"]].append((part["start"], part["end"], unit["semantic_key"], version["version_id"]))

    def identities(short: str, span: tuple[int, int] | None) -> list[tuple[str, str]]:
        sid = ctx.units[short]["source_id"]
        hits: list[tuple[str, str]] = []
        for s, e, key, version in parts[sid]:
            if span is None or (s < span[1] and span[0] < e):
                if (key, version) not in hits:
                    hits.append((key, version))
        return hits

    def node_identities(node: str) -> list[tuple[str, str]]:
        if SEG_ID.match(node) and node in links:
            row = links[node]
            return identities(row["source"], tuple(row["span"]))
        if "@whole" in node:
            return identities(node.split("@")[0], None)
        if ".c" in node:
            short, k = node.split(".c")
            s, e = carves[short][int(k) - 1]
            return identities(short, (s, e))
        return []

    op_order = {oid: i for i, oid in enumerate(operations)}

    def producer(short: str) -> tuple[str, str] | None:
        hits = []
        for candidate in (short, *copies_of.get(short, [])):
            for occ in ctx.by_sid[ctx.units[candidate]["source_id"]]["occurrences"]:
                op = operations[occ["operation_id"]]
                if occ["location"] == "output" and op["operation_type"] == "model_call" and op["actor"]["agent_id"] == occ["agent_id"]:
                    hits.append((op_order[occ["operation_id"]], occ["operation_id"], occ["agent_id"]))
            # A text recorded only where later calls read it (HyperAgent) has no output occurrence; Stage B1 names the
            # model call that wrote it (`written_at` in work/packets/index.json).
            written = ctx.units[candidate].get("written_at")
            if written:
                agent, oid = written
                op = operations[oid]
                if op["operation_type"] == "model_call" and op["actor"]["agent_id"] == agent:
                    hits.append((op_order[oid], oid, agent))
        return min(hits)[1:] if hits else None

    def input_nodes(node: str, made_by: tuple[str, str], seen: set[str]) -> tuple[list[str], list[str]]:
        if node in seen:
            return [], []
        seen.add(node)
        if SEG_ID.match(node) and node in links and producer(links[node]["source"]) == made_by:
            nodes, via = [], [node]
            for child in links[node].get("resolved") or []:
                n, v = input_nodes(child, made_by, seen)
                nodes += n
                via += v
            return nodes, via
        return [node], []

    revisions, derivations, skipped = [], [], defaultdict(list)
    seen_revisions = set()
    for sid, row in links.items():
        relation = row["effective_relation"]
        if relation not in {"revises", "derives"}:
            continue
        target = identities(row["source"], tuple(row["span"]))
        if len(target) != 1:
            skipped["target identity ambiguous"].append(sid)
            continue
        key, version = target[0]
        if relation == "revises":
            if (key, version) not in seen_revisions and row.get("change"):
                seen_revisions.add((key, version))
                revisions.append({"semantic_key": key, "version_id": version, "change": row["change"], "evidence": sid})
            continue
        made_by = producer(row["source"])
        if made_by is None:
            skipped["no producing model call (user/harness text)"].append(sid)
            continue
        sources_out: list[tuple[str, str]] = []
        via: list[str] = []
        for cited in row.get("resolved") or []:
            nodes, through = input_nodes(cited, made_by, {sid})
            via += [v for v in through if v not in via]
            for ref in (r for node in nodes for r in node_identities(node)):
                if ref != (key, version) and ref not in sources_out:
                    sources_out.append(ref)
        if not sources_out:
            skipped["no resolvable source identity"].append(sid)
            continue
        derivations.append(
            {
                "operation_id": made_by[0],
                "agent_id": made_by[1],
                "target": {"semantic_key": key, "version_id": version},
                "sources": [{"semantic_key": k, "version_id": v} for k, v in sources_out],
                "transform": "infer",
                "evidence": sid,
                "rationale": f"{row['title']} (v0.14 attribution: derives from {', '.join(row['cited'])[:300]}"
                + (f"; same-message sources followed through {', '.join(via)}" if via else "")
                + ")",
            }
        )
    document = {
        "schema_version": DERIV_SCHEMA,
        "run_id": analysis["run_id"],
        "unit_analysis_fingerprint": unit_analysis_fingerprint(analysis),
        "revisions": revisions,
        "derivations": derivations,
    }
    dump_json(root / "output/derivation_analysis.json", document, indent=1)
    dump_json(
        root / "eval/b2_derivation_skips.json",
        {
            "revisions": len(revisions),
            "derivations": len(derivations),
            "skipped": dict(skipped),
            "meaning": "Attribution links retained in output/links.json that cannot become model-input-to-output derivation edges; no semantic labels were changed.",
        },
        indent=2,
    )
    print(f"revisions={len(revisions)} derivations={len(derivations)}")
    for reason, ids in skipped.items():
        print(f"  skipped {len(ids)}: {reason} ({', '.join(ids[:8])}{'...' if len(ids) > 8 else ''})")
    return document


def write_state_references(root: Path, states_doc: dict) -> None:
    refs = []
    for st in states_doc.get("states", []):
        refs.append(
            {
                "state_id": st["state_id"],
                "state_index": st.get("state_index"),
                "after_operation_id": st.get("after_operation_id"),
                "before_operation_id": st.get("before_operation_id"),
                "agents": [
                    {
                        "agent_id": ag["agent_id"],
                        "unit_ids": [u["state_unit_id"] for u in ag.get("information_units", [])],
                    }
                    for ag in st.get("agents", [])
                ],
                "links_from_previous_state": [
                    {
                        "link_id": ln["link_id"],
                        "relation": ln.get("relation"),
                        "operation_id": ln.get("operation_id"),
                        "source_state_unit_ids": ln.get("source_state_unit_ids", []),
                        "target_state_unit_id": ln.get("target_state_unit_id"),
                    }
                    for ln in st.get("links_from_previous_state", [])
                ],
            }
        )
    dump_json(root / "output/state_references.json", {"run_id": states_doc.get("run_id"), "states": refs}, indent=1)


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("root", type=Path)
    mode = ap.add_mutually_exclusive_group()
    mode.add_argument("--keep-uncompressed", action="store_true", help="Keep uncompressed states.provenance.json (e.g. immediately before Stage B3).")
    mode.add_argument("--archive-only", action="store_true", help="Compress existing output/guide/states.provenance.json into .zst.")
    mode.add_argument("--unpack-states", action="store_true", help="Decompress states.provenance.json(.zst|.gz) to states.provenance.json.")
    args = ap.parse_args()

    root = args.root.resolve()
    guide = root / "output/guide"
    if args.archive_only:
        archive_states(guide)
        return 0
    if args.unpack_states:
        out = unpack_states(guide)
        print(f"Unpacked {out}")
        return 0

    inv = load_json(root / "input/source_inventory.json")
    norm = load_json(root / "input/operations.provenance.json")
    analysis = load_json(root / "output/unit_analysis.json")
    require_valid_unit_analysis(norm, analysis, inv)
    print("Validated output/unit_analysis.json (0 errors).")

    if guide.exists() and any(guide.iterdir()):
        raise SystemExit(f"refusing to overwrite non-empty {guide}; remove it explicitly before re-running B2")
    derivations = build_derivations(root)
    guide.mkdir(parents=True, exist_ok=True)
    for name in ("operations.provenance.json", "operations.normalized.jsonl", "source_inventory.json"):
        shutil.copy2(root / "input" / name, guide / name)
    manifest_src = root / "input/pipeline_manifest.json"
    manifest = (
        load_json(manifest_src)
        if manifest_src.is_file()
        else {
            "schema_version": "guide-pipeline-manifest-v0.4",
            "run_id": inv["run_id"],
            "trace_root": str(root / "input"),
            "output_root": str(guide),
            "source_fingerprint": inv["source_fingerprint"],
            "inventory_fingerprint": inv["inventory_fingerprint"],
            "source_format": "codex",
        }
    )
    manifest.update(
        stage="operations",
        guide_outputs=["operations.provenance.json", "operations.normalized.jsonl", "source_inventory.json"],
        frontend_outputs=[],
    )
    dump_json(guide / "pipeline_manifest.json", manifest, indent=2)

    mat_manifest = materialize_guide_units(
        guide.resolve(),
        analysis,
        analysis_path=(root / "output/unit_analysis.json").resolve(),
        derivation_analysis=derivations,
    )
    print(f"Materialized {mat_manifest['counts']['state_count']} states into {guide}.")
    states_doc = load_json(guide / "states.provenance.json")
    write_state_references(root, states_doc)
    if not args.keep_uncompressed:
        archive_states(guide)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
