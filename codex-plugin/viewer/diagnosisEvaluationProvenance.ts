import type {
  ContextState,
  ContextRole,
  GlobalContextUnit,
  InputContextUnit,
  LocalContextUnit,
  MembershipEvidence,
  ProvenanceDataset,
  ProvenanceOperation,
} from "./provenanceTypes";
import type {
  DiagnosticUnitRef,
  ResolvedInformationPoolRef,
} from "./diagnosisEvaluationTypes";
import {
  getVersionedContextUnitIndex,
  stableVersionedGlobalUnitId,
  stableVersionedLocalUnitId,
} from "./contextVersionedUnits";

const stableLocalId = stableVersionedLocalUnitId;
const stableGlobalId = stableVersionedGlobalUnitId;

export interface DiagnosticDatasetIndex {
  qualifiedPools: boolean;
  agents: Set<string>;
  operations: Map<string, ProvenanceOperation>;
  states: Map<string, ContextState>;
  localByState: Map<string, Map<string, Map<string, LocalContextUnit>>>;
  globalByState: Map<string, Map<string, GlobalContextUnit>>;
  inputUnits: Map<string, Map<string, InputContextUnit>>;
  allLocalUnits: Map<string, LocalContextUnit>;
  allGlobalUnits: Map<string, GlobalContextUnit>;
}

export const buildDiagnosticDatasetIndex = (
  dataset: ProvenanceDataset,
): DiagnosticDatasetIndex => {
  const versionedUnits = getVersionedContextUnitIndex(dataset);

  return {
    qualifiedPools: dataset.description.state_observation?.mode === "qualified",
    agents: new Set(dataset.description.agents.map((agent) => agent.agent_id)),
    operations: new Map(
      dataset.operations.map((operation) => [
        operation.operation_id,
        operation,
      ]),
    ),
    states: new Map(dataset.states.map((state) => [state.state_id, state])),
    localByState: versionedUnits.localByState,
    globalByState: versionedUnits.globalByState,
    inputUnits: new Map(
      dataset.operations.map((operation) => [
        operation.operation_id,
        new Map(
          operation.input.input_units.map((unit) => [
            unit.input_unit_id,
            unit,
          ]),
        ),
      ]),
    ),
    allLocalUnits: versionedUnits.allLocalUnits,
    allGlobalUnits: versionedUnits.allGlobalUnits,
  };
};

export const validateResolvedPoolReference = (
  pool: ResolvedInformationPoolRef,
  index: DiagnosticDatasetIndex,
): string | undefined => {
  const operation = index.operations.get(pool.operationId);
  if (!operation) return `references unknown operation ${pool.operationId}`;
  if (!index.agents.has(operation.actor_agent_id)) {
    return `references operation ${pool.operationId} with unknown actor ${operation.actor_agent_id}`;
  }
  if (!index.states.has(operation.before_state_id)) {
    return `references operation ${pool.operationId} with unknown before state ${operation.before_state_id}`;
  }
  if (pool.type !== "operation_input") {
    if (!index.states.has(pool.stateId)) {
      return `references unknown state ${pool.stateId}`;
    }
    if (pool.stateId !== operation.before_state_id) {
      return `must use before state ${operation.before_state_id} for ${pool.operationId}`;
    }
  }
  if (pool.type !== "global_information_pool") {
    if (!index.agents.has(pool.agentId)) {
      return `references unknown agent ${pool.agentId}`;
    }
    if (
      pool.type === "agent_information_pool" &&
      !index.localByState.get(pool.stateId)?.has(pool.agentId)
    ) {
      return `references agent ${pool.agentId} without a pool in state ${pool.stateId}`;
    }
    if (
      pool.type === "operation_input" &&
      pool.agentId !== operation.actor_agent_id
    ) {
      return `operation input ${pool.operationId} belongs to ${operation.actor_agent_id}, not ${pool.agentId}`;
    }
  }
  return undefined;
};

export const diagnosticUnitExists = (
  unit: DiagnosticUnitRef,
  index: DiagnosticDatasetIndex,
) => {
  switch (unit.type) {
    case "global_unit":
      return index.allGlobalUnits.has(stableGlobalId(unit.unitId));
    case "agent_unit":
      return index.allLocalUnits.has(
        `${unit.agentId}:${stableLocalId(unit.unitId)}`,
      );
    case "input_unit":
      return index.inputUnits.get(unit.operationId)?.has(unit.unitId) ?? false;
  }
};

export const diagnosticUnitIsDirectlyInPool = (
  unit: DiagnosticUnitRef,
  pool: ResolvedInformationPoolRef,
  index: DiagnosticDatasetIndex,
  requireConfirmed: boolean | "reconstructed" = true,
) => {
  if (unit.type === "global_unit" && pool.type === "global_information_pool") {
    const value = index.globalByState
      .get(pool.stateId)
      ?.get(stableGlobalId(unit.unitId));
    return Boolean(value && (!requireConfirmed || (
      value.membership_evidence
        ? value.membership_evidence.members.some((member) => confirmedMembership(member, pool.stateId))
        : !diagnosticPoolUsesQualifiedMembership(pool, index)
    )));
  }
  if (unit.type === "agent_unit" && pool.type === "agent_information_pool") {
    const value = index.localByState
        .get(pool.stateId)
        ?.get(pool.agentId)
        ?.get(stableLocalId(unit.unitId));
    // A recorded delivery can prove presence in the reconstructed history
    // only. A synthesized argument with unknown membership cannot prove it.
    if (requireConfirmed === "reconstructed" && value?.membership_evidence) {
      const status = value.membership_evidence.pool_membership;
      return unit.agentId === pool.agentId && (status === "recorded_delivery" || status === "tracked_resource");
    }
    return unit.agentId === pool.agentId && Boolean(value && (!requireConfirmed || (
      value.membership_evidence
        ? confirmedMembership(value.membership_evidence, pool.stateId)
        : !diagnosticPoolUsesQualifiedMembership(pool, index)
    )));
  }
  if (unit.type === "input_unit" && pool.type === "operation_input") {
    return unit.operationId === pool.operationId &&
      (index.inputUnits.get(pool.operationId)?.has(unit.unitId) ?? false);
  }
  return false;
};

export const diagnosticUnitIsProjectedIntoPool = (
  unit: DiagnosticUnitRef,
  pool: ResolvedInformationPoolRef,
  index: DiagnosticDatasetIndex,
  requireConfirmed: boolean | "reconstructed" = true,
) => {
  if (diagnosticUnitIsDirectlyInPool(unit, pool, index, requireConfirmed)) return true;

  if (unit.type === "agent_unit" && pool.type === "operation_input") {
    const operation = index.operations.get(pool.operationId);
    return operation?.input.local_to_input.some(
      (mapping) =>
        mapping.source_agent_id === unit.agentId &&
        mapping.source_unit_ids.some(
          (sourceId) => stableLocalId(sourceId) === stableLocalId(unit.unitId),
        ) &&
        operation.input.input_units.some(
          (inputUnit) =>
            inputUnit.input_unit_id === mapping.target_input_unit_id,
        ),
    ) ?? false;
  }

  if (unit.type === "global_unit" && pool.type === "agent_information_pool") {
    const globalUnit = index.globalByState
      .get(pool.stateId)
      ?.get(stableGlobalId(unit.unitId));
    const localUnits = index.localByState.get(pool.stateId)?.get(pool.agentId);
    return globalUnit?.member_unit_ids.some((memberId) => {
      const member = localUnits?.get(stableLocalId(memberId));
      return Boolean(member && (!requireConfirmed || (
        member.membership_evidence
          ? confirmedMembership(member.membership_evidence, pool.stateId)
          : !diagnosticPoolUsesQualifiedMembership(pool, index)
      )));
    }) ?? false;
  }

  if (unit.type === "global_unit" && pool.type === "operation_input") {
    const operation = index.operations.get(pool.operationId);
    const globalUnit = index.globalByState
      .get(operation?.before_state_id ?? "")
      ?.get(stableGlobalId(unit.unitId));
    if (!operation || !globalUnit) return false;
    const memberIds = new Set(globalUnit.member_unit_ids.map(stableLocalId));
    return operation.input.local_to_input.some(
      (mapping) =>
        mapping.source_unit_ids.some((sourceId) =>
          memberIds.has(stableLocalId(sourceId))
        ) &&
        operation.input.input_units.some(
          (inputUnit) =>
            inputUnit.input_unit_id === mapping.target_input_unit_id,
        ),
    );
  }
  return false;
};

/** A materialized state entry is not evidence of current retained membership. */
const confirmedMembership = (evidence: MembershipEvidence, stateId: string) =>
  evidence.pool_membership === "tracked_resource" &&
  evidence.basis === "observed_resource" &&
  evidence.last_observed_state_id === stateId;

/** An incomplete enumeration can still contain positively established members. */
const diagnosticPoolUsesQualifiedMembership = (
  pool: ResolvedInformationPoolRef,
  index: DiagnosticDatasetIndex,
): boolean => {
  if (pool.type === "operation_input") return false;
  const state = index.states.get(pool.stateId);
  return index.qualifiedPools || state?.observation?.mode === "qualified" || (
    pool.type === "global_information_pool"
      ? Boolean(state?.agents.some((agent) => agent.observation?.mode === "qualified"))
      : state?.agents.find((agent) => agent.agent_id === pool.agentId)?.observation?.mode === "qualified"
  );
};

/** Completeness licenses absence judgments, never merely unit enumeration. */
export const diagnosticPoolIsComplete = (
  pool: ResolvedInformationPoolRef,
  index: DiagnosticDatasetIndex,
): boolean => {
  const operation = index.operations.get(pool.operationId);
  if (pool.type === "operation_input") {
    if (index.qualifiedPools && !operation?.input_assembly) {
      // A missing message body or an opaque function envelope cannot
      // establish absence. A complete, literal custom tool request can.
      if (operation?.operation_type !== "tool_call" || !operation.input.input_units.length) return false;
      try {
        const request = JSON.parse(operation.input.content ?? "");
        return request?.type === "custom_tool_call" && typeof request.input === "string" &&
          request.input.trim().length > 0 && !request.encrypted_content &&
          operation.input.input_units.every(unit => Boolean(unit.content?.trim()));
      } catch {
        return false;
      }
    }
    return operation?.input_assembly?.effective_input_complete !== false;
  }
  const state = index.states.get(pool.stateId);
  if (index.qualifiedPools || state?.observation?.pool_complete === false) return false;
  if (pool.type === "agent_information_pool") {
    return state?.agents.find((agent) => agent.agent_id === pool.agentId)?.observation?.pool_complete !== false &&
      !(operation?.actor_agent_id === pool.agentId && operation.input_assembly?.retained_pool_complete === false);
  }
  return !state?.agents.some((agent) => agent.observation?.pool_complete === false) &&
    operation?.input_assembly?.retained_pool_complete !== false;
};

export const diagnosticUnitContentInPool = (
  unit: DiagnosticUnitRef,
  pool: ResolvedInformationPoolRef,
  index: DiagnosticDatasetIndex,
) => {
  if (unit.type === "global_unit" && pool.type === "global_information_pool") {
    return index.globalByState
      .get(pool.stateId)
      ?.get(stableGlobalId(unit.unitId))
      ?.summary;
  }
  if (unit.type === "agent_unit" && pool.type === "agent_information_pool") {
    const value = index.localByState
      .get(pool.stateId)
      ?.get(pool.agentId)
      ?.get(stableLocalId(unit.unitId));
    return value?.content || value?.summary;
  }
  if (unit.type === "input_unit" && pool.type === "operation_input") {
    const value = index.inputUnits.get(pool.operationId)?.get(unit.unitId);
    return value?.content || value?.summary;
  }
  return undefined;
};

/** Resolve the referenced candidate's role at this observation, never its latest UID version. */
export const diagnosticUnitRoleInPool = (
  unit: DiagnosticUnitRef,
  pool: ResolvedInformationPoolRef,
  index: DiagnosticDatasetIndex,
): ContextRole | undefined => {
  if (unit.type === "input_unit") {
    return index.inputUnits.get(unit.operationId)?.get(unit.unitId)?.role;
  }
  const stateId = pool.type === "operation_input"
    ? index.operations.get(pool.operationId)?.before_state_id
    : pool.stateId;
  if (stateId === undefined) return undefined;
  if (unit.type === "global_unit") {
    return index.globalByState.get(stateId)?.get(stableGlobalId(unit.unitId))?.role;
  }
  return index.localByState.get(stateId)?.get(unit.agentId)?.get(stableLocalId(unit.unitId))?.role;
};
