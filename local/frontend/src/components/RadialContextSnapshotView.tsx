import type { ContextUnitHighlightTarget } from "../contextUnitProvenance";
import { useUnitDetail } from "./UnitDetailDrawer";
import { Card, Select } from "antd";
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { getVersionedContextUnitIndex } from "../contextVersionedUnits";
import {
  UnitMetadataTooltip,
  tooltipPosition,
  type UnitMetadataTooltipContext,
  type UnitMetadataTooltipUnit,
} from "./UnitMetadataTooltip";
import type { SnapshotUnit, SnapshotUpdate } from "../contextSnapshotModel";
import type { ContextRole, ProvenanceDataset } from "../provenanceTypes";
import {
  SNAPSHOT_ROLE_META,
  type ContextSnapshotLayoutSnapshot,
  type PositionedSnapshotUnit,
} from "./ContextSnapshotView";
import { OperationTypeIcon } from "./OperationTypeIcon";

interface Props {
  selectedUnits?: readonly ContextUnitHighlightTarget[];
  data: ProvenanceDataset;
  snapshot?: ContextSnapshotLayoutSnapshot;
  selectedOperationId: string;
  onOperationChange: (operationId: string) => void;
}

interface SnapshotBranchTarget {
  key: string;
  globalIds: string[];
  localKeys: string[];
  inputIds: string[];
}

type RingLayer = "global" | "local" | "input" | "update";

interface RadialPoint {
  x: number;
  y: number;
}

interface RadialUnit<T extends SnapshotUnit = SnapshotUnit> {
  source: PositionedSnapshotUnit<T>;
  angle: number;
  radius: number;
  x: number;
  y: number;
  width: number;
  height: number;
}

interface AgentAngularRegion {
  startAngle: number;
  endAngle: number;
}

const RING_LAYERS: RingLayer[] = [
  "global",
  "local",
  "input",
  "update",
];

const RING_LABELS: Record<RingLayer, string> = {
  global: "Global",
  local: "Local",
  input: "Input",
  update: "Update",
};

const ROLE_ORDER: ContextRole[] = [
  "c_goal",
  "c_instr",
  "c_tools",
  "c_know",
  "c_artifact",
  "c_state",
  "c_mem",
];

const clamp = (value: number, minimum: number, maximum: number) =>
  Math.max(minimum, Math.min(maximum, value));

const shortestAngleDelta = (sourceAngle: number, targetAngle: number) => {
  let angleDelta = targetAngle - sourceAngle;
  if (angleDelta > Math.PI) angleDelta -= Math.PI * 2;
  if (angleDelta < -Math.PI) angleDelta += Math.PI * 2;
  return angleDelta;
};

const polarPoint = (
  centerX: number,
  centerY: number,
  radius: number,
  angle: number,
): RadialPoint => ({
  x: centerX + Math.cos(angle) * radius,
  y: centerY + Math.sin(angle) * radius,
});

const radialTreeCurve = (
  centerX: number,
  centerY: number,
  sourceAngle: number,
  sourceRadius: number,
  targetAngle: number,
  targetRadius: number,
) => {
  const source = polarPoint(centerX, centerY, sourceRadius, sourceAngle);
  const target = polarPoint(centerX, centerY, targetRadius, targetAngle);
  const middleRadius = (sourceRadius + targetRadius) / 2;
  const sourceControl = polarPoint(
    centerX,
    centerY,
    middleRadius,
    sourceAngle,
  );
  const targetControl = polarPoint(
    centerX,
    centerY,
    middleRadius,
    targetAngle,
  );
  return `M${source.x},${source.y} C${sourceControl.x},${sourceControl.y} ${targetControl.x},${targetControl.y} ${target.x},${target.y}`;
};

const annularSplineCurve = (
  centerX: number,
  centerY: number,
  sourceAngle: number,
  sourceRadius: number,
  targetAngle: number,
  targetRadius: number,
) => {
  const angleDelta = shortestAngleDelta(sourceAngle, targetAngle);
  const routeRadius = (sourceRadius + targetRadius) / 2;
  const segmentCount = Math.max(
    8,
    Math.min(28, Math.ceil(Math.abs(angleDelta) / (Math.PI / 18))),
  );
  const sample = (time: number) => {
    const inverse = 1 - time;
    const radius =
      inverse ** 3 * sourceRadius +
      3 * inverse ** 2 * time * routeRadius +
      3 * inverse * time ** 2 * routeRadius +
      time ** 3 * targetRadius;
    const radiusDerivative =
      3 * inverse ** 2 * (routeRadius - sourceRadius) +
      3 * time ** 2 * (targetRadius - routeRadius);
    const angularProgress = time ** 2 * (3 - 2 * time);
    const angle = sourceAngle + angleDelta * angularProgress;
    const angleDerivative = angleDelta * 6 * time * inverse;
    return {
      point: polarPoint(centerX, centerY, radius, angle),
      derivative: {
        x:
          radiusDerivative * Math.cos(angle) -
          radius * Math.sin(angle) * angleDerivative,
        y:
          radiusDerivative * Math.sin(angle) +
          radius * Math.cos(angle) * angleDerivative,
      },
    };
  };
  const start = sample(0).point;
  const commands = [`M${start.x},${start.y}`];
  for (let segment = 0; segment < segmentCount; segment += 1) {
    const startTime = segment / segmentCount;
    const endTime = (segment + 1) / segmentCount;
    const duration = endTime - startTime;
    const startSample = sample(startTime);
    const endSample = sample(endTime);
    const firstControl = {
      x: startSample.point.x + startSample.derivative.x * duration / 3,
      y: startSample.point.y + startSample.derivative.y * duration / 3,
    };
    const secondControl = {
      x: endSample.point.x - endSample.derivative.x * duration / 3,
      y: endSample.point.y - endSample.derivative.y * duration / 3,
    };
    commands.push(
      `C${firstControl.x},${firstControl.y} ${secondControl.x},${secondControl.y} ${endSample.point.x},${endSample.point.y}`,
    );
  }
  return commands.join(" ");
};

const annularSectorPath = (
  centerX: number,
  centerY: number,
  innerRadius: number,
  outerRadius: number,
  startAngle: number,
  endAngle: number,
) => {
  const outerStart = polarPoint(
    centerX,
    centerY,
    outerRadius,
    startAngle,
  );
  const outerEnd = polarPoint(centerX, centerY, outerRadius, endAngle);
  const innerEnd = polarPoint(centerX, centerY, innerRadius, endAngle);
  const innerStart = polarPoint(
    centerX,
    centerY,
    innerRadius,
    startAngle,
  );
  const largeArc = endAngle - startAngle > Math.PI ? 1 : 0;
  return [
    `M${outerStart.x},${outerStart.y}`,
    `A${outerRadius},${outerRadius} 0 ${largeArc} 1 ${outerEnd.x},${outerEnd.y}`,
    `L${innerEnd.x},${innerEnd.y}`,
    `A${innerRadius},${innerRadius} 0 ${largeArc} 0 ${innerStart.x},${innerStart.y}`,
    "Z",
  ].join(" ");
};

const readableArcPath = (
  centerX: number,
  centerY: number,
  radius: number,
  startAngle: number,
  endAngle: number,
) => {
  const reverse = Math.sin((startAngle + endAngle) / 2) > 0;
  const pathStart = reverse ? endAngle : startAngle;
  const pathEnd = reverse ? startAngle : endAngle;
  const start = polarPoint(centerX, centerY, radius, pathStart);
  const end = polarPoint(centerX, centerY, radius, pathEnd);
  const largeArc = Math.abs(endAngle - startAngle) > Math.PI ? 1 : 0;
  return `M${start.x},${start.y} A${radius},${radius} 0 ${largeArc} ${reverse ? 0 : 1} ${end.x},${end.y}`;
};

const softenHexColor = (hex: string, whiteMix = 0.68) => {
  const channels = hex
    .replace("#", "")
    .match(/.{2}/g)
    ?.map((channel) => {
      const value = Number.parseInt(channel, 16);
      return Math.round(value + (255 - value) * whiteMix);
    });
  return channels
    ? `#${channels.map((channel) => channel.toString(16).padStart(2, "0")).join("")}`
    : hex;
};

const GLOBAL_LOCAL_LINK_COLORS = Object.fromEntries(
  ROLE_ORDER.map((role) => [
    role,
    softenHexColor(SNAPSHOT_ROLE_META[role].color, 0.6),
  ]),
) as Record<ContextRole, string>;

const GLOBAL_LOCAL_MANY_TO_ONE_LINK_COLORS = Object.fromEntries(
  ROLE_ORDER.map((role) => [
    role,
    softenHexColor(SNAPSHOT_ROLE_META[role].color, 0.34),
  ]),
) as Record<ContextRole, string>;

export function RadialContextSnapshotView({
  data,
  snapshot,
  selectedOperationId,
  selectedUnits = [],
  onOperationChange,
}: Props) {
  const containerRef = useRef<HTMLDivElement>(null);
  const filterId = `radial-snapshot-shadow-${useId().replace(/:/g, "")}`;
  const [size, setSize] = useState({ width: 360, height: 260 });
  const { showMenu } = useUnitDetail();
  const [hoveredUnit, setHoveredUnit] = useState<{
    unit: UnitMetadataTooltipUnit;
    context: UnitMetadataTooltipContext;
    left: number;
    top: number;
  } | null>(null);
  const [pinnedBranches, setPinnedBranches] = useState<SnapshotBranchTarget[]>([]);
  const [hoveredBranch, setHoveredBranch] = useState<SnapshotBranchTarget | null>(null);
  const [selectedRoles, setSelectedRoles] =
    useState<ContextRole[]>(ROLE_ORDER);
  useEffect(() => {
    setHoveredUnit(null);
  }, [snapshot, selectedRoles]);
  useEffect(() => {
    const clear = () => setHoveredUnit(null);
    window.addEventListener("scroll", clear, true);
    window.addEventListener("resize", clear);
    return () => {
      window.removeEventListener("scroll", clear, true);
      window.removeEventListener("resize", clear);
    };
  }, []);
  const [innerLayout, setInnerLayout] = useState<"aligned" | "expanded">("aligned");
  useEffect(() => setHoveredUnit(null), [innerLayout]);
  const selectedRoleSet = useMemo(
    () => new Set<ContextRole>(selectedRoles),
    [selectedRoles],
  );
  const receiverAgentIds = useMemo(
    () => new Set(
      snapshot?.model.operation.context_effects.flatMap((effect) =>
        effect.target_agent_id !== snapshot.model.operation.actor_agent_id
          ? [effect.target_agent_id]
          : []
      ) ?? [],
    ),
    [snapshot],
  );

  const operationOptions = useMemo(
    () =>
      data.operations.map((operation) => {
        const actor = data.description.agents.find(
          (agent) => agent.agent_id === operation.actor_agent_id,
        );
        const actorLabel =
          actor?.description.replace(/^\/root\/?/, "") ||
          operation.actor_agent_id;
        const typeLabel = operation.operation_type
          .split("_")
          .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
          .join(" ");
        return {
          value: operation.operation_id,
          label: `${operation.operation_id} · ${typeLabel} · ${actorLabel}`,
        };
      }),
    [data.description.agents, data.operations],
  );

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

  const radial = useMemo(() => {
    if (!snapshot) return undefined;
    const { chart, model } = snapshot;
    const width = Math.max(1, size.width);
    const height = Math.max(1, size.height);
    const diameter = Math.max(1, Math.min(width, height));
    const centerX = width / 2;
    const centerY = height / 2 - 9;
    const outerLabelReserve = clamp(diameter * 0.052, 12, 18);
    const outerRadius = Math.max(22, diameter / 2 - outerLabelReserve);
    const innerRadius = Math.max(18, outerRadius * 0.28);
    const globalRadius = Math.max(16, outerRadius * 0.245);
    const compactRingGap = Math.max(1, (outerRadius - innerRadius) / 5);
    const globalLocalGap = compactRingGap * 3;
    const radiusByLayer = new Map<RingLayer, number>([
      ["global", globalRadius],
      ["local", innerRadius + globalLocalGap],
      ["input", innerRadius + globalLocalGap + compactRingGap],
      ["update", outerRadius],
    ]);
    const globalStartAngle = -Math.PI / 2;
    const fullCircle = Math.PI * 2;
    const globalPlotLeft = chart.globalBounds.x;
    const globalPlotWidth = Math.max(1, chart.globalBounds.width);
    const globalAngleForX = (x: number) =>
      globalStartAngle +
      clamp((x - globalPlotLeft) / globalPlotWidth, 0, 1) * fullCircle;
    const actorAgentId = model.operation.actor_agent_id;
    const visibleLocalSourcesByAgent = new Map(
      chart.localGroups.map((group) => [
        group.agent.agentId,
        group.positions.filter((position) =>
          selectedRoleSet.has(position.unit.role),
        ),
      ] as const),
    );
    const updateSourcesByAgent = new Map(
      chart.updateGroups.map((group) => [
        group.agent.agentId,
        group.positions.filter((position) => selectedRoleSet.has(position.unit.role)),
      ] as const),
    );
    const visibleInputSources = chart.inputPositions.filter((position) =>
      selectedRoleSet.has(position.unit.role),
    );
    const sourcePixelDemand = <T extends SnapshotUnit>(
      sources: PositionedSnapshotUnit<T>[],
    ) =>
      sources.reduce(
        (sum, source) => sum + Math.max(0.25, source.width),
        0,
      );
    const radialUnitDemand = <T extends SnapshotUnit>(
      sources: PositionedSnapshotUnit<T>[],
    ) => sources.length;
    const agentWeightById = new Map(
      chart.localGroups.map((group) => {
        const isActor = group.agent.agentId === actorAgentId;
        return [
          group.agent.agentId,
          Math.max(
            radialUnitDemand(
              visibleLocalSourcesByAgent.get(group.agent.agentId) ?? [],
            ),
            radialUnitDemand(
              updateSourcesByAgent.get(group.agent.agentId) ?? [],
            ),
            isActor ? radialUnitDemand(visibleInputSources) : 0,
            Math.max(1, group.agent.label.length * 0.18),
          ),
        ] as const;
      }),
    );
    const agentCount = chart.localGroups.length;
    const agentGapAngle =
      agentCount > 1
        ? Math.min(
            (4 * Math.PI) / 180,
            (fullCircle * 0.18) / agentCount,
          )
        : 0;
    const availableAgentAngle = fullCircle - agentGapAngle * agentCount;
    const totalAgentWeight = Math.max(
      1,
      chart.localGroups.reduce(
        (sum, group) =>
          sum + (agentWeightById.get(group.agent.agentId) ?? 1),
        0,
      ),
    );
    const firstAgentSpan =
      chart.localGroups.length > 0
        ? availableAgentAngle *
          ((agentWeightById.get(chart.localGroups[0].agent.agentId) ?? 1) /
            totalAgentWeight)
        : 0;
    let nextAgentAngle = globalStartAngle - firstAgentSpan / 2;
    const agentAngleById = new Map<string, AgentAngularRegion>();
    chart.localGroups.forEach((group) => {
      const groupSpan =
        availableAgentAngle *
        ((agentWeightById.get(group.agent.agentId) ?? 1) / totalAgentWeight);
      agentAngleById.set(group.agent.agentId, {
        startAngle: nextAgentAngle,
        endAngle: nextAgentAngle + groupSpan,
      });
      nextAgentAngle += groupSpan + agentGapAngle;
    });
    const baseUnitHeight = clamp(diameter * 0.018, 4, 6.4);

    const positionUnit = <T extends SnapshotUnit>(
      source: PositionedSnapshotUnit<T>,
      layer: RingLayer,
      angle: number,
      angularWidth: number,
    ): RadialUnit<T> => {
      const radius = radiusByLayer.get(layer) ?? innerRadius;
      const point = polarPoint(centerX, centerY, radius, angle);
      const arcWidth = Math.max(0, radius * angularWidth);
      const width = clamp(arcWidth * 0.9, 1.2, baseUnitHeight * 2);
      return {
        source,
        angle,
        radius,
        x: point.x,
        y: point.y,
        width,
        height: baseUnitHeight,
      };
    };

    const positionUnitsInArc = <T extends SnapshotUnit>(
      sources: PositionedSnapshotUnit<T>[],
      layer: RingLayer,
      startAngle: number,
      endAngle: number,
    ) => {
      const totalDemand = Math.max(0.25, sourcePixelDemand(sources));
      let nextAngle = startAngle;
      return sources.map((source) => {
        const slotAngle =
          (endAngle - startAngle) *
          (Math.max(0.25, source.width) / totalDemand);
        const position = positionUnit(
          source,
          layer,
          nextAngle + slotAngle / 2,
          slotAngle * 0.86,
        );
        nextAngle += slotAngle;
        return position;
      });
    };

    const localGroups = chart.localGroups.map((group) => {
      const region = agentAngleById.get(group.agent.agentId);
      const startAngle = region?.startAngle ?? globalStartAngle;
      const endAngle = region?.endAngle ?? globalStartAngle + fullCircle;
      return {
        ...group,
        startAngle,
        endAngle,
        labelAngle: (startAngle + endAngle) / 2,
        positions: positionUnitsInArc(
          visibleLocalSourcesByAgent.get(group.agent.agentId) ?? [],
          "local",
          startAngle,
          endAngle,
        ),
      };
    });
    const localUnitByKey = new Map<string, RadialUnit>(
      localGroups.flatMap((group) =>
        group.positions.map((position) => [
          `${group.agent.agentId}:${position.source.unit.stableId}`,
          position,
        ] as const),
      ),
    );
    const normalizedCircleAngle = (angle: number) =>
      ((angle - globalStartAngle) % fullCircle + fullCircle) % fullCircle;
    const globalRoleBlocks = ROLE_ORDER.flatMap((role) => {
      if (!selectedRoleSet.has(role)) return [];
      const sources = chart.globalPositions.filter(
        (position) => position.unit.role === role,
      );
      if (sources.length === 0) return [];
      const startX = Math.min(...sources.map((source) => source.x));
      const endX = Math.max(
        ...sources.map((source) => source.x + source.width),
      );
      const span = Math.max(
        0.001,
        ((endX - startX) / globalPlotWidth) * fullCircle,
      );
      const sourceIds = new Set(
        sources.map((source) => source.unit.stableId),
      );
      const targetAngles = model.globalMappings.flatMap((mapping) => {
        if (!sourceIds.has(mapping.globalUnitId)) return [];
        const target = localUnitByKey.get(
          `${mapping.targetAgentId}:${mapping.targetUnitId}`,
        );
        return target ? [target.angle] : [];
      });
      const fallbackAngle = globalAngleForX((startX + endX) / 2);
      const targetAngle =
        targetAngles.length > 0
          ? Math.atan2(
              targetAngles.reduce((sum, angle) => sum + Math.sin(angle), 0),
              targetAngles.reduce((sum, angle) => sum + Math.cos(angle), 0),
            )
          : fallbackAngle;
      return [{
        role,
        sources,
        startX,
        span,
        targetAngle,
        targetWeight: Math.max(1, targetAngles.length),
      }];
    }).sort(
      (first, second) =>
        normalizedCircleAngle(first.targetAngle) -
          normalizedCircleAngle(second.targetAngle) ||
        ROLE_ORDER.indexOf(first.role) - ROLE_ORDER.indexOf(second.role),
    );
    // Expansion only changes the inner ring's arc allocation. Local agent
    // sectors retain their original positions, and links use the new endpoints.
    if (innerLayout === "expanded") {
      const totalDemand = globalRoleBlocks.reduce((sum, block) => sum + sourcePixelDemand(block.sources), 0);
      const availableArc = fullCircle * 0.9;
      for (const block of globalRoleBlocks) {
        block.span = availableArc * sourcePixelDemand(block.sources) / Math.max(0.25, totalDemand);
      }
    }
    const totalGlobalBlockSpan = globalRoleBlocks.reduce(
      (sum, block) => sum + block.span,
      0,
    );
    const globalRoleGap =
      globalRoleBlocks.length > 0
        ? Math.max(0, fullCircle - totalGlobalBlockSpan) /
          globalRoleBlocks.length
        : 0;
    let nextRelativeRoleAngle = 0;
    const positionedGlobalRoleBlocks = globalRoleBlocks.map((block) => {
      const relativeStartAngle = nextRelativeRoleAngle;
      const relativeCenterAngle = relativeStartAngle + block.span / 2;
      nextRelativeRoleAngle += block.span + globalRoleGap;
      return { ...block, relativeStartAngle, relativeCenterAngle };
    });
    const globalRotation =
      positionedGlobalRoleBlocks.length > 0
        ? Math.atan2(
            positionedGlobalRoleBlocks.reduce(
              (sum, block) =>
                sum +
                Math.sin(block.targetAngle - block.relativeCenterAngle) *
                  block.targetWeight,
              0,
            ),
            positionedGlobalRoleBlocks.reduce(
              (sum, block) =>
                sum +
                Math.cos(block.targetAngle - block.relativeCenterAngle) *
                  block.targetWeight,
              0,
            ),
          )
        : globalStartAngle;
    const globalUnits = positionedGlobalRoleBlocks.flatMap((block) =>
      innerLayout === "expanded" ? positionUnitsInArc(
        block.sources, "global", globalRotation + block.relativeStartAngle,
        globalRotation + block.relativeStartAngle + block.span,
      ) : block.sources.map((source) => {
        const relativeCenter =
          ((source.x + source.width / 2 - block.startX) /
            globalPlotWidth) *
          fullCircle;
        return positionUnit(
          source,
          "global",
          globalRotation + block.relativeStartAngle + relativeCenter,
          (source.width / globalPlotWidth) * fullCircle,
        );
      }),
    );
    const actorRegion = agentAngleById.get(actorAgentId) ?? {
      startAngle: globalStartAngle,
      endAngle: globalStartAngle + fullCircle,
    };
    const inputUnits = positionUnitsInArc(
      visibleInputSources,
      "input",
      actorRegion.startAngle,
      actorRegion.endAngle,
    );
    const updateGroups = chart.updateGroups.map((group) => {
      const region = agentAngleById.get(group.agent.agentId) ?? {
        startAngle: globalStartAngle,
        endAngle: globalStartAngle + fullCircle,
      };
      return {
        ...group,
        positions: positionUnitsInArc(
          updateSourcesByAgent.get(group.agent.agentId) ?? [],
          "update",
          region.startAngle,
          region.endAngle,
        ),
      };
    });
    const nonGlobalRadii = (["local", "input", "update"] as const)
      .map((layer) => radiusByLayer.get(layer) ?? innerRadius);
    const territoryInnerRadius = Math.max(
      2,
      Math.min(...nonGlobalRadii) - compactRingGap * 0.42,
    );
    const territoryOuterRadius = Math.min(
      outerRadius + baseUnitHeight / 2,
      Math.max(...nonGlobalRadii) + compactRingGap * 0.42,
    );
    const layerGuideRadii = RING_LAYERS.map((layer) => ({
      layer,
      radius: radiusByLayer.get(layer) ?? innerRadius,
    }));
    const globalUnitById = new Map(
      globalUnits.map((position) => [position.source.unit.stableId, position]),
    );
    const globalSourcesByLocalUnit = new Map<string, Set<string>>();
    model.globalMappings.forEach((mapping) => {
      const targetKey = `${mapping.targetAgentId}:${mapping.targetUnitId}`;
      if (!globalUnitById.has(mapping.globalUnitId)) return;
      if (!localUnitByKey.has(targetKey)) return;
      const sources = globalSourcesByLocalUnit.get(targetKey) ?? new Set<string>();
      sources.add(mapping.globalUnitId);
      globalSourcesByLocalUnit.set(targetKey, sources);
    });
    const globalMappingCountByLocalUnit = new Map(
      Array.from(globalSourcesByLocalUnit, ([targetKey, sources]) => [
        targetKey,
        sources.size,
      ]),
    );
    const inputUnitById = new Map(
      inputUnits.map((position) => [position.source.unit.id, position]),
    );
    const usedLocalKeys = new Set(
      model.inputMappings.map((mapping) =>
        `${mapping.sourceAgentId}:${mapping.sourceUnitId}`,
      ),
    );
    const agentLabelRadius =
      ((radiusByLayer.get("input") ?? innerRadius) +
        (radiusByLayer.get("update") ?? outerRadius)) /
      2;
    return {
      width,
      height,
      centerX,
      centerY,
      centerIconDiameter: clamp(diameter * 0.085, 18, 30),
      outerRadius,
      innerRadius,
      radiusByLayer,
      layerGuideRadii,
      globalUnits,
      localGroups,
      inputUnits,
      updateGroups,
      territoryInnerRadius,
      territoryOuterRadius,
      usedLocalKeys,
      globalUnitById,
      localUnitByKey,
      globalMappingCountByLocalUnit,
      inputUnitById,
      agentLabelRadius,
    };
  }, [innerLayout, selectedRoleSet, size.height, size.width, snapshot]);

  useEffect(() => {
    setPinnedBranches([]);
    setHoveredBranch(null);
  }, [snapshot, selectedRoles]);
  const activeBranch = useMemo(() => {
    if (hoveredBranch) return { ...hoveredBranch, keys: new Set([hoveredBranch.key]) };
    if (!pinnedBranches.length) return null;
    return {
      keys: new Set(pinnedBranches.map(branch => branch.key)),
      globalIds: pinnedBranches.flatMap(branch => branch.globalIds),
      localKeys: pinnedBranches.flatMap(branch => branch.localKeys),
      inputIds: pinnedBranches.flatMap(branch => branch.inputIds),
    };
  }, [hoveredBranch, pinnedBranches]);
  const focusedBranch = useMemo(() => {
    if (!snapshot || !activeBranch) return null;
    const globalIds = new Set(activeBranch.globalIds);
    const localKeys = new Set([
      ...activeBranch.localKeys,
      ...snapshot.model.globalMappings
        .filter(mapping => globalIds.has(mapping.globalUnitId))
        .map(mapping => `${mapping.targetAgentId}:${mapping.targetUnitId}`),
    ]);
    const inputIds = new Set([
      ...activeBranch.inputIds,
      ...snapshot.model.inputMappings
        .filter(mapping => localKeys.has(`${mapping.sourceAgentId}:${mapping.sourceUnitId}`))
        .map(mapping => mapping.targetInputUnitId),
    ]);
    return { globalIds, localKeys, inputIds };
  }, [snapshot, activeBranch]);

  const renderUnit = <T extends SnapshotUnit>(
    position: RadialUnit<T>,
    options?: { used?: boolean; update?: SnapshotUpdate; input?: boolean },
  ) => {
    const { unit } = position.source;
    const update = options?.update;
    const stateId = update && update.status !== "removed"
      ? snapshot!.model.operation.after_state_id
      : snapshot!.model.operation.before_state_id;
    const showTooltip = (point: { clientX: number; clientY: number }) => {
      const index = getVersionedContextUnitIndex(data);
      const local = index.localByState.get(stateId)?.get(unit.ownerId)?.get(unit.stableId);
      const global = unit.ownerId === "GLOBAL"
        ? index.globalByState.get(stateId)?.get(unit.stableId) : undefined;
      const input = options?.input
        ? snapshot!.model.operation.input.input_units.find((value) => value.input_unit_id === unit.id)
        : undefined;
      const source = options?.input ? input : local;
      const agent = data.description.agents.find((value) => value.agent_id === unit.ownerId);
      setHoveredUnit({
        unit: {
          unitId: options?.input ? unit.id : unit.stableId,
          role: source?.role ?? global?.role ?? unit.role,
          kind: source?.kind ?? (global ? "global unit" : "unknown"),
          content: source?.content ?? global?.summary ?? unit.detail,
          summary: source?.summary ?? global?.summary ?? "",
          origin: options?.input ? undefined : local?.origin,
        },
        context: {
          owner: agent ? `${agent.agent_id}: ${agent.description.replace(/^\/root\/?/, "") || "root"}` : unit.ownerId,
          pool: options?.input ? "Operation input" : update ? "Update" : global ? "Global information pool" : "Agent information pool",
          stateId,
          operationId: snapshot!.model.operation.operation_id,
          deltaStatus: update?.status,
        },
        ...tooltipPosition(point.clientX, point.clientY),
      });
    };
    const inspect = (point: { clientX: number; clientY: number }) => showMenu({
      unitId: unit.stableId, agentId: unit.ownerId, stateId,
      operationId: snapshot!.model.operation.operation_id,
      pool: options?.input ? "Input" : update ? "Update" : unit.ownerId === "GLOBAL" ? "Global" : "Local",
      status: update ? `${update.status}${update.effectType ? ` · ${update.effectType}` : ""}` : undefined,
      role: unit.role,
      ...(options?.input ? {
        inputContent: snapshot!.model.operation.input.input_units.find((input) => input.input_unit_id === unit.id)?.content,
        inputSummary: snapshot!.model.operation.input.input_units.find((input) => input.input_unit_id === unit.id)?.summary,
      } : {}),
    }, point);
    const color = SNAPSHOT_ROLE_META[unit.role].color;
    const isGlobal = unit.ownerId === "GLOBAL" && !update && !options?.input;
    const unitKey = `${options?.input ? "input" : update ? "update" : "pool"}:${unit.ownerId}:${options?.input ? unit.id : unit.stableId}`;
    const sourceLocalKeys = new Set(isGlobal ? [] : options?.input
      ? snapshot!.model.inputMappings
          .filter(mapping => mapping.targetInputUnitId === unit.id)
          .map(mapping => `${mapping.sourceAgentId}:${mapping.sourceUnitId}`)
      : [`${unit.ownerId}:${unit.stableId}`,
          ...(update?.previousStableId ? [`${unit.ownerId}:${update.previousStableId}`] : [])]);
    const branchGlobalIds = isGlobal ? [unit.stableId]
      : [...new Set(snapshot!.model.globalMappings
          .filter(mapping => sourceLocalKeys.has(`${mapping.targetAgentId}:${mapping.targetUnitId}`))
          .map(mapping => mapping.globalUnitId))];
    const branchTarget: SnapshotBranchTarget = {
      key: unitKey,
      globalIds: branchGlobalIds,
      localKeys: [...sourceLocalKeys],
      inputIds: options?.input ? [unit.id] : [],
    };
    const inBranch = focusedBranch && (activeBranch?.keys.has(unitKey) || (isGlobal
      ? focusedBranch.globalIds.has(unit.stableId)
      : options?.input ? focusedBranch.inputIds.has(unit.id)
      : focusedBranch.localKeys.has(`${unit.ownerId}:${unit.stableId}`) ||
        Boolean(update?.previousStableId && focusedBranch.localKeys.has(`${unit.ownerId}:${update.previousStableId}`))));
    const toggleBranch = () => {
      if (!branchTarget) return;
      setPinnedBranches(current => current.some(branch => branch.key === branchTarget.key)
        ? current.filter(branch => branch.key !== branchTarget.key)
        : [...current, branchTarget]);
      setHoveredBranch(null);
    };
    const fill = update?.status === "removed" ? "#FFFFFF" : color;
    const fillOpacity = update?.status === "modified" ? 0.28 : 0.84;
    return (
      <g
        key={`${unit.ownerId}:${unit.stableId}:${update?.status ?? "unit"}`}
        className="radial-snapshot-unit"
        data-shared-unit-selected={selectedUnits.some(target => target.agentId === unit.ownerId && target.unitId === unit.stableId && target.stateId === stateId)}
        data-input-source={options?.used}
        data-branch-highlighted={Boolean(inBranch)}
        opacity={focusedBranch ? (inBranch ? 1 : 0.16) : options?.used === false ? 0.48 : 1}
        role={branchTarget ? "button" : undefined}
        aria-pressed={pinnedBranches.some(branch => branch.key === branchTarget.key)}
        onClick={event => { event.stopPropagation(); if (branchTarget) toggleBranch(); }}
        tabIndex={0}
        aria-label={`Inspect ${unit.stableId}`}
        onPointerEnter={event => { showTooltip(event); setHoveredBranch(branchTarget); }}
        onPointerLeave={() => { setHoveredUnit(null); setHoveredBranch(null); }}
        onFocus={(event) => {
          setHoveredBranch(branchTarget);
          const bounds = event.currentTarget.getBoundingClientRect();
          showTooltip({ clientX: bounds.right, clientY: bounds.bottom });
        }}
        onBlur={() => { setHoveredUnit(null); setHoveredBranch(null); }}
        onContextMenu={(event) => {
          event.preventDefault();
          setHoveredUnit(null);
          setHoveredBranch(null);
          inspect(event);
        }}
        onKeyDown={(event) => {
          if (event.key === "Escape") { setHoveredUnit(null); setPinnedBranches([]); setHoveredBranch(null); }
          if (branchTarget && (event.key === "Enter" || event.key === " ")) {
            event.preventDefault(); toggleBranch();
          }
          if (event.key === "ContextMenu" || (event.shiftKey && event.key === "F10")) {
            event.preventDefault();
            setHoveredUnit(null);
            const bounds = event.currentTarget.getBoundingClientRect();
            inspect({ clientX: bounds.right, clientY: bounds.bottom });
          }
        }}
        transform={`translate(${position.x} ${position.y}) rotate(${(
          (position.angle * 180) /
          Math.PI
        ) + 90})`}
      >
        <rect
          x={-position.width / 2}
          y={-position.height / 2}
          width={position.width}
          height={position.height}
          rx={Math.min(2.2, position.height * 0.32)}
          fill={fill}
          fillOpacity={fillOpacity}
          stroke={color}
          strokeWidth={inBranch ? 1.3 : update ? 0.82 : 0.42}
          strokeDasharray={update?.status === "removed" ? "2 1" : undefined}
        />
      </g>
    );
  };

  const selectedOperation = snapshot?.model.operation;
  const selectedActor = selectedOperation
    ? data.description.agents.find(
        (agent) => agent.agent_id === selectedOperation.actor_agent_id,
      )
    : undefined;
  const selectedActorLabel = selectedActor
    ? selectedActor.description.replace(/^\/root\/?/, "") || "root"
    : selectedOperation?.actor_agent_id;
  const operationIdentity = selectedOperation
    ? `${selectedOperation.operation_id} · ${selectedOperation.actor_agent_id}${
        selectedActorLabel ? `: ${selectedActorLabel}` : ""
      }`
    : "";

  return (
    <Card
      className="workspace-card secondary-workspace-card context-radial-snapshot-card"
      title={<span className="secondary-view-title">Snapshot View</span>}
      extra={
        <div className="radial-snapshot-controls">
          {pinnedBranches.length > 0 && <button type="button"
            aria-label="Clear snapshot unit selection"
            onClick={() => { setPinnedBranches([]); setHoveredBranch(null); }}>
            {pinnedBranches.length} selected · Clear
          </button>}
          <Select
            size="small"
            aria-label="Inner ring layout"
            value={innerLayout}
            onChange={setInnerLayout}
            popupMatchSelectWidth={200}
            options={[
              { value: "aligned", label: "Inner ring · Original" },
              { value: "expanded", label: "Inner ring · Expanded" },
            ]}
          />
          <Select
            className="snapshot-operation-select"
            size="small"
            value={selectedOperationId}
            options={operationOptions}
            showSearch
            optionFilterProp="label"
            popupMatchSelectWidth={260}
            aria-label="Select snapshot operation"
            onChange={onOperationChange}
          />

        </div>
      }
    >
      <div className="context-radial-snapshot-layout">
        <div className="radial-snapshot-info-row">
          <span className="radial-snapshot-operation-description" title={operationIdentity}>
            {operationIdentity}
          </span>
          <div className="snapshot-role-legend" aria-label="Filter snapshot context units by role">
            <span className="view-legend-heading">Role</span>
            {ROLE_ORDER.map((role) => (
              <button
                key={role}
                type="button"
                aria-pressed={selectedRoleSet.has(role)}
                aria-label={`${selectedRoleSet.has(role) ? "Hide" : "Show"} ${SNAPSHOT_ROLE_META[role].label} context units`}
                onClick={() => setSelectedRoles((current) =>
                  ROLE_ORDER.filter((candidate) => candidate === role
                    ? !current.includes(role)
                    : current.includes(candidate)),
                )}
              >
                <i className="snapshot-legend-role" style={{ background: SNAPSHOT_ROLE_META[role].color }} />
                {SNAPSHOT_ROLE_META[role].label}
              </button>
            ))}
          </div>
        </div>
        <div
          ref={containerRef}
          className="context-radial-snapshot-canvas"
          aria-label={
            snapshot
              ? `Context snapshot for ${snapshot.model.operation.operation_id}`
              : "Context snapshot unavailable"
          }
        >
          {snapshot && radial ? (
            <svg
              className="context-radial-snapshot-svg"
              onClick={() => { setPinnedBranches([]); setHoveredBranch(null); }}
              viewBox={`0 0 ${radial.width} ${radial.height}`}
              role="img"
              data-operation-id={snapshot.model.operation.operation_id}
              data-ring-direction="global-inside"
              data-inner-layout={innerLayout}
              data-ring-count={radial.layerGuideRadii.length}
              data-global-unit-count={radial.globalUnits.length}
              data-local-unit-count={radial.localGroups.reduce(
                (sum, group) => sum + group.positions.length,
                0,
              )}
              data-input-unit-count={radial.inputUnits.length}
              data-update-unit-count={radial.updateGroups.reduce(
                (sum, group) => sum + group.positions.length,
                0,
              )}
            >
            <defs>
              <filter
                id={filterId}
                x="-20%"
                y="-20%"
                width="140%"
                height="140%"
                colorInterpolationFilters="sRGB"
              >
                <feDropShadow
                  dx="0"
                  dy="0.7"
                  stdDeviation="0.65"
                  floodColor="#284651"
                  floodOpacity="0.16"
                />
              </filter>
              {radial.localGroups.map((group, index) => {
                return (
                  <path
                    key={group.agent.agentId}
                    id={`${filterId}-agent-label-${index}`}
                    d={readableArcPath(
                      radial.centerX,
                      radial.centerY,
                      radial.agentLabelRadius,
                      group.startAngle,
                      group.endAngle,
                    )}
                  />
                );
              })}
            </defs>

            <g className="radial-snapshot-ring-annotations" pointerEvents="none">
              {RING_LAYERS.map((layer) => {
                const y = radial.centerY - radial.radiusByLayer.get(layer)!;
                const labelX = radial.width - 10;
                return (
                  <g key={layer} data-ring-layer={layer}>
                    <line x1={radial.centerX} y1={y} x2={labelX - 40} y2={y} />
                    <text x={labelX} y={y} textAnchor="end" dominantBaseline="middle">
                      {RING_LABELS[layer]}
                    </text>
                  </g>
                );
              })}
            </g>

            <g className="radial-snapshot-agent-territories">
              {radial.localGroups.map((group) => (
                <path
                  key={group.agent.agentId}
                  data-agent-id={group.agent.agentId}
                  data-is-receiver={receiverAgentIds.has(group.agent.agentId)}
                  className={[
                    "radial-snapshot-agent-territory",
                    group.agent.isActor ? "radial-snapshot-actor-territory" : "",
                    receiverAgentIds.has(group.agent.agentId)
                      ? "radial-snapshot-receiver-territory"
                      : "",
                  ].filter(Boolean).join(" ")}
                  d={annularSectorPath(
                    radial.centerX,
                    radial.centerY,
                    radial.territoryInnerRadius,
                    radial.territoryOuterRadius,
                    group.startAngle,
                    group.endAngle,
                  )}
                >
                  <title>{`${group.agent.label || group.agent.agentId} context region${
                    receiverAgentIds.has(group.agent.agentId) ? " · receiver" : ""
                  }`}</title>
                </path>
              ))}
            </g>

            <g className="radial-snapshot-agent-labels">
              {radial.localGroups.map((group, index) => {
                const fullLabel = group.agent.label || group.agent.agentId;
                const availableLength =
                  radial.agentLabelRadius *
                  (group.endAngle - group.startAngle) *
                  0.8;
                const label = formatAgentPathLabel(fullLabel,
                  Math.max(4, Math.min(13, Math.floor(availableLength / 9.2))));
                const textLength = Math.max(
                  12,
                  Math.min(availableLength, label.length * 9.2),
                );
                return (
                  <text
                    key={group.agent.agentId}
                    className={
                      group.agent.isActor
                        ? "radial-snapshot-agent-label radial-snapshot-actor-label"
                        : "radial-snapshot-agent-label"
                    }
                    textLength={textLength}
                    lengthAdjust="spacingAndGlyphs"
                    dy="0.34em"
                    aria-label={fullLabel}
                  >
                    <title>{fullLabel}</title>
                    <textPath
                      href={`#${filterId}-agent-label-${index}`}
                      startOffset="50%"
                      textAnchor="middle"
                    >
                      {label}
                    </textPath>
                  </text>
                );
              })}
            </g>

            <g className="radial-snapshot-ring-guides" fill="none">
              {radial.layerGuideRadii.map(({ layer, radius }) => (
                <circle
                  key={layer}
                  data-layer={layer}
                  data-radius={radius}
                  cx={radial.centerX}
                  cy={radial.centerY}
                  r={radius}
                  className="radial-snapshot-ring-guide"
                />
              ))}
            </g>

            <g
              className="radial-snapshot-links"
              fill="none"
            >
              <g className="radial-snapshot-global-local-links">
                {snapshot.model.globalMappings.map((mapping, index) => {
                  const source = radial.globalUnitById.get(mapping.globalUnitId);
                  const target = radial.localUnitByKey.get(
                    `${mapping.targetAgentId}:${mapping.targetUnitId}`,
                  );
                  if (!source || !target) return null;
                  const targetKey =
                    `${mapping.targetAgentId}:${mapping.targetUnitId}`;
                  const incomingMappingCount =
                    radial.globalMappingCountByLocalUnit.get(targetKey) ?? 1;
                  const isManyToOne = incomingMappingCount > 1;
                  const mappingCount =
                    snapshot.chart.globalMappingCountByUnit.get(
                      mapping.globalUnitId,
                    ) ?? 1;
                  const isOneToMany = mappingCount > 1;
                  return (
                    <path
                      key={`${mapping.globalUnitId}:${mapping.targetAgentId}:${mapping.targetUnitId}:${index}`}
                      data-global-unit-id={mapping.globalUnitId}
                      data-one-to-many={isOneToMany ? "true" : "false"}
                      data-many-to-one={isManyToOne ? "true" : "false"}
                      data-mapping-count={mappingCount}
                      data-incoming-mapping-count={incomingMappingCount}
                      data-source-radius={source.radius}
                      data-target-radius={target.radius}
                      data-route="annular-spline"
                      data-angle-direction={
                        shortestAngleDelta(source.angle, target.angle) >= 0
                          ? "clockwise"
                          : "counterclockwise"
                      }
                      data-angle-distance={Math.abs(
                        shortestAngleDelta(source.angle, target.angle),
                      )}
                      d={annularSplineCurve(
                        radial.centerX,
                        radial.centerY,
                        source.angle,
                        source.radius,
                        target.angle,
                        target.radius,
                      )}
                      stroke={
                        isManyToOne
                          ? GLOBAL_LOCAL_MANY_TO_ONE_LINK_COLORS[
                              source.source.unit.role
                            ]
                          : GLOBAL_LOCAL_LINK_COLORS[source.source.unit.role]
                      }
                      strokeWidth={(focusedBranch?.globalIds.has(mapping.globalUnitId) ? 1.65 : 0.9) * (innerLayout === "expanded" ? 1.35 : 1)}
                      strokeOpacity={focusedBranch ? (focusedBranch?.globalIds.has(mapping.globalUnitId) ? 1 : 0.07) : 0.74}
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    >
                      <title>{`${source.source.unit.id} → ${mapping.targetAgentId}:${target.source.unit.id}`}</title>
                    </path>
                  );
                })}
              </g>

              <g className="radial-snapshot-local-input-links">
                {snapshot.model.inputMappings.map((mapping, index) => {
                  const source = radial.localUnitByKey.get(
                    `${mapping.sourceAgentId}:${mapping.sourceUnitId}`,
                  );
                  const target = radial.inputUnitById.get(
                    mapping.targetInputUnitId,
                  );
                  if (!source || !target) return null;
                  return (
                    <path
                      key={`${mapping.sourceAgentId}:${mapping.sourceUnitId}:${mapping.targetInputUnitId}:${index}`}
                      d={radialTreeCurve(
                        radial.centerX,
                        radial.centerY,
                        source.angle,
                        source.radius,
                        target.angle,
                        target.radius,
                      )}
                      stroke={SNAPSHOT_ROLE_META[target.source.unit.role].color}
                      strokeWidth={(focusedBranch?.localKeys.has(`${mapping.sourceAgentId}:${mapping.sourceUnitId}`) ? 1.5 : 0.78) * (innerLayout === "expanded" ? 1.35 : 1)}
                      strokeOpacity={focusedBranch ? (focusedBranch.localKeys.has(`${mapping.sourceAgentId}:${mapping.sourceUnitId}`) ? 1 : 0.07) : 0.42}
                      strokeLinecap="round"
                    >
                      <title>{`${source.source.unit.id} → ${target.source.unit.id} · ${mapping.assemblyAction}`}</title>
                    </path>
                  );
                })}
              </g>

            </g>

            <g
              className="radial-snapshot-units"
              filter={`url(#${filterId})`}
            >
              <g className="radial-snapshot-global-units">
                {radial.globalUnits.map((position) => renderUnit(position))}
              </g>
              <g className="radial-snapshot-local-units">
                {radial.localGroups.flatMap((group) =>
                  group.positions.map((position) =>
                    renderUnit(position, {
                      used: radial.usedLocalKeys.has(
                        `${group.agent.agentId}:${position.source.unit.stableId}`,
                      ),
                    }),
                  ),
                )}
              </g>
              <g className="radial-snapshot-input-units">
                {radial.inputUnits.map((position) => renderUnit(position, { input: true }))}
              </g>
              <g className="radial-snapshot-update-units">
                {radial.updateGroups.flatMap((group) =>
                  group.positions.map((position) =>
                    renderUnit(position, { update: position.source.unit }),
                  ),
                )}
              </g>
            </g>

            <g className="radial-snapshot-center-operation">
              <OperationTypeIcon
                operationType={snapshot.model.operation.operation_type}
                operationId={snapshot.model.operation.operation_id}
                cx={radial.centerX}
                cy={radial.centerY}
                diameter={radial.centerIconDiameter}
              />
            </g>


            </svg>
          ) : (
            <div className="context-snapshot-empty">
              Waiting for the selected operation…
            </div>
          )}
        <div
          className="view-legend context-radial-snapshot-legend"
          aria-label="Snapshot view legend"
        >
          <span className="view-legend-group snapshot-change-legend">
            <span className="view-legend-heading">Unit</span>
            <span className="view-legend-item">
              <i className="snapshot-legend-unit is-not-input" />not in input
            </span>
            <span className="view-legend-item">
              <i className="snapshot-legend-unit is-modified" />modified
            </span>
            <span className="view-legend-item">
              <i className="snapshot-legend-unit is-removed" />removed
            </span>
          </span>
          <div className="snapshot-right-legends">
          <span className="view-legend-group snapshot-agent-legend">
            <span className="view-legend-heading">Region</span>
            <span className="view-legend-item">
              <i className="snapshot-legend-region is-actor" />actor
            </span>
            <span className="view-legend-item">
              <i className="snapshot-legend-region is-receiver" />receiver
            </span>
          </span>
          <span className="view-legend-group snapshot-link-legend">
            <span className="view-legend-heading">Link</span>
            <span className="view-legend-item">
              <i className="snapshot-legend-link" />Global → Local
            </span>
            <span className="view-legend-item">
              <i className="snapshot-legend-link" />Local → Input
            </span>
          </span>
          </div>
        </div>
        </div>
      </div>
      {hoveredUnit && <UnitMetadataTooltip {...hoveredUnit} />}
    </Card>
  );
}
import { formatAgentPathLabel } from "../agentPathLabel";
