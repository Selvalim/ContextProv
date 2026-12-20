import { DiagnosticTagContent } from "./DiagnosticTagContent";
import { formatRoleLabels } from "../visualEncoding";
import { DiagnosticNodeContent } from "./DiagnosticNodeContent";
import { diagnosticNodeTooltip } from "./DiagnosticMetadataTooltip";
import { diagnosticSelectionTargets } from "../diagnosisSelection";
import type { ContextUnitHighlightTarget } from "../contextUnitProvenance";
import { useEffect, useId, useMemo, useState, type ReactNode } from "react";
import {
  buildContradictionConflictProvenance,
  contradictionPoolLabel,
  layoutContradictionConflictProvenance,
} from "../diagnosisContradiction";
import type { ContradictionDiagnosticEvaluation } from "../diagnosisEvaluationTypes";
import { diagnosticLineageNodeFrame } from "../diagnosisLineage";
import type { ContextRole, ProvenanceDataset } from "../provenanceTypes";

const compact = (value: string, limit: number) => {
  const normalized = value.replace(/\s+/g, " ").trim();
  return normalized.length > limit
    ? `${normalized.slice(0, limit - 1).trimEnd()}…`
    : normalized;
};

const nodeTypeLabel = (type: string) =>
  type === "operation" ? "Operation" : type === "origin" ? "Source" : "Unit";

export function ContradictionEvaluationDetail({
  data,
  evaluation,
  roleColors,
  children,
  onSelectProvenanceUnits,
}: {
  data: ProvenanceDataset;
  evaluation: ContradictionDiagnosticEvaluation;
  roleColors: Record<ContextRole, string>;
  children: ReactNode;
  onSelectProvenanceUnits?: (units: readonly ContextUnitHighlightTarget[]) => void;
}) {
  const [selectedConflictIndex, setSelectedConflictIndex] = useState(0);
  useEffect(() => setSelectedConflictIndex(0), [evaluation.evaluationId]);
  const selectedConflict =
    evaluation.result.conflicts[selectedConflictIndex] ?? evaluation.result.conflicts[0];
  const provenance = useMemo(
    () => selectedConflict
      ? buildContradictionConflictProvenance(data, selectedConflict)
      : undefined,
    [data, selectedConflict],
  );
  const layout = useMemo(
    () => provenance ? layoutContradictionConflictProvenance(provenance) : undefined,
    [provenance],
  );
  const markerId = `contradiction-arrow-${useId().replace(/:/g, "")}`;
  const targetIds = new Set(provenance?.targetNodeIds ?? []);

  if (!selectedConflict || !provenance || !layout) return <>{children}</>;
  return (
    <div
      className="diagnosis-redundancy-detail diagnosis-contradiction-detail"
      data-evaluation-id={evaluation.evaluationId}
    >
      {children}
      <div
        className="diagnosis-redundancy-groups diagnosis-contradiction-groups diagnosis-unified-tags"
        role="tablist"
        aria-label="Contradiction conflicts"
      >
        {evaluation.result.conflicts.map((conflict, index) => (
          <button
            key={conflict.conflictId}
            type="button"
            role="tab"
            aria-selected={index === selectedConflictIndex}
            className={index === selectedConflictIndex ? "is-selected" : undefined}
            data-contradiction-conflict-id={conflict.conflictId}
            onClick={() => {
              setSelectedConflictIndex(index);
              onSelectProvenanceUnits?.(diagnosticSelectionTargets(
                data,
                conflict.units.map(unit => ({ unit, pool: conflict.pool })),
              ));
            }}
            title={`${conflict.conflictId}\n${contradictionPoolLabel(conflict.pool)}\n${conflict.explanation}`}
          >
            <DiagnosticTagContent index={index + 1} title={`Conflict · ${conflict.units.length} units`} detail={contradictionPoolLabel(conflict.pool)} />
          </button>
        ))}
      </div>
      <p className="diagnosis-redundancy-explanation diagnosis-contradiction-explanation">
        {formatRoleLabels(selectedConflict.explanation)}
      </p>
      <div className="diagnosis-lineage-canvas diagnosis-redundancy-canvas diagnosis-contradiction-canvas">
        <svg
          viewBox={`0 0 ${layout.graphWidth} ${layout.graphHeight}`}
          width={layout.graphWidth}
          height={layout.graphHeight}
          role="img"
          aria-label={`Merged provenance for contradiction ${selectedConflict.conflictId}`}
        >
          <defs>
            <marker id={markerId} markerWidth="6" markerHeight="6" refX="5" refY="3" orient="auto">
              <path d="M0,0 L6,3 L0,6 Z" />
            </marker>
          </defs>
          <text x="16" y="15" className="diagnosis-lineage-direction">SOURCE</text>
          <text
            x={layout.graphWidth - 16}
            y="15"
            textAnchor="end"
            className="diagnosis-lineage-direction is-contradiction-target"
          >
            CONFLICTING UNITS
          </text>
          <g className="diagnosis-lineage-links" fill="none">
            {provenance.links.map((link) => {
              const route = layout.edgeRoutes.get(link.linkId);
              if (!route) return null;
              const label = [link.operationId, link.label].filter(Boolean).join(" · ");
              return (
                <g key={link.linkId}>
                  <path
                    d={route.path}
                    markerEnd={`url(#${markerId})`}
                  >
                    <title>{[
                      label,
                      link.evidence,
                      link.sourceField,
                    ].filter(Boolean).join(" · ")}</title>
                  </path>
                  <text
                    x={route.labelX}
                    y={route.labelY + 3}
                    textAnchor="middle"
                  >
                    {compact(label, 22)}
                  </text>
                </g>
              );
            })}
          </g>
          <g className="diagnosis-lineage-nodes">
            {[...layout.positions.values()].map((position) => {
              const { node } = position;
              const { x, y, width, height } = diagnosticLineageNodeFrame(position);
              if (node.type === "operation") return (
                <g {...diagnosticNodeTooltip(node)} key={node.nodeId} className="diagnosis-lineage-node is-operation"><DiagnosticNodeContent node={node} x={x} y={y} width={width} height={height} /></g>
              );
              const unitClass = node.unit
                ? ` is-${node.unit.type.replaceAll("_", "-")}`
                : "";
              return (
                <g
                  {...diagnosticNodeTooltip(node)}
                  key={node.nodeId}
                  className={`diagnosis-lineage-node is-${node.type}${unitClass}${
                    targetIds.has(node.nodeId) ? " is-contradiction-target" : ""
                  }`}
                >
                  <rect
                    x={x}
                    y={y}
                    width={width}
                    height={height}
                    rx="4"
                    fill={node.role ? roleColors[node.role] : "#80939C"}
                  >
                    {node.type === "origin" && <title>{`${node.label}\n${node.meta}\n${node.detail}`}</title>}
                  </rect>
                  <DiagnosticNodeContent node={node} x={x} y={y} width={width} height={height} />
                </g>
              );
            })}
          </g>
        </svg>
      </div>
    </div>
  );
}
