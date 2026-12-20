import { DiagnosticTagContent } from "./DiagnosticTagContent";
import { formatRoleLabels } from "../visualEncoding";
import { DiagnosticNodeContent } from "./DiagnosticNodeContent";
import type { ResolvedInformationPoolRef } from "../diagnosisEvaluationTypes";
import { useDiagnosticSelection } from "./useDiagnosticSelection";
import type { ContextUnitHighlightTarget } from "../contextUnitProvenance";
import { stableVersionedLocalUnitId } from "../contextVersionedUnits";
import { diagnosticSelectionTargets } from "../diagnosisSelection";
import { diagnosticNodeTooltip, diagnosticUnitTooltip, useDiagnosticMetadataTooltip } from "./DiagnosticMetadataTooltip";
import {
  CheckOutlined,
  CloseOutlined,
  ExclamationCircleOutlined,
  QuestionOutlined,
} from "@ant-design/icons";
import { Select, Tooltip } from "antd";
import { RuleSourceExplanation } from "./RuleSourceExplanation";
import {
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useState,
} from "react";
import { ContradictionEvaluationDetail } from "./ContradictionEvaluationDetail";
import { RedundancyEvaluationDetail } from "./RedundancyEvaluationDetail";
import { PreservationEvaluationDetail } from "./PreservationEvaluationDetail";
import { ShouldHaveEvidenceDetail } from "./ShouldHaveEvidenceDetail";
import {
  runContextDiagnosis,
  type DiagnosticEvidenceNode,
  type DiagnosticFinding,
} from "../contextDiagnosisEngine";
import {
  diagnosticEvaluationIssueCount,
  type DiagnosticDatasetSidecar,
} from "../diagnosisDataLoader";
import {
  buildShouldNotHaveLineages,
  buildShouldNotHaveOperationSequence,
  compactShouldNotHaveOperationSequence,
  diagnosticLineageNodeFrame,
  diagnosticObservedPoolLabel,
  groupShouldNotHaveLineagesByAgent,
  layoutDiagnosticLineageGraph,
  type DiagnosticLineageNode,
  type ShouldNotHaveDiagnosticEvaluation,
  type ShouldNotHaveLineage,
  type ShouldNotHaveOperationSequenceItem,
} from "../diagnosisLineage";
import type {
  DiagnosticEvaluation,
  DiagnosticUnitRef,
} from "../diagnosisEvaluationTypes";
import {
  type DiagnosticConcern,
  type DiagnosticRule,
} from "../diagnosisTypes";
import type { ContextRole, ProvenanceDataset } from "../provenanceTypes";
import {
  DIAGNOSTIC_CONCERN_META,
  UNIT_ROLE_COLORS,
  VISUAL_STATE_COLORS,
} from "../visualEncoding";

interface Props {
  selectedOperationId?: string;
  onOperationChange?: (id: string) => void;
  selectedUnits?: readonly ContextUnitHighlightTarget[];
  onMissingLocationsChange?: (pools: readonly ResolvedInformationPoolRef[]) => void;
  onSelectProvenanceUnits?: (units: readonly ContextUnitHighlightTarget[]) => void;
  data: ProvenanceDataset;
  diagnosticData?: DiagnosticDatasetSidecar;
  selectedRuleId?: string;
  onSelectedRuleIdChange?: (ruleId: string) => void;
}

const ROLE_COLORS = UNIT_ROLE_COLORS;
const CONCERN_META = DIAGNOSTIC_CONCERN_META;

export const DIAGNOSTIC_CONCERN_FILTER_OPTIONS: Array<{
  value: DiagnosticConcern | "all";
  label: string;
}> = [
  { value: "all", label: "All concerns" },
  ...Object.entries(CONCERN_META).map(([value, meta]) => ({
    value: value as DiagnosticConcern,
    label: meta.shortLabel,
  })),
];

type ReviewDecision = "confirmed" | "dismissed" | "inspect";

const compact = (value: string, limit = 88) => {
  const normalized = value.replace(/\s+/g, " ").trim();
  return normalized.length > limit
    ? `${normalized.slice(0, limit - 1).trimEnd()}…`
    : normalized;
};

const stageLabel = (stage: DiagnosticEvidenceNode["stage"]) => {
  switch (stage) {
    case "source":
      return "RULE SOURCE";
    case "global":
      return "GLOBAL";
    case "local":
      return "LOCAL";
    case "input":
      return "OP INPUT";
    case "finding":
      return "CHANGE / PAIR";
  }
};

const EvidenceGraph = ({ finding }: { finding: DiagnosticFinding }) => {
  const stageOrder: DiagnosticEvidenceNode["stage"][] = [
    "source",
    "global",
    "local",
    "input",
    "finding",
  ];
  const visibleStages = stageOrder.filter((stage) =>
    finding.evidenceNodes.some((node) => node.stage === stage),
  );
  const width = 700;
  const height = 156;
  const outer = 8;
  const stageGap = 12;
  const stageWidth =
    (width - outer * 2 - stageGap * Math.max(0, visibleStages.length - 1)) /
    Math.max(1, visibleStages.length);
  const positions = new Map<
    string,
    { x: number; y: number; width: number; height: number }
  >();
  visibleStages.forEach((stage, stageIndex) => {
    const nodes = finding.evidenceNodes.filter((node) => node.stage === stage);
    const nodeHeight = 38;
    const nodeGap = 6;
    const totalHeight = nodes.length * nodeHeight + Math.max(0, nodes.length - 1) * nodeGap;
    const startY = 27 + Math.max(0, (height - 32 - totalHeight) / 2);
    nodes.forEach((node, nodeIndex) => {
      positions.set(node.nodeId, {
        x: outer + stageIndex * (stageWidth + stageGap),
        y: startY + nodeIndex * (nodeHeight + nodeGap),
        width: stageWidth,
        height: nodeHeight,
      });
    });
  });

  return (
    <svg
      className="diagnosis-evidence-graph"
      viewBox={`0 0 ${width} ${height}`}
      role="img"
      aria-label={`Provenance evidence for ${finding.title}`}
    >
      {visibleStages.map((stage, index) => (
        <text
          key={stage}
          x={outer + index * (stageWidth + stageGap)}
          y={12}
          className="diagnosis-stage-label"
        >
          {stageLabel(stage)}
        </text>
      ))}
      <g className="diagnosis-evidence-links" fill="none">
        {finding.evidenceLinks.map((link, index) => {
          const source = positions.get(link.sourceNodeId);
          const target = positions.get(link.targetNodeId);
          if (!source || !target) return null;
          const sourceX = source.x + source.width;
          const sourceY = source.y + source.height / 2;
          const targetX = target.x;
          const targetY = target.y + target.height / 2;
          const bend = Math.max(10, (targetX - sourceX) * 0.48);
          return (
            <path
              key={`${link.sourceNodeId}:${link.targetNodeId}:${index}`}
              d={`M${sourceX},${sourceY} C${sourceX + bend},${sourceY} ${targetX - bend},${targetY} ${targetX},${targetY}`}
              className={link.suspicious ? "is-suspicious" : undefined}
            >
              <title>{link.relation}</title>
            </path>
          );
        })}
      </g>
      <g className="diagnosis-evidence-nodes">
        {finding.evidenceNodes.map((node) => {
          const position = positions.get(node.nodeId);
          if (!position) return null;
          const roleColor = node.role
            ? ROLE_COLORS[node.role]
            : VISUAL_STATE_COLORS.unclassifiedUnit;
          const secondLine = compact(
            [node.ownerId, node.operationId ?? node.stateId]
              .filter(Boolean)
              .join(" · "),
            28,
          );
          return (
            <g
              key={node.nodeId}
              className={`diagnosis-evidence-node is-${node.status}`}
            >
              <rect
                x={position.x}
                y={position.y}
                width={position.width}
                height={position.height}
                rx={3}
                fill={roleColor}
              >
                <title>{`${node.label}\n${node.detail}`}</title>
              </rect>
              <text x={position.x + 7} y={position.y + 15}>
                {compact(node.label, Math.max(14, Math.round(stageWidth / 5.6)))}
              </text>
              <text
                x={position.x + 7}
                y={position.y + 29}
                className="diagnosis-evidence-node-meta"
              >
                {secondLine || node.status}
              </text>
            </g>
          );
        })}
      </g>
    </svg>
  );
};

const unitTypeLabel = (unit: DiagnosticUnitRef | undefined) => {
  switch (unit?.type) {
    case "global_unit":
      return "Global unit";
    case "agent_unit":
      return "Agent unit";
    case "input_unit":
      return "Input unit";
    default:
      return "Unit";
  }
};

const lineageNodeTypeLabel = (node: DiagnosticLineageNode) => {
  if (node.type === "operation") return "Operation";
  if (node.type === "origin") return "Source";
  return unitTypeLabel(node.unit);
};

const ShouldNotHaveLineageGraph = ({
  lineage,
}: {
  lineage: ShouldNotHaveLineage;
}) => {
  const { positions, edgeRoutes, graphWidth, graphHeight } = useMemo(
    () => layoutDiagnosticLineageGraph(
      lineage.nodes,
      lineage.links,
      [lineage.occurrenceNodeId],
    ),
    [lineage],
  );
  const markerId = `lineage-arrow-${lineage.occurrenceIndex}`;
  return (
    <div className="diagnosis-lineage-canvas">
      <svg
        viewBox={`0 0 ${graphWidth} ${graphHeight}`}
        width={graphWidth}
        height={graphHeight}
        role="img"
        aria-label={`Upstream provenance for forbidden unit ${lineage.occurrence.unit.unitId}`}
      >
        <defs>
          <marker
            id={markerId}
            markerWidth="6"
            markerHeight="6"
            refX="5"
            refY="3"
            orient="auto"
          >
            <path d="M0,0 L6,3 L0,6 Z" />
          </marker>
        </defs>
        <text x={18} y={16} className="diagnosis-lineage-direction">
          SOURCE
        </text>
        <text
          x={graphWidth - 18}
          y={16}
          textAnchor="end"
          className="diagnosis-lineage-direction is-target"
        >
          FORBIDDEN OCCURRENCE
        </text>
        <g className="diagnosis-lineage-links" fill="none">
          {lineage.links.map((link) => {
            const route = edgeRoutes.get(link.linkId);
            if (!route) return null;
            const linkLabel = [link.operationId, link.label]
              .filter(Boolean)
              .join(" · ");
            return (
              <g key={link.linkId}>
                <path
                  d={route.path}
                  markerEnd={`url(#${markerId})`}
                >
                  <title>{[
                    linkLabel,
                    link.evidence,
                    link.sourceField,
                  ].filter(Boolean).join(" · ")}</title>
                </path>
                <text
                  x={route.labelX}
                  y={route.labelY + 3}
                  textAnchor="middle"
                >
                  {compact(linkLabel, 24)}
                </text>
              </g>
            );
          })}
        </g>
        <g className="diagnosis-lineage-nodes">
          {Array.from(positions.values()).map((position) => {
            const { node } = position;
            const { x, y, width, height } = diagnosticLineageNodeFrame(position);
            const fill = node.role
              ? ROLE_COLORS[node.role]
              : VISUAL_STATE_COLORS.unclassifiedUnit;
            const unitClass = node.unit ? ` is-${node.unit.type.replaceAll("_", "-")}` : "";
            if (node.type === "operation") {
              return (
                <g {...diagnosticNodeTooltip(node)} key={node.nodeId} className="diagnosis-lineage-node is-operation"><DiagnosticNodeContent node={node} x={x} y={y} width={width} height={height} /></g>
              );
            }
            return (
              <g
                {...diagnosticNodeTooltip(node)}
                key={node.nodeId}
                className={`diagnosis-lineage-node is-${node.type}${unitClass}${node.isOccurrence ? " is-occurrence" : ""}`}
              >
                <rect
                  x={x}
                  y={y}
                  width={width}
                  height={height}
                  rx={4}
                  fill={fill}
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
  );
};

const operationTypeLabel = (operationType: string) =>
  operationType
    .split("_")
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(" ");

const ShouldNotHaveOperationSequence = ({
  items,
  agentId,
  agentLabel,
}: {
  items: readonly ShouldNotHaveOperationSequenceItem[];
  agentId: string;
  agentLabel: string;
}) => {
  const [hoveredOccurrenceIndices, setHoveredOccurrenceIndices] = useState<
    readonly number[]
  >([]);
  if (items.length === 0) return null;
  const visibleItems = compactShouldNotHaveOperationSequence(items);
  const resolvedAgentId = agentId || "pool";
  const resolvedAgentLabel = agentLabel || "Information pool";
  const arrowMarkerId = `diagnosis-provenance-arrow-${resolvedAgentId.replace(/[^a-zA-Z0-9_-]/g, "-")}`;
  const nodeRadius = 14;
  const nodeGap = 72;
  const unitWidth = 30;
  const unitHeight = 15;
  const unitGap = 3;
  const inputMarkerWidth = 20;
  const inputMarkerHeight = 8;
  const minimumWidth = 360;
  const hasLeadingUnits = visibleItems[0]?.agentUnitsBefore?.length;
  const hasTrailingUnits = visibleItems.at(-1)?.forbiddenUnitsAfter.length;
  const leadingSpan = hasLeadingUnits ? nodeGap : 0;
  const trailingSpan = hasTrailingUnits ? nodeGap : 0;
  const sequenceSpan =
    leadingSpan +
    Math.max(0, visibleItems.length - 1) * nodeGap +
    trailingSpan;
  const width = Math.max(90 + sequenceSpan, minimumWidth);
  const startX = (width - sequenceSpan) / 2 + leadingSpan;
  const maxOutputUnitsPerOperation = Math.max(
    0,
    ...visibleItems.map((item) => item.forbiddenUnitsAfter.length),
  );
  const agentUnitOffset = unitHeight;
  const intervalUnitOffset = 16;
  const outputUnitStep = unitHeight + unitGap;
  const agentUnitStartY = 20;
  const positions = visibleItems.map((item, index) => ({
    item,
    x: startX + index * nodeGap,
  }));
  const visibleOperationIds = new Set(
    visibleItems.map((item) => item.operation.operation_id),
  );
  const foldedObservationGaps = positions.slice(1).flatMap(
    ({ item, x }, index) => {
      const previous = positions[index];
      const foldedItems = items.filter(
        (candidate) =>
          !visibleOperationIds.has(candidate.operation.operation_id) &&
          candidate.operation.operation_index >
            previous.item.operation.operation_index &&
          candidate.operation.operation_index < item.operation.operation_index,
      );
      return foldedItems.length > 0
        ? [{
            fromOperationId: previous.item.operation.operation_id,
            toOperationId: item.operation.operation_id,
            x: (previous.x + x) / 2,
            items: foldedItems,
          }]
        : [];
    },
  );
  const operationXById = new Map(
    positions.map(({ item, x }) => [item.operation.operation_id, x]),
  );
  const operationPositionById = new Map(
    positions.map(({ item, x }) => [
      item.operation.operation_id,
      { x, index: item.operation.operation_index },
    ]),
  );
  const rawAgentUnitPlacements = positions.flatMap(({ item, x }, index) => {
    const previousX = positions[index - 1]?.x ?? x - nodeGap;
    const intervalCenter = (previousX + x) / 2;
    return (item.agentUnitsBefore ?? []).map((unit) => ({
      unit,
      intervalIndex: index,
      beforeOperationId: item.operation.operation_id,
      targetX: x,
      intervalCenter,
    }));
  });
  const agentUnitLanes: Array<
    (typeof rawAgentUnitPlacements)[number] & {
      lane: number;
    }
  > = [];
  rawAgentUnitPlacements.forEach((placement) => {
    const occupiedLanes = new Set(
      agentUnitLanes.flatMap((existing) => {
        const sameInterval =
          existing.intervalIndex === placement.intervalIndex;
        const sameProducer = existing.unit.producerOperationIds.some(
          (operationId) =>
            placement.unit.producerOperationIds.includes(operationId),
        );
        return sameInterval || sameProducer ? [existing.lane] : [];
      }),
    );
    let lane = 0;
    while (occupiedLanes.has(lane)) lane += 1;
    agentUnitLanes.push({
      ...placement,
      lane,
    });
  });
  const maxAgentUnitLane = Math.max(
    -1,
    ...agentUnitLanes.map(({ lane }) => lane),
  );
  const agentUnitPlacements = agentUnitLanes.map((placement) => {
    const intervalPlacements = agentUnitLanes
      .filter(({ intervalIndex }) => intervalIndex === placement.intervalIndex)
      .sort(
        (first, second) =>
          first.lane - second.lane ||
          first.unit.nodeId.localeCompare(second.unit.nodeId),
      );
    const intervalPosition = intervalPlacements.findIndex(
      ({ unit }) => unit.nodeId === placement.unit.nodeId,
    );
    return {
      ...placement,
      x:
        placement.intervalCenter +
        (intervalPosition - (intervalPlacements.length - 1) / 2) *
          intervalUnitOffset,
      y:
        agentUnitStartY +
        (maxAgentUnitLane - placement.lane) * agentUnitOffset,
    };
  });
  const centerY = maxAgentUnitLane >= 0
    ? agentUnitStartY + maxAgentUnitLane * agentUnitOffset + 36
    : 31;
  const inputMarkerY = centerY - nodeRadius - 7;
  const outputUnitStartY = centerY + 47;
  const height = maxOutputUnitsPerOperation > 0
    ? outputUnitStartY +
      (maxOutputUnitsPerOperation - 1) * outputUnitStep +
      20
    : centerY + 41;
  const outputUnitPlacements = positions.flatMap(({ item, x }, index) => {
    const nextX = positions[index + 1]?.x ?? x + nodeGap;
    const intervalCenter = (x + nextX) / 2;
    const intervalUnitCount = item.forbiddenUnitsAfter.length;
    return item.forbiddenUnitsAfter.map((unit, unitIndex) => {
      const observationPositions = [
        ...new Set(unit.observedAt.map((pool) => pool.operationId)),
      ]
        .flatMap((operationId) => {
          const position = operationPositionById.get(operationId);
          return position
            ? [{ operationId, ...position }]
            : [];
        })
        .sort((first, second) => first.index - second.index);
      const lastObserved = observationPositions.at(-1);
      return {
        unit,
        intervalIndex: index,
        afterOperationId: item.operation.operation_id,
        sourceX: x,
        x:
          intervalCenter +
          (unitIndex - (intervalUnitCount - 1) / 2) * intervalUnitOffset,
        y:
          outputUnitStartY +
          (intervalUnitCount - unitIndex - 1) * outputUnitStep,
        observationPositions,
        lastObservedOperationId: lastObserved?.operationId,
        lastObservedX: lastObserved?.x,
      };
    });
  });
  const hoveredOccurrenceSet = new Set(hoveredOccurrenceIndices);
  const pathStateClass = (occurrenceIndices: readonly number[]) => {
    if (hoveredOccurrenceSet.size === 0) return "";
    return occurrenceIndices.some((index) => hoveredOccurrenceSet.has(index))
      ? " is-path-highlighted"
      : " is-path-dimmed";
  };
  const showPathsFor = (occurrenceIndices: readonly number[]) =>
    setHoveredOccurrenceIndices(occurrenceIndices);
  const clearHoveredPaths = () => setHoveredOccurrenceIndices([]);
  return (
    <section
      className="diagnosis-operation-sequence"
      data-information-pool-agent-id={resolvedAgentId}
    >
      <div className="diagnosis-operation-sequence-agent-label">
        <strong>{resolvedAgentLabel}</strong>
        <span>information pool</span>
        <span
          className="diagnosis-operation-sequence-direction-legend"
          aria-label="Operation connection direction legend"
        >
          <span><i />provenance direction</span>
        </span>
      </div>
      <div className="diagnosis-operation-sequence-canvas">
        <svg
          className={hoveredOccurrenceSet.size > 0 ? "is-path-hovered" : undefined}
          viewBox={`0 0 ${width} ${height}`}
          width={width}
          height={height}
          role="img"
          aria-label={`${visibleItems.length} displayed operations; ${items.length - visibleItems.length} observation-only checkpoints folded`}
        >
          <defs>
            <marker
              id={arrowMarkerId}
              markerWidth="4"
              markerHeight="4"
              refX="3.6"
              refY="2"
              orient="auto"
              markerUnits="strokeWidth"
            >
              <path d="M0,0 L4,2 L0,4 Z" fill="#B66F64" />
            </marker>
          </defs>
          <g className="diagnosis-operation-sequence-links" fill="none">
            {positions.slice(1).map(({ item, x }, index) => {
              const previous = positions[index];
              const isConsecutive =
                item.operation.operation_index ===
                previous.item.operation.operation_index + 1;
              const lineStart = previous.x + nodeRadius;
              const lineEnd = x - nodeRadius;
              const middle = (lineStart + lineEnd) / 2;
              const skipped = Math.max(
                0,
                item.operation.operation_index -
                  previous.item.operation.operation_index -
                  1,
              );
              return isConsecutive ? (
                <line
                  key={`${previous.item.operation.operation_id}:${item.operation.operation_id}`}
                  x1={lineStart}
                  x2={lineEnd}
                  y1={centerY}
                  y2={centerY}
                  data-gap="false"
                />
              ) : (
                <g
                  key={`${previous.item.operation.operation_id}:${item.operation.operation_id}`}
                  className="has-operation-gap"
                  data-gap-size={skipped}
                >
                  <path
                    d={`M${lineStart},${centerY} H${middle - 12} l6,-5 l6,10 l6,-10 l6,5 H${lineEnd}`}
                  />
                  <text x={middle} y={centerY - 11} textAnchor="middle">
                    +{skipped}
                  </text>
                  <title>{`${skipped} operation${skipped === 1 ? "" : "s"} omitted between ${previous.item.operation.operation_id} and ${item.operation.operation_id}`}</title>
                </g>
              );
            })}
          </g>
          <g className="diagnosis-operation-sequence-agent-origin-links">
            {agentUnitPlacements.flatMap(({ unit, x, y }) =>
              unit.producerOperationIds.flatMap((producerOperationId) => {
                const sourceX = operationXById.get(producerOperationId);
                if (sourceX === undefined) return [];
                const sourceY = centerY - nodeRadius;
                const direction = x >= sourceX ? 1 : -1;
                const targetX = x - direction * unitWidth / 2;
                const targetY = y;
                const cornerRadius = Math.min(
                  7,
                  Math.abs(targetX - sourceX) / 2,
                  Math.abs(sourceY - targetY) / 2,
                );
                return [
                  <path
                    key={`agent-origin:${producerOperationId}:${unit.nodeId}`}
                    className={pathStateClass(unit.occurrenceIndices)}
                    d={`M${sourceX},${sourceY} V${targetY + cornerRadius} Q${sourceX},${targetY} ${sourceX + direction * cornerRadius},${targetY} H${targetX}`}
                    data-occurrence-indices={unit.occurrenceIndices.join(",")}
                    data-source-operation-id={producerOperationId}
                    data-target-agent-unit-id={unit.unit.unitId}
                    markerEnd={`url(#${arrowMarkerId})`}
                  />,
                ];
              }),
            )}
          </g>
          <g className="diagnosis-operation-sequence-input-unit-links">
            {agentUnitPlacements.map(
              ({ unit, beforeOperationId, targetX, x, y }) => {
                const sourceX = x + unitWidth / 2;
                const targetY = centerY - nodeRadius;
                const cornerRadius = Math.min(
                  7,
                  (targetX - sourceX) / 2,
                  (targetY - y) / 2,
                );
                return (
                  <path
                    key={`input-link:${beforeOperationId}:${unit.nodeId}`}
                    className={pathStateClass(unit.occurrenceIndices)}
                    d={`M${sourceX},${y} H${targetX - cornerRadius} Q${targetX},${y} ${targetX},${y + cornerRadius} V${targetY}`}
                    data-occurrence-indices={unit.occurrenceIndices.join(",")}
                    data-source-unit-id={unit.unit.unitId}
                    data-target-operation-id={beforeOperationId}
                    markerEnd={`url(#${arrowMarkerId})`}
                  />
                );
              },
            )}
          </g>
          <g className="diagnosis-operation-sequence-unit-links">
            {outputUnitPlacements.map(
              ({ unit, afterOperationId, sourceX, x, y }) => {
                const sourceY = centerY + nodeRadius;
                const targetX = x - unitWidth / 2;
                const cornerRadius = Math.min(7, (targetX - sourceX) / 2);
                const verticalEndY = y - cornerRadius;
                return (
                  <path
                    key={`unit-link:${afterOperationId}:${unit.occurrenceIndex}`}
                    className={pathStateClass([unit.occurrenceIndex])}
                    d={`M${sourceX},${sourceY} V${verticalEndY} Q${sourceX},${y} ${sourceX + cornerRadius},${y} H${targetX}`}
                    data-occurrence-indices={unit.occurrenceIndex}
                    data-source-operation-id={afterOperationId}
                    data-target-unit-id={unit.unit.unitId}
                    markerEnd={`url(#${arrowMarkerId})`}
                  />
                );
              },
            )}
          </g>
          <g className="diagnosis-operation-sequence-observation-spans">
            {outputUnitPlacements.flatMap(
              ({
                unit,
                afterOperationId,
                x,
                y,
                lastObservedOperationId,
                lastObservedX,
              }) => {
                const lineStartX = x + unitWidth / 2;
                if (
                  !hoveredOccurrenceSet.has(unit.occurrenceIndex) ||
                  lastObservedX === undefined ||
                  lastObservedX <= lineStartX
                ) {
                  return [];
                }
                return [
                  <line
                    key={`observation-span:${afterOperationId}:${unit.occurrenceIndex}`}
                    x1={lineStartX}
                    x2={lastObservedX}
                    y1={y}
                    y2={y}
                    data-unit-id={unit.unit.unitId}
                    data-last-observed-operation-id={lastObservedOperationId}
                  >
                    <title>{`${unit.unit.unitId} last observed at ${lastObservedOperationId}`}</title>
                  </line>,
                ];
              },
            )}
          </g>
          <g className="diagnosis-operation-sequence-observation-markers">
            {outputUnitPlacements.flatMap(
              ({ unit, afterOperationId, x, y, observationPositions }) => {
                if (!hoveredOccurrenceSet.has(unit.occurrenceIndex)) {
                  return [];
                }
                const lineStartX = x + unitWidth / 2;
                return observationPositions.flatMap(
                  ({ operationId, x: observationX }) => {
                    if (observationX < lineStartX) return [];
                    const poolLabels = unit.observedAt
                      .filter((pool) => pool.operationId === operationId)
                      .map(diagnosticObservedPoolLabel);
                    return [
                      <g
                        key={`observation-marker:${afterOperationId}:${unit.occurrenceIndex}:${operationId}`}
                        data-unit-id={unit.unit.unitId}
                        data-observed-operation-id={operationId}
                      >
                        <line
                          className="observation-connector"
                          x1={observationX}
                          x2={observationX}
                          y1={centerY + nodeRadius}
                          y2={y - 5}
                        />
                        <circle
                          className="observation-marker-background"
                          cx={observationX}
                          cy={y}
                          r="5"
                        />
                        <path
                          className="observation-eye"
                          d={`M${observationX - 3.1},${y} Q${observationX},${y - 2.45} ${observationX + 3.1},${y} Q${observationX},${y + 2.45} ${observationX - 3.1},${y} Z`}
                        />
                        <circle
                          className="observation-eye-pupil"
                          cx={observationX}
                          cy={y}
                          r="0.9"
                        />
                        <title>{`${unit.unit.unitId} observed at ${operationId}${poolLabels.length > 0 ? `\n${poolLabels.join("\n")}` : ""}`}</title>
                      </g>,
                    ];
                  },
                );
              },
            )}
          </g>
          <g className="diagnosis-operation-sequence-folded-observations">
            {foldedObservationGaps.flatMap((gap) => {
              const observationOperationIds = gap.items
                .filter((item) =>
                  item.occurrenceIndices.some((occurrenceIndex) =>
                    hoveredOccurrenceSet.has(occurrenceIndex)
                  )
                )
                .map((item) => item.operation.operation_id);
              if (observationOperationIds.length === 0) return [];
              const markerX = gap.x - 5;
              const markerY = centerY + 25;
              return [
                <g
                  key={`folded-observations:${gap.fromOperationId}:${gap.toOperationId}`}
                  data-folded-observation-operation-ids={observationOperationIds.join(",")}
                >
                  <circle
                    className="observation-marker-background"
                    cx={markerX}
                    cy={markerY}
                    r="5"
                  />
                  <path
                    className="observation-eye"
                    d={`M${markerX - 3.1},${markerY} Q${markerX},${markerY - 2.45} ${markerX + 3.1},${markerY} Q${markerX},${markerY + 2.45} ${markerX - 3.1},${markerY} Z`}
                  />
                  <circle
                    className="observation-eye-pupil"
                    cx={markerX}
                    cy={markerY}
                    r="0.9"
                  />
                  <text x={gap.x + 3} y={markerY + 2}>
                    ×{observationOperationIds.length}
                  </text>
                  <title>{`${observationOperationIds.length} observation-only checkpoint${observationOperationIds.length === 1 ? "" : "s"} folded between ${gap.fromOperationId} and ${gap.toOperationId}: ${observationOperationIds.join(", ")}`}</title>
                </g>,
              ];
            })}
          </g>
          <g className="diagnosis-operation-sequence-nodes">
            {positions.map(({ item, x }) => {
              const { operation } = item;
              const pathLabel = `${item.occurrenceIndices.length} provenance path${item.occurrenceIndices.length === 1 ? "" : "s"}`;
              return (
                <g
                  key={operation.operation_id}
                  className={pathStateClass(item.occurrenceIndices)}
                  data-operation-id={operation.operation_id}
                data-diagnostic-operation={operation.operation_id}
                  data-operation-index={operation.operation_index}
                  data-occurrence-indices={item.occurrenceIndices.join(",")}
                  data-occurrence-count={item.occurrenceIndices.length}
                >
                  <circle
                    className={
                      operation.actor_agent_id === resolvedAgentId
                        ? "is-agent-operation"
                        : undefined
                    }
                    cx={x}
                    cy={centerY}
                    r={nodeRadius}
                    data-actor-agent-id={operation.actor_agent_id}
                  />
                  <text x={x} y={centerY + 2.5} textAnchor="middle">
                    {operation.operation_id}
                  </text>

                </g>
              );
            })}
          </g>
          <g className="diagnosis-operation-sequence-input-units">
            {agentUnitPlacements.flatMap(
              ({ unit, beforeOperationId, targetX }) =>
                unit.inputUnit
                  ? [
                      <g
                        key={`${beforeOperationId}:${unit.inputUnit.nodeId}`}
                        {...diagnosticUnitTooltip({ ...unit.inputUnit, operationId: beforeOperationId })}
                        className={pathStateClass(unit.occurrenceIndices)}
                        data-before-operation-id={beforeOperationId}
                        data-input-unit-id={unit.inputUnit.unit.unitId}
                        data-occurrence-indices={unit.occurrenceIndices.join(",")}
                        onMouseEnter={() => showPathsFor(unit.occurrenceIndices)}
                        onMouseLeave={clearHoveredPaths}
                      >
                        <rect
                          x={targetX - inputMarkerWidth / 2}
                          y={inputMarkerY - inputMarkerHeight / 2}
                          width={inputMarkerWidth}
                          height={inputMarkerHeight}
                          rx={2}
                          fill={
                            unit.inputUnit.role
                              ? ROLE_COLORS[unit.inputUnit.role]
                              : VISUAL_STATE_COLORS.unclassifiedUnit
                          }
                        />
                        <text
                          x={targetX}
                          y={inputMarkerY + 1.5}
                          textAnchor="middle"
                        >
                          {unit.inputUnit.label}
                        </text>

                      </g>,
                    ]
                  : [],
            )}
          </g>
          <g className="diagnosis-operation-sequence-units is-agent-inputs">
            {agentUnitPlacements.map(
              ({ unit, intervalIndex, beforeOperationId, x, y }) => (
              <g
                key={`${beforeOperationId}:${unit.nodeId}`}
                {...diagnosticUnitTooltip({ ...unit, operationId: beforeOperationId })}
                className={pathStateClass(unit.occurrenceIndices)}
                data-before-operation-id={beforeOperationId}
                data-interval-index={intervalIndex}
                data-unit-type="agent_unit"
                data-unit-id={unit.unit.unitId}
                data-occurrence-indices={unit.occurrenceIndices.join(",")}
                onMouseEnter={() => showPathsFor(unit.occurrenceIndices)}
                onMouseLeave={clearHoveredPaths}
              >
                <rect
                  x={x - unitWidth / 2}
                  y={y - unitHeight / 2}
                  width={unitWidth}
                  height={unitHeight}
                  rx={3}
                  fill={
                    unit.role
                      ? ROLE_COLORS[unit.role]
                      : VISUAL_STATE_COLORS.unclassifiedUnit
                  }
                />
                <text x={x} y={y + 2} textAnchor="middle">
                  {unit.label}
                </text>

              </g>
              ),
            )}
          </g>
          <g className="diagnosis-operation-sequence-units is-outputs">
            {outputUnitPlacements.map(
              ({ unit, intervalIndex, afterOperationId, x, y }) => (
              <g
                key={`${afterOperationId}:${unit.occurrenceIndex}`}
                {...diagnosticUnitTooltip({ unit: unit.unit, role: unit.role, pool: unit.observedAt[0] })}
                className={pathStateClass([unit.occurrenceIndex])}
                data-after-operation-id={afterOperationId}
                data-interval-index={intervalIndex}
                data-occurrence-index={unit.occurrenceIndex}
                data-unit-id={unit.unit.unitId}
                data-occurrence-indices={unit.occurrenceIndex}
                onMouseEnter={() => showPathsFor([unit.occurrenceIndex])}
                onMouseLeave={clearHoveredPaths}
              >
                <rect
                  x={x - unitWidth / 2}
                  y={y - unitHeight / 2}
                  width={unitWidth}
                  height={unitHeight}
                  rx={3}
                  fill={
                    unit.role
                      ? ROLE_COLORS[unit.role]
                      : VISUAL_STATE_COLORS.unclassifiedUnit
                  }
                />
                <text x={x} y={y + 2} textAnchor="middle">
                  {unit.unit.unitId}
                </text>
                <title>{`${unit.unit.unitId}${unit.role ? ` · ${formatRoleLabels(unit.role)}` : ""}\nAppears after ${afterOperationId}\nObserved at ${unit.observedAt.map((pool) => pool.operationId).join(", ")}\n${unit.explanation}`}</title>
              </g>
              ),
            )}
          </g>
        </svg>
      </div>
    </section>
  );
};

function evidenceScope(rule: DiagnosticRule) {
  return rule.locationScopes.map(scope => {
    if (scope.type === "operation_input") return "Operation input";
    if (scope.type === "global_information_pool") return "Global context";
    return rule.localEvidence === "reconstructed" ? "Reconstructed local context" : "Retained local context";
  }).join(" + ");
}

function ruleLabel(statement: string) {
  // Shorten only a contiguous list of at least four agent IDs in a heading.
  return formatRoleLabels(statement).replace(/\bA\d+(?:, A\d+){3,}\b/g, list => {
    const ids = list.split(", ");
    return ids.every((id, i) => Number(id.slice(1)) === Number(ids[0].slice(1)) + i)
      ? ids[0] + "–" + ids.at(-1) : list;
  });
}

const RuleRow = ({
  rule,
  evaluation,
  issueCount,
  selected,
  onSelect,
}: {
  rule: DiagnosticRule;
  evaluation?: DiagnosticEvaluation;
  issueCount: number;
  selected: boolean;
  onSelect: () => void;
}) => {
  const meta = CONCERN_META[rule.concern];
  return (
    <button
      type="button"
      className={`diagnosis-rule-row${selected ? " is-selected" : ""}`}
      aria-pressed={selected}
      onClick={onSelect}
    >
      <span
        className="diagnosis-rule-symbol"
        role="img"
        aria-label={meta.label}
        title={meta.label}
      >
        {meta.symbol}
      </span>
      <span className="diagnosis-rule-copy">
        <span className="diagnosis-rule-statement">{ruleLabel(rule.statement)}</span>
        {evaluation && (
          <span className={`diagnosis-rule-summary is-${evaluation.verdict}`}>
            {formatRoleLabels(evaluation.summary ?? "")}
          </span>
        )}
      </span>
      <span
        className={`diagnosis-rule-count${issueCount > 0 ? " has-findings" : ""}${evaluation?.verdict === "unknown" ? " is-unknown" : ""}`}
        aria-label={evaluation?.verdict === "unknown" ? "Insufficient evidence" : evaluation?.verdict === "pass" ? "Passed" : `${issueCount} detected issues`}
        title={`${issueCount} detected issue${issueCount === 1 ? "" : "s"}${evaluation ? ` · ${evaluation.verdict}` : ""}`}
      >
        {evaluation?.verdict === "unknown" ? "?" : evaluation?.verdict === "pass" ? "✓" : issueCount}
      </span>
    </button>
  );
};

const EvaluationSummary = ({
  evaluation,
  compact: compactLayout = false,
}: {
  evaluation: DiagnosticEvaluation;
  compact?: boolean;
}) => {
  const issueCount = diagnosticEvaluationIssueCount(evaluation);
  const icon = evaluation.verdict === "issue"
    ? <ExclamationCircleOutlined />
    : evaluation.verdict === "unknown"
      ? <QuestionOutlined />
      : <CheckOutlined />;
  return (
    <div
      className={`diagnosis-evaluation-summary is-${evaluation.verdict}${compactLayout ? " is-compact" : ""}`}
    >
      {icon}
      <strong>
        {evaluation.verdict === "issue"
          ? `${issueCount} detected issue${issueCount === 1 ? "" : "s"}`
          : evaluation.verdict === "unknown"
            ? "Insufficient evidence"
            : "Evaluation passed"}
      </strong>
      <span>{formatRoleLabels(evaluation.summary ?? "")}</span>
      <p>{formatRoleLabels(evaluation.explanation ?? "")}</p>

    </div>
  );
};

// A partial rollout often has useful direct observations even if no violation
// can be established. Keep those separate from the issue visualizations.
function EvaluationEvidence({ data, evaluation, onOperationChange, onSelectProvenanceUnits }: Pick<
  Props, "data" | "onOperationChange" | "onSelectProvenanceUnits"
> & { evaluation: DiagnosticEvaluation }) {
  const scope = evaluation.resolvedTemporalScope;
  const boundaries = scope.type === "point" ? scope.boundaries : scope.checkpoints;
  const [showAll, setShowAll] = useState(false);
  const matches = evaluation.concern === "should_have" ? evaluation.result.matches : [];
  const sections = [
    { title: "Matched units", items: matches },
    { title: "Supporting evidence", items: evaluation.supportingEvidence },
  ];
  // Show only the recipient's incoming messages immediately preceding a
  // checked turn. Their presence alone says nothing about the payload.
  const deliveries = useMemo(() => {
    if (evaluation.concern !== "should_have") return [];
    const recipients = new Set(boundaries.flatMap(b => b.locations.flatMap(pool =>
      pool.type === "agent_information_pool" ? [pool.agentId + "/" + b.operationId] : [])));
    const nextTurn = new Map<string, string>();
    return [...data.operations].reverse().flatMap(op => {
      const sender = op.actor_agent_id;
      nextTurn.set(sender, op.operation_id);
      if (op.operation_type !== "message_send" || !/^A\d+$/.test(sender)) return [];
      return op.context_effects.flatMap(effect => {
        const agentId = effect.target_agent_id;
        if (effect.effect_type !== "add_information_to_agent" || agentId === sender ||
            !recipients.has(agentId + "/" + nextTurn.get(agentId))) return [];
        const targets = op.output.created_unit_ids.map(stableVersionedLocalUnitId)
          .filter(id => id.startsWith(agentId + "U"))
          .map(unitId => ({ agentId, unitId, stateId: op.after_state_id }));
        return [{op, agentId, targets}];
      });
    }).reverse();
  }, [data, evaluation, boundaries]);
  const reviews = evaluation.concern === "should_not_be_redundant" ? evaluation.result.reviews ?? [] : [];
  const limits = evaluation.limitations.filter(text => text !== evaluation.summary);
  return (
    <div className="diagnosis-observations">
      <EvaluationSummary evaluation={evaluation} />
      {reviews.map(review => {
        const at = data.operations.find(op => op.operation_id === review.checkpoint);
        if (!at) return null;
        const labels = {
          verification: "Additional verification", reminder: "Useful reminder",
          qualification: "New information", unknown: "Uncertain contribution", none: "No new information",
        };
        const local = review.ids.filter(id => id.startsWith(at.actor_agent_id + "U"));
        return (
          <section key={review.checkpoint + review.ids.join("/")} className="diagnosis-repeat-review">
            <div className="diagnosis-observation-row">
              <strong>{labels[review.gain]}</strong>
              <span>{review.source === "unknown" ? "Source unknown" : review.source === "same" ? "Same source" : "Independent sources"}</span>
              <span>·</span>
              <span>{review.conditions === "same" ? "Same conditions" : review.conditions === "changed" ? "Changed conditions" : "Conditions unknown"}</span>
            </div>
            <p>{review.explanation}</p>
            <div className="diagnosis-observation-row">
              {review.operationIds.map(id => (
                <button key={id} title={data.operations.find(op => op.operation_id === id)?.summary}
                  onClick={() => { onSelectProvenanceUnits?.([]); onOperationChange?.(id); }}>
                  {id}
                </button>
              ))}
              <button onClick={() => {
                onSelectProvenanceUnits?.(local.map(unitId => ({
                  agentId: at.actor_agent_id, stateId: at.before_state_id, unitId,
                })));
                onOperationChange?.(review.checkpoint);
              }}>{review.ids.join(" + ")} · {review.checkpoint}</button>
            </div>
          </section>
        );
      })}
      {deliveries.length > 0 && (
        <div className="diagnosis-observation-row">
          <strong>Incoming messages</strong>
          {deliveries.map(({op, agentId, targets}) => (
            <button key={op.operation_id + agentId} title={op.summary}
              onClick={() => {
                onSelectProvenanceUnits?.(targets);
                onOperationChange?.(op.operation_id);
              }}>
              {op.actor_agent_id} → {agentId} · {op.operation_id}
            </button>
          ))}
        </div>
      )}
      {sections.map(({ title, items }) => items.length > 0 && (
        <div className="diagnosis-observation-row" key={title}>
          <strong>{title}</strong>
          {items.flatMap(match => match.observedAt.map(pool => (
            <button key={JSON.stringify([match.unit, pool])} title={match.explanation}
              onClick={() => {
                onSelectProvenanceUnits?.(diagnosticSelectionTargets(data, [{unit: match.unit, pool}]));
                onOperationChange?.(pool.operationId);
              }}>
              {match.unit.unitId} · {pool.operationId}
            </button>
          )))}
        </div>
      ))}
      {boundaries.length > 0 && (
        <div className="diagnosis-observation-row">
          <strong>Checked operations ({boundaries.length})</strong>
          {boundaries.length > 16 && (
            <button aria-expanded={showAll} onClick={() => setShowAll(!showAll)}>
              {showAll ? "Collapse" : "Show all"}
            </button>
          )}
          {(showAll || boundaries.length <= 16 ? boundaries : boundaries.slice(0, 8)).map(boundary => (
            <button key={boundary.operationId} title={boundary.explanation}
              onClick={() => {
                onSelectProvenanceUnits?.([]);
                onOperationChange?.(boundary.operationId);
              }}>
              {boundary.operationId}
            </button>
          ))}
        </div>
      )}
      {limits.length > 0 && <p>{limits.join(" ")}</p>}
    </div>
  );
}

// Keep the aggregate sequence implementation available while it is hidden.
const SHOW_FORBIDDEN_AGGREGATE_SEQUENCES = false;

const ShouldNotHaveEvaluationDetail = ({
  data,
  evaluation,
  onSelectProvenanceUnits,
}: {
  data: ProvenanceDataset;
  evaluation: ShouldNotHaveDiagnosticEvaluation;
  onSelectProvenanceUnits?: (units: readonly ContextUnitHighlightTarget[]) => void;
}) => {
  const lineages = useMemo(
    () => buildShouldNotHaveLineages(data, evaluation),
    [data, evaluation],
  );
  const operationSequencesByAgent = useMemo(
    () =>
      (SHOW_FORBIDDEN_AGGREGATE_SEQUENCES ? groupShouldNotHaveLineagesByAgent(data, lineages) : []).map((group) => {
        const agent = data.description.agents.find(
          (candidate) => candidate.agent_id === group.agentId,
        );
        const pathLabel = agent
          ? agent.description.replace(/^\/root\/?/, "") || "root"
          : "global";
        return {
          agentId: group.agentId,
          agentLabel:
            group.agentId === "GLOBAL"
              ? "Global information pool"
              : `${group.agentId}: ${pathLabel}`,
          items: buildShouldNotHaveOperationSequence(
            data,
            group.lineages,
            group.agentId,
          ),
        };
      }),
    [data, lineages],
  );
  const [selectedOccurrenceIndex, setSelectedOccurrenceIndex] = useState(0);
  useEffect(() => setSelectedOccurrenceIndex(0), [evaluation.evaluationId]);
  const selectedLineage =
    lineages[selectedOccurrenceIndex] ?? lineages[0];

  if (evaluation.verdict !== "issue" || lineages.length === 0) {
    return <EvaluationSummary evaluation={evaluation} />;
  }

  const buildIsComplete =
    !selectedLineage.truncated &&
    selectedLineage.unresolvedReferences.length === 0;
  return (
    <div className="diagnosis-lineage-detail">
      <EvaluationSummary evaluation={evaluation} compact />
      <div
        className="diagnosis-occurrence-tabs diagnosis-unified-tags"
        role="tablist"
        aria-label="Forbidden unit occurrences"
      >
        {lineages.map((lineage) => (
          <button
            key={`${lineage.occurrence.unit.type}:${lineage.occurrence.unit.unitId}:${lineage.occurrenceIndex}`}
            type="button"
            role="tab"
            aria-selected={
              lineage.occurrenceIndex === selectedLineage.occurrenceIndex
            }
            className={
              lineage.occurrenceIndex === selectedLineage.occurrenceIndex
                ? "is-selected"
                : undefined
            }
            onClick={() => {
              setSelectedOccurrenceIndex(lineage.occurrenceIndex);
              const target = lineage.nodes.find(node => node.nodeId === lineage.occurrenceNodeId);
              const pool = lineage.occurrence.observedAt[0];
              if (pool) onSelectProvenanceUnits?.(diagnosticSelectionTargets(data, [{
                unit: lineage.occurrence.unit,
                pool,
                stateId: target?.stateId,
              }]));
            }}
          >
            <DiagnosticTagContent index={lineage.occurrenceIndex + 1}
              title={lineage.occurrence.unit.unitId}
              detail={`${unitTypeLabel(lineage.occurrence.unit)} · ${lineage.occurrence.observedAt.length} pool${lineage.occurrence.observedAt.length === 1 ? "" : "s"}`} />
          </button>
        ))}
      </div>
      <p className="diagnosis-redundancy-explanation diagnosis-forbidden-explanation">
        {formatRoleLabels(selectedLineage.occurrence.explanation ?? "")}
      </p>
      <div className="diagnosis-lineage-heading">
        <div>
          <strong>Upstream provenance</strong>
          <span>
            {selectedLineage.nodes.length} nodes · {selectedLineage.links.length} links · {selectedLineage.rootNodeIds.length} source
            {selectedLineage.rootNodeIds.length === 1 ? "" : "s"}
          </span>
        </div>
        <span className={buildIsComplete ? "is-complete" : "is-partial"}>
          {buildIsComplete ? "Lineage built" : "Partial lineage"}
        </span>
      </div>
      <ShouldNotHaveLineageGraph lineage={selectedLineage} />
      <div className="diagnosis-occurrence-context">
        <div className="diagnosis-observed-pools">
          <strong>Observed in scope</strong>
          <span>
            {selectedLineage.occurrence.observedAt.map((pool) => (
              <span
                key={`${pool.type}:${pool.operationId}:${"stateId" in pool ? pool.stateId : ""}:${"agentId" in pool ? pool.agentId : ""}`}
              >
                {diagnosticObservedPoolLabel(pool)}
              </span>
            ))}
          </span>
        </div>
        {!buildIsComplete && (
          <small className="diagnosis-lineage-warning">
            {[
              selectedLineage.truncated
                ? "The display was truncated at its safety limit."
                : "",
              ...selectedLineage.unresolvedReferences,
            ].filter(Boolean).join(" ")}
          </small>
        )}
      </div>
      {SHOW_FORBIDDEN_AGGREGATE_SEQUENCES && (
      <div className="diagnosis-operation-sequence-list">
        {operationSequencesByAgent.map((sequence) => (
          <ShouldNotHaveOperationSequence
            key={sequence.agentId}
            items={sequence.items}
            agentId={sequence.agentId}
            agentLabel={sequence.agentLabel}
          />
        ))}
      </div>
      )}
    </div>
  );
};

export const ContextDiagnosticView = memo(function ContextDiagnosticView({
  data,
  diagnosticData,
  selectedRuleId: controlledSelectedRuleId,
  onSelectedRuleIdChange,
  onSelectProvenanceUnits,
  onMissingLocationsChange,
  selectedUnits = [],
  selectedOperationId,
  onOperationChange,
}: Props) {
  const result = useMemo(() => {
    if (!diagnosticData) return runContextDiagnosis(data);
    return {
      rules: [...diagnosticData.rules],
      findings: [],
      findingsByRuleId: new Map<string, DiagnosticFinding[]>(
        diagnosticData.rules.map((rule) => [rule.ruleId, []]),
      ),
    };
  }, [data, diagnosticData]);
  const evaluationByRuleId = useMemo(
    () => new Map(
      (diagnosticData?.evaluations ?? []).map((evaluation) => [
        evaluation.ruleId,
        evaluation,
      ]),
    ),
    [diagnosticData],
  );
  const [concernFilter, setConcernFilter] = useState<DiagnosticConcern | "all">(
    "all",
  );
  const [internalSelectedRuleId, setInternalSelectedRuleId] = useState("");
  const selectedRuleId = controlledSelectedRuleId ?? internalSelectedRuleId;
  const setSelectedRuleId = useCallback(
    (ruleId: string) => {
      setInternalSelectedRuleId(ruleId);
      onSelectedRuleIdChange?.(ruleId);
    },
    [onSelectedRuleIdChange],
  );
  const [selectedFindingId, setSelectedFindingId] = useState("");
  const [reviewDecisions, setReviewDecisions] = useState<
    Record<string, ReviewDecision>
  >({});

  const visibleRules = useMemo(() => {
    const hasReview = (e?: DiagnosticEvaluation) =>
      Number(e?.concern === "should_not_be_redundant" && Boolean(e.result.reviews?.length));
    const participants = (rule: DiagnosticRule) => new Set(rule.locationScopes.flatMap(scope =>
      scope.type === "agent_information_pools" ? scope.agentIds : [])).size;
    const originalOrder = new Map(
      result.rules.map((rule, index) => [rule.ruleId, index]),
    );
    return result.rules
      .filter(
        (rule) => concernFilter === "all" || rule.concern === concernFilter,
      )
      .sort((first, second) => {
        const firstEvaluation = evaluationByRuleId.get(first.ruleId);
        const secondEvaluation = evaluationByRuleId.get(second.ruleId);
        const issueDifference =
          (secondEvaluation
            ? diagnosticEvaluationIssueCount(secondEvaluation)
            : 0) -
          (firstEvaluation ? diagnosticEvaluationIssueCount(firstEvaluation) : 0);
        return issueDifference || hasReview(secondEvaluation) - hasReview(firstEvaluation) ||
          Number(secondEvaluation?.verdict === "pass") - Number(firstEvaluation?.verdict === "pass") ||
          Number(first.source.type === "built_in") - Number(second.source.type === "built_in") ||
          participants(second) - participants(first) ||
          (originalOrder.get(first.ruleId) ?? 0) -
            (originalOrder.get(second.ruleId) ?? 0);
      });
  }, [concernFilter, evaluationByRuleId, result.rules]);

  useLayoutEffect(() => {
    if (!controlledSelectedRuleId || concernFilter === "all") return;
    const focusedRule = result.rules.find(
      (rule) => rule.ruleId === controlledSelectedRuleId,
    );
    if (focusedRule && focusedRule.concern !== concernFilter) {
      setConcernFilter(focusedRule.concern);
    }
  }, [concernFilter, controlledSelectedRuleId, result.rules]);

  useEffect(() => {
    if (visibleRules.some((rule) => rule.ruleId === selectedRuleId)) return;
    const firstWithIssue = visibleRules.find(
      (rule) => {
        const evaluation = evaluationByRuleId.get(rule.ruleId);
        return evaluation
          ? diagnosticEvaluationIssueCount(evaluation) > 0
          : (result.findingsByRuleId.get(rule.ruleId)?.length ?? 0) > 0;
      },
    );
    setSelectedRuleId(firstWithIssue?.ruleId ?? visibleRules[0]?.ruleId ?? "");
  }, [
    evaluationByRuleId,
    result.findingsByRuleId,
    selectedRuleId,
    setSelectedRuleId,
    visibleRules,
  ]);

  const selectedRule =
    result.rules.find((rule) => rule.ruleId === selectedRuleId) ?? visibleRules[0];
  const selectedRuleFindings = selectedRule
    ? result.findingsByRuleId.get(selectedRule.ruleId) ?? []
    : [];
  const selectedEvaluation = selectedRule
    ? evaluationByRuleId.get(selectedRule.ruleId)
    : undefined;

  useEffect(() => {
    if (
      selectedRuleFindings.some(
        (finding) => finding.findingId === selectedFindingId,
      )
    ) return;
    setSelectedFindingId(selectedRuleFindings[0]?.findingId ?? "");
  }, [selectedFindingId, selectedRuleFindings]);

  const selectedFinding = selectedRuleFindings.find(
    (finding) => finding.findingId === selectedFindingId,
  );
  const selectedOperationIds = new Set(selectedFinding?.operationIds ?? []);
  const selection = useDiagnosticSelection(data, selectedUnits, selectedOperationId, onSelectProvenanceUnits, onOperationChange);
  const metadataTooltip = useDiagnosticMetadataTooltip(data, selectedRule?.ruleId);
  return (
    <div className="context-diagnosis-view" {...metadataTooltip.handlers} {...selection}>
      {metadataTooltip.tooltip}
      <div className="diagnosis-workspace">
        <aside className="diagnosis-rule-panel" aria-label="Diagnostic rules">
          <div className="diagnosis-panel-heading">
            <span>RULES · {visibleRules.length}</span>
            {diagnosticData && (
              <span className="diagnosis-totals">
                {(["issue", "pass", "unknown"] as const).map(verdict => (
                  <span key={verdict}>
                    {visibleRules.filter(rule => evaluationByRuleId.get(rule.ruleId)?.verdict === verdict).length} {verdict === "issue" ? "flagged" : verdict}
                  </span>
                ))}
              </span>
            )}
          </div>
          <div className="diagnosis-rule-list">
            {visibleRules.map((rule) => {
              const evaluation = evaluationByRuleId.get(rule.ruleId);
              const issueCount = evaluation
                ? diagnosticEvaluationIssueCount(evaluation)
                : result.findingsByRuleId.get(rule.ruleId)?.length ?? 0;
              return (
                <RuleRow
                  key={rule.ruleId}
                  rule={rule}
                  evaluation={evaluation}
                  issueCount={issueCount}
                  selected={rule.ruleId === selectedRule?.ruleId}
                  onSelect={() => setSelectedRuleId(rule.ruleId)}
                />
              );
            })}
          </div>
        </aside>

        <section className="diagnosis-evidence-panel" aria-label="Diagnostic evidence review">
          {selectedRule ? (
            <>
              <div className="diagnosis-rule-detail">
                <span
                  className="diagnosis-concern-mark"
                >
                  {CONCERN_META[selectedRule.concern].symbol}
                </span>
                <div className="diagnosis-rule-title">
                  <span className="diagnosis-rule-kind">{CONCERN_META[selectedRule.concern].label} · {evidenceScope(selectedRule)}</span>
                  <strong>{ruleLabel(selectedRule.statement)}</strong>
                </div>
                <RuleSourceExplanation key={selectedRule.ruleId} rule={selectedRule} />
              </div>

              {selectedRuleFindings.length > 0 ? (
                <>
                  <div className="diagnosis-finding-tabs" role="tablist">
                    {selectedRuleFindings.map((finding, index) => (
                      <button
                        key={finding.findingId}
                        type="button"
                        role="tab"
                        aria-selected={finding.findingId === selectedFinding?.findingId}
                        className={
                          finding.findingId === selectedFinding?.findingId
                            ? "is-selected"
                            : undefined
                        }
                        onClick={() => setSelectedFindingId(finding.findingId)}
                      >
                        <span className={`severity-dot is-${finding.severity}`} />
                        {index + 1}
                      </button>
                    ))}
                  </div>

                  {selectedFinding && (
                    <div className="diagnosis-selected-finding">
                      <div className="diagnosis-finding-heading">
                        <div>
                          <strong>{selectedFinding.title}</strong>
                          <span>{formatRoleLabels(selectedFinding.explanation ?? "")}</span>
                        </div>
                        <span className={`diagnosis-confidence is-${selectedFinding.severity}`}>
                          {Math.round(selectedFinding.confidence * 100)}%
                        </span>
                      </div>

                      <EvidenceGraph finding={selectedFinding} />

                      <div className="diagnosis-operation-strip" aria-label="Affected operations">
                        <span className="diagnosis-operation-strip-label">O0</span>
                        <div className="diagnosis-operation-ticks">
                          {data.operations.map((operation) => (
                            <span key={operation.operation_id}
                              data-diagnostic-operation={operation.operation_id}
                              className={`diagnosis-operation-tick is-${operation.operation_type}${selectedOperationIds.has(operation.operation_id) ? " is-affected" : ""}`}
                            />
                          ))}
                        </div>
                        <span className="diagnosis-operation-strip-label">
                          O{Math.max(0, data.operations.length - 1)}
                        </span>
                      </div>

                      <div className="diagnosis-review-row">
                        <div className="diagnosis-recommendation">
                          <ExclamationCircleOutlined />
                          <span>{selectedFinding.recommendation}</span>
                        </div>
                        <div className="diagnosis-review-actions" aria-label="Human diagnosis">
                          <Tooltip title="Confirm issue">
                            <button
                              type="button"
                              className={reviewDecisions[selectedFinding.findingId] === "confirmed" ? "is-active" : undefined}
                              aria-pressed={reviewDecisions[selectedFinding.findingId] === "confirmed"}
                              onClick={() => setReviewDecisions((current) => ({ ...current, [selectedFinding.findingId]: "confirmed" }))}
                            >
                              <CheckOutlined />
                            </button>
                          </Tooltip>
                          <Tooltip title="Needs more evidence">
                            <button
                              type="button"
                              className={reviewDecisions[selectedFinding.findingId] === "inspect" ? "is-active" : undefined}
                              aria-pressed={reviewDecisions[selectedFinding.findingId] === "inspect"}
                              onClick={() => setReviewDecisions((current) => ({ ...current, [selectedFinding.findingId]: "inspect" }))}
                            >
                              <QuestionOutlined />
                            </button>
                          </Tooltip>
                          <Tooltip title="Dismiss candidate">
                            <button
                              type="button"
                              className={reviewDecisions[selectedFinding.findingId] === "dismissed" ? "is-active" : undefined}
                              aria-pressed={reviewDecisions[selectedFinding.findingId] === "dismissed"}
                              onClick={() => setReviewDecisions((current) => ({ ...current, [selectedFinding.findingId]: "dismissed" }))}
                            >
                              <CloseOutlined />
                            </button>
                          </Tooltip>
                        </div>
                      </div>
                    </div>
                  )}
                </>
              ) : selectedEvaluation && selectedEvaluation.verdict !== "issue" &&
                  !(selectedEvaluation.concern === "should_be_preserved" && selectedEvaluation.result.comparisons.length) ? (
                <EvaluationEvidence key={selectedEvaluation.evaluationId} data={data}
                  evaluation={selectedEvaluation} onOperationChange={onOperationChange}
                  onSelectProvenanceUnits={onSelectProvenanceUnits} />
              ) : selectedEvaluation?.concern === "should_not_have" ? (
                <ShouldNotHaveEvaluationDetail
                  onSelectProvenanceUnits={onSelectProvenanceUnits}
                  data={data}
                  evaluation={selectedEvaluation}
                />
              ) : selectedEvaluation?.concern === "should_have" && selectedEvaluation.verdict === "issue" ? (
                <ShouldHaveEvidenceDetail
        onMissingLocationsChange={onMissingLocationsChange}
                  onSelectProvenanceUnits={onSelectProvenanceUnits}
                  data={data}
                  evaluation={selectedEvaluation}
                  roleColors={ROLE_COLORS}
                >
                  <EvaluationSummary evaluation={selectedEvaluation} compact />
                </ShouldHaveEvidenceDetail>
              ) : selectedEvaluation?.concern === "should_not_be_redundant" &&
                  selectedEvaluation.verdict === "issue" &&
                  selectedEvaluation.result.groups.length > 0 ? (
                <RedundancyEvaluationDetail
                  onSelectProvenanceUnits={onSelectProvenanceUnits}
                  data={data}
                  evaluation={selectedEvaluation}
                  roleColors={ROLE_COLORS}
                >
                  <EvaluationSummary evaluation={selectedEvaluation} compact />
                </RedundancyEvaluationDetail>
              ) : selectedEvaluation?.concern === "should_not_contradict" &&
                  selectedEvaluation.verdict === "issue" &&
                  selectedEvaluation.result.conflicts.length > 0 ? (
                <ContradictionEvaluationDetail
                  onSelectProvenanceUnits={onSelectProvenanceUnits}
                  data={data}
                  evaluation={selectedEvaluation}
                  roleColors={ROLE_COLORS}
                >
                  <EvaluationSummary evaluation={selectedEvaluation} compact />
                </ContradictionEvaluationDetail>
              ) : selectedEvaluation?.concern === "should_be_preserved" &&
                  selectedEvaluation.result.comparisons.length > 0 ? (
                <PreservationEvaluationDetail
        onSelectProvenanceUnits={onSelectProvenanceUnits}
                  key={selectedEvaluation.evaluationId}
                  data={data}
                  evaluation={selectedEvaluation}
                  roleColors={ROLE_COLORS}
                >
                  <EvaluationSummary evaluation={selectedEvaluation} compact />
                </PreservationEvaluationDetail>
              ) : selectedEvaluation ? (
                <EvaluationSummary evaluation={selectedEvaluation} />
              ) : (
                <div className="diagnosis-no-finding">
                  <CheckOutlined />
                  <strong>No suspicious evidence found</strong>
                  <span>{selectedRule.rationale}</span>
                </div>
              )}
            </>
          ) : (
            <div className="diagnosis-no-finding">
              <QuestionOutlined />
              <strong>No rule selected</strong>
            </div>
          )}
        </section>
      </div>
    </div>
  );
});
