import { UNIT_ROLE_META, formatRoleLabels } from "../visualEncoding";
import { OperationTypeIcon } from "./OperationTypeIcon";
import { diagnosticNodeTooltip } from "./DiagnosticMetadataTooltip";
import { useId, useMemo, useState } from "react";
import {
  layoutShouldHaveTimeline,
  type ShouldHaveAgentTimeline,
} from "../diagnosisPresenceTimeline";
import type { ContextRole, ProvenanceDataset } from "../provenanceTypes";
import { VISUAL_STATE_COLORS } from "../visualEncoding";

const roundedElbow = (sx: number, sy: number, tx: number, ty: number, verticalFirst = false) => {
  const dx = Math.sign(tx - sx) || 1;
  const dy = Math.sign(ty - sy) || 1;
  const r = Math.min(6, Math.abs(tx - sx) / 2, Math.abs(ty - sy) / 2);
  return verticalFirst
    ? `M${sx},${sy} V${ty - dy * r} Q${sx},${ty} ${sx + dx * r},${ty} H${tx}`
    : `M${sx},${sy} H${tx - dx * r} Q${tx},${sy} ${tx},${sy + dy * r} V${ty}`;
};

const poolAbbreviation = (type: string) => type === "operation_input" ? "input" : type === "agent_information_pool" ? "local" : "global";

function ShouldHaveAgentTimelineCard({ agentId, timeline, data, roleColors }: ShouldHaveAgentTimeline & {
  data: ProvenanceDataset;
  roleColors: Record<ContextRole, string>;
}) {
  const layout = useMemo(() => layoutShouldHaveTimeline(timeline), [timeline]);
  const hasMissingInformation = timeline.missing.length > 0;
  const hasRecordedInformation = timeline.observations.length > 0;
  const cardStatus = hasMissingInformation
    ? "missing"
    : timeline.unknown.length > 0
      ? "unknown"
    : hasRecordedInformation
      ? "found"
      : "unresolved";
  const [hovered, setHovered] = useState<readonly number[]>([]);
  const markerId = `presence-arrow-${useId().replace(/:/g, "")}`;
  const hoveredSet = new Set(hovered);
  const pathClass = (indices: readonly number[]) => hovered.length === 0 ? "" :
    indices.some((index) => hoveredSet.has(index)) ? "is-path-highlighted" : "is-path-dimmed";
  const agentLabel = (id: string) => {
    if (id === "SOURCE") return "Source";
    if (id === "GLOBAL") return "Global";
    const agent = data.description.agents.find((item) => item.agent_id === id);
    return `${id}: ${agent?.description.replace(/^\/root\/?/, "") || "root"}`;
  };
  const targetByEvidenceIndex = new Map(timeline.targets.map((target) => [target.evidenceIndex, target]));
  const placedById = new Map(layout.placed.map((placement) => [placement.node.nodeId, placement]));
  const operationNodes = new Map(timeline.nodes.filter((node) => node.type === "operation")
    .map((node) => [node.nodeId, node]));
  const poolsByAgent = new Map(layout.poolBands.map((band) => [band.agentId, band]));
  const observationsByPool = new Map<string, typeof timeline.observations>();
  timeline.observations.forEach((observation) => {
    if (!layout.operationX.has(observation.pool.operationId)) return;
    const agentId = observation.pool.type === "global_information_pool" ? "GLOBAL" : observation.pool.agentId;
    const key = `${agentId}:${observation.pool.operationId}`;
    observationsByPool.set(key, [...(observationsByPool.get(key) ?? []), observation]);
  });
  const edgePath = (sourceId: string, targetId: string) => {
    const sourceUnit = placedById.get(sourceId);
    const targetUnit = placedById.get(targetId);
    const sourceOperation = operationNodes.get(sourceId);
    const targetOperation = operationNodes.get(targetId);
    if (sourceOperation && targetUnit) {
      const sx = layout.operationX.get(sourceOperation.operationId!);
      if (sx === undefined) return undefined;
      const direction = targetUnit.x >= sx ? 1 : -1;
      return roundedElbow(sx, layout.axisY - 14,
        targetUnit.x - direction * targetUnit.width / 2, targetUnit.y, true);
    }
    if (sourceUnit && targetOperation) {
      const tx = layout.operationX.get(targetOperation.operationId!);
      if (tx === undefined) return undefined;
      if (sourceUnit.node.unit?.type === "input_unit") {
        return `M${sourceUnit.x},${sourceUnit.y + sourceUnit.height / 2} V${layout.axisY - 14}`;
      }
      const direction = tx >= sourceUnit.x ? 1 : -1;
      return roundedElbow(sourceUnit.x + direction * sourceUnit.width / 2,
        sourceUnit.y, tx, layout.axisY - 14);
    }
    if (sourceUnit && targetUnit) {
      const direction = targetUnit.x >= sourceUnit.x ? 1 : -1;
      const sx = sourceUnit.x + direction * sourceUnit.width / 2;
      const tx = targetUnit.x - direction * targetUnit.width / 2;
      if (Math.abs(sourceUnit.x - targetUnit.x) < Math.max(sourceUnit.width, targetUnit.width)) {
        const bendX = Math.max(sourceUnit.x + sourceUnit.width / 2, targetUnit.x + targetUnit.width / 2) + 9;
        return `M${sourceUnit.x + sourceUnit.width / 2},${sourceUnit.y} H${bendX} V${targetUnit.y} H${targetUnit.x + targetUnit.width / 2}`;
      }
      return roundedElbow(sx, sourceUnit.y, tx, targetUnit.y);
    }
    return undefined;
  };

  return (
    <section className={`diagnosis-operation-sequence diagnosis-presence-timeline is-${cardStatus}`}
      data-information-pool-agent-id={agentId}
      data-information-status={cardStatus}
      aria-label={`${agentLabel(agentId)} should-have information-pool timeline`}>
      <div className="diagnosis-operation-sequence-agent-label">
        <strong>{agentLabel(agentId)}</strong>
        <span>information pool</span>
        <span className="diagnosis-presence-timeline-legend">
        <span><i className="is-missing" />Missing required information</span>
        <span><i className="is-observed" />Recorded observation</span>
        <span><i className="is-unknown" />Unknown membership</span>
        <span className="diagnosis-operation-sequence-direction-legend"><span><i />provenance</span></span>
        </span>
      </div>
      <div className="diagnosis-operation-sequence-canvas">
        <svg width={layout.width} height={layout.height} viewBox={`0 0 ${layout.width} ${layout.height}`}
          className={hovered.length ? "is-path-hovered" : undefined}
          role="img" aria-label={`${timeline.operations.length} important operations, ${timeline.missing.length} missing checkpoints, ${timeline.unknown.length} unknown checkpoints; missing pre-operation states are marked on operation circles`}>
          <defs>
            <marker id={markerId} markerWidth="4" markerHeight="4" refX="3.6" refY="2" orient="auto" markerUnits="strokeWidth">
              <path d="M0,0 L4,2 L0,4 Z" fill="#b66f64" />
            </marker>
          </defs>
          {layout.bands.map((band) => (
            <g key={band.agentId} className="presence-timeline-band">
              <line x1="8" x2={layout.width - 8} y1={band.y + band.height} y2={band.y + band.height} />
              <text x="9" y={band.y + 11}>{agentLabel(band.agentId)}</text>
            </g>
          ))}
          <text className="presence-timeline-section-label" x="9" y={layout.axisY + 3}>Operations</text>
          {layout.poolBands.map((band) => (
            <g key={band.agentId} className="presence-timeline-band is-pool">
              <line x1="88" x2={layout.width - 8} y1={band.y} y2={band.y} />
            </g>
          ))}
          <g className="diagnosis-operation-sequence-links" fill="none">
            {timeline.operations.slice(1).map((operation, index) => {
              const previous = timeline.operations[index];
              const start = layout.operationX.get(previous.operation_id)! + 14;
              const end = layout.operationX.get(operation.operation_id)! - 14;
              const middle = (start + end) / 2;
              const skipped = operation.operation_index - previous.operation_index - 1;
              const folded = timeline.foldedObservationOperationIds.filter((id) => {
                const candidate = data.operations.find((item) => item.operation_id === id);
                return candidate && candidate.operation_index > previous.operation_index && candidate.operation_index < operation.operation_index;
              });
              return <g key={operation.operation_id} className={skipped > 0 ? "has-operation-gap" : undefined}>
                <path d={skipped > 0
                  ? `M${start},${layout.axisY} H${middle - 12} l6,-5 l6,10 l6,-10 l6,5 H${end}`
                  : `M${start},${layout.axisY} H${end}`} />
                {skipped > 0 && <text x={middle} y={layout.axisY - 11} textAnchor="middle">+{skipped}</text>}
                <title>{`${skipped} operations omitted; ${folded.length} intermediate observation checkpoints folded`}</title>
              </g>;
            })}
          </g>
          <g className="presence-timeline-provenance-links">
            {timeline.links.map((link) => {
              const path = edgePath(link.sourceNodeId, link.targetNodeId);
              return path ? <path key={link.linkId} d={path} className={pathClass(link.evidenceIndices)}
                markerEnd={`url(#${markerId})`} data-link-id={link.linkId}
                data-source-node-id={link.sourceNodeId} data-target-node-id={link.targetNodeId}>
                <title>{[
                  `${link.type}: ${link.label}`,
                  link.operationId,
                  link.evidence,
                  link.sourceField,
                ].filter(Boolean).join(" · ")}</title>
              </path> : null;
            })}
          </g>
          <g className="presence-timeline-observations">
            {[...observationsByPool].map(([key, observations]) => {
              const { pool } = observations[0];
              const agentId = pool.type === "global_information_pool" ? "GLOBAL" : pool.agentId;
              const x = layout.operationX.get(pool.operationId)!;
              const y = poolsByAgent.get(agentId)!.y;
              const indices = [...new Set(observations.map((item) => item.evidenceIndex))];
              const labels = [...new Set(observations.flatMap((item) => {
                const target = targetByEvidenceIndex.get(item.evidenceIndex);
                return target ? [target.unit.unitId] : [];
              }))];
              const poolTypes = [...new Set(observations.map((item) => poolAbbreviation(item.pool.type)))].join(" + ");
              const observationY = y;
              return <g key={key} className={pathClass(indices)} data-observed-checkpoint={key}
                onMouseEnter={() => setHovered(indices)} onMouseLeave={() => setHovered([])}>
                <line x1={x} x2={x} y1={layout.axisY + 30} y2={observationY - 6} />
                <circle cx={x} cy={observationY} r="6" />
                <path d={`M${x - 3.5},${observationY} Q${x},${observationY - 3} ${x + 3.5},${observationY} Q${x},${observationY + 3} ${x - 3.5},${observationY} Z`} />
                <circle className="is-pupil" cx={x} cy={observationY} r="1" />
                <text x={x} y={observationY + 18} textAnchor="middle">{poolTypes}</text>
                <title>{`${agentLabel(agentId)} · ${pool.operationId} · ${poolTypes}\n${labels.join(", ")}\n${observations.some((item) => item.lane === "supporting") ? "Includes out-of-scope supporting evidence; not a satisfied missing checkpoint." : "Matched at this required checkpoint."}`}</title>
              </g>;
            })}
          </g>
          <g className="presence-timeline-unknown">
            {timeline.unknown.map((checkpoint) => {
              const x = layout.operationX.get(checkpoint.operationId)!;
              const y = poolsByAgent.get(checkpoint.agentId)!.y + 30;
              return <g key={checkpoint.key} data-unknown-checkpoint={checkpoint.key}>
                <rect x={x - 7} y={y - 8} width="14" height="16" rx="3" />
                <text x={x} y={y + 3} textAnchor="middle">?</text>
                <title>{`Membership unknown at ${checkpoint.operationId}:\n${checkpoint.locations.map(({ pool, explanation }) => `${poolAbbreviation(pool.type)}${pool.type === "operation_input" ? "" : ` (${pool.stateId})`}: ${explanation}`).join("\n")}`}</title>
              </g>;
            })}
          </g>
          <g className="presence-timeline-unit-observation-links">
            {[...observationsByPool].flatMap(([key, observations]) => {
              const { pool } = observations[0];
              const agentId = pool.type === "global_information_pool" ? "GLOBAL" : pool.agentId;
              const x = layout.operationX.get(pool.operationId)!;
              const y = poolsByAgent.get(agentId)!.y;
              return [...new Map(observations.map((item) => [item.unitNodeId, item])).values()]
                .flatMap((observation) => {
                  const unit = placedById.get(observation.unitNodeId);
                  return unit ? [<path key={`${key}:${unit.node.nodeId}`}
                    d={roundedElbow(unit.x + unit.width / 2, unit.y, x, y - 6)}
                    className={pathClass([observation.evidenceIndex])}
                    data-observed-unit-id={observation.unitNodeId}
                    data-observed-operation-id={pool.operationId}>
                    <title>{`${unit.node.label} observed at ${pool.operationId} ${poolAbbreviation(pool.type)} pool`}</title>
                  </path>] : [];
                });
            })}
          </g>
          <g className="diagnosis-operation-sequence-nodes">
            {timeline.operations.map((operation) => {
              const x = layout.operationX.get(operation.operation_id)!;
              const node = operationNodes.get(`operation:${operation.operation_id}`);
              const missingHere = timeline.missing.find((item) => item.operationId === operation.operation_id);
              return <g key={operation.operation_id} data-operation-id={operation.operation_id}
                data-diagnostic-operation={operation.operation_id}
                data-missing-checkpoint={missingHere?.key}
                className={missingHere ? "is-missing-operation" : pathClass(node?.evidenceIndices ??
                  timeline.observations.filter((item) => item.pool.operationId === operation.operation_id).map((item) => item.evidenceIndex))}>
                <circle cx={x} cy={layout.axisY} r="14"
                  className={operation.actor_agent_id === agentId ? "is-agent-operation" : undefined} />
                <OperationTypeIcon operationType={operation.operation_type} operationId={operation.operation_id} cx={x} cy={layout.axisY} diameter={20} />
                <text x={x} y={layout.axisY + 39} textAnchor="middle">{operation.operation_id}</text>
                <text className="presence-operation-agent" x={x} y={layout.axisY + 25} textAnchor="middle">
                  {operation.actor_agent_id}
                </text>

              </g>;
            })}
          </g>
          <g className="presence-timeline-units">
            {layout.placed.map(({ node, x, y, width, height }) => (
              <g {...diagnosticNodeTooltip(node)} key={node.nodeId} data-node-id={node.nodeId} data-unit-id={node.unit?.unitId}
                className={`${node.isOccurrence ? "is-found " : ""}${node.type === "origin" ? "is-origin " : ""}${pathClass(node.evidenceIndices)}`}
                tabIndex={0} role="img" aria-label={`${node.label}: ${node.meta}. ${node.detail}`}
                onMouseEnter={() => setHovered(node.evidenceIndices)} onMouseLeave={() => setHovered([])}
                onFocus={() => setHovered(node.evidenceIndices)} onBlur={() => setHovered([])}>
                <rect
                  x={x - width / 2}
                  y={y - height / 2}
                  width={width}
                  height={height}
                  rx="3"
                  fill={
                    node.type === "origin"
                      ? "#f4f7f8"
                      : node.role
                        ? roleColors[node.role]
                        : VISUAL_STATE_COLORS.unclassifiedUnit
                  }
                />
                <text x={x} y={y + 2.5} textAnchor="middle">{node.role ? UNIT_ROLE_META[node.role].label : formatRoleLabels(node.label)}</text>
                {node.unit && <text x={x + width / 2 - 3} y={y + height / 2 - 2} textAnchor="end" className="diagnosis-lineage-node-id">{node.unit.unitId}</text>}
                {node.type === "origin" && <title>{`${node.label} · ${node.meta}${node.isOccurrence ? "\nRecorded matching information" : "\nUpstream provenance"}\n${node.detail}`}</title>}
              </g>
            ))}
          </g>
        </svg>
      </div>
    </section>
  );
}

export function ShouldHaveProvenanceTimeline({ timelines, data, roleColors }: {
  timelines: readonly ShouldHaveAgentTimeline[];
  data: ProvenanceDataset;
  roleColors: Record<ContextRole, string>;
}) {
  return (
    <section className="diagnosis-operation-sequence-list diagnosis-presence-timeline-list"
      aria-label="Should-have provenance timelines by information pool">
      {timelines.map(({ agentId, timeline }) => (
        <ShouldHaveAgentTimelineCard
          key={agentId}
          agentId={agentId}
          timeline={timeline}
          data={data}
          roleColors={roleColors}
        />
      ))}
    </section>
  );
}
