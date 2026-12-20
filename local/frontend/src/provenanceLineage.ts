import { buildDiagnosticDatasetIndex } from "./diagnosisEvaluationProvenance";
import type {
  ContextRole,
  GlobalContextUnit,
  InputContextUnit,
  LocalContextUnit,
  ProvenanceDataset,
  ProvenanceOperation,
  UnitOrigin,
} from "./provenanceTypes";

export const PROVENANCE_GLOBAL_OWNER = "GLOBAL";

export const stableProvenanceLocalUnitId = (id: string) =>
  id.replace(/^S\d+(?=A\d+U)/, "");
export const stableProvenanceGlobalUnitId = (id: string) =>
  id.replace(/^S\d+(?=GU)/, "");

export type ProvenanceTraceDirection = "upstream" | "downstream";

export type ProvenanceTraceStart =
  | {
      type: "agent_unit";
      agentId: string;
      stateId: string;
      unitId: string;
    }
  | {
      type: "global_unit";
      stateId: string;
      unitId: string;
    }
  | {
      type: "input_unit";
      operationId: string;
      unitId: string;
    };

export interface ProvenanceTraceRequest {
  start: ProvenanceTraceStart;
  directions: readonly ProvenanceTraceDirection[];
  /** Also follow downstream branches of traced ancestor units. */
  expandAncestorBranches?: boolean;
  /** Follow operation.output.derivations edges across unit identities. Defaults to true. */
  includeDerivations?: boolean;
  /**
   * Maximum number of unit-to-unit derivation operations to cross along any
   * path when `includeDerivations` is enabled. Defaults to `Infinity` for full
   * lineage queries (such as Diagnosis View evidence chains); Provenance View
   * passes `1` to prevent multi-hop synthesis hairballs across long traces.
   */
  maxDerivationHops?: number;
  maxDepth?: number;
  maxNodes?: number;
}

export interface ProvenanceNodeIdTraceRequest {
  /** Already-resolved semantic node IDs to trace as one set of roots. */
  startNodeIds: readonly string[];
  directions: readonly ProvenanceTraceDirection[];
  /** Also follow downstream branches of traced ancestor units. */
  expandAncestorBranches?: boolean;
  /** Follow operation.output.derivations edges across unit identities. Defaults to true. */
  includeDerivations?: boolean;
  /**
   * Maximum number of unit-to-unit derivation operations to cross along any
   * path when `includeDerivations` is enabled. Defaults to `Infinity`.
   */
  maxDerivationHops?: number;
  maxDepth?: number;
  maxNodes?: number;
}

interface ProvenanceOccurrenceNodeBase {
  nodeId: string;
  stateId: string;
  stateIndex: number;
  unitId: string;
  stableUnitId: string;
  role: ContextRole;
}

export interface ProvenanceAgentOccurrenceNode
  extends ProvenanceOccurrenceNodeBase {
  type: "agent_unit";
  agentId: string;
  unit: LocalContextUnit;
}

export interface ProvenanceGlobalOccurrenceNode
  extends ProvenanceOccurrenceNodeBase {
  type: "global_unit";
  agentId: typeof PROVENANCE_GLOBAL_OWNER;
  unit: GlobalContextUnit;
}

export interface ProvenanceInputNode {
  nodeId: string;
  type: "input_unit";
  operationId: string;
  agentId: string;
  unitId: string;
  role: ContextRole;
  unit: InputContextUnit;
}

export interface ProvenanceOperationNode {
  nodeId: string;
  type: "operation";
  operationId: string;
  agentId: string;
  operation: ProvenanceOperation;
}

export type ProvenanceOccurrenceNode =
  | ProvenanceAgentOccurrenceNode
  | ProvenanceGlobalOccurrenceNode;

export type ProvenanceLineageNode =
  | ProvenanceOccurrenceNode
  | ProvenanceInputNode
  | ProvenanceOperationNode;

export type ProvenanceLineageRelation =
  | "continuity"
  | "modified"
  | "delivered"
  | "derivation"
  | "created_by";

export interface ProvenanceLineageEdge {
  edgeId: string;
  sourceNodeId: string;
  targetNodeId: string;
  relation: ProvenanceLineageRelation;
  operationId?: string;
  /** Keeps separate causal clauses on the same operation from cross-connecting. */
  pathId?: string;
  evidence: "explicit" | "inferred";
  sourceField: string;
}

export interface ProvenanceUsage {
  usageId: string;
  sourceNodeId: string;
  inputNodeId: string;
  operationNodeId: string;
  operationId: string;
  assemblyAction: string;
  sourceField: "operation.input.local_to_input";
}

export interface ProvenanceGlobalMembership {
  membershipId: string;
  globalNodeId: string;
  localNodeId: string;
  stateId: string;
  mappingType: string;
  sourceField: "state.global_to_local" | "state.global.member_unit_ids";
}

export interface ProvenanceRemoval {
  removalId: string;
  sourceNodeId: string;
  operationNodeId?: string;
  operationId?: string;
  afterStateId: string;
  sourceField: string;
}

export interface ProvenanceLifespan {
  lifespanId: string;
  type: "agent_unit" | "global_unit";
  agentId: string;
  stableUnitId: string;
  startStateId: string;
  endStateId: string;
  startStateIndex: number;
  endStateIndex: number;
  occurrenceNodeIds: readonly string[];
}

export type ProvenanceTerminal =
  | {
      type: "initial_origin";
      nodeId: string;
      origin?: UnitOrigin;
    }
  | {
      type: "operation_origin";
      nodeId: string;
      operationId: string;
    }
  | {
      type: "aggregate_origin";
      nodeId: string;
      stateId: string;
    }
  | {
      type: "removed";
      nodeId: string;
      operationId?: string;
      afterStateId: string;
    }
  | {
      type: "unresolved";
      nodeId: string;
      reason: string;
    };

export interface ProvenanceDirectionalTrace {
  nodeIds: ReadonlySet<string>;
  edgeIds: ReadonlySet<string>;
  terminals: readonly ProvenanceTerminal[];
  truncated: boolean;
}

export interface ProvenanceLineageTrace {
  startNodeId?: string;
  upstream: ProvenanceDirectionalTrace;
  downstream: ProvenanceDirectionalTrace;
  lifespanIds: ReadonlySet<string>;
  usages: readonly ProvenanceUsage[];
  memberships: readonly ProvenanceGlobalMembership[];
}

export interface ProvenanceMultiRootLineageTrace
  extends ProvenanceLineageTrace {
  /** De-duplicated roots, in first-seen order. */
  startNodeIds: readonly string[];
}

export interface ProvenanceLineageIndex {
  data: ProvenanceDataset;
  nodesById: ReadonlyMap<string, ProvenanceLineageNode>;
  edgesById: ReadonlyMap<string, ProvenanceLineageEdge>;
  incomingByNodeId: ReadonlyMap<string, readonly ProvenanceLineageEdge[]>;
  outgoingByNodeId: ReadonlyMap<string, readonly ProvenanceLineageEdge[]>;
  occurrenceNodeIdByKey: ReadonlyMap<string, string>;
  inputNodeIdByKey: ReadonlyMap<string, string>;
  operationNodeIdByOperationId: ReadonlyMap<string, string>;
  usagesBySourceNodeId: ReadonlyMap<string, readonly ProvenanceUsage[]>;
  usagesByInputNodeId: ReadonlyMap<string, readonly ProvenanceUsage[]>;
  memberships: readonly ProvenanceGlobalMembership[];
  removalsBySourceNodeId: ReadonlyMap<string, readonly ProvenanceRemoval[]>;
  resolutionIssuesByNodeId: ReadonlyMap<string, readonly string[]>;
  lifespansById: ReadonlyMap<string, ProvenanceLifespan>;
  lifespanIdByOccurrenceNodeId: ReadonlyMap<string, string>;
}

const keySeparator = "\u001f";

const occurrenceKey = (
  type: "agent_unit" | "global_unit",
  agentId: string,
  stateId: string,
  stableUnitId: string,
) => [type, agentId, stateId, stableUnitId].join(keySeparator);

export const provenanceOccurrenceNodeId = (
  type: "agent_unit" | "global_unit",
  agentId: string,
  stateId: string,
  stableUnitId: string,
) => `occurrence:${occurrenceKey(type, agentId, stateId, stableUnitId)}`;

export const provenanceInputNodeId = (operationId: string, unitId: string) =>
  `input:${operationId}:${unitId}`;

export const provenanceOperationNodeId = (operationId: string) =>
  `operation:${operationId}`;

const pushMapArray = <T,>(map: Map<string, T[]>, key: string, value: T) => {
  const values = map.get(key) ?? [];
  values.push(value);
  map.set(key, values);
};

const inferLocalOwner = (unitId: string, fallback?: string) =>
  stableProvenanceLocalUnitId(unitId).match(/^(A\d+)U/)?.[1] ?? fallback;

const isGlobalUnitId = (unitId: string) =>
  /^G(?:U)?\d/.test(stableProvenanceGlobalUnitId(unitId));

export function buildProvenanceLineageIndex(
  data: ProvenanceDataset,
): ProvenanceLineageIndex {
  const dataset = buildDiagnosticDatasetIndex(data);
  const nodesById = new Map<string, ProvenanceLineageNode>();
  const occurrenceNodeIdByKey = new Map<string, string>();
  const inputNodeIdByKey = new Map<string, string>();
  const operationNodeIdByOperationId = new Map<string, string>();
  const edgesById = new Map<string, ProvenanceLineageEdge>();
  const incomingByNodeId = new Map<string, ProvenanceLineageEdge[]>();
  const outgoingByNodeId = new Map<string, ProvenanceLineageEdge[]>();
  const usagesBySourceNodeId = new Map<string, ProvenanceUsage[]>();
  const usagesByInputNodeId = new Map<string, ProvenanceUsage[]>();
  const memberships: ProvenanceGlobalMembership[] = [];
  const removalsBySourceNodeId = new Map<string, ProvenanceRemoval[]>();
  const resolutionIssuesByNodeId = new Map<string, string[]>();
  const addResolutionIssue = (nodeId: string | undefined, reason: string) => {
    if (!nodeId) return;
    const issues = resolutionIssuesByNodeId.get(nodeId) ?? [];
    if (!issues.includes(reason)) issues.push(reason);
    resolutionIssuesByNodeId.set(nodeId, issues);
  };

  const sortedStates = [...data.states].sort(
    (first, second) => first.state_index - second.state_index,
  );

  sortedStates.forEach((state) => {
    dataset.localByState.get(state.state_id)?.forEach((units, agentId) => {
      units.forEach((unit, stableUnitId) => {
        const nodeId = provenanceOccurrenceNodeId(
          "agent_unit",
          agentId,
          state.state_id,
          stableUnitId,
        );
        nodesById.set(nodeId, {
          nodeId,
          type: "agent_unit",
          agentId,
          stateId: state.state_id,
          stateIndex: state.state_index,
          unitId: unit.unit_id,
          stableUnitId,
          role: unit.role,
          unit,
        });
        occurrenceNodeIdByKey.set(
          occurrenceKey("agent_unit", agentId, state.state_id, stableUnitId),
          nodeId,
        );
      });
    });
    dataset.globalByState.get(state.state_id)?.forEach((unit, stableUnitId) => {
      const nodeId = provenanceOccurrenceNodeId(
        "global_unit",
        PROVENANCE_GLOBAL_OWNER,
        state.state_id,
        stableUnitId,
      );
      nodesById.set(nodeId, {
        nodeId,
        type: "global_unit",
        agentId: PROVENANCE_GLOBAL_OWNER,
        stateId: state.state_id,
        stateIndex: state.state_index,
        unitId: unit.global_unit_id,
        stableUnitId,
        role: unit.role,
        unit,
      });
      occurrenceNodeIdByKey.set(
        occurrenceKey(
          "global_unit",
          PROVENANCE_GLOBAL_OWNER,
          state.state_id,
          stableUnitId,
        ),
        nodeId,
      );
    });
  });

  data.operations.forEach((operation) => {
    const operationNodeId = provenanceOperationNodeId(operation.operation_id);
    operationNodeIdByOperationId.set(operation.operation_id, operationNodeId);
    nodesById.set(operationNodeId, {
      nodeId: operationNodeId,
      type: "operation",
      operationId: operation.operation_id,
      agentId: operation.actor_agent_id,
      operation,
    });
    operation.input.input_units.forEach((unit) => {
      const nodeId = provenanceInputNodeId(
        operation.operation_id,
        unit.input_unit_id,
      );
      inputNodeIdByKey.set(
        `${operation.operation_id}${keySeparator}${unit.input_unit_id}`,
        nodeId,
      );
      nodesById.set(nodeId, {
        nodeId,
        type: "input_unit",
        operationId: operation.operation_id,
        agentId: operation.actor_agent_id,
        unitId: unit.input_unit_id,
        role: unit.role,
        unit,
      });
    });
  });

  const getOccurrenceId = (
    stateId: string,
    unitId: string,
    preferredAgentId?: string,
  ) => {
    if (isGlobalUnitId(unitId)) {
      return occurrenceNodeIdByKey.get(
        occurrenceKey(
          "global_unit",
          PROVENANCE_GLOBAL_OWNER,
          stateId,
          stableProvenanceGlobalUnitId(unitId),
        ),
      );
    }
    const agentId = inferLocalOwner(unitId, preferredAgentId);
    return agentId
      ? occurrenceNodeIdByKey.get(
          occurrenceKey(
            "agent_unit",
            agentId,
            stateId,
            stableProvenanceLocalUnitId(unitId),
          ),
        )
      : undefined;
  };

  const addEdge = (
    sourceNodeId: string | undefined,
    targetNodeId: string | undefined,
    relation: ProvenanceLineageRelation,
    options: Omit<
      ProvenanceLineageEdge,
      "edgeId" | "sourceNodeId" | "targetNodeId" | "relation"
    >,
  ) => {
    if (!sourceNodeId || !targetNodeId) return;
    const edgeId = [
      sourceNodeId,
      targetNodeId,
      relation,
      options.pathId ?? "",
    ].join("\u001e");
    if (edgesById.has(edgeId)) return;
    const edge: ProvenanceLineageEdge = {
      edgeId,
      sourceNodeId,
      targetNodeId,
      relation,
      ...options,
    };
    edgesById.set(edgeId, edge);
    pushMapArray(incomingByNodeId, targetNodeId, edge);
    pushMapArray(outgoingByNodeId, sourceNodeId, edge);
  };

  sortedStates.slice(1).forEach((state, stateOffset) => {
    const previousState = sortedStates[stateOffset];
    // Never infer continuity across a missing snapshot. The omitted boundary
    // may contain a modification or removal that changes the lineage.
    if (state.state_index !== previousState.state_index + 1) return;
    const operationId = state.after_operation_id ?? undefined;
    const operationNodeId = operationId
      ? operationNodeIdByOperationId.get(operationId)
      : undefined;

    state.agents.forEach((agentState) => {
      const modifiedTargets = new Set(
        agentState.state_delta.modified_units.map(({ current_unit_id: currentId }) =>
          stableProvenanceLocalUnitId(currentId)
        ),
      );
      agentState.state_delta.modified_units.forEach(
        ({ previous_unit_id: previousId, current_unit_id: currentId }, pairIndex) => {
          const sourceNodeId = getOccurrenceId(
            previousState.state_id,
            previousId,
            agentState.agent_id,
          );
          const targetNodeId = getOccurrenceId(
            state.state_id,
            currentId,
            agentState.agent_id,
          );
          if (!sourceNodeId) {
            addResolutionIssue(
              targetNodeId,
              `Modified predecessor ${previousId} is missing from ${previousState.state_id}`,
            );
          }
          if (operationId && !operationNodeId) {
            addResolutionIssue(
              targetNodeId,
              `Transition operation ${operationId} is missing`,
            );
          }
          const pathId = `modified:${operationId ?? state.state_id}:${agentState.agent_id}:${pairIndex}`;
          if (operationNodeId) {
            addEdge(sourceNodeId, operationNodeId, "modified", {
              operationId,
              pathId,
              evidence: "explicit",
              sourceField: "state.agents[].state_delta.modified_units",
            });
            addEdge(operationNodeId, targetNodeId, "modified", {
              operationId,
              pathId,
              evidence: "explicit",
              sourceField: "state.agents[].state_delta.modified_units",
            });
          } else {
            addEdge(sourceNodeId, targetNodeId, "modified", {
              pathId,
              evidence: "explicit",
              sourceField: "state.agents[].state_delta.modified_units",
            });
          }
        },
      );
      dataset.localByState
        .get(state.state_id)
        ?.get(agentState.agent_id)
        ?.forEach((_unit, stableUnitId) => {
          if (modifiedTargets.has(stableUnitId)) return;
          const sourceNodeId = getOccurrenceId(
            previousState.state_id,
            stableUnitId,
            agentState.agent_id,
          );
          const targetNodeId = getOccurrenceId(
            state.state_id,
            stableUnitId,
            agentState.agent_id,
          );
          const explicitlyAdded = agentState.state_delta.added_unit_ids.some(
            (id) => stableProvenanceLocalUnitId(id) === stableUnitId,
          );
          if (!sourceNodeId && !explicitlyAdded) {
            addResolutionIssue(
              targetNodeId,
              `Previous occurrence ${stableUnitId} is missing from ${previousState.state_id}`,
            );
          }
          addEdge(sourceNodeId, targetNodeId, "continuity", {
            operationId,
            evidence: agentState.state_delta.unchanged_unit_ids.some(
              (id) => stableProvenanceLocalUnitId(id) === stableUnitId,
            )
              ? "explicit"
              : "inferred",
            sourceField: "adjacent reconstructed agent snapshots",
          });
        });
      agentState.state_delta.removed_unit_ids.forEach((unitId, removalIndex) => {
        const sourceNodeId = getOccurrenceId(
          previousState.state_id,
          unitId,
          agentState.agent_id,
        );
        if (!sourceNodeId) return;
        pushMapArray(removalsBySourceNodeId, sourceNodeId, {
          removalId: `removed:${state.state_id}:${agentState.agent_id}:${removalIndex}`,
          sourceNodeId,
          operationNodeId,
          operationId,
          afterStateId: state.state_id,
          sourceField: "state.agents[].state_delta.removed_unit_ids",
        });
      });
    });

    const modifiedGlobalTargets = new Set(
      state.state_delta.modified_global_unit_pairs.map(([, currentId]) =>
        stableProvenanceGlobalUnitId(currentId)
      ),
    );
    state.state_delta.modified_global_unit_pairs.forEach(
      ([previousId, currentId], pairIndex) => {
        const sourceNodeId = getOccurrenceId(previousState.state_id, previousId);
        const targetNodeId = getOccurrenceId(state.state_id, currentId);
        if (!sourceNodeId) {
          addResolutionIssue(
            targetNodeId,
            `Modified Global predecessor ${previousId} is missing from ${previousState.state_id}`,
          );
        }
        if (operationId && !operationNodeId) {
          addResolutionIssue(
            targetNodeId,
            `Transition operation ${operationId} is missing`,
          );
        }
        const pathId = `global-modified:${operationId ?? state.state_id}:${pairIndex}`;
        if (operationNodeId) {
          addEdge(sourceNodeId, operationNodeId, "modified", {
            operationId,
            pathId,
            evidence: "explicit",
            sourceField: "state.state_delta.modified_global_unit_pairs",
          });
          addEdge(operationNodeId, targetNodeId, "modified", {
            operationId,
            pathId,
            evidence: "explicit",
            sourceField: "state.state_delta.modified_global_unit_pairs",
          });
        } else {
          addEdge(sourceNodeId, targetNodeId, "modified", {
            pathId,
            evidence: "explicit",
            sourceField: "state.state_delta.modified_global_unit_pairs",
          });
        }
      },
    );
    dataset.globalByState.get(state.state_id)?.forEach((_unit, stableUnitId) => {
      if (modifiedGlobalTargets.has(stableUnitId)) return;
      const sourceNodeId = getOccurrenceId(previousState.state_id, stableUnitId);
      const targetNodeId = getOccurrenceId(state.state_id, stableUnitId);
      const explicitlyAdded = state.state_delta.added_global_unit_ids.some(
        (id) => stableProvenanceGlobalUnitId(id) === stableUnitId,
      );
      if (!sourceNodeId && !explicitlyAdded) {
        addResolutionIssue(
          targetNodeId,
          `Previous Global occurrence ${stableUnitId} is missing from ${previousState.state_id}`,
        );
      }
      addEdge(
        sourceNodeId,
        targetNodeId,
        "continuity",
        {
          operationId,
          evidence: state.state_delta.unchanged_global_unit_ids.some(
            (id) => stableProvenanceGlobalUnitId(id) === stableUnitId,
          )
            ? "explicit"
            : "inferred",
          sourceField: "adjacent reconstructed Global snapshots",
        },
      );
    });
    state.state_delta.removed_global_unit_ids.forEach((unitId, removalIndex) => {
      const sourceNodeId = getOccurrenceId(previousState.state_id, unitId);
      if (!sourceNodeId) return;
      pushMapArray(removalsBySourceNodeId, sourceNodeId, {
        removalId: `global-removed:${state.state_id}:${removalIndex}`,
        sourceNodeId,
        operationNodeId,
        operationId,
        afterStateId: state.state_id,
        sourceField: "state.state_delta.removed_global_unit_ids",
      });
    });
  });

  const stateByAfterOperationId = new Map(
    sortedStates.flatMap((state) =>
      state.after_operation_id ? [[state.after_operation_id, state] as const] : []
    ),
  );

  sortedStates.forEach((state) => {
    (state.cross_agent_links ?? []).forEach((link) => {
      if (operationNodeIdByOperationId.has(link.operation_id)) return;
      addResolutionIssue(
        getOccurrenceId(
          state.state_id,
          link.target_unit_id,
          link.target_agent_id,
        ),
        `Delivery operation ${link.operation_id} is missing`,
      );
    });
  });

  data.operations.forEach((operation) => {
    const operationNodeId = operationNodeIdByOperationId.get(
      operation.operation_id,
    );
    if (!operationNodeId) return;
    const afterState = stateByAfterOperationId.get(operation.operation_id);
    const beforeStateId = operation.before_state_id;
    const afterStateId = operation.after_state_id || afterState?.state_id;
    if (!afterStateId) return;

    operation.input.local_to_input.forEach((mapping, mappingIndex) => {
      const inputNodeId = inputNodeIdByKey.get(
        `${operation.operation_id}${keySeparator}${mapping.target_input_unit_id}`,
      );
      mapping.source_unit_ids.forEach((sourceUnitId, sourceIndex) => {
        const sourceNodeId = getOccurrenceId(
          beforeStateId,
          sourceUnitId,
          mapping.source_agent_id,
        );
        if (!sourceNodeId || !inputNodeId) return;
        const usage: ProvenanceUsage = {
          usageId: `usage:${operation.operation_id}:${mappingIndex}:${sourceIndex}`,
          sourceNodeId,
          inputNodeId,
          operationNodeId,
          operationId: operation.operation_id,
          assemblyAction: mapping.assembly_action || "assembled",
          sourceField: "operation.input.local_to_input",
        };
        pushMapArray(usagesBySourceNodeId, sourceNodeId, usage);
        pushMapArray(usagesByInputNodeId, inputNodeId, usage);
      });
    });

    const explicitTargetNodeIds = new Set<string>();
    const afterStateRecord = dataset.states.get(afterStateId);
    (afterStateRecord?.cross_agent_links ?? [])
      .filter((link) => link.operation_id === operation.operation_id)
      .forEach((link) => {
        const targetNodeId = getOccurrenceId(
          afterStateId,
          link.target_unit_id,
          link.target_agent_id,
        );
        if (!targetNodeId) return;
        explicitTargetNodeIds.add(targetNodeId);
        const pathId = `delivered:${link.link_id}`;
        link.source_unit_ids.forEach((sourceUnitId) => {
          const sourceNodeId = getOccurrenceId(
            beforeStateId,
            sourceUnitId,
            link.source_agent_id,
          );
          if (!sourceNodeId) {
            addResolutionIssue(
              targetNodeId,
              `Delivery source ${sourceUnitId} is missing from ${beforeStateId}`,
            );
          }
          addEdge(
            sourceNodeId,
            operationNodeId,
            "delivered",
            {
              operationId: operation.operation_id,
              pathId,
              evidence: "explicit",
              sourceField: "state.cross_agent_links",
            },
          );
        });
        addEdge(operationNodeId, targetNodeId, "delivered", {
          operationId: operation.operation_id,
          pathId,
          evidence: "explicit",
          sourceField: "state.cross_agent_links",
        });
      });

    (operation.output.derivations ?? []).forEach((derivation, derivationIndex) => {
      const targetNodeId = getOccurrenceId(
        afterStateId,
        derivation.unit_id,
        operation.actor_agent_id,
      );
      if (!targetNodeId) return;
      explicitTargetNodeIds.add(targetNodeId);
      const pathId = `derivation:${operation.operation_id}:${derivationIndex}`;
      derivation.source_unit_ids.forEach((sourceUnitId) => {
        const sourceAgentId = inferLocalOwner(
          sourceUnitId,
          operation.actor_agent_id,
        );
        const sourceNodeId = getOccurrenceId(
          beforeStateId,
          sourceUnitId,
          sourceAgentId,
        );
        if (!sourceNodeId) {
          addResolutionIssue(
            targetNodeId,
            `Derivation source ${sourceUnitId} is missing from ${beforeStateId}`,
          );
        }
        const matchingInputIds = operation.input.local_to_input.flatMap(
          (mapping) =>
            mapping.source_agent_id === sourceAgentId &&
              mapping.source_unit_ids.some(
                (id) =>
                  stableProvenanceLocalUnitId(id) ===
                    stableProvenanceLocalUnitId(sourceUnitId),
              )
              ? [mapping.target_input_unit_id]
              : [],
        );
        if (matchingInputIds.length === 0) {
          addEdge(sourceNodeId, operationNodeId, "derivation", {
            operationId: operation.operation_id,
            pathId,
            evidence: "explicit",
            sourceField: "operation.output.derivations",
          });
        } else {
          matchingInputIds.forEach((inputUnitId) => {
            const inputNodeId = inputNodeIdByKey.get(
              `${operation.operation_id}${keySeparator}${inputUnitId}`,
            );
            if (!inputNodeId) {
              addResolutionIssue(
                targetNodeId,
                `Derivation input ${inputUnitId} is missing from ${operation.operation_id}`,
              );
            }
            addEdge(sourceNodeId, inputNodeId, "derivation", {
              operationId: operation.operation_id,
              pathId,
              evidence: "explicit",
              sourceField: "operation.output.derivations + operation.input.local_to_input",
            });
            addEdge(inputNodeId, operationNodeId, "derivation", {
              operationId: operation.operation_id,
              pathId,
              evidence: "explicit",
              sourceField: "operation.output.derivations + operation.input.local_to_input",
            });
          });
        }
      });
      addEdge(operationNodeId, targetNodeId, "derivation", {
        operationId: operation.operation_id,
        pathId,
        evidence: "explicit",
        sourceField: "operation.output.derivations",
      });
    });

    const declaredTargetIds = new Set([
      ...operation.output.created_unit_ids,
      ...operation.context_effects.flatMap((effect) =>
        effect.unit_id ? [effect.unit_id] : []
      ),
    ]);
    const transitionAddedTargetIds = new Set(
      dataset.states.get(afterStateId)?.agents.flatMap(
        (agentState) => agentState.state_delta.added_unit_ids,
      ) ?? [],
    );
    const genericTargetIds = new Set([
      ...declaredTargetIds,
      ...transitionAddedTargetIds,
    ]);
    genericTargetIds.forEach((targetUnitId) => {
      const targetNodeId = getOccurrenceId(
        afterStateId,
        targetUnitId,
        operation.actor_agent_id,
      );
      const alreadyMaterializedByModification = targetNodeId
        ? (incomingByNodeId.get(targetNodeId) ?? []).some(
            (edge) =>
              edge.relation === "modified" &&
              edge.operationId === operation.operation_id,
          )
        : false;
      if (
        !targetNodeId ||
        explicitTargetNodeIds.has(targetNodeId) ||
        alreadyMaterializedByModification
      ) return;
      addEdge(operationNodeId, targetNodeId, "created_by", {
        operationId: operation.operation_id,
        pathId: `created:${operation.operation_id}:${targetNodeId}`,
        evidence: declaredTargetIds.has(targetUnitId) ? "explicit" : "inferred",
        sourceField: declaredTargetIds.has(targetUnitId)
          ? "operation.output.created_unit_ids | operation.context_effects"
          : "state.agents[].state_delta.added_unit_ids",
      });
    });
  });

  sortedStates.forEach((state) => {
    const mappedLocalIds = new Set<string>();
    (state.global_to_local ?? []).forEach((mapping) => {
      const globalNodeId = getOccurrenceId(state.state_id, mapping.global_unit_id);
      const localNodeId = getOccurrenceId(
        state.state_id,
        mapping.target_unit_id,
        mapping.target_agent_id,
      );
      if (!globalNodeId || !localNodeId) return;
      mappedLocalIds.add(
        `${stableProvenanceGlobalUnitId(mapping.global_unit_id)}${keySeparator}${mapping.target_agent_id}${keySeparator}${stableProvenanceLocalUnitId(mapping.target_unit_id)}`,
      );
      memberships.push({
        membershipId: `membership:${mapping.mapping_id}`,
        globalNodeId,
        localNodeId,
        stateId: state.state_id,
        mappingType: mapping.mapping_type || "member",
        sourceField: "state.global_to_local",
      });
    });
    dataset.globalByState.get(state.state_id)?.forEach((globalUnit) => {
      const globalNodeId = getOccurrenceId(
        state.state_id,
        globalUnit.global_unit_id,
      );
      globalUnit.member_unit_ids.forEach((memberId, memberIndex) => {
        const agentId = inferLocalOwner(memberId);
        if (!agentId) return;
        const memberKey = `${stableProvenanceGlobalUnitId(globalUnit.global_unit_id)}${keySeparator}${agentId}${keySeparator}${stableProvenanceLocalUnitId(memberId)}`;
        if (mappedLocalIds.has(memberKey)) return;
        const localNodeId = getOccurrenceId(state.state_id, memberId, agentId);
        if (!globalNodeId || !localNodeId) return;
        memberships.push({
          membershipId: `membership:${state.state_id}:${globalUnit.global_unit_id}:${memberIndex}`,
          globalNodeId,
          localNodeId,
          stateId: state.state_id,
          mappingType: globalUnit.aggregation_relation || "member",
          sourceField: "state.global.member_unit_ids",
        });
      });
    });
  });

  const lifespansById = new Map<string, ProvenanceLifespan>();
  const lifespanIdByOccurrenceNodeId = new Map<string, string>();
  const occurrencesByIdentity = new Map<string, ProvenanceOccurrenceNode[]>();
  nodesById.forEach((node) => {
    if (node.type !== "agent_unit" && node.type !== "global_unit") return;
    pushMapArray(
      occurrencesByIdentity,
      `${node.type}${keySeparator}${node.agentId}${keySeparator}${node.stableUnitId}`,
      node,
    );
  });
  occurrencesByIdentity.forEach((occurrences) => {
    occurrences.sort((first, second) => first.stateIndex - second.stateIndex);
    let segment: ProvenanceOccurrenceNode[] = [];
    const flush = () => {
      if (segment.length === 0) return;
      const first = segment[0];
      const last = segment.at(-1)!;
      const lifespanId = `lifespan:${first.type}:${first.agentId}:${first.stableUnitId}:${first.stateId}:${last.stateId}`;
      const lifespan: ProvenanceLifespan = {
        lifespanId,
        type: first.type,
        agentId: first.agentId,
        stableUnitId: first.stableUnitId,
        startStateId: first.stateId,
        endStateId: last.stateId,
        startStateIndex: first.stateIndex,
        endStateIndex: last.stateIndex,
        occurrenceNodeIds: segment.map((node) => node.nodeId),
      };
      lifespansById.set(lifespanId, lifespan);
      segment.forEach((node) =>
        lifespanIdByOccurrenceNodeId.set(node.nodeId, lifespanId)
      );
      segment = [];
    };
    occurrences.forEach((occurrence) => {
      const previous = segment.at(-1);
      const isContinuous = previous &&
        occurrence.stateIndex === previous.stateIndex + 1 &&
        (outgoingByNodeId.get(previous.nodeId) ?? []).some(
          (edge) =>
            edge.targetNodeId === occurrence.nodeId &&
            edge.relation === "continuity",
        );
      if (previous && !isContinuous) flush();
      segment.push(occurrence);
    });
    flush();
  });

  return {
    data,
    nodesById,
    edgesById,
    incomingByNodeId,
    outgoingByNodeId,
    occurrenceNodeIdByKey,
    inputNodeIdByKey,
    operationNodeIdByOperationId,
    usagesBySourceNodeId,
    usagesByInputNodeId,
    memberships,
    removalsBySourceNodeId,
    resolutionIssuesByNodeId,
    lifespansById,
    lifespanIdByOccurrenceNodeId,
  };
}

const provenanceLineageIndexCache = new WeakMap<
  ProvenanceDataset,
  ProvenanceLineageIndex
>();

/** Reuse the immutable semantic index across Diagnosis rules and UI hovers. */
export function getProvenanceLineageIndex(
  data: ProvenanceDataset,
): ProvenanceLineageIndex {
  const cached = provenanceLineageIndexCache.get(data);
  if (cached) return cached;
  const index = buildProvenanceLineageIndex(data);
  provenanceLineageIndexCache.set(data, index);
  return index;
}

export const resolveProvenanceTraceStart = (
  index: ProvenanceLineageIndex,
  start: ProvenanceTraceStart,
) => {
  if (start.type === "input_unit") {
    return index.inputNodeIdByKey.get(
      `${start.operationId}${keySeparator}${start.unitId}`,
    );
  }
  const agentId = start.type === "global_unit"
    ? PROVENANCE_GLOBAL_OWNER
    : start.agentId;
  const stableUnitId = start.type === "global_unit"
    ? stableProvenanceGlobalUnitId(start.unitId)
    : stableProvenanceLocalUnitId(start.unitId);
  return index.occurrenceNodeIdByKey.get(
    occurrenceKey(start.type, agentId, start.stateId, stableUnitId),
  );
};

const emptyDirectionalTrace = (): ProvenanceDirectionalTrace => ({
  nodeIds: new Set(),
  edgeIds: new Set(),
  terminals: [],
  truncated: false,
});

interface DirectionalTraceSeed {
  nodeId: string;
  derivationHops: number;
}

interface InternalDirectionalTrace extends ProvenanceDirectionalTrace {
  minDerivationHopsByNodeId: ReadonlyMap<string, number>;
}

const traceDirection = (
  index: ProvenanceLineageIndex,
  seeds: readonly DirectionalTraceSeed[],
  direction: ProvenanceTraceDirection,
  maxDepth: number,
  maxNodes: number,
  includeDerivations = true,
  maxDerivationHops = Number.POSITIVE_INFINITY,
): InternalDirectionalTrace => {
  const effectiveMaxDerivationHops = includeDerivations
    ? Math.max(0, maxDerivationHops)
    : 0;
  const rootNodeIds = new Set(seeds.map((seed) => seed.nodeId));
  const nodeIds = new Set<string>(rootNodeIds);
  const edgeIds = new Set<string>();
  const terminals: ProvenanceTerminal[] = [];
  const terminalKeys = new Set<string>();
  // Track the lowest derivation-hop count seen at each `(nodeId, pathId)` so a
  // 1-hop derivation visit never blocks a later 0-hop recorded-transfer path.
  const minHopsByVisitKey = new Map<string, number>();
  const minDerivationHopsByNodeId = new Map<string, number>();
  seeds.forEach((seed) => {
    const previous = minDerivationHopsByNodeId.get(seed.nodeId);
    if (previous === undefined || seed.derivationHops < previous) {
      minDerivationHopsByNodeId.set(seed.nodeId, seed.derivationHops);
    }
  });
  const queue: Array<{
    nodeId: string;
    depth: number;
    derivationHops: number;
    pathId?: string;
  }> = seeds.map((seed) => ({
    nodeId: seed.nodeId,
    depth: 0,
    derivationHops: seed.derivationHops,
  }));
  let queueIndex = 0;
  let truncated = false;

  const addTerminal = (terminal: ProvenanceTerminal) => {
    const key = JSON.stringify(terminal);
    if (!terminalKeys.has(key)) {
      terminalKeys.add(key);
      terminals.push(terminal);
    }
  };

  while (queueIndex < queue.length) {
    const current = queue[queueIndex]!;
    queueIndex += 1;
    const visitKey = `${current.nodeId}${keySeparator}${current.pathId ?? ""}`;
    const bestSeenHops = minHopsByVisitKey.get(visitKey);
    if (bestSeenHops !== undefined && bestSeenHops <= current.derivationHops) {
      continue;
    }
    minHopsByVisitKey.set(visitKey, current.derivationHops);
    if (current.depth >= maxDepth) {
      truncated = true;
      continue;
    }
    const node = index.nodesById.get(current.nodeId);
    if (!node) {
      addTerminal({
        type: "unresolved",
        nodeId: current.nodeId,
        reason: "Lineage node is missing from the dataset index",
      });
      continue;
    }

    (index.resolutionIssuesByNodeId.get(node.nodeId) ?? []).forEach((reason) => {
      if (
        current.derivationHops >= effectiveMaxDerivationHops &&
        reason.startsWith("Derivation ")
      ) {
        return;
      }
      addTerminal({ type: "unresolved", nodeId: node.nodeId, reason });
    });

    let edges = direction === "upstream"
      ? [...(index.incomingByNodeId.get(current.nodeId) ?? [])]
      : [...(index.outgoingByNodeId.get(current.nodeId) ?? [])];
    if ((node.type === "operation" || node.type === "input_unit") && current.pathId) {
      edges = edges.filter((edge) => edge.pathId === current.pathId);
    }
    // One `operation.output.derivations` record spans `source -> [input ->]
    // operation -> target` under a shared `pathId`. Counting a derivation hop
    // strictly when entering the `operation` node lets an allowed hop finish
    // reaching its opposite unit endpoint (`current.derivationHops <= limit` at
    // `operation`), while blocking a new derivation hop once the occurrence
    // has already exhausted `effectiveMaxDerivationHops`.
    const canFinishOpenDerivationClause =
      (node.type === "operation" || node.type === "input_unit") &&
      Boolean(current.pathId?.startsWith("derivation:")) &&
      current.derivationHops <= effectiveMaxDerivationHops;
    if (
      current.derivationHops >= effectiveMaxDerivationHops &&
      !canFinishOpenDerivationClause
    ) {
      if (
        direction === "downstream" ||
        node.type === "operation" ||
        node.type === "input_unit" ||
        edges.some((edge) => edge.relation !== "derivation")
      ) {
        edges = edges.filter((edge) => edge.relation !== "derivation");
      } else {
        // Upstream at a derived unit whose derivation budget is exhausted:
        // step once to its creating `operation` node (where `derivationHops`
        // exceeds `effectiveMaxDerivationHops` and stops) so the unit keeps its
        // `operation_origin` terminal without pulling in further derivation hops.
        const seenOperationSources = new Set<string>();
        edges = edges.filter((edge) => {
          if (index.nodesById.get(edge.sourceNodeId)?.type !== "operation") {
            return false;
          }
          if (seenOperationSources.has(edge.sourceNodeId)) return false;
          seenOperationSources.add(edge.sourceNodeId);
          return true;
        });
      }
    }

    if (
      direction === "upstream" &&
      node.type === "input_unit" &&
      rootNodeIds.has(current.nodeId) &&
      edges.length === 0
    ) {
      const usages = index.usagesByInputNodeId.get(current.nodeId) ?? [];
      usages.forEach((usage) => {
        if (nodeIds.size >= maxNodes) {
          truncated = true;
          return;
        }
        nodeIds.add(usage.sourceNodeId);
        const previous = minDerivationHopsByNodeId.get(usage.sourceNodeId);
        if (previous === undefined || current.derivationHops < previous) {
          minDerivationHopsByNodeId.set(usage.sourceNodeId, current.derivationHops);
        }
        queue.push({
          nodeId: usage.sourceNodeId,
          depth: current.depth + 1,
          derivationHops: current.derivationHops,
        });
      });
      if (usages.length > 0) continue;
    }

    if (edges.length === 0) {
      if (direction === "upstream") {
        if (node.type === "operation") {
          addTerminal({
            type: "operation_origin",
            nodeId: node.nodeId,
            operationId: node.operationId,
          });
        } else if (node.type === "global_unit") {
          addTerminal({
            type: "aggregate_origin",
            nodeId: node.nodeId,
            stateId: node.stateId,
          });
        } else if (node.type === "agent_unit") {
          if (node.stateIndex === 0) {
            addTerminal({
              type: "initial_origin",
              nodeId: node.nodeId,
              origin: node.type === "agent_unit" ? node.unit.origin : undefined,
            });
          } else {
            addTerminal({
              type: "unresolved",
              nodeId: node.nodeId,
              reason: `No upstream provenance at ${node.stateId}`,
            });
          }
        }
      } else if (node.type === "agent_unit" || node.type === "global_unit") {
        const removals = index.removalsBySourceNodeId.get(node.nodeId) ?? [];
        removals.forEach((removal) =>
          addTerminal({
            type: "removed",
            nodeId: node.nodeId,
            operationId: removal.operationId,
            afterStateId: removal.afterStateId,
          })
        );
      }
      continue;
    }

    edges.forEach((edge) => {
      const adjacentNodeId = direction === "upstream"
        ? edge.sourceNodeId
        : edge.targetNodeId;
      if (nodeIds.size >= maxNodes && !nodeIds.has(adjacentNodeId)) {
        truncated = true;
        return;
      }
      edgeIds.add(edge.edgeId);
      nodeIds.add(adjacentNodeId);
      const adjacent = index.nodesById.get(adjacentNodeId);
      const nextDerivationHops =
        current.derivationHops +
        (edge.relation === "derivation" && adjacent?.type === "operation" ? 1 : 0);
      const previousMinHops = minDerivationHopsByNodeId.get(adjacentNodeId);
      if (previousMinHops === undefined || nextDerivationHops < previousMinHops) {
        minDerivationHopsByNodeId.set(adjacentNodeId, nextDerivationHops);
      }
      queue.push({
        nodeId: adjacentNodeId,
        // Continuity is compressed into one lifespan in consumers, so it must
        // not exhaust the causal-depth budget one snapshot at a time.
        depth: current.depth + (edge.relation === "continuity" ? 0 : 1),
        derivationHops: nextDerivationHops,
        pathId:
          adjacent?.type === "operation" || adjacent?.type === "input_unit"
            ? edge.pathId
            : undefined,
      });
    });

    if (direction === "downstream" && (node.type === "agent_unit" || node.type === "global_unit")) {
      (index.removalsBySourceNodeId.get(node.nodeId) ?? []).forEach((removal) =>
        addTerminal({
          type: "removed",
          nodeId: node.nodeId,
          operationId: removal.operationId,
          afterStateId: removal.afterStateId,
        })
      );
    }
  }

  return { nodeIds, edgeIds, terminals, truncated, minDerivationHopsByNodeId };
};

const traceResolvedProvenanceLineage = (
  index: ProvenanceLineageIndex,
  startNodeIds: readonly string[],
  directions: readonly ProvenanceTraceDirection[],
  maxDepth: number,
  maxNodes: number,
  expandAncestorBranches = false,
  includeDerivations = true,
  maxDerivationHops = Number.POSITIVE_INFINITY,
): ProvenanceLineageTrace => {
  const uniqueStartNodeIds = Array.from(new Set(startNodeIds));
  const startNodeIdSet = new Set(uniqueStartNodeIds);
  const startSeeds: DirectionalTraceSeed[] = uniqueStartNodeIds.map(
    (nodeId) => ({ nodeId, derivationHops: 0 }),
  );
  const upstreamResult = directions.includes("upstream")
    ? traceDirection(
      index,
      startSeeds,
      "upstream",
      maxDepth,
      maxNodes,
      includeDerivations,
      maxDerivationHops,
    )
    : undefined;
  const upstream: ProvenanceDirectionalTrace = upstreamResult
    ? {
        nodeIds: upstreamResult.nodeIds,
        edgeIds: upstreamResult.edgeIds,
        terminals: upstreamResult.terminals,
        truncated: upstreamResult.truncated,
      }
    : emptyDirectionalTrace();
  // Unit ancestry is evidence; an operation node by itself must not pull in
  // unrelated outputs from the same operation. Carry each upstream ancestor's
  // `derivationHops` into downstream expansion so recorded identity/delivery
  // ancestors (`derivationHops === 0`) keep their sibling source branches and
  // 1-hop derivations, whereas upstream sources reached only via a derivation
  // hop (`derivationHops >= 1`) do not fan out into unrelated cousin derivations.
  const downstreamRootIds = expandAncestorBranches && upstreamResult
    ? [...new Set([...uniqueStartNodeIds, ...[...upstreamResult.nodeIds].filter(id => {
        const node = index.nodesById.get(id);
        return node?.type === "agent_unit" || node?.type === "global_unit";
      })])]
    : uniqueStartNodeIds;
  const downstreamSeeds: DirectionalTraceSeed[] = downstreamRootIds.map(
    (nodeId) => ({
      nodeId,
      derivationHops: startNodeIdSet.has(nodeId)
        ? 0
        : upstreamResult?.minDerivationHopsByNodeId.get(nodeId) ?? 0,
    }),
  );
  const downstreamResult = directions.includes("downstream")
    ? traceDirection(
      index,
      downstreamSeeds,
      "downstream",
      maxDepth,
      maxNodes,
      includeDerivations,
      maxDerivationHops,
    )
    : undefined;
  const downstream: ProvenanceDirectionalTrace = downstreamResult
    ? {
        nodeIds: downstreamResult.nodeIds,
        edgeIds: downstreamResult.edgeIds,
        terminals: downstreamResult.terminals,
        truncated: downstreamResult.truncated,
      }
    : emptyDirectionalTrace();
  const tracedNodeIds = new Set([
    ...upstream.nodeIds,
    ...downstream.nodeIds,
  ]);
  const lifespanIds = new Set<string>();
  tracedNodeIds.forEach((nodeId) => {
    const lifespanId = index.lifespanIdByOccurrenceNodeId.get(nodeId);
    if (lifespanId) lifespanIds.add(lifespanId);
  });
  const usages = Array.from(tracedNodeIds).flatMap(
    (nodeId) => index.usagesBySourceNodeId.get(nodeId) ?? [],
  );
  const memberships = index.memberships.filter(
    (membership) =>
      tracedNodeIds.has(membership.globalNodeId) ||
      tracedNodeIds.has(membership.localNodeId),
  );
  return {
    startNodeId: uniqueStartNodeIds.length === 1
      ? uniqueStartNodeIds[0]
      : undefined,
    upstream,
    downstream,
    lifespanIds,
    usages,
    memberships,
  };
};

/**
 * Traces multiple already-resolved lineage nodes in one graph walk. Shared
 * branches and all returned evidence collections are de-duplicated. Limits,
 * when supplied, apply to the combined traversal rather than to each root.
 */
export function traceProvenanceLineageFromNodeIds(
  index: ProvenanceLineageIndex,
  request: ProvenanceNodeIdTraceRequest,
): ProvenanceMultiRootLineageTrace {
  const startNodeIds = Array.from(new Set(request.startNodeIds));
  const trace = traceResolvedProvenanceLineage(
    index,
    startNodeIds,
    request.directions,
    request.maxDepth ?? Number.POSITIVE_INFINITY,
    request.maxNodes ?? Number.POSITIVE_INFINITY,
    request.expandAncestorBranches,
    request.includeDerivations,
    request.maxDerivationHops,
  );
  return { ...trace, startNodeIds };
}

export function traceProvenanceLineage(
  index: ProvenanceLineageIndex,
  request: ProvenanceTraceRequest,
): ProvenanceLineageTrace {
  const startNodeId = resolveProvenanceTraceStart(index, request.start);
  if (!startNodeId) {
    const missingStart: ProvenanceDirectionalTrace = {
      ...emptyDirectionalTrace(),
      terminals: [{
        type: "unresolved",
        nodeId: `unresolved:${JSON.stringify(request.start)}`,
        reason: "Requested provenance occurrence is missing from the dataset index",
      }],
    };
    return {
      upstream: request.directions.includes("upstream")
        ? missingStart
        : emptyDirectionalTrace(),
      downstream: request.directions.includes("downstream")
        ? missingStart
        : emptyDirectionalTrace(),
      lifespanIds: new Set(),
      usages: [],
      memberships: [],
    };
  }
  const maxDepth = request.maxDepth ?? Number.POSITIVE_INFINITY;
  const maxNodes = request.maxNodes ?? Number.POSITIVE_INFINITY;
  return traceResolvedProvenanceLineage(
    index,
    [startNodeId],
    request.directions,
    maxDepth,
    maxNodes,
    request.expandAncestorBranches,
    request.includeDerivations,
    request.maxDerivationHops,
  );
}
