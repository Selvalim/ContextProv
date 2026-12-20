import type {
  ContextEffect,
  ContextRole,
  ContextState,
  GlobalContextUnit,
  GlobalToLocalMapping,
  InputContextUnit,
  LocalContextUnit,
  ProvenanceDataset,
  ProvenanceOperation,
} from "./provenanceTypes";

export type SnapshotUpdateStatus = "added" | "modified" | "removed" | "effect";

export interface SnapshotUnit {
  id: string;
  stableId: string;
  role: ContextRole;
  label: string;
  detail: string;
  ownerId: string;
}

export interface SnapshotAgentContext {
  agentId: string;
  label: string;
  agentType: string;
  units: SnapshotUnit[];
  isActor: boolean;
}

export interface SnapshotGlobalMapping {
  globalUnitId: string;
  targetAgentId: string;
  targetUnitId: string;
  mappingType: string;
}

export interface SnapshotInputMapping {
  sourceAgentId: string;
  sourceUnitId: string;
  targetInputUnitId: string;
  assemblyAction: string;
}

export interface SnapshotUpdate extends SnapshotUnit {
  status: SnapshotUpdateStatus;
  previousStableId?: string;
  effectType?: string;
}

export interface SnapshotAgentUpdate {
  agentId: string;
  label: string;
  updates: SnapshotUpdate[];
  noChange: boolean;
}

export interface ContextSnapshotModel {
  operation: ProvenanceOperation;
  beforeState: ContextState;
  afterState: ContextState;
  globalUnits: SnapshotUnit[];
  agentContexts: SnapshotAgentContext[];
  inputUnits: SnapshotUnit[];
  outputUnits: SnapshotUnit[];
  globalMappings: SnapshotGlobalMapping[];
  inputMappings: SnapshotInputMapping[];
  agentUpdates: SnapshotAgentUpdate[];
}

const ROLE_ORDER: ContextRole[] = [
  "c_goal",
  "c_instr",
  "c_tools",
  "c_know",
  "c_artifact",
  "c_state",
  "c_mem",
];

export const stableSnapshotLocalId = (id: string) =>
  id.replace(/^S\d+(?=A\d+U)/, "");
export const stableSnapshotGlobalId = (id: string) =>
  id.replace(/^S\d+(?=GU)/, "");

const compactLabel = (
  summary: string | null | undefined,
  fallback: string,
  limit = 36,
) => {
  const value = (summary ?? "").replace(/\s+/g, " ").trim() || fallback;
  return value.length > limit ? `${value.slice(0, limit - 1).trimEnd()}…` : value;
};

const roleSort = (first: SnapshotUnit, second: SnapshotUnit) =>
  ROLE_ORDER.indexOf(first.role) - ROLE_ORDER.indexOf(second.role) ||
  first.stableId.localeCompare(second.stableId);

const createLocalUnitIndex = (data: ProvenanceDataset) => {
  const units = new Map<string, LocalContextUnit>();
  data.states.forEach((state) => {
    state.agents.forEach((agentState) => {
      [...(agentState.snapshot_units ?? []), ...agentState.units].forEach((unit) => {
        units.set(unit.unit_id, unit);
        units.set(stableSnapshotLocalId(unit.unit_id), unit);
      });
    });
  });
  return units;
};

const reconstructLocalContexts = (
  data: ProvenanceDataset,
  targetStateIds: ReadonlySet<string>,
  unitIndex: ReadonlyMap<string, LocalContextUnit>,
) => {
  const activeByAgent = new Map<string, Map<string, LocalContextUnit>>(
    data.description.agents.map((agent) => [
      agent.agent_id,
      new Map<string, LocalContextUnit>(),
    ] as const),
  );
  const result = new Map<string, Map<string, LocalContextUnit[]>>();

  [...data.states]
    .sort((first, second) => first.state_index - second.state_index)
    .some((state) => {
      state.agents.forEach((agentState) => {
        const active =
          activeByAgent.get(agentState.agent_id) ??
          new Map<string, LocalContextUnit>();
        activeByAgent.set(agentState.agent_id, active);
        if (agentState.snapshot_units) {
          active.clear();
          agentState.snapshot_units.forEach((unit) => {
            active.set(stableSnapshotLocalId(unit.unit_id), unit);
          });
        } else {
          const changedByRawId = new Map(
            agentState.units.map((unit) => [unit.unit_id, unit]),
          );
          const changedByStableId = new Map(
            agentState.units.map((unit) => [
              stableSnapshotLocalId(unit.unit_id),
              unit,
            ]),
          );
          agentState.state_delta.removed_unit_ids.forEach((unitId) => {
            active.delete(stableSnapshotLocalId(unitId));
          });
          agentState.state_delta.modified_units.forEach(({ previous_unit_id: previousId }) => {
            active.delete(stableSnapshotLocalId(previousId));
          });
          const currentIds = [
            ...agentState.state_delta.unchanged_unit_ids.filter((unitId) =>
              changedByRawId.has(unitId) || changedByStableId.has(stableSnapshotLocalId(unitId))),
            ...agentState.state_delta.added_unit_ids,
            ...agentState.state_delta.modified_units.map(({ current_unit_id: currentId }) =>
              currentId,
            ),
          ];
          currentIds.forEach((unitId) => {
            const stableId = stableSnapshotLocalId(unitId);
            const unit =
              changedByRawId.get(unitId) ??
              changedByStableId.get(stableId) ??
              unitIndex.get(unitId) ??
              unitIndex.get(stableId);
            if (unit) active.set(stableId, unit);
          });
          const declaredVisibleIds = new Set([
            ...agentState.state_delta.unchanged_unit_ids,
            ...agentState.state_delta.added_unit_ids,
            ...agentState.state_delta.modified_units.map(({ current_unit_id: currentId }) =>
              currentId,
            ),
          ].map(stableSnapshotLocalId));
          if (declaredVisibleIds.size > 0) {
            Array.from(active.keys()).forEach((stableId) => {
              if (!declaredVisibleIds.has(stableId)) active.delete(stableId);
            });
          }
        }
      });

      if (targetStateIds.has(state.state_id)) {
        result.set(
          state.state_id,
          new Map<string, LocalContextUnit[]>(
            Array.from(activeByAgent, ([agentId, units]) => [
              agentId,
              Array.from(units.values()),
            ] as const),
          ),
        );
      }
      return result.size === targetStateIds.size;
    });
  return result;
};

const inferAgentFromUnitId = (unitId: string) =>
  stableSnapshotLocalId(unitId).match(/^(A\d+)U/)?.[1];

const reconstructGlobalContext = (
  data: ProvenanceDataset,
  targetStateId: string,
) => {
  const activeUnits = new Map<string, GlobalContextUnit>();
  const activeMappings = new Map<string, GlobalToLocalMapping[]>();
  [...data.states]
    .sort((first, second) => first.state_index - second.state_index)
    .some((state) => {
      state.state_delta.removed_global_unit_ids.forEach((unitId) => {
        const stableId = stableSnapshotGlobalId(unitId);
        activeUnits.delete(stableId);
        activeMappings.delete(stableId);
      });
      state.state_delta.modified_global_unit_pairs.forEach(([previousId]) => {
        const stableId = stableSnapshotGlobalId(previousId);
        activeUnits.delete(stableId);
        activeMappings.delete(stableId);
      });
      const changedIds = new Set([
        ...state.state_delta.added_global_unit_ids.map(stableSnapshotGlobalId),
        ...state.state_delta.modified_global_unit_pairs.map(([, currentId]) =>
          stableSnapshotGlobalId(currentId),
        ),
      ]);
      const changedUnitsById = new Map(
        state.global.units.map((unit) => [
          stableSnapshotGlobalId(unit.global_unit_id),
          unit,
        ]),
      );
      changedIds.forEach((globalUnitId) => {
        const unit = changedUnitsById.get(globalUnitId);
        if (unit) activeUnits.set(globalUnitId, unit);
        activeMappings.set(globalUnitId, []);
      });
      (state.global_to_local ?? []).forEach((mapping) => {
        const globalUnitId = stableSnapshotGlobalId(mapping.global_unit_id);
        const mappings = activeMappings.get(globalUnitId) ?? [];
        mappings.push(mapping);
        activeMappings.set(globalUnitId, mappings);
      });

      // Some valid producers provide member metadata without explicit mapping
      // records. Derive the same projection only when the explicit list is empty.
      changedIds.forEach((globalUnitId) => {
        if ((activeMappings.get(globalUnitId)?.length ?? 0) > 0) return;
        const globalUnit = activeUnits.get(globalUnitId);
        if (!globalUnit) return;
        const mappings = globalUnit.member_unit_ids.flatMap(
          (memberUnitId, index) => {
            const targetAgentId =
              inferAgentFromUnitId(memberUnitId) ??
              globalUnit.member_agents[index] ??
              globalUnit.member_agents[0];
            return targetAgentId
              ? [{
                  mapping_id: `derived:${globalUnitId}:${memberUnitId}`,
                  global_unit_id: globalUnit.global_unit_id,
                  target_agent_id: targetAgentId,
                  target_unit_id: memberUnitId,
                  mapping_type: "member",
                }]
              : [];
          },
        );
        activeMappings.set(globalUnitId, mappings);
      });
      return state.state_id === targetStateId;
    });
  return { units: activeUnits, mappings: activeMappings };
};

const localDisplayUnit = (unit: LocalContextUnit, ownerId: string): SnapshotUnit => ({
  id: unit.unit_id,
  stableId: stableSnapshotLocalId(unit.unit_id),
  role: unit.role,
  label: compactLabel(unit.summary || unit.content, unit.unit_id),
  detail: unit.content || unit.summary || unit.unit_id,
  ownerId,
});

const inputDisplayUnit = (unit: InputContextUnit, ownerId: string): SnapshotUnit => ({
  id: unit.input_unit_id,
  stableId: unit.input_unit_id,
  role: unit.role,
  label: compactLabel(unit.summary || unit.content, unit.input_unit_id),
  detail: unit.content || unit.summary || unit.input_unit_id,
  ownerId,
});

const effectsByTarget = (effects: readonly ContextEffect[]) => {
  const result = new Map<string, ContextEffect[]>();
  effects.forEach((effect) => {
    const values = result.get(effect.target_agent_id) ?? [];
    values.push(effect);
    result.set(effect.target_agent_id, values);
  });
  return result;
};

export function createContextSnapshotModel(
  data: ProvenanceDataset,
  operation: ProvenanceOperation,
): ContextSnapshotModel | undefined {
  const stateById = new Map(data.states.map((state) => [state.state_id, state]));
  const beforeState = stateById.get(operation.before_state_id);
  const afterState = stateById.get(operation.after_state_id);
  if (!beforeState || !afterState) return undefined;

  const localUnitIndex = createLocalUnitIndex(data);
  const contexts = reconstructLocalContexts(
    data,
    new Set([beforeState.state_id, afterState.state_id]),
    localUnitIndex,
  );
  const beforeContexts =
    contexts.get(beforeState.state_id) ??
    new Map<string, LocalContextUnit[]>();
  const afterContexts =
    contexts.get(afterState.state_id) ??
    new Map<string, LocalContextUnit[]>();
  const beforeUnitsById = new Map([...beforeContexts.values()].flat().map((unit) => [stableSnapshotLocalId(unit.unit_id), unit]));
  const afterUnitsById = new Map([...afterContexts.values()].flat().map((unit) => [stableSnapshotLocalId(unit.unit_id), unit]));
  const globalContext = reconstructGlobalContext(data, beforeState.state_id);

  const visibleGlobalIds = ROLE_ORDER.flatMap(
    (role) => beforeState.global.role_baskets[role] ?? [],
  ).map(stableSnapshotGlobalId);
  const globalUnits = Array.from(new Set(visibleGlobalIds)).flatMap((stableId) => {
    const unit = globalContext.units.get(stableId);
    return unit
      ? [{
          id: unit.global_unit_id,
          stableId,
          role: unit.role,
          label: compactLabel(unit.summary, unit.global_unit_id),
          detail: unit.summary || unit.global_unit_id,
          ownerId: "GLOBAL",
        } satisfies SnapshotUnit]
      : [];
  }).sort(roleSort);

  const agentContexts = data.description.agents.map((agent) => ({
    agentId: agent.agent_id,
    label: agent.description.replace(/^\/root\/?/, "") || "/root",
    agentType: agent.agent_type,
    units: (beforeContexts.get(agent.agent_id) ?? [])
      .map((unit) => localDisplayUnit(unit, agent.agent_id))
      .sort(roleSort),
    isActor: agent.agent_id === operation.actor_agent_id,
  }));
  const visibleLocalIds = new Set(
    agentContexts.flatMap((agent) =>
      agent.units.map((unit) => `${agent.agentId}:${unit.stableId}`),
    ),
  );
  const visibleGlobalIdSet = new Set(globalUnits.map((unit) => unit.stableId));
  const globalMappings = Array.from(globalContext.mappings).flatMap(
    ([globalUnitId, mappings]) =>
      mappings.flatMap((mapping) => {
        const targetUnitId = stableSnapshotLocalId(mapping.target_unit_id);
        return visibleGlobalIdSet.has(globalUnitId) &&
          visibleLocalIds.has(`${mapping.target_agent_id}:${targetUnitId}`)
          ? [{
              globalUnitId,
              targetAgentId: mapping.target_agent_id,
              targetUnitId,
              mappingType: mapping.mapping_type,
            }]
          : [];
      }),
  );

  const inputUnits = operation.input.input_units
    .map((unit) => inputDisplayUnit(unit, operation.actor_agent_id))
    .sort((first, second) => {
      const firstPosition = operation.input.input_units.find(
        (unit) => unit.input_unit_id === first.id,
      )?.position ?? 0;
      const secondPosition = operation.input.input_units.find(
        (unit) => unit.input_unit_id === second.id,
      )?.position ?? 0;
      return firstPosition - secondPosition;
    });
  const inputMappings = operation.input.local_to_input.flatMap((mapping) =>
    mapping.source_unit_ids.map((sourceUnitId) => ({
      sourceAgentId: mapping.source_agent_id,
      sourceUnitId: stableSnapshotLocalId(sourceUnitId),
      targetInputUnitId: mapping.target_input_unit_id,
      assemblyAction: mapping.assembly_action,
    })),
  );

  const outputDerivations = operation.output.derivations ?? [];
  const outputDerivationById = new Map(
    outputDerivations.map((derivation) => [
      stableSnapshotLocalId(derivation.unit_id),
      derivation,
    ]),
  );
  const invalidatedOutputIds = new Set(
    operation.output.invalidated_unit_ids.map(stableSnapshotLocalId),
  );
  const outputUnitIds = Array.from(
    new Set([
      ...operation.output.created_unit_ids,
      ...operation.output.invalidated_unit_ids,
      ...outputDerivations.map((derivation) => derivation.unit_id),
    ].map(stableSnapshotLocalId)),
  );
  const outputUnits = outputUnitIds.map((stableId) => {
    const derivation = outputDerivationById.get(stableId);
    const invalidated = invalidatedOutputIds.has(stableId);
    const unit = (invalidated ? beforeUnitsById : afterUnitsById).get(stableId);
    return unit
      ? {
          ...localDisplayUnit(
            unit,
            inferAgentFromUnitId(unit.unit_id) ?? operation.actor_agent_id,
          ),
          detail: `${invalidated ? "Invalidated output" : "Operation output"}: ${
            unit.content || unit.summary || unit.unit_id
          }`,
        }
      : {
          id: derivation?.unit_id ?? stableId,
          stableId,
          role: derivation?.role ?? "c_state",
          label: compactLabel(operation.output.summary, stableId),
          detail: `${invalidated ? "Invalidated output" : "Operation output"}: ${
            operation.output.summary || stableId
          }${derivation?.transform ? ` · ${derivation.transform}` : ""}`,
          ownerId:
            inferAgentFromUnitId(derivation?.unit_id ?? stableId) ??
            operation.actor_agent_id,
        };
  });

  const effectMap = effectsByTarget(operation.context_effects);
  const derivationRoleById = new Map(
    outputDerivations.map((derivation) => [
      stableSnapshotLocalId(derivation.unit_id),
      derivation.role,
    ]),
  );
  const agentUpdates = data.description.agents.map((agent) => {
    const before = new Map<string, LocalContextUnit>(
      (beforeContexts.get(agent.agent_id) ?? []).map((unit) => [
        stableSnapshotLocalId(unit.unit_id),
        unit,
      ] as const),
    );
    const after = new Map<string, LocalContextUnit>(
      (afterContexts.get(agent.agent_id) ?? []).map((unit) => [
        stableSnapshotLocalId(unit.unit_id),
        unit,
      ] as const),
    );
    const afterAgentState = afterState.agents.find(
      (agentState) => agentState.agent_id === agent.agent_id,
    );
    const modifiedPairs = afterAgentState?.state_delta.modified_units ?? [];
    const modifiedPreviousIds = new Set(
      modifiedPairs.map(({ previous_unit_id: previousId }) => stableSnapshotLocalId(previousId)),
    );
    const modifiedCurrentIds = new Set(
      modifiedPairs.map(({ current_unit_id: currentId }) => stableSnapshotLocalId(currentId)),
    );
    const effects = effectMap.get(agent.agent_id) ?? [];
    const effectByUnit = new Map(
      effects.flatMap((effect) =>
        effect.unit_id
          ? [[stableSnapshotLocalId(effect.unit_id), effect.effect_type] as const]
          : [],
      ),
    );
    const updates: SnapshotUpdate[] = [];

    modifiedPairs.forEach(({ previous_unit_id: previousId, current_unit_id: currentId }) => {
      const stableId = stableSnapshotLocalId(currentId);
      const unit = after.get(stableId) ?? localUnitIndex.get(stableId);
      if (!unit) return;
      updates.push({
        ...localDisplayUnit(unit, agent.agent_id),
        status: "modified",
        previousStableId: stableSnapshotLocalId(previousId),
        effectType: effectByUnit.get(stableId),
      });
    });
    after.forEach((unit, stableId) => {
      if (before.has(stableId) || modifiedCurrentIds.has(stableId)) return;
      updates.push({
        ...localDisplayUnit(unit, agent.agent_id),
        status: "added",
        effectType: effectByUnit.get(stableId),
      });
    });
    before.forEach((unit, stableId) => {
      if (after.has(stableId) || modifiedPreviousIds.has(stableId)) return;
      updates.push({
        ...localDisplayUnit(unit, agent.agent_id),
        status: "removed",
        effectType: effectByUnit.get(stableId),
      });
    });
    effects.forEach((effect, effectIndex) => {
      if (!effect.unit_id) {
        if (effect.effect_type === "no_context_change") return;
        updates.push({
          id: `${operation.operation_id}:${agent.agent_id}:effect:${effectIndex}`,
          stableId: `effect:${effect.effect_type}:${effectIndex}`,
          role: "c_state",
          label: compactLabel(effect.effect_type, "context effect"),
          detail: `Operation effect: ${effect.effect_type}`,
          ownerId: agent.agent_id,
          status: "effect",
          effectType: effect.effect_type,
        });
        return;
      }
      const stableId = stableSnapshotLocalId(effect.unit_id);
      if (updates.some((update) => update.stableId === stableId)) return;
      const unit = after.get(stableId) ?? localUnitIndex.get(stableId);
      updates.push(
        unit
          ? {
              ...localDisplayUnit(unit, agent.agent_id),
              status: "effect",
              effectType: effect.effect_type,
            }
          : {
              id: effect.unit_id,
              stableId,
              role: derivationRoleById.get(stableId) ?? "c_state",
              label: compactLabel(effect.effect_type, effect.unit_id),
              detail: `${effect.effect_type}: ${effect.unit_id}`,
              ownerId: agent.agent_id,
              status: "effect",
              effectType: effect.effect_type,
            },
      );
    });
    updates.sort((first, second) => {
      const statusOrder = ["added", "modified", "removed", "effect"];
      return (
        statusOrder.indexOf(first.status) - statusOrder.indexOf(second.status) ||
        roleSort(first, second)
      );
    });
    return {
      agentId: agent.agent_id,
      label: agent.description.replace(/^\/root\/?/, "") || "/root",
      updates,
      noChange:
        updates.length === 0 ||
        effects.some((effect) => effect.effect_type === "no_context_change"),
    };
  });

  return {
    operation,
    beforeState,
    afterState,
    globalUnits,
    agentContexts,
    inputUnits,
    outputUnits,
    globalMappings,
    inputMappings,
    agentUpdates,
  };
}
