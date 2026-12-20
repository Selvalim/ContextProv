import { DiagnosticTagContent } from "./DiagnosticTagContent";
import { PreservationContentComparison } from "./PreservationContentComparison";
import { formatRoleLabels } from "../visualEncoding";
import { DiagnosticNodeContent } from "./DiagnosticNodeContent";
import type { ContextUnitHighlightTarget } from "../contextUnitProvenance";
import { diagnosticNodeTooltip, diagnosticUnitTooltip } from "./DiagnosticMetadataTooltip";
import { useId, useMemo, useState, type ReactNode } from "react";
import { buildPreservationProvenance, preservationSelectionTargets, layoutPreservationProvenance, type PreservationPathGraphData } from "../diagnosisPreservation";
import { diagnosticLineageNodeFrame } from "../diagnosisLineage";
import type { PreservationDiagnosticEvaluation } from "../diagnosisEvaluationTypes";
import type { ContextRole, ProvenanceDataset } from "../provenanceTypes";
const compact = (value: string, limit: number) => value.length > limit ? `${value.slice(0, limit - 1)}…` : value;
const nodeTypeLabel = (type: string) => type === "operation" ? "Operation" : type === "origin" ? "Source" : "Unit";
export function PreservationEvaluationDetail({ data, evaluation, roleColors, children, onSelectProvenanceUnits }: {
  onSelectProvenanceUnits?: (units: readonly ContextUnitHighlightTarget[]) => void;
  data: ProvenanceDataset; evaluation: PreservationDiagnosticEvaluation;
  roleColors: Record<ContextRole, string>; children: ReactNode;
}) {
  const comparisons = evaluation.result.comparisons;
  const orderedComparisons = useMemo(() => {
    const isIssue = (outcome: string) => outcome === "distorted" || outcome === "removed";
    return comparisons.map((comparison, index) => ({ comparison, index }))
      .sort((a, b) => Number(isIssue(b.comparison.outcome)) - Number(isIssue(a.comparison.outcome)));
  }, [comparisons]);
  const [selectedIndex, setSelectedIndex] = useState(() => Math.max(0,
    comparisons.findIndex(comparison => comparison.outcome === "distorted" || comparison.outcome === "removed")));
  const selected = comparisons[selectedIndex] ?? comparisons[0];
  const provenance = useMemo(() => selected ? buildPreservationProvenance(data, selected) : undefined, [data, selected]);
  if (!selected || !provenance) return <>{children}</>;
  return <div className="diagnosis-redundancy-detail diagnosis-preservation-detail" data-evaluation-id={evaluation.evaluationId}>
    {children}
    <div className="diagnosis-preservation-units diagnosis-unified-tags" aria-label="Preservation units">
      {orderedComparisons.map(({ comparison, index }, displayIndex) => <button key={index} type="button"
        aria-pressed={index === selectedIndex}
        className={index === selectedIndex ? "is-selected" : undefined}
        data-preservation-comparison={index}
        data-preservation-outcome={comparison.outcome}
        onClick={() => {
          setSelectedIndex(index);
          onSelectProvenanceUnits?.(preservationSelectionTargets(data, comparison));
        }}
        aria-label={`${comparison.before.unit.unitId}: ${comparison.outcome}`}>
        <DiagnosticTagContent index={displayIndex + 1} title={comparison.outcome.charAt(0).toUpperCase() + comparison.outcome.slice(1)} detail={<>
          <span {...diagnosticUnitTooltip(comparison.before)}>{comparison.before.unit.unitId}</span>
          {comparison.after && <> → <span {...diagnosticUnitTooltip(comparison.after)}>{comparison.after.unit.unitId}</span></>}
        </>} />
      </button>)}
    </div>
    <p className="diagnosis-preservation-explanation">{formatRoleLabels(selected.explanation ?? "")}</p>
    <PreservationContentComparison key={`${evaluation.evaluationId}:${selectedIndex}`} data={data}
      comparison={selected} onSelectProvenanceUnits={onSelectProvenanceUnits} />
    {provenance.status !== "unconnected" && <p className="diagnosis-preservation-explanation" data-preservation-path-status={provenance.status}>
      {provenance.status === "connected"
        ? provenance.beforeNodeId === provenance.afterNodeId
          ? "Before and after refer to the same recorded unit lifespan."
          : "Before → after: one shortest recorded provenance path. The outcome applies to this comparison, not every intermediate operation."
        : provenance.status === "removed"
          ? `The recorded path ends at ${selected.transitionOperationId}, which explicitly removes this unit.`
        : selected.outcome === "removed"
              ? "Removal is reported by the evaluation, but its exact step could not be located in the recorded provenance."
              : "No after-version was resolved for this comparison."}
    </p>}
    {(provenance.truncated || provenance.unresolvedReferences.length > 0) && <div className="diagnosis-lineage-warning">
      {provenance.truncated ? "Provenance path is truncated. " : ""}{provenance.unresolvedReferences.join(" · ")}
    </div>}
    {provenance.status === "unconnected" || provenance.status === "missing-after" ? (
      <div className="diagnosis-preservation-paths">
        <section aria-label="Before provenance">
          <PreservationPathGraph roleColors={roleColors} leftLabel="BEFORE · SOURCE" rightLabel={`BEFORE · ${selected.before.unit.unitId}`}
            provenance={{ nodes: provenance.beforePath.nodes, links: provenance.beforePath.links,
              beforeNodeId: provenance.beforePath.occurrenceNodeId, afterNodeId: undefined, terminalNodeId: undefined }} />
        </section>
        {provenance.afterPath && <section aria-label="After provenance">
          <PreservationPathGraph roleColors={roleColors} leftLabel="AFTER · SOURCE" rightLabel={`AFTER · ${selected.outcome.toUpperCase()}`}
            provenance={{ nodes: provenance.afterPath.nodes, links: provenance.afterPath.links,
              beforeNodeId: "", afterNodeId: provenance.afterPath.occurrenceNodeId, terminalNodeId: undefined }} />
        </section>}
      </div>
    ) : <PreservationPathGraph provenance={provenance} roleColors={roleColors} leftLabel="BEFORE"
      rightLabel={provenance.status === "removed" ? "REMOVED" : `AFTER · ${selected.outcome.toUpperCase()}`} />}

  </div>;
}

function PreservationPathGraph({ provenance, roleColors, leftLabel, rightLabel }: {
  provenance: PreservationPathGraphData;
  roleColors: Record<ContextRole, string>;
  leftLabel: string;
  rightLabel: string;
}) {
  const layout = useMemo(() => layoutPreservationProvenance(provenance), [provenance]);
  const markerId = `preservation-arrow-${useId().replace(/:/g, "")}`;
  const targetIds = new Set([provenance.beforeNodeId, provenance.afterNodeId]);
  return (<div className="diagnosis-lineage-canvas diagnosis-redundancy-canvas">
        <svg viewBox={`0 0 ${layout.graphWidth} ${layout.graphHeight}`}
          width={layout.graphWidth} height={layout.graphHeight} role="img"
          aria-label={`${leftLabel} provenance path`}>
          <defs>
            <marker id={markerId} markerWidth="6" markerHeight="6" refX="5" refY="3" orient="auto">
              <path d="M0,0 L6,3 L0,6 Z" />
            </marker>
          </defs>
          <text x="16" y="15" className="diagnosis-lineage-direction">{leftLabel}</text>
          <text x={layout.graphWidth - 16} y="15" textAnchor="end"
            className="diagnosis-lineage-direction is-preservation-target">{rightLabel}</text>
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
                  className={`diagnosis-lineage-node is-${node.type}${unitClass}${targetIds.has(node.nodeId) ? " is-preservation-target" : ""}`}>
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
      </div>);
}
