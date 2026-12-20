/**
 * The single top-level function an information unit serves in the current task.
 * Classify the unit by its semantic function, not by its carrier, source, or
 * storage location. Content with distinct functions can form separate units
 * linked to its source, while a tracked file/resource remains one resource
 * unit. Each resulting unit has exactly one `ContextRole`:
 *
 * - `c_goal`: an objective, deliverable, success criterion, or stopping condition.
 * - `c_instr`: a rule, procedure, permission, prohibition, or output requirement.
 * - `c_tools`: a tool definition, schema, availability fact, or invocation limit.
 * - `c_know`: a tracked pre-existing file, URL, database, or other external
 *   resource not yet successfully created, modified, or renamed in this run.
 * - `c_artifact`: a tracked resource successfully created, modified, or renamed
 *   during this run. Later readers also track it as an artifact.
 * - `c_state`: current environment, workflow, agent, tool, or verification state.
 * - `c_mem`: information retained from earlier behavior, including tool results,
 *   sent/received messages, recorded reasoning results, conversation history,
 *   conclusions, plans, and summaries, when none of the other six roles applies
 *   more specifically. No deliberate save, persistent store, or intent to reuse
 *   is required. A goal, instruction, or current-state claim keeps its more
 *   specific role even when carried by history; age or carrier alone does not
 *   make it memory.
 *
 * A tracked resource is distinct from a message, quotation, or retained
 * observation about it. Such input text may be memory when no more specific
 * role applies, but it cannot establish resource access or update a tracked
 * resource. Pool/input membership requires trace evidence, not just a raw log
 * occurrence.
 *
 * These are semantic definitions. Existing Guide datasets can contain coarse
 * carrier/source-based fallback labels, including memory units with embedded
 * instructions. Inspect their actual representation when choosing role filters;
 * a serialized label does not prove complete semantic decomposition.
 */
export type ContextRole =
  | "c_goal"
  | "c_instr"
  | "c_tools"
  | "c_know"
  | "c_artifact"
  | "c_state"
  | "c_mem";

export type ProvenanceOperationType =
  | "model_call"
  | "tool_call"
  | "message_send";

export type TransformType = "" | "copy" | "restate" | "compress" | "distort" | "infer";

export interface TraceEvidenceRef {
  path: string;
  line: number | null;
  pointer: string;
}

export interface InputEvidenceRef {
  content_id: string;
  content_location: "input" | "output";
  mapping_type: string;
  span: { start: number; end: number } | null;
  field_path: string | null;
  trace_content_id?: string | null;
  source_id?: string;
  occurrence_id?: string;
  variant_id?: string;
  part_index?: number;
}

/** A semantic body decoded independently from one recorded input carrier. */
export interface InputSourceContent {
  content_id: string;
  field_path: string | null;
  content: string;
  source_id: string;
}

/** One actual input realization; several realizations may share a local UID. */
export interface InputContextOccurrence {
  occurrence_id: string;
  source_unit_id: string;
  content: string;
  raw_content_mappings: InputEvidenceRef[];
}

export interface ContextContentPart {
  source_id: string;
  span: { start: number; end: number };
  text: string;
}

export interface ContextRawVariant {
  variant_id: string;
  content: string;
  content_parts: ContextContentPart[];
}

export interface MembershipEvidence {
  basis: "observed_input" | "observed_output" | "observed_resource" | "inferred_carry_forward";
  last_observed_state_id: string;
  last_observed_operation_id: string;
  pool_membership: "unknown" | "recorded_delivery" | "tracked_resource";
  evidence_refs: (TraceEvidenceRef | InputEvidenceRef)[];
}

export interface ConversationScope {
  scope_id: string | null;
  kind: "outer_conversation" | "worker_invocation" | "summarization" | "unresolved" | "harness";
  basis: "captured" | "reconstructed";
  owning_scope_id?: string | null;
}

export interface StateObservation {
  mode: "qualified";
  pool_complete: false;
  order_basis?: string;
  directly_observed_unit_ids?: string[];
  carried_forward_unit_ids?: string[];
}

export interface GlobalMembershipEvidence {
  basis: "qualified_local_aggregation";
  shared_availability: "not_established";
  members: (MembershipEvidence & { unit_id: string; agent_id: string })[];
}

export interface OperationAttribution {
  basis: "captured" | "reconstructed" | "unknown";
  method: string;
  evidence_refs: TraceEvidenceRef[];
}

export interface ProvenanceAgentDescription {
  agent_id: string;
  agent_type: string;
  parent_agent_id: string | null;
  description: string;
}

export interface RunDescription {
  schema_version: string;
  run_id: string;
  data_fingerprint?: string;
  scenario_id: string;
  system_name: string;
  operation_count: number;
  state_count: number;
  agents: ProvenanceAgentDescription[];
  context_roles: ContextRole[];
  transform_vocab: string[];
  inference_fields_note: string;
  raw_trace_refs: string[];
  note: string;
  source?: {
    format?: "codex-rollout";
    harness?: string;
    adapter_version?: string;
    recorded_manifest?: Record<string, unknown>;
    files?: { path: string; sha256: string }[];
  };
  state_observation?: {
    mode?: "qualified" | "trace_reconstruction";
    initial_context_placement?: "first_observation" | "activation_assembly";
    retention?: "unknown";
  };
}

export interface UnitOrigin {
  source_type: "harness" | "user" | "environment" | "tool" | "agent" | string;
  source_agent_id: string | null;
  raw_ref: string;
}

export interface LocalContextUnit {
  unit_id: string;
  content: string;
  summary: string;
  role: ContextRole;
  kind: string;
  origin: UnitOrigin;
  membership_evidence?: MembershipEvidence;
  conversation_scope?: ConversationScope | null;
  resource_version_evidence?: { operation_id: string; evidence_refs: TraceEvidenceRef[] };
  content_parts?: ContextContentPart[];
  raw_variants?: ContextRawVariant[];
  occurrence_evidence?: { variant_id: string; occurrence_ids: string[] }[];
  raw_content_mappings?: InputEvidenceRef[];
  semantic_version_id?: string;
  global_semantic_key?: string;
}

export interface LocalUnitModification {
  previous_unit_id: string;
  current_unit_id: string;
  description: string;
}

export interface LocalStateDelta {
  unchanged_unit_ids: string[];
  modified_units: LocalUnitModification[];
  added_unit_ids: string[];
  removed_unit_ids: string[];
}

export interface AgentContextState {
  agent_id: string;
  total_visible_units: number;
  state_delta: LocalStateDelta;
  units: LocalContextUnit[];
  /** Complete current snapshot when the source records one; omitted for delta-only input. */
  snapshot_units?: LocalContextUnit[];
  observation?: StateObservation;
}

export interface GlobalContextUnit {
  global_unit_id: string;
  summary: string;
  role: ContextRole;
  member_unit_ids: string[];
  member_agents: string[];
  aggregation_relation: string;
  membership_evidence?: GlobalMembershipEvidence;
}

export interface GlobalContextState {
  units: GlobalContextUnit[];
  role_baskets: Record<ContextRole, string[]>;
  snapshot_units?: GlobalContextUnit[];
}

export interface GlobalStateDelta {
  added_global_unit_ids: string[];
  removed_global_unit_ids: string[];
  modified_global_unit_pairs: [string, string][];
  unchanged_global_unit_ids: string[];
}

export interface GlobalToLocalMapping {
  mapping_id: string;
  global_unit_id: string;
  target_agent_id: string;
  target_unit_id: string;
  mapping_type: string;
}

export interface CrossAgentContextLink {
  link_id: string;
  operation_id: string;
  relation: string;
  source_agent_id: string;
  source_unit_ids: string[];
  target_agent_id: string;
  target_unit_id: string;
  description: string;
}

export interface ContextState {
  state_id: string;
  state_index: number;
  after_operation_id: string | null;
  before_operation_id: string | null;
  agents: AgentContextState[];
  global: GlobalContextState;
  global_to_local: GlobalToLocalMapping[] | null;
  cross_agent_links?: CrossAgentContextLink[];
  state_delta: GlobalStateDelta;
  observation?: StateObservation;
}

export interface InputContextUnit {
  input_unit_id: string;
  content: string;
  summary: string;
  kind: string;
  role: ContextRole;
  input_role: string;
  position: number;
}

export interface LocalToInputMapping {
  mapping_id: string;
  source_agent_id: string;
  source_unit_ids: string[];
  target_input_unit_id: string;
  assembly_action: string;
}

export interface UnitDerivation {
  unit_id: string;
  kind: string;
  transform: TransformType;
  source_unit_ids: string[];
  role: ContextRole;
}

export interface ContextEffect {
  effect_type: string;
  target_agent_id: string;
  unit_id: string | null;
}

export interface ProvenanceOperation {
  summary: string;
  summary_status?: "pending" | "analyst_authored";
  attribution?: OperationAttribution;
  conversation_scope?: ConversationScope;
  ordering?: {
    basis: "evidence_constrained_reconstruction";
    predecessor_operation_ids: string[];
    tie_breaker: "source_record_position";
    run_boundary_inferred: boolean;
  };
  evidence?: { basis: "captured" | "reconstructed"; refs: TraceEvidenceRef[] };
  input_assembly?: {
    raw_request_mode: "self_contained" | "incremental_with_previous_response" | "unknown";
    previous_response_id: string | null;
    effective_input_complete: boolean;
    effective_input_source: string;
    effective_conversation_item_ids: string[];
    retained_pool_complete: boolean;
    pool_scope_id: string | null;
    pool_observation_basis: string;
  };
  operation_id: string;
  operation_index: number;
  operation_type: ProvenanceOperationType;
  actor_agent_id: string;
  before_state_id: string;
  after_state_id: string;
  input: {
    summary: string;
    content?: string;
    raw_ref: string;
    input_units: InputContextUnit[];
    local_to_input: LocalToInputMapping[];
    source_contents: InputSourceContent[];
    input_occurrences: InputContextOccurrence[];
  };
  output: {
    summary: string;
    content?: string;
    raw_ref: string;
    created_unit_ids: string[];
    invalidated_unit_ids: string[];
    derivations?: UnitDerivation[];
  };
  context_effects: ContextEffect[];
  diagnostic_flags: string[];
}

declare const agentActionIdBrand: unique symbol;
declare const globalActionIdBrand: unique symbol;
declare const planSeriesIdBrand: unique symbol;
declare const planVersionIdBrand: unique symbol;
declare const plannedAgentActionIdBrand: unique symbol;

/** Stable ID such as `A2AC1`; the JSON loader must validate before branding. */
export type AgentActionId = string & { readonly [agentActionIdBrand]: true };
/** Stable Activity ID such as `GAC0`. */
export type GlobalActionId = string & { readonly [globalActionIdBrand]: true };
/** Stable plan-series ID such as `P0`. */
export type PlanSeriesId = string & { readonly [planSeriesIdBrand]: true };
/** Stable plan-version ID such as `P0V1`. */
export type PlanVersionId = string & { readonly [planVersionIdBrand]: true };
/** Stable planned-step ID such as `P0V1S2`. */
export type PlannedAgentActionId = string & {
  readonly [plannedAgentActionIdBrand]: true;
};

/**
 * Why the first owned operation starts a new AgentAction. Trigger operations
 * precede that owned operation and are evidence only; they do not become
 * members of the action.
 */
export interface AgentActionBoundary {
  reason_type:
    | "initial"
    | "spawn"
    | "new_subgoal"
    | "new_delegation"
    | "completed_then_new"
    | "failed_then_new"
    | "abandoned_then_new"
    | "resumed_subgoal"
    | "global_motive_change";
  trigger_operation_ids: string[];
  explanation: string;
}

/**
 * Why a new Activity-level shared motive starts. Only the first Activity can
 * be initial; every later boundary requires an evidenced motive change.
 */
export interface GlobalActionBoundary {
  reason_type: "initial" | "global_motive_change";
  trigger_operation_ids: string[];
  explanation: string;
}

/**
 * An incoming instruction, handoff, or review that was considered but did not
 * change the action's independently assessable expected outcome. The trigger
 * occurs inside the materialized interval and before later work by the owner.
 */
export interface SameActionTrigger {
  reason_type:
    | "supplemental_instruction"
    | "feedback"
    | "handoff"
    | "retry_request";
  trigger_operation_ids: string[];
  explanation: string;
}

/**
 * One normalized context effect copied from a member operation. Effect payloads
 * are polymorphic, so variant-specific fields remain explicit JSON values while
 * these provenance fields are guaranteed for every materialized effect.
 */
export interface MaterializedActionEffect {
  source_operation_id: string;
  effect_id: string;
  effect_type: string;
  summary: string;
  target_agent_id?: string | null;
  [field: string]: unknown;
}

/**
 * One agent-owned, goal-directed Action in the Activity-theory sense. An
 * AgentAction can span several Codex turns and tool loops. Its operation IDs
 * are complete and ordered for this actor, but operations from other agents
 * may be interleaved in the global trace.
 */
export interface AgentAction {
  action_id: AgentActionId;
  action_index: number;
  agent_id: string;
  operation_ids: string[];
  start_operation_id: string;
  end_operation_id: string;
  start_state_id: string;
  end_state_id: string;
  title: string;
  /** The analyst-defined outcome subgoal. */
  purpose: string;
  /** The independently assessable condition that would satisfy the subgoal. */
  expected_outcome: string;
  /** Dominant shared-goal wording observed in member operations, when present. */
  shared_goal: string | null;
  /** Retrospective display text derived from observed activity, not the assignment. */
  activity_summary: string;
  summary: string;
  status: "completed" | "failed" | "in-progress" | "abandoned";
  outcome: string | null;
  outcome_evidence_operation_ids: string[];
  goal_unit_ids: string[];
  resource_names: string[];
  boundary_before: AgentActionBoundary;
  continuation_of_action_id: AgentActionId | null;
  same_action_triggers: SameActionTrigger[];
  /** Ordered copies of all member-operation effects with source operation IDs. */
  action_effects: MaterializedActionEffect[];
}

/**
 * One shared top-level Activity. Replanning, retries, verification, and
 * corrective deltas remain in the same GlobalAction while the team's motive
 * is unchanged.
 */
export interface GlobalAction {
  global_action_id: GlobalActionId;
  global_action_index: number;
  member_action_ids: AgentActionId[];
  participating_agent_ids: string[];
  operation_ids: string[];
  start_operation_id: string;
  end_operation_id: string;
  start_state_id: string;
  end_state_id: string;
  title: string;
  /** The shared top-level motive, not an agent-local assignment. */
  purpose: string;
  /** Retrospective display text derived from all member actions and operations. */
  activity_summary: string;
  summary: string;
  status: "completed" | "failed" | "in-progress" | "abandoned";
  outcome: string | null;
  outcome_evidence_operation_ids: string[];
  global_goal_unit_ids: string[];
  resource_names: string[];
  boundary_before: GlobalActionBoundary;
  continuation_of_global_action_id: GlobalActionId | null;
  plan_ids: PlanVersionId[];
  /** Ordered copies of every member-operation effect; no effect is deduplicated. */
  action_effects: MaterializedActionEffect[];
}

export type ActionPlanScope =
  | { type: "team" }
  | { type: "agent"; agent_id: string };

export type ActionPlanSource =
  | {
      type: "user_instruction" | "agent_authored";
      operation_ids: string[];
    }
  | {
      type: "inferred";
      operation_ids: string[];
      explanation: string;
    };

export type PlannedActionOwner =
  | { type: "agents"; agent_ids: string[] }
  | { type: "unassigned" };

export type PlannedActionRealization =
  | { type: "observed"; agent_action_ids: AgentActionId[] }
  | {
      type: "unobserved";
      reason: "not_started" | "skipped" | "superseded" | "unresolved";
      evidence_operation_ids: string[];
      explanation: string;
    };

/** A plan step is an intention, so unexecuted steps are never empty actions. */
export interface PlannedAgentAction {
  planned_action_id: PlannedAgentActionId;
  sequence_index: number;
  goal: string;
  expected_outcome: string;
  intended_owner: PlannedActionOwner;
  source_operation_ids: string[];
  revises_planned_action_id: PlannedAgentActionId | null;
  realization: PlannedActionRealization;
}

/**
 * One observed or explicitly inferred plan snapshot. Material revisions form
 * a plan series through `supersedes_plan_id`; repeating an unchanged plan does
 * not create another version.
 */
export interface ActionPlanVersion {
  plan_series_id: PlanSeriesId;
  plan_id: PlanVersionId;
  version_index: number;
  global_action_id: GlobalActionId;
  scope: ActionPlanScope;
  source: ActionPlanSource;
  supersedes_plan_id: PlanVersionId | null;
  planned_actions: PlannedAgentAction[];
}

export interface ActionSegmentationPolicy {
  global_action_boundary: "shared_motive_change";
  agent_action_boundary: "independently_assessable_outcome_subgoal";
  operation_coverage: "exactly_once_per_recorded_agent";
  source: "analyst_with_deterministic_validation";
}

export interface ProvenanceActions {
  schema_version: "action-aggregation-v0.4";
  run_id: string;
  analysis_schema_version: "action-analysis-v0.1";
  analysis_fingerprint: string;
  segmentation_policy: ActionSegmentationPolicy;
  agent_actions: AgentAction[];
  global_actions: GlobalAction[];
  /** First-class plan metadata; the current UI intentionally does not render it. */
  plan_versions: ActionPlanVersion[];
}

export interface ProvenanceDataset {
  description: RunDescription;
  operations: ProvenanceOperation[];
  states: ContextState[];
  actions?: ProvenanceActions;
}
