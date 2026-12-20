import { DiagnosticTagContent } from "./DiagnosticTagContent";
import { formatRoleLabels } from "../visualEncoding";
import { DiagnosticNodeContent } from "./DiagnosticNodeContent";
import type { ContextUnitHighlightTarget } from "../contextUnitProvenance";
import { diagnosticNodeTooltip } from "./DiagnosticMetadataTooltip";
import { useEffect, useId, useMemo, useState, type ReactNode } from "react";
import {
  buildRedundancyUnitPathProvenance as buildRedundancyGroupProvenance,
  redundancyEvidenceCountLabel,
  layoutRedundancyGroupProvenance,
  redundancyPoolLabel,
  redundancySelectionTargets,
} from "../diagnosisRedundancy";
import { diagnosticLineageNodeFrame } from "../diagnosisLineage";
import type { RedundancyDiagnosticEvaluation } from "../diagnosisEvaluationTypes";
import type { ContextRole, ProvenanceDataset } from "../provenanceTypes";

const compact = (value: string, limit: number) => {
  const normalized = value.replace(/\s+/g, " ").trim();
  return normalized.length > limit ? `${normalized.slice(0, limit - 1).trimEnd()}…` : normalized;
};

const nodeTypeLabel = (type: string) => type === "operation" ? "Operation" : type === "origin" ? "Source" : "Unit";

export function RedundancyEvaluationDetail({
  data,
  evaluation,
  roleColors,
  children,
  onSelectProvenanceUnits,
}: {
  data: ProvenanceDataset;
  evaluation: RedundancyDiagnosticEvaluation;
  roleColors: Record<ContextRole, string>;
  children: ReactNode;
  onSelectProvenanceUnits?: (units: readonly ContextUnitHighlightTarget[]) => void;
}) {
  const [selectedGroupIndex, setSelectedGroupIndex] = useState(0);
  useEffect(() => setSelectedGroupIndex(0), [evaluation.evaluationId]);
  const selectedGroup = evaluation.result.groups[selectedGroupIndex] ?? evaluation.result.groups[0];
  const provenance = useMemo(
    () => selectedGroup ? buildRedundancyGroupProvenance(data, selectedGroup) : undefined,
    [data, selectedGroup],
  );
  const layout = useMemo(
    () => provenance ? layoutRedundancyGroupProvenance(provenance) : undefined,
    [provenance],
  );
  const markerId = `redundancy-arrow-${useId().replace(/:/g, "")}`;
  const targetIds = new Set(provenance?.targetNodeIds ?? []);

  if (!selectedGroup || !provenance || !layout) return <>{children}</>;
  return (
    <div className="diagnosis-redundancy-detail" data-evaluation-id={evaluation.evaluationId}>
      {children}
      <div className="diagnosis-redundancy-groups diagnosis-redundancy-issue-tags diagnosis-unified-tags" role="tablist" aria-label="Redundant groups">
        {evaluation.result.groups.map((group, index) => (
          <button
            key={group.groupId}
            type="button"
            role="tab"
            aria-selected={index === selectedGroupIndex}
            className={index === selectedGroupIndex ? "is-selected" : undefined}
            data-redundancy-group-id={group.groupId}
            onClick={() => {
              setSelectedGroupIndex(index);
              onSelectProvenanceUnits?.(redundancySelectionTargets(data, group));
            }}
            title={`${group.groupId}\n${redundancyPoolLabel(group.pool)}\n${formatRoleLabels(group.explanation ?? "")}`}
          >
            <DiagnosticTagContent index={index + 1} title={`Redundant · ${redundancyEvidenceCountLabel(group)}`} detail={redundancyPoolLabel(group.pool)} />
          </button>
        ))}
      </div>
      <p className="diagnosis-redundancy-explanation">{formatRoleLabels(selectedGroup.explanation ?? "")}</p>
      <div className="diagnosis-lineage-canvas diagnosis-redundancy-canvas">
        <svg viewBox={`0 0 ${layout.graphWidth} ${layout.graphHeight}`}
          width={layout.graphWidth} height={layout.graphHeight} role="img"
          aria-label={`Merged provenance for redundant group ${selectedGroup.groupId}`}>
          <defs>
            <marker id={markerId} markerWidth="6" markerHeight="6" refX="5" refY="3" orient="auto">
              <path d="M0,0 L6,3 L0,6 Z" />
            </marker>
          </defs>
          <text x="16" y="15" className="diagnosis-lineage-direction">SOURCE</text>
          <text x={layout.graphWidth - 16} y="15" textAnchor="end"
            className="diagnosis-lineage-direction is-redundancy-target">REDUNDANT UNITS</text>
          <g className="diagnosis-lineage-links" fill="none">
            {provenance.links.map((link) => {
              const route = layout.edgeRoutes.get(link.linkId);
              if (!route) return null;
              const label = [link.operationId, link.label].filter(Boolean).join(" · ");
              return <g key={link.linkId}>
                <path d={route.path}
                  markerEnd={`url(#${markerId})`}><title>{[
                    label,
                    link.evidence,
                    link.sourceField,
                  ].filter(Boolean).join(" · ")}</title></path>
                <text x={route.labelX} y={route.labelY + 3}
                  textAnchor="middle">{compact(label, 22)}</text>
              </g>;
            })}
          </g>
          <g className="diagnosis-lineage-nodes">
            {[...layout.positions.values()].map((position) => {
              const { node } = position;
              const { x, y, width, height } = diagnosticLineageNodeFrame(position);
              if (node.type === "operation") return (
                <g {...diagnosticNodeTooltip(node)} key={node.nodeId} className="diagnosis-lineage-node is-operation"><DiagnosticNodeContent node={node} x={x} y={y} width={width} height={height} /></g>
              );
              const unitClass = node.unit ? ` is-${node.unit.type.replaceAll("_", "-")}` : "";
              return (
                <g {...diagnosticNodeTooltip(node)} key={node.nodeId}
                  className={`diagnosis-lineage-node is-${node.type}${unitClass}${targetIds.has(node.nodeId) ? " is-redundant-target" : ""}`}>
                  <rect x={x} y={y} width={width} height={height} rx="4"
                    fill={node.role ? roleColors[node.role] : "#80939C"}>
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
