import type { ResolvedInformationPoolRef } from "../diagnosisEvaluationTypes";
import type { ContextUnitHighlightTarget } from "../contextUnitProvenance";
import { Card, Select } from "antd";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  createContextSnapshotModel,
  type ContextSnapshotModel,
  type SnapshotAgentContext,
  type SnapshotAgentUpdate,
  type SnapshotUnit,
  type SnapshotUpdate,
} from "../contextSnapshotModel";
import type { DiagnosticDatasetSidecar } from "../diagnosisDataLoader";
import type { DiagnosticConcern } from "../diagnosisTypes";
import type {
  ContextRole,
  ProvenanceDataset,
  ProvenanceOperation,
} from "../provenanceTypes";
import { UNIT_ROLE_META } from "../visualEncoding";
import {
  ContextDiagnosticView,
  DIAGNOSTIC_CONCERN_FILTER_OPTIONS,
} from "./ContextDiagnosticView";

interface Props {
  selectedUnits?: readonly ContextUnitHighlightTarget[];
  onMissingLocationsChange?: (pools: readonly ResolvedInformationPoolRef[]) => void;
  onSelectProvenanceUnits?: (units: readonly ContextUnitHighlightTarget[]) => void;
  data: ProvenanceDataset;
  diagnosticData?: DiagnosticDatasetSidecar;
  selectedDiagnosticRuleId?: string;
  onSelectedDiagnosticRuleIdChange?: (ruleId: string) => void;
  empty?: boolean;
  selectedOperationId?: string;
  onOperationChange?: (operationId: string) => void;
  onLayoutChange?: (snapshot: ContextSnapshotLayoutSnapshot) => void;
}

const ROLE_META = UNIT_ROLE_META;

export { ROLE_META as SNAPSHOT_ROLE_META };

const ROLE_ORDER: ContextRole[] = [
  "c_goal",
  "c_instr",
  "c_tools",
  "c_know",
  "c_artifact",
  "c_state",
  "c_mem",
];

const OPERATION_LABELS: Record<
  ProvenanceOperation["operation_type"],
  string
> = {
  model_call: "Model",
  tool_call: "Tool",
  message_send: "Message",
};

export interface SnapshotBounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface PositionedSnapshotUnit<
  T extends SnapshotUnit = SnapshotUnit,
> {
  unit: T;
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface SnapshotLocalLayoutGroup {
  agent: SnapshotAgentContext;
  x: number;
  y: number;
  width: number;
  height: number;
  labelX: number;
  labelY: number;
  positions: PositionedSnapshotUnit[];
}

export interface SnapshotUpdateLayoutGroup {
  agent: SnapshotAgentUpdate;
  x: number;
  y: number;
  width: number;
  height: number;
  positions: PositionedSnapshotUnit<SnapshotUpdate>[];
}

export interface ContextSnapshotChartLayout {
  width: number;
  height: number;
  globalBounds: SnapshotBounds;
  localBounds: SnapshotBounds;
  inputBounds: SnapshotBounds;
  outputBounds: SnapshotBounds;
  updateBounds: SnapshotBounds;
  agentTerritoryTop: number;
  operationBox: SnapshotBounds;
  globalPositions: PositionedSnapshotUnit[];
  globalMappingCountByUnit: Map<string, number>;
  localGroups: SnapshotLocalLayoutGroup[];
  inputPositions: PositionedSnapshotUnit[];
  outputPositions: PositionedSnapshotUnit[];
  updateGroups: SnapshotUpdateLayoutGroup[];
}

export interface ContextSnapshotLayoutSnapshot {
  runId: string;
  model: ContextSnapshotModel;
  chart: ContextSnapshotChartLayout;
}

const unitHeightForBounds = (bounds: SnapshotBounds) =>
  Math.max(2.1, Math.min(11, bounds.height));

const packUnits = <T extends SnapshotUnit>(
  units: readonly T[],
  bounds: SnapshotBounds,
): PositionedSnapshotUnit<T>[] => {
  if (units.length === 0 || bounds.width <= 0 || bounds.height <= 0) return [];
  const gap = Math.min(0.75, (bounds.width / units.length) * 0.16);
  const unitWidth = Math.max(
    0.25,
    (bounds.width - gap * Math.max(0, units.length - 1)) / units.length,
  );
  const unitHeight = unitHeightForBounds(bounds);
  const top = bounds.y + Math.max(0, (bounds.height - unitHeight) / 2);
  return units.map((unit, index) => {
    return {
      unit,
      x: bounds.x + index * (unitWidth + gap),
      y: top,
      width: unitWidth,
      height: unitHeight,
    };
  });
};

const packFixedWidthUnits = <T extends SnapshotUnit>(
  units: readonly T[],
  bounds: SnapshotBounds,
  unitWidth: number,
  gap: number,
): PositionedSnapshotUnit<T>[] => {
  const unitHeight = unitHeightForBounds(bounds);
  const top = bounds.y + Math.max(0, (bounds.height - unitHeight) / 2);
  return units.map((unit, index) => ({
    unit,
    x: bounds.x + index * (unitWidth + gap),
    y: top,
    width: unitWidth,
    height: unitHeight,
  }));
};

const centeredRowX = (
  centerX: number,
  rowWidth: number,
  bounds: SnapshotBounds,
) =>
  Math.max(
    bounds.x,
    Math.min(centerX - rowWidth / 2, bounds.x + bounds.width - rowWidth),
  );

const centeredRowCapacity = (centerX: number, bounds: SnapshotBounds) =>
  Math.max(
    0.25,
    2 *
      Math.max(
        0,
        Math.min(centerX - bounds.x, bounds.x + bounds.width - centerX),
      ),
  );

const curveBetween = (
  source: { x: number; y: number },
  target: { x: number; y: number },
) => {
  const direction = target.y >= source.y ? 1 : -1;
  const bend = Math.max(6, Math.abs(target.y - source.y) * 0.46);
  return `M${source.x},${source.y} C${source.x},${
    source.y + direction * bend
  } ${target.x},${target.y - direction * bend} ${target.x},${target.y}`;
};

export const defaultContextSnapshotOperationId = (data: ProvenanceDataset) => {
  const initialAgentId = data.description.agents[0]?.agent_id;
  return data.operations.find((operation) => {
    const mappingCount = operation.input.local_to_input.length;
    return (
      operation.actor_agent_id !== initialAgentId &&
      mappingCount >= 2 &&
      mappingCount <= 8 &&
      operation.context_effects.some(
        (effect) => effect.effect_type !== "no_context_change",
      )
    );
  })?.operation_id ?? data.operations[0]?.operation_id ?? "";
};

export function ContextSnapshotView({
  data,
  diagnosticData,
  selectedDiagnosticRuleId,
  onSelectedDiagnosticRuleIdChange,
  onSelectProvenanceUnits,
  onMissingLocationsChange,
  selectedUnits,
  empty = false,
  selectedOperationId: controlledOperationId,
  onOperationChange,
  onLayoutChange,
}: Props) {
  const containerRef = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ width: 560, height: 260 });
  const [diagnosisConcernFilter, setDiagnosisConcernFilter] = useState<
    DiagnosticConcern | "all"
  >("all");
  const [internalOperationId, setInternalOperationId] = useState(() =>
    defaultContextSnapshotOperationId(data),
  );
  const selectedOperationId = controlledOperationId ?? internalOperationId;
  const handleOperationChange = (operationId: string) => {
    setInternalOperationId(operationId);
    onOperationChange?.(operationId);
  };

  useLayoutEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    const update = (width: number, height: number) => {
      if (width <= 0 || height <= 0) return;
      setSize((current) =>
        Math.abs(current.width - width) < 0.5 &&
        Math.abs(current.height - height) < 0.5
          ? current
          : { width, height },
      );
    };
    update(container.clientWidth, container.clientHeight);
    const observer = new ResizeObserver(([entry]) => {
      update(entry.contentRect.width, entry.contentRect.height);
    });
    observer.observe(container);
    return () => observer.disconnect();
  }, []);

  const selectedOperation =
    data.operations.find(
      (operation) => operation.operation_id === selectedOperationId,
    ) ?? data.operations[0];
  const model = useMemo(
    () =>
      selectedOperation
        ? createContextSnapshotModel(data, selectedOperation)
        : undefined,
    [data, selectedOperation],
  );

  const chart = useMemo<ContextSnapshotChartLayout | undefined>(() => {
    if (!model) return undefined;
    const width = Math.max(1, size.width);
    const height = Math.max(1, size.height);
    const plotTop = 2;
    const plotHeight = Math.max(1, height - 4);
    const plotLeft = 1;
    const plotWidth = Math.max(1, width - plotLeft * 2);
    const layerGap = 3.5;
    const layerHeight = Math.max(1, plotHeight - layerGap * 4);
    const globalHeight = layerHeight * 0.17;
    const localHeight = layerHeight * 0.29;
    const inputHeight = layerHeight * 0.17;
    const outputHeight = layerHeight * 0.17;
    const updateHeight = Math.max(
      1,
      layerHeight -
        globalHeight -
        localHeight -
        inputHeight -
        outputHeight,
    );
    const globalBounds: SnapshotBounds = {
      x: plotLeft,
      y: plotTop,
      width: plotWidth,
      height: globalHeight,
    };
    const localBounds: SnapshotBounds = {
      x: plotLeft,
      y: globalBounds.y + globalBounds.height + layerGap,
      width: plotWidth,
      height: localHeight,
    };
    const inputBounds: SnapshotBounds = {
      x: plotLeft,
      y: localBounds.y + localBounds.height + layerGap,
      width: plotWidth,
      height: inputHeight,
    };
    const outputBounds: SnapshotBounds = {
      x: plotLeft,
      y: inputBounds.y + inputBounds.height + layerGap,
      width: plotWidth,
      height: outputHeight,
    };
    const updateBounds: SnapshotBounds = {
      x: plotLeft,
      y: outputBounds.y + outputBounds.height + layerGap,
      width: plotWidth,
      height: updateHeight,
    };

    const updatedAgentIds = new Set(
      model.agentUpdates
        .filter((agent) => agent.updates.length > 0)
        .map((agent) => agent.agentId),
    );
    const activeAgentContexts = model.agentContexts.filter(
      (agent) =>
        agent.units.length > 0 ||
        agent.isActor ||
        updatedAgentIds.has(agent.agentId),
    );
    const localAgentGap = Math.min(7, Math.max(4, width * 0.009));
    const localContentX = localBounds.x + 1;
    const localContentWidth = Math.max(1, localBounds.width - 2);
    const actorContext = activeAgentContexts.find((agent) => agent.isActor);
    const otherContexts = activeAgentContexts.filter((agent) => !agent.isActor);
    const actorOrderIndex = Math.floor(activeAgentContexts.length / 2);
    const orderedAgentContexts = actorContext
      ? [
          ...otherContexts.slice(0, actorOrderIndex),
          actorContext,
          ...otherContexts.slice(actorOrderIndex),
        ]
      : activeAgentContexts;
    const updateCountByAgent = new Map(
      model.agentUpdates.map((agent) => [
        agent.agentId,
        agent.updates.length,
      ]),
    );
    const localUnitCount = orderedAgentContexts.reduce(
      (sum, agent) => sum + agent.units.length,
      0,
    );
    const agentGapCount = orderedAgentContexts.length + 1;
    const unitAvailableWidth = Math.max(
      0.25,
      localContentWidth - localAgentGap * agentGapCount,
    );
    const localUnitGap = Math.min(
      0.75,
      (unitAvailableWidth / Math.max(1, localUnitCount)) * 0.16,
    );
    const updateLayerUnitHeight = unitHeightForBounds({
      x: updateBounds.x,
      y: updateBounds.y + 2,
      width: updateBounds.width,
      height: Math.max(1, updateBounds.height - 4),
    });
    const updateLayerMaxUnitWidth = updateLayerUnitHeight * 2;
    const updateLayerUnitGap = Math.min(
      0.75,
      updateLayerMaxUnitWidth * 0.16,
    );
    const localDemand = (
      agent: (typeof activeAgentContexts)[number],
      unitWidth: number,
    ) =>
      agent.units.length * unitWidth +
      Math.max(0, agent.units.length - 1) * localUnitGap;
    const updateDemand = (agent: (typeof activeAgentContexts)[number]) => {
      const count = updateCountByAgent.get(agent.agentId) ?? 0;
      return (
        count * updateLayerMaxUnitWidth +
        Math.max(0, count - 1) * updateLayerUnitGap
      );
    };
    const minimumAgentWidth = (
      agent: (typeof activeAgentContexts)[number],
    ) => Math.min(52, Math.max(24, (agent.label.length + 2) * 4));
    const totalAgentDemand = (localWidth: number, updateScale: number) =>
      orderedAgentContexts.reduce(
        (sum, agent) =>
          sum +
          Math.max(
            localDemand(agent, localWidth),
            updateDemand(agent) * updateScale,
            minimumAgentWidth(agent),
          ),
        0,
      );
    const minimumLocalUnitWidth = 0.25;
    let updateDemandScale = 1;
    if (
      totalAgentDemand(minimumLocalUnitWidth, updateDemandScale) >
      unitAvailableWidth
    ) {
      let lowerScale = 0;
      let upperScale = 1;
      for (let iteration = 0; iteration < 32; iteration += 1) {
        const candidateScale = (lowerScale + upperScale) / 2;
        if (
          totalAgentDemand(minimumLocalUnitWidth, candidateScale) <=
          unitAvailableWidth
        ) {
          lowerScale = candidateScale;
        } else {
          upperScale = candidateScale;
        }
      }
      updateDemandScale = lowerScale;
    }
    let lowerLocalWidth = minimumLocalUnitWidth;
    let upperLocalWidth = Math.max(minimumLocalUnitWidth, unitAvailableWidth);
    for (let iteration = 0; iteration < 40; iteration += 1) {
      const candidateWidth = (lowerLocalWidth + upperLocalWidth) / 2;
      if (
        totalAgentDemand(candidateWidth, updateDemandScale) <=
        unitAvailableWidth
      ) {
        lowerLocalWidth = candidateWidth;
      } else {
        upperLocalWidth = candidateWidth;
      }
    }
    const localUnitWidth = lowerLocalWidth;
    const agentPixelWidth = (agent: (typeof activeAgentContexts)[number]) =>
      Math.max(
        localDemand(agent, localUnitWidth),
        updateDemand(agent) * updateDemandScale,
        minimumAgentWidth(agent),
      );
    const localLayerUnitHeight = unitHeightForBounds(localBounds);
    const localLayerUnitTop =
      localBounds.y + (localBounds.height - localLayerUnitHeight) / 2;
    const agentTerritoryTop = localLayerUnitTop - 1.5;
    const createLocalGroup = (
      agent: (typeof activeAgentContexts)[number],
      x: number,
    ) => {
      const agentWidth = agentPixelWidth(agent);
      const localRowWidth = localDemand(agent, localUnitWidth);
      const positions = packFixedWidthUnits(
        agent.units,
        {
          x: x + Math.max(0, (agentWidth - localRowWidth) / 2),
          y: localBounds.y,
          width: localRowWidth,
          height: localBounds.height,
        },
        localUnitWidth,
        localUnitGap,
      );
      return {
        agent,
        x,
        y: localBounds.y,
        width: agentWidth,
        height: localBounds.height,
        labelX: x + agentWidth / 2,
        labelY: localLayerUnitTop - 3.6,
        positions,
      };
    };
    let nextLocalX = localContentX + localAgentGap;
    let localGroups = orderedAgentContexts.map((agent) => {
      const group = createLocalGroup(agent, nextLocalX);
      nextLocalX += agentPixelWidth(agent) + localAgentGap;
      return group;
    });

    const originalGlobalOrder = new Map(
      model.globalUnits.map((unit, index) => [unit.stableId, index]),
    );
    const orderGlobalUnits = (groups: typeof localGroups) => {
      const localTargetX = new Map(
        groups.flatMap((group) =>
          group.positions.map((position) => [
            `${group.agent.agentId}:${position.unit.stableId}`,
            position.x + position.width / 2,
          ] as const),
        ),
      );
      const targetPositions = new Map<string, number[]>();
      model.globalMappings.forEach((mapping) => {
        const targetX = localTargetX.get(
          `${mapping.targetAgentId}:${mapping.targetUnitId}`,
        );
        if (targetX === undefined) return;
        const values = targetPositions.get(mapping.globalUnitId) ?? [];
        values.push(targetX);
        targetPositions.set(mapping.globalUnitId, values);
      });
      const score = (stableId: string) => {
        const values = targetPositions.get(stableId);
        return values?.length
          ? values.reduce((sum, value) => sum + value, 0) / values.length
          : Number.POSITIVE_INFINITY;
      };
      const units = [...model.globalUnits].sort((first, second) => {
        const roleDifference =
          ROLE_ORDER.indexOf(first.role) - ROLE_ORDER.indexOf(second.role);
        return (
          roleDifference ||
          score(first.stableId) - score(second.stableId) ||
          (originalGlobalOrder.get(first.stableId) ?? 0) -
            (originalGlobalOrder.get(second.stableId) ?? 0)
        );
      });
      return { units, targetPositions };
    };
    const reorderLocalGroups = (
      groups: typeof localGroups,
      orderedGlobalUnits: SnapshotUnit[],
    ) => {
      const globalOrder = new Map(
        orderedGlobalUnits.map((unit, index) => [unit.stableId, index]),
      );
      const sourcePositions = new Map<string, number[]>();
      model.globalMappings.forEach((mapping) => {
        const sourceOrder = globalOrder.get(mapping.globalUnitId);
        if (sourceOrder === undefined) return;
        const targetKey = `${mapping.targetAgentId}:${mapping.targetUnitId}`;
        const values = sourcePositions.get(targetKey) ?? [];
        values.push(sourceOrder);
        sourcePositions.set(targetKey, values);
      });
      return groups.map((group) => {
        const originalOrder = new Map(
          group.agent.units.map((unit, index) => [unit.stableId, index]),
        );
        const sourceScore = (stableId: string) => {
          const values = sourcePositions.get(
            `${group.agent.agentId}:${stableId}`,
          );
          return values?.length
            ? values.reduce((sum, value) => sum + value, 0) / values.length
            : Number.POSITIVE_INFINITY;
        };
        const units = [...group.agent.units].sort(
          (first, second) =>
            sourceScore(first.stableId) - sourceScore(second.stableId) ||
            (originalOrder.get(first.stableId) ?? 0) -
              (originalOrder.get(second.stableId) ?? 0),
        );
        return createLocalGroup({ ...group.agent, units }, group.x);
      });
    };

    let globalOrdering = orderGlobalUnits(localGroups);
    for (let iteration = 0; iteration < 3; iteration += 1) {
      localGroups = reorderLocalGroups(localGroups, globalOrdering.units);
      globalOrdering = orderGlobalUnits(localGroups);
    }
    const orderedGlobalUnits = globalOrdering.units;
    const globalTargetPositions = globalOrdering.targetPositions;
    const globalOuterGap = localAgentGap;
    const globalPositions = packUnits(orderedGlobalUnits, {
      x: globalBounds.x + globalOuterGap,
      y: globalBounds.y,
      width: Math.max(1, globalBounds.width - globalOuterGap * 2),
      height: globalBounds.height,
    });

    const agentZoneBounds = (
      groupIndex: number,
      bounds: SnapshotBounds,
    ): SnapshotBounds => {
      const group = localGroups[groupIndex];
      if (!group) return bounds;
      const previousGroup = localGroups[groupIndex - 1];
      const nextGroup = localGroups[groupIndex + 1];
      const zoneLeft = previousGroup
        ? (previousGroup.labelX + group.labelX) / 2
        : bounds.x;
      const zoneRight = nextGroup
        ? (group.labelX + nextGroup.labelX) / 2
        : bounds.x + bounds.width;
      const zonePadding = Math.min(
        1.5,
        Math.max(0.4, (zoneRight - zoneLeft) * 0.04),
      );
      return {
        x: zoneLeft + zonePadding,
        y: bounds.y,
        width: Math.max(0.25, zoneRight - zoneLeft - zonePadding * 2),
        height: bounds.height,
      };
    };
    const actorLocalGroupIndex = localGroups.findIndex(
      (group) => group.agent.isActor,
    );
    const actorLocalGroup = localGroups[actorLocalGroupIndex];
    const actorCenterX =
      actorLocalGroup?.labelX ?? inputBounds.x + inputBounds.width / 2;

    const inputContentX = inputBounds.x + 1;
    const inputContentWidth = Math.max(1, inputBounds.width - 2);
    const inputContentBounds: SnapshotBounds = {
      x: inputContentX,
      y: inputBounds.y,
      width: inputContentWidth,
      height: inputBounds.height,
    };
    const inputAgentBounds = agentZoneBounds(
      actorLocalGroupIndex,
      inputContentBounds,
    );
    const localUnitCenterByKey = new Map(
      localGroups.flatMap((group) =>
        group.positions.map((position) => [
          `${group.agent.agentId}:${position.unit.stableId}`,
          position.x + position.width / 2,
        ] as const),
      ),
    );
    const sourceCentersByInput = new Map<string, number[]>();
    model.inputMappings.forEach((mapping) => {
      const sourceCenter = localUnitCenterByKey.get(
        `${mapping.sourceAgentId}:${mapping.sourceUnitId}`,
      );
      if (sourceCenter === undefined) return;
      const centers = sourceCentersByInput.get(mapping.targetInputUnitId) ?? [];
      centers.push(sourceCenter);
      sourceCentersByInput.set(mapping.targetInputUnitId, centers);
    });
    const originalInputOrder = new Map(
      model.inputUnits.map((unit, index) => [unit.id, index]),
    );
    const inputSourceScore = (unitId: string) => {
      const centers = sourceCentersByInput.get(unitId);
      return centers?.length
        ? centers.reduce((sum, center) => sum + center, 0) / centers.length
        : Number.POSITIVE_INFINITY;
    };
    const orderedInputUnits = [...model.inputUnits].sort(
      (first, second) =>
        inputSourceScore(first.id) - inputSourceScore(second.id) ||
        (originalInputOrder.get(first.id) ?? 0) -
          (originalInputOrder.get(second.id) ?? 0),
    );
    const operationWidth = Math.min(
      112,
      Math.max(72, inputContentWidth * 0.24),
    );
    const operationHeight = Math.min(
      25,
      Math.max(18, inputBounds.height - 12),
    );
    const operationBox: SnapshotBounds = {
      x: centeredRowX(actorCenterX, operationWidth, {
        x: inputContentX,
        y: inputBounds.y,
        width: inputContentWidth,
        height: inputBounds.height,
      }),
      y: inputBounds.y + (inputBounds.height - operationHeight) / 2,
      width: operationWidth,
      height: operationHeight,
    };
    const inputMaxUnitWidth = unitHeightForBounds(inputAgentBounds) * 2;
    const inputUnitGap = Math.min(0.75, inputMaxUnitWidth * 0.16);
    const inputAvailableWidth = centeredRowCapacity(
      actorCenterX,
      inputAgentBounds,
    );
    const inputUnitWidth = Math.max(
      0.25,
      Math.min(
        inputMaxUnitWidth,
        (inputAvailableWidth -
          inputUnitGap * Math.max(0, orderedInputUnits.length - 1)) /
          Math.max(1, orderedInputUnits.length),
      ),
    );
    const inputRowWidth =
      orderedInputUnits.length * inputUnitWidth +
      Math.max(0, orderedInputUnits.length - 1) * inputUnitGap;
    const inputPositions = packFixedWidthUnits(
      orderedInputUnits,
      {
        x: centeredRowX(actorCenterX, inputRowWidth, inputAgentBounds),
        y: inputBounds.y,
        width: inputRowWidth,
        height: inputBounds.height,
      },
      inputUnitWidth,
      inputUnitGap,
    );

    const outputContentX = outputBounds.x + 1;
    const outputContentWidth = Math.max(1, outputBounds.width - 2);
    const outputContentBounds: SnapshotBounds = {
      x: outputContentX,
      y: outputBounds.y,
      width: outputContentWidth,
      height: outputBounds.height,
    };
    const outputAgentBounds = agentZoneBounds(
      actorLocalGroupIndex,
      outputContentBounds,
    );
    const outputMaxUnitWidth = unitHeightForBounds(outputAgentBounds) * 2;
    const outputUnitGap = Math.min(0.75, outputMaxUnitWidth * 0.16);
    const outputAvailableWidth = centeredRowCapacity(
      actorCenterX,
      outputAgentBounds,
    );
    const outputUnitWidth = Math.max(
      0.25,
      Math.min(
        outputMaxUnitWidth,
        (outputAvailableWidth -
          outputUnitGap * Math.max(0, model.outputUnits.length - 1)) /
          Math.max(1, model.outputUnits.length),
      ),
    );
    const outputRowWidth =
      model.outputUnits.length * outputUnitWidth +
      Math.max(0, model.outputUnits.length - 1) * outputUnitGap;
    const outputPositions = packFixedWidthUnits(
      model.outputUnits,
      {
        x: centeredRowX(actorCenterX, outputRowWidth, outputAgentBounds),
        y: outputBounds.y,
        width: outputRowWidth,
        height: outputBounds.height,
      },
      outputUnitWidth,
      outputUnitGap,
    );

    const updateContentX = updateBounds.x + 1;
    const updateContentWidth = Math.max(1, updateBounds.width - 2);
    const updateContentBounds: SnapshotBounds = {
      x: updateContentX,
      y: updateBounds.y + 2,
      width: updateContentWidth,
      height: Math.max(1, updateBounds.height - 4),
    };
    const updateGroups = model.agentUpdates
      .filter((agent) => agent.updates.length > 0)
      .flatMap((agent) => {
        const localGroupIndex = localGroups.findIndex(
          (group) => group.agent.agentId === agent.agentId,
        );
        if (localGroupIndex < 0) return [];
        const localGroup = localGroups[localGroupIndex];
        const zoneBounds = agentZoneBounds(localGroupIndex, updateContentBounds);
        const updateMaxUnitWidth = unitHeightForBounds(zoneBounds) * 2;
        const updateUnitGap = Math.min(0.75, updateMaxUnitWidth * 0.16);
        const updateAvailableWidth = centeredRowCapacity(
          localGroup.labelX,
          zoneBounds,
        );
        const updateUnitWidth = Math.max(
          0.25,
          Math.min(
            updateMaxUnitWidth,
            (updateAvailableWidth -
              updateUnitGap * Math.max(0, agent.updates.length - 1)) /
              Math.max(1, agent.updates.length),
          ),
        );
        const updateRowWidth =
          agent.updates.length * updateUnitWidth +
          Math.max(0, agent.updates.length - 1) * updateUnitGap;
        const x = centeredRowX(localGroup.labelX, updateRowWidth, zoneBounds);
        return {
          agent,
          x,
          y: updateContentBounds.y,
          width: updateRowWidth,
          height: updateContentBounds.height,
          positions: packFixedWidthUnits(
            agent.updates,
            {
              x,
              y: updateContentBounds.y,
              width: updateRowWidth,
              height: updateContentBounds.height,
            },
            updateUnitWidth,
            updateUnitGap,
          ),
        };
      });

    return {
      width,
      height,
      globalBounds,
      localBounds,
      inputBounds,
      outputBounds,
      updateBounds,
      agentTerritoryTop,
      operationBox,
      globalPositions,
      globalMappingCountByUnit: new Map(
        Array.from(globalTargetPositions, ([stableId, targets]) => [
          stableId,
          targets.length,
        ]),
      ),
      localGroups,
      inputPositions,
      outputPositions,
      updateGroups,
    };
  }, [model, size.height, size.width]);

  useEffect(() => {
    if (!model || !chart || !onLayoutChange) return;
    onLayoutChange({
      runId: data.description.run_id,
      model,
      chart,
    });
  }, [chart, data.description.run_id, model, onLayoutChange]);

  const renderUnit = <T extends SnapshotUnit>(
    position: PositionedSnapshotUnit<T>,
    options?: { used?: boolean; update?: SnapshotUpdate },
  ) => {
    const { unit, x, y, width, height } = position;
    const update = options?.update;
    const color = ROLE_META[unit.role].color;
    const fill = update?.status === "removed" ? "#FFFFFF" : color;
    const fillOpacity = update?.status === "modified" ? 0.28 : 0.82;
    return (
      <g key={`${unit.ownerId}:${unit.stableId}:${update?.status ?? "unit"}`}>
        <rect
          x={x}
          y={y}
          width={width}
          height={height}
          rx={Math.min(2.4, height * 0.28)}
          fill={fill}
          fillOpacity={fillOpacity}
          stroke={options?.used ? "#253F49" : color}
          strokeWidth={options?.used ? 1.35 : update ? 0.9 : 0.45}
          strokeDasharray={update?.status === "removed" ? "2 1" : undefined}
        >
          <title>{`${unit.id} · ${ROLE_META[unit.role].label}\n${unit.detail}${
            update
              ? `\n${update.status}${update.effectType ? ` · ${update.effectType}` : ""}`
              : ""
          }`}</title>
        </rect>
      </g>
    );
  };

  const operationOptions = useMemo(
    () =>
      data.operations.map((operation) => {
        const actor = data.description.agents.find(
          (agent) => agent.agent_id === operation.actor_agent_id,
        );
        const actorLabel =
          actor?.description.replace(/^\/root\/?/, "") || operation.actor_agent_id;
        const sendsMessage =
          operation.operation_type !== "message_send" &&
          operation.context_effects.some(
            (effect) => effect.effect_type === "send_to_agent",
          );
        const typeLabel = `${OPERATION_LABELS[operation.operation_type]}${
          sendsMessage ? " · Msg" : ""
        }`;
        return {
          value: operation.operation_id,
          label: `${operation.operation_id} · ${typeLabel} · ${actorLabel}`,
        };
      }),
    [data.description.agents, data.operations],
  );

  return (
    <Card
      className="workspace-card secondary-workspace-card context-snapshot-card"
      title={
        <span className="secondary-view-title">
          {empty ? "Diagnosis View" : "Context Snapshot View"}
        </span>
      }
      extra={
        empty ? (
          <Select<DiagnosticConcern | "all">
            className="diagnosis-concern-filter"
            size="small"
            value={diagnosisConcernFilter}
            options={DIAGNOSTIC_CONCERN_FILTER_OPTIONS}
            aria-label="Filter diagnostic concerns"
            onChange={setDiagnosisConcernFilter}
          />
        ) : (
          <Select
            className="snapshot-operation-select"
            size="small"
            value={selectedOperationId}
            options={operationOptions}
            showSearch
            optionFilterProp="label"
            popupMatchSelectWidth={260}
            aria-label="Select snapshot operation"
            onChange={handleOperationChange}
          />
        )
      }
    >
      <div
        className="context-snapshot-canvas"
        aria-label={
          model
            ? `Context projection snapshot for ${model.operation.operation_id}`
            : "Context snapshot unavailable"
        }
        ref={containerRef}
      >
        {empty ? (
          !diagnosticData?.rules.length ? (
            <div role="status" style={{padding: 20, color: "#52636d"}}>
              {diagnosticData ? "No applicable rule was identified in this trace." : "Diagnosis unavailable. The analysis could not be validated."}
            </div>
          ) : <ContextDiagnosticView
        onMissingLocationsChange={onMissingLocationsChange}
            selectedUnits={selectedUnits}
            selectedOperationId={controlledOperationId}
            onOperationChange={handleOperationChange}
        onSelectProvenanceUnits={onSelectProvenanceUnits}
            data={data}
            diagnosticData={diagnosticData}
            selectedRuleId={selectedDiagnosticRuleId}
            onSelectedRuleIdChange={onSelectedDiagnosticRuleIdChange}
          />
        ) : model && chart ? (
          <svg
            className="context-snapshot-svg"
            viewBox={`0 0 ${chart.width} ${chart.height}`}
            role="img"
            data-operation-id={model.operation.operation_id}
            data-global-unit-count={model.globalUnits.length}
            data-global-mapping-count={model.globalMappings.length}
            data-input-mapping-count={model.inputMappings.length}
          >
            <g className="snapshot-agent-territories">
              {chart.localGroups.map((group) => (
                <rect
                  key={group.agent.agentId}
                  data-agent-id={group.agent.agentId}
                  className="snapshot-agent-territory"
                  x={group.x}
                  y={chart.agentTerritoryTop}
                  width={group.width}
                  height={
                    chart.updateBounds.y +
                    chart.updateBounds.height -
                    chart.agentTerritoryTop
                  }
                  rx={2.2}
                />
              ))}
            </g>

            <g className="snapshot-global-local-links" fill="none">
              {model.globalMappings.map((mapping, index) => {
                const source = chart.globalPositions.find(
                  (position) => position.unit.stableId === mapping.globalUnitId,
                );
                const target = chart.localGroups
                  .find((group) => group.agent.agentId === mapping.targetAgentId)
                  ?.positions.find(
                    (position) => position.unit.stableId === mapping.targetUnitId,
                  );
                if (!source || !target) return null;
                const isOneToMany =
                  (chart.globalMappingCountByUnit.get(mapping.globalUnitId) ?? 0) > 1;
                const mappingMultiplicity =
                  chart.globalMappingCountByUnit.get(mapping.globalUnitId) ?? 1;
                return (
                  <path
                    key={`${mapping.globalUnitId}:${mapping.targetAgentId}:${mapping.targetUnitId}:${index}`}
                    data-global-unit-id={mapping.globalUnitId}
                    data-one-to-many={isOneToMany ? "true" : "false"}
                    data-mapping-count={mappingMultiplicity}
                    d={curveBetween(
                      { x: source.x + source.width / 2, y: source.y + source.height },
                      { x: target.x + target.width / 2, y: target.y },
                    )}
                    stroke={ROLE_META[source.unit.role].color}
                    strokeWidth={
                      isOneToMany
                        ? model.globalMappings.length > 100
                          ? 1.3
                          : 1.8
                        : model.globalMappings.length > 100
                          ? 0.58
                          : 0.82
                    }
                    strokeOpacity={model.globalMappings.length > 100 ? 0.14 : 0.34}
                    strokeLinecap="round"
                  >
                    <title>{`${source.unit.id} → ${mapping.targetAgentId}:${target.unit.id}`}</title>
                  </path>
                );
              })}
            </g>

            <g className="snapshot-local-input-links" fill="none">
              {model.inputMappings.map((mapping, index) => {
                const source = chart.localGroups
                  .find((group) => group.agent.agentId === mapping.sourceAgentId)
                  ?.positions.find(
                    (position) => position.unit.stableId === mapping.sourceUnitId,
                  );
                const target = chart.inputPositions.find(
                  (position) => position.unit.id === mapping.targetInputUnitId,
                );
                if (!source || !target) return null;
                return (
                  <path
                    key={`${mapping.sourceAgentId}:${mapping.sourceUnitId}:${mapping.targetInputUnitId}:${index}`}
                    d={curveBetween(
                      { x: source.x + source.width / 2, y: source.y + source.height },
                      { x: target.x + target.width / 2, y: target.y },
                    )}
                    stroke={ROLE_META[target.unit.role].color}
                    strokeWidth={0.85}
                    strokeOpacity={0.44}
                  >
                    <title>{`${source.unit.id} → ${target.unit.id} · ${mapping.assemblyAction}`}</title>
                  </path>
                );
              })}
            </g>

            <g className="snapshot-operation-output-links" fill="none">
              {chart.outputPositions.map((target, index) => (
                <path
                  key={`operation-output:${target.unit.stableId}:${index}`}
                  d={curveBetween(
                    {
                      x:
                        chart.operationBox.x +
                        chart.operationBox.width / 2 +
                        (index - (chart.outputPositions.length - 1) / 2) * 0.8,
                      y: chart.operationBox.y + chart.operationBox.height,
                    },
                    { x: target.x + target.width / 2, y: target.y },
                  )}
                  stroke={ROLE_META[target.unit.role].color}
                  strokeWidth={0.72}
                  strokeOpacity={0.3}
                />
              ))}
            </g>

            <g className="snapshot-global-units">
              {chart.globalPositions.map((position) => renderUnit(position))}
            </g>
            <g className="snapshot-local-units">
              {chart.localGroups.flatMap((group) =>
                group.positions.map((position) =>
                  renderUnit(position, {
                    used: model.inputMappings.some(
                      (mapping) =>
                        mapping.sourceAgentId === group.agent.agentId &&
                        mapping.sourceUnitId === position.unit.stableId,
                    ),
                  }),
                ),
              )}
            </g>
            <g className="snapshot-local-agent-labels">
              {chart.localGroups.map((group) => (
                <text
                  key={group.agent.agentId}
                  x={group.labelX}
                  y={group.labelY}
                  textAnchor="middle"
                  className={
                    group.agent.isActor
                      ? "snapshot-agent-label snapshot-actor-label"
                      : "snapshot-agent-label"
                  }
                >
                  {group.agent.label || group.agent.agentId}
                </text>
              ))}
            </g>
            <g className="snapshot-input-units">
              {chart.inputPositions.map((position) => renderUnit(position))}
            </g>
            <g className="snapshot-output-units">
              {chart.outputPositions.map((position) => renderUnit(position))}
            </g>
            <g className="snapshot-context-update-units">
              {chart.updateGroups.map((group) => (
                <g key={group.agent.agentId} data-agent-id={group.agent.agentId}>
                  {group.positions.map((position) =>
                    renderUnit(position, { update: position.unit }),
                  )}
                </g>
              ))}
            </g>

          </svg>
        ) : (
          <div className="context-snapshot-empty">No operation snapshot available.</div>
        )}
      </div>
    </Card>
  );
}
