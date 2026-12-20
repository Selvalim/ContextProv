import {
  parseAgentId,
  parseOperationId,
  type AgentId,
} from "../src/diagnosisTypes";
import type {
  ContextState,
  ProvenanceDataset,
  ProvenanceOperation,
} from "../src/provenanceTypes";

export const R5_A0 = parseAgentId("A0");
export const R5_A1 = parseAgentId("A1");
export const R5_A2 = parseAgentId("A2");
export const R5_A3 = parseAgentId("A3");
export const R5_O0 = parseOperationId("O0");
export const R5_O3 = parseOperationId("O3");
export const R5_O6 = parseOperationId("O6");
export const R5_O10 = parseOperationId("O10");

const localUnit = (unitId: string, content: string) => ({
  unit_id: unitId,
  content,
  summary: content,
  role: "c_instr" as const,
  kind: "requirement",
  origin: {
    source_type: "harness",
    source_agent_id: null,
    raw_ref: "fixture",
  },
});

const localDelta = (ids: string[]) => ({
  unchanged_unit_ids: [],
  modified_units: [] as { previous_unit_id: string; current_unit_id: string; description: string }[],
  added_unit_ids: ids,
  removed_unit_ids: [],
});

const state = (
  stateId: string,
  stateIndex: number,
  afterOperationId: string | null,
  beforeOperationId: string | null,
  agentIds: readonly AgentId[],
): ContextState => ({
  state_id: stateId,
  state_index: stateIndex,
  after_operation_id: afterOperationId,
  before_operation_id: beforeOperationId,
  agents: agentIds.map((agentId) => {
    const units = [localUnit(`${agentId}U1`, `${agentId} role instruction.`)];
    return {
      agent_id: agentId,
      total_visible_units: units.length,
      state_delta: localDelta(units.map((unit) => unit.unit_id)),
      units: [],
      snapshot_units: units,
    };
  }),
  global: {
    units: [],
    role_baskets: {
      c_goal: [],
      c_instr: [],
      c_tools: [],
      c_know: [],
      c_artifact: [],
      c_state: [],
      c_mem: [],
    },
  },
  global_to_local: [],
  state_delta: {
    added_global_unit_ids: [],
    removed_global_unit_ids: [],
    modified_global_unit_pairs: [],
    unchanged_global_unit_ids: [],
  },
});

const operation = (
  operationId: string,
  operationIndex: number,
  actorAgentId: AgentId,
  beforeStateId: string,
  afterStateId: string,
): ProvenanceOperation => ({
  operation_id: operationId,
  summary: "Updates the recorded context.",
  operation_index: operationIndex,
  operation_type: "model_call",
  actor_agent_id: actorAgentId,
  before_state_id: beforeStateId,
  after_state_id: afterStateId,
  input: {
    summary: `${operationId} input`,
    raw_ref: "fixture",
    source_contents: [],
    input_occurrences: [],
    input_units: [{
      input_unit_id: `${operationId}IU1`,
      content: `${actorAgentId} role instruction.`,
      summary: `${actorAgentId} role instruction.`,
      kind: "requirement",
      role: "c_instr",
      input_role: "instruction",
      position: 0,
    }],
    local_to_input: [{
      mapping_id: `${operationId}M1`,
      source_agent_id: actorAgentId,
      source_unit_ids: [`${actorAgentId}U1`],
      target_input_unit_id: `${operationId}IU1`,
      assembly_action: "copy",
    }],
  },
  output: {
    summary: `${operationId} output`,
    raw_ref: "fixture",
    created_unit_ids: [],
    invalidated_unit_ids: [],
  },
  context_effects: [],
  diagnostic_flags: [],
});

export const r5Dataset: ProvenanceDataset = {
  description: {
    schema_version: "0.7.0",
    run_id: "r5-fixture",
    scenario_id: "SEC1-I-R5",
    system_name: "fixture",
    operation_count: 4,
    state_count: 5,
    agents: [R5_A0, R5_A1, R5_A2, R5_A3].map((agentId) => ({
      agent_id: agentId,
      agent_type: "worker",
      parent_agent_id: null,
      description: agentId,
    })),
    context_roles: ["c_instr"],
    transform_vocab: [],
    inference_fields_note: "",
    raw_trace_refs: [],
    note: "",
  },
  operations: [
    operation(R5_O0, 0, R5_A0, "S0", "S1"),
    operation(R5_O3, 3, R5_A1, "S1", "S2"),
    operation(R5_O6, 6, R5_A2, "S2", "S3"),
    operation(R5_O10, 10, R5_A3, "S3", "S4"),
  ],
  states: [
    state("S0", 0, null, R5_O0, [R5_A0]),
    state("S1", 1, R5_O0, R5_O3, [R5_A0, R5_A1]),
    state("S2", 2, R5_O3, R5_O6, [R5_A0, R5_A1, R5_A2]),
    state("S3", 3, R5_O6, R5_O10, [R5_A0, R5_A1, R5_A2, R5_A3]),
    state("S4", 4, R5_O10, null, [R5_A0, R5_A1, R5_A2, R5_A3]),
  ],
};
