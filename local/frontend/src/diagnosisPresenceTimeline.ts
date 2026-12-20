import {
  buildDiagnosticUnitLineages,
  type DiagnosticLineageLink,
  type DiagnosticLineageNode,
  type DiagnosticLineageTarget,
} from "./diagnosisLineage";
import type {
  DiagnosticMissingObservation,
  ResolvedInformationPoolRef,
  ShouldHaveDiagnosticEvaluation,
} from "./diagnosisEvaluationTypes";
import { diagnosticPresencePoolKey, diagnosticPresenceUnitKey } from "./diagnosisPresence";
import type { ProvenanceDataset } from "./provenanceTypes";

export interface PresenceTimelineNode extends DiagnosticLineageNode {
  evidenceIndices: number[];
}

export interface PresenceTimelineLink extends DiagnosticLineageLink {
  evidenceIndices: number[];
}

export interface PresenceTimelineObservation {
  evidenceIndex: number;
  unitNodeId: string;
  pool: ResolvedInformationPoolRef;
  lane: "match" | "supporting";
}

/** Shared important-time axis; missing locations are never fabricated units. */
export function buildShouldHaveTimeline(
  data: ProvenanceDataset,
  evaluation: ShouldHaveDiagnosticEvaluation,
) {
  const operationById = new Map(data.operations.map((operation) => [operation.operation_id, operation]));
  const targets: DiagnosticLineageTarget[] = [];
  const targetByKey = new Map<string, number>();
  const recordedObservations: Omit<PresenceTimelineObservation, "unitNodeId">[] = [];
  for (const [lane, matches] of [
    ["supporting", evaluation.supportingEvidence],
    ["match", evaluation.result.matches],
  ] as const) {
    for (const match of matches) {
      const key = diagnosticPresenceUnitKey(match.unit);
      let evidenceIndex = targetByKey.get(key);
      if (evidenceIndex === undefined) {
        evidenceIndex = targets.length;
        targetByKey.set(key, evidenceIndex);
        targets.push({ ...match, observedAt: [], relatedOperations: [] });
      }
      const target = targets[evidenceIndex];
      const pools = new Map(target.observedAt.map((pool) => [diagnosticPresencePoolKey(pool), pool]));
      match.observedAt.forEach((pool) => {
        pools.set(diagnosticPresencePoolKey(pool), pool);
        recordedObservations.push({ evidenceIndex, pool, lane });
      });
      target.observedAt = [...pools.values()];
    }
  }
  const lineages = buildDiagnosticUnitLineages(data, targets);
  const nodeById = new Map<string, PresenceTimelineNode>();
  const linkById = new Map<string, PresenceTimelineLink>();
  const importantOperationIds = new Set<string>();
  const addOperation = (id?: string) => {
    if (id && operationById.has(id)) importantOperationIds.add(id);
  };
  lineages.forEach((lineage, evidenceIndex) => {
    lineage.nodes.forEach((node) => {
      const current = nodeById.get(node.nodeId);
      nodeById.set(node.nodeId, {
        ...node,
        isOccurrence: node.isOccurrence || Boolean(current?.isOccurrence),
        evidenceIndices: [...new Set([...(current?.evidenceIndices ?? []), evidenceIndex])],
      });
      addOperation(node.operationId);
    });
    lineage.links.forEach((link) => {
      const current = linkById.get(link.linkId);
      linkById.set(link.linkId, {
        ...link,
        evidenceIndices: [...new Set([...(current?.evidenceIndices ?? []), evidenceIndex])],
      });
      addOperation(link.operationId);
    });
  });

  // A materialized input belongs to its operation even when the input itself
  // is the matched evidence. This is not an inferred output derivation.
  [...nodeById.values()].forEach((node) => {
    if (node.unit?.type !== "input_unit") return;
    const operation = operationById.get(node.unit.operationId);
    if (!operation) return;
    const operationNodeId = `operation:${operation.operation_id}`;
    const currentOperation = nodeById.get(operationNodeId);
    if (currentOperation) {
      currentOperation.evidenceIndices = [...new Set([...currentOperation.evidenceIndices, ...node.evidenceIndices])];
    } else {
      nodeById.set(operationNodeId, {
        nodeId: operationNodeId,
        type: "operation",
        operationId: operation.operation_id,
        agentId: operation.actor_agent_id,
        label: operation.operation_id,
        meta: operation.operation_type,
        detail: operation.output.summary || operation.input.summary,
        isOccurrence: false,
        evidenceIndices: [...node.evidenceIndices],
      });
    }
    const existing = [...linkById.values()].find((link) =>
      link.sourceNodeId === node.nodeId && link.targetNodeId === operationNodeId
    );
    if (!existing) {
      const linkId = `${node.nodeId}->${operationNodeId}:operation_input`;
      linkById.set(linkId, {
        linkId,
        sourceNodeId: node.nodeId,
        targetNodeId: operationNodeId,
        type: "operation_input",
        label: "materialized operation input",
        operationId: operation.operation_id,
        evidenceIndices: [...node.evidenceIndices],
      });
    }
    addOperation(operation.operation_id);
  });

  const missing = evaluation.result.type === "point"
    ? evaluation.result.missingAt
    : evaluation.result.missingEpisodes.flatMap((episode) => episode.missingAt);
  const missingByLocation = new Map<string, {
    key: string;
    agentId: string;
    operationId: string;
    locations: DiagnosticMissingObservation[];
  }>();
  missing.forEach((observation) => {
    const { pool } = observation;
    addOperation(pool.operationId);
    const agentId = pool.type === "global_information_pool" ? "GLOBAL" : pool.agentId;
    const key = `${agentId}:${pool.operationId}`;
    const group = missingByLocation.get(key) ?? {
      key, agentId, operationId: pool.operationId, locations: [],
    };
    group.locations.push(observation);
    missingByLocation.set(key, group);
  });
  const unknownByLocation = new Map<string, {
    key: string;
    agentId: string;
    operationId: string;
    locations: ShouldHaveDiagnosticEvaluation["result"]["unknownAt"][number][];
  }>();
  evaluation.result.unknownAt.forEach((observation) => {
    const { pool } = observation;
    addOperation(pool.operationId);
    const agentId = pool.type === "global_information_pool" ? "GLOBAL" : pool.agentId;
    const key = `${agentId}:${pool.operationId}`;
    const group = unknownByLocation.get(key) ?? {
      key, agentId, operationId: pool.operationId, locations: [],
    };
    group.locations.push(observation);
    unknownByLocation.set(key, group);
  });
  if (evaluation.result.type === "persistent") {
    evaluation.result.missingEpisodes.forEach((episode) => {
      if (episode.termination.type === "recovered") addOperation(episode.termination.at.operationId);
    });
  }
  const observations: PresenceTimelineObservation[] = recordedObservations.map((observation) => ({
    ...observation,
    unitNodeId: lineages[observation.evidenceIndex].occurrenceNodeId,
  }));
  const observationsByTrack = new Map<string, PresenceTimelineObservation[]>();
  observations.forEach((observation) => {
    const { pool } = observation;
    const key = `${observation.evidenceIndex}:${observation.lane}:${pool.type}:${pool.type === "global_information_pool" ? "" : pool.agentId}`;
    const track = observationsByTrack.get(key) ?? [];
    track.push(observation);
    observationsByTrack.set(key, track);
  });
  observationsByTrack.forEach((track) => {
    track.sort((a, b) =>
      (operationById.get(a.pool.operationId)?.operation_index ?? 0) -
      (operationById.get(b.pool.operationId)?.operation_index ?? 0)
    );
    addOperation(track[0]?.pool.operationId);
    addOperation(track.at(-1)?.pool.operationId);
  });
  return {
    operations: [...importantOperationIds].map((id) => operationById.get(id)!)
      .sort((a, b) => a.operation_index - b.operation_index),
    nodes: [...nodeById.values()],
    links: [...linkById.values()],
    observations,
    missing: [...missingByLocation.values()],
    unknown: [...unknownByLocation.values()],
    targets: lineages.map((lineage) => ({
      evidenceIndex: lineage.occurrenceIndex,
      nodeId: lineage.occurrenceNodeId,
      unit: lineage.occurrence.unit,
    })),
    truncated: lineages.some((lineage) => lineage.truncated),
    unresolvedReferences: [...new Set(lineages.flatMap((lineage) => lineage.unresolvedReferences))],
    foldedObservationOperationIds: [...new Set(observations
      .map(({ pool }) => pool.operationId)
      .filter((id) => !importantOperationIds.has(id)))],
  };
}

export type ShouldHaveTimeline = ReturnType<typeof buildShouldHaveTimeline>;

export interface ShouldHaveAgentTimeline {
  /** Concrete information-pool owner represented by this card. */
  agentId: string;
  timeline: ShouldHaveTimeline;
}

const poolOwner = (pool: ResolvedInformationPoolRef) =>
  pool.type === "global_information_pool" ? "GLOBAL" : pool.agentId;

/**
 * Split the rule-level view into concrete information-pool cards. A card owns
 * only the missing and observed locations for one agent (or Global), while the
 * complete upstream lineage of evidence observed in that pool remains visible
 * inside the card. This never implies that an upstream unit entered that pool.
 */
export function groupShouldHaveTimelineByAgent(
  data: ProvenanceDataset,
  timeline: ShouldHaveTimeline,
  evaluation: ShouldHaveDiagnosticEvaluation,
): ShouldHaveAgentTimeline[] {
  const evidenceByAgent = new Map<string, Set<number>>();
  const agents = new Set<string>();
  timeline.missing.forEach(({ agentId }) => agents.add(agentId));
  timeline.unknown.forEach(({ agentId }) => agents.add(agentId));
  timeline.observations.forEach((observation) => {
    const agentId = poolOwner(observation.pool);
    agents.add(agentId);
    const evidence = evidenceByAgent.get(agentId) ?? new Set<number>();
    evidence.add(observation.evidenceIndex);
    evidenceByAgent.set(agentId, evidence);
  });

  const recoveryOperationsByAgent = new Map<string, Set<string>>();
  if (evaluation.result.type === "persistent") {
    evaluation.result.missingEpisodes.forEach((episode) => {
      if (episode.termination.type !== "recovered") return;
      const agentId = episode.track.type === "global_information_pool"
        ? "GLOBAL"
        : episode.track.agentId;
      const operations = recoveryOperationsByAgent.get(agentId) ?? new Set<string>();
      operations.add(episode.termination.at.operationId);
      recoveryOperationsByAgent.set(agentId, operations);
      agents.add(agentId);
    });
  }

  const operationById = new Map(data.operations.map((operation) => [operation.operation_id, operation]));
  const agentOrder = new Map(data.description.agents.map((agent, index) => [agent.agent_id, index]));
  return [...agents]
    .sort((first, second) =>
      (agentOrder.get(first) ?? Number.MAX_SAFE_INTEGER) -
        (agentOrder.get(second) ?? Number.MAX_SAFE_INTEGER) ||
      first.localeCompare(second, undefined, { numeric: true })
    )
    .map((agentId) => {
      const evidenceIndices = evidenceByAgent.get(agentId) ?? new Set<number>();
      const observations = timeline.observations.filter((observation) =>
        poolOwner(observation.pool) === agentId
      );
      const missing = timeline.missing.filter((item) => item.agentId === agentId);
      const unknown = timeline.unknown.filter((item) => item.agentId === agentId);
      const nodes = timeline.nodes.filter((node) =>
        node.evidenceIndices.some((index) => evidenceIndices.has(index))
      );
      const links = timeline.links.filter((link) =>
        link.evidenceIndices.some((index) => evidenceIndices.has(index))
      );
      const targets = timeline.targets.filter(({ evidenceIndex }) => evidenceIndices.has(evidenceIndex));
      const importantOperationIds = new Set<string>();
      missing.forEach((item) => importantOperationIds.add(item.operationId));
      unknown.forEach((item) => importantOperationIds.add(item.operationId));
      const observationTracks = new Map<string, PresenceTimelineObservation[]>();
      observations.forEach((observation) => {
        const key = `${observation.evidenceIndex}:${observation.lane}:${observation.pool.type}`;
        const track = observationTracks.get(key) ?? [];
        track.push(observation);
        observationTracks.set(key, track);
      });
      observationTracks.forEach((track) => {
        track.sort((first, second) =>
          (operationById.get(first.pool.operationId)?.operation_index ?? 0) -
          (operationById.get(second.pool.operationId)?.operation_index ?? 0)
        );
        if (track[0]) importantOperationIds.add(track[0].pool.operationId);
        if (track.at(-1)) importantOperationIds.add(track.at(-1)!.pool.operationId);
      });
      nodes.forEach((node) => {
        if (node.operationId) importantOperationIds.add(node.operationId);
      });
      links.forEach((link) => {
        if (link.operationId) importantOperationIds.add(link.operationId);
      });
      recoveryOperationsByAgent.get(agentId)?.forEach((id) => importantOperationIds.add(id));
      if (agentId !== "GLOBAL") {
        const agentOperations = data.operations
          .filter((operation) => operation.actor_agent_id === agentId)
          .sort((first, second) => first.operation_index - second.operation_index);
        if (agentOperations[0]) importantOperationIds.add(agentOperations[0].operation_id);
        if (agentOperations.at(-1)) importantOperationIds.add(agentOperations.at(-1)!.operation_id);
      }

      const cardTimeline: ShouldHaveTimeline = {
        ...timeline,
        operations: [...importantOperationIds]
          .flatMap((id) => operationById.has(id) ? [operationById.get(id)!] : [])
          .sort((first, second) => first.operation_index - second.operation_index),
        nodes,
        links,
        observations,
        missing,
        unknown,
        targets,
        foldedObservationOperationIds: [...new Set(observations
          .map(({ pool }) => pool.operationId)
          .filter((id) => !importantOperationIds.has(id)))],
      };
      return { agentId, timeline: cardTimeline };
    });
}

/** Layout is in compressed axis coordinates, not elapsed operation time. */
export function layoutShouldHaveTimeline(timeline: ShouldHaveTimeline) {
  const gap = 86;
  const startX = 138;
  const width = Math.max(430, startX + Math.max(0, timeline.operations.length - 1) * gap + 88);
  const operationX = new Map(timeline.operations.map((operation, index) => [operation.operation_id, startX + index * gap]));
  const nodesById = new Map(timeline.nodes.map((node) => [node.nodeId, node]));
  const incoming = new Map<string, PresenceTimelineLink[]>();
  const outgoing = new Map<string, PresenceTimelineLink[]>();
  timeline.links.forEach((link) => {
    incoming.set(link.targetNodeId, [...(incoming.get(link.targetNodeId) ?? []), link]);
    outgoing.set(link.sourceNodeId, [...(outgoing.get(link.sourceNodeId) ?? []), link]);
  });
  const xByNode = new Map<string, number>();
  const locating = new Set<string>();
  const nodeX = (node: PresenceTimelineNode): number => {
    const cached = xByNode.get(node.nodeId);
    if (cached !== undefined) return cached;
    if (locating.has(node.nodeId)) return startX - gap / 2;
    locating.add(node.nodeId);
    let x: number;
    if (node.operationId && (node.type === "operation" || node.unit?.type === "input_unit")) {
      x = operationX.get(node.operationId) ?? startX;
    } else {
      const producers = (incoming.get(node.nodeId) ?? [])
        .flatMap((link) => {
          const id = nodesById.get(link.sourceNodeId)?.type === "operation"
            ? nodesById.get(link.sourceNodeId)?.operationId : link.operationId;
          const position = id ? operationX.get(id) : undefined;
          return position === undefined ? [] : [position];
        });
      const sources = (incoming.get(node.nodeId) ?? []).flatMap((link) => {
        const source = nodesById.get(link.sourceNodeId);
        return source?.type === "unit" ? [nodeX(source)] : [];
      });
      const consumers = (outgoing.get(node.nodeId) ?? []).flatMap((link) => {
        const id = link.operationId ?? nodesById.get(link.targetNodeId)?.operationId;
        const position = id ? operationX.get(id) : undefined;
        return position === undefined ? [] : [position];
      });
      const observed = timeline.observations.filter((item) => item.unitNodeId === node.nodeId)
        .flatMap(({ pool }) => operationX.has(pool.operationId) ? [operationX.get(pool.operationId)!] : []);
      x = producers.length ? Math.min(...producers) + gap / 2
        : sources.length ? Math.max(...sources)
        : consumers.length ? Math.min(...consumers) - gap / 2
        : observed.length ? Math.min(...observed) - gap / 2
        : startX - gap / 2;
    }
    locating.delete(node.nodeId);
    xByNode.set(node.nodeId, x);
    return x;
  };
  const unitNodes = timeline.nodes.filter((node) => node.type !== "operation" && node.unit?.type !== "input_unit");
  const groups = new Map<string, PresenceTimelineNode[]>();
  unitNodes.forEach((node) => {
    const owner = node.type === "origin" ? "SOURCE" : node.agentId ?? "GLOBAL";
    groups.set(owner, [...(groups.get(owner) ?? []), node]);
  });
  const placed: { node: PresenceTimelineNode; x: number; y: number; width: number; height: number }[] = [];
  const bands: { agentId: string; y: number; height: number }[] = [];
  let top = 10;
  [...groups].sort(([a], [b]) => a === "SOURCE" ? -1 : b === "SOURCE" ? 1 : a.localeCompare(b, undefined, { numeric: true }))
    .forEach(([agentId, nodes]) => {
      const lanes: { left: number; right: number }[][] = [];
      nodes.sort((a, b) => nodeX(a) - nodeX(b) || a.nodeId.localeCompare(b.nodeId)).forEach((node) => {
        const x = nodeX(node);
        const nodeWidth = node.type === "origin" ? 54 : 40;
        const range = { left: x - nodeWidth / 2 - 5, right: x + nodeWidth / 2 + 5 };
        let lane = lanes.findIndex((items) => items.every((item) => range.right <= item.left || range.left >= item.right));
        if (lane < 0) { lane = lanes.length; lanes.push([]); }
        lanes[lane].push(range);
        placed.push({ node, x, y: top + 23 + lane * 24, width: nodeWidth, height: 17 });
      });
      const height = 40 + Math.max(0, lanes.length - 1) * 24;
      bands.push({ agentId, y: top, height });
      top += height + 6;
    });
  const inputs = timeline.nodes.filter((node) => node.unit?.type === "input_unit");
  const inputCounts = new Map<string, number>();
  inputs.forEach((node) => {
    const key = node.operationId ?? "";
    inputCounts.set(key, (inputCounts.get(key) ?? 0) + 1);
  });
  const inputRows = Math.max(0, ...inputCounts.values());
  const hasUnitRows = groups.size > 0 || inputs.length > 0;
  const axisY = hasUnitRows ? top + 34 + inputRows * 14 : 25;
  const placedInputCounts = new Map<string, number>();
  inputs.forEach((node) => {
    const key = node.operationId ?? "";
    const row = placedInputCounts.get(key) ?? 0;
    placedInputCounts.set(key, row + 1);
    placed.push({ node, x: nodeX(node), y: axisY - 23 - row * 14, width: 32, height: 10 });
  });
  const poolOwners = [...new Set([
    ...timeline.observations.map(({ pool }) => poolOwner(pool)),
    ...timeline.unknown.map(({ agentId }) => agentId),
  ])].sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
  let poolY = axisY + 50;
  const poolBands = poolOwners.map((agentId) => {
    const y = poolY;
    poolY += 60;
    return { agentId, y };
  });
  const height = poolBands.length > 0 ? poolY - 10 : axisY + 27;
  return { width, height, gap, axisY, operationX, placed, bands, poolBands };
}
