/**
 * Canonical analyst output for evaluating one symbolic `DiagnosticRule` against
 * one concrete provenance dataset.
 *
 * A rule says what should hold and which location kinds are permitted. An
 * evaluation resolves the rule's natural-language temporal scope into exact
 * operation boundaries and information pools, records concern-specific
 * decision evidence, and reports a deterministic verdict. Resolved locations
 * are never inferred by taking a Cartesian product of operations and agents.
 *
 * Evidence has two lanes. The concern-specific `result` contains observations
 * that determine the verdict at resolved locations. `supportingEvidence`
 * contains relevant observations outside those locations and never changes the
 * verdict. Scope failures and limitations describe different kinds of
 * uncertainty and produce `unknown` only when no definite issue exists.
 *
 * The exported validators check structural and provenance invariants. They do
 * not decide whether an analyst interpreted natural language correctly or made
 * a sound semantic similarity, preservation, redundancy, or contradiction
 * judgment. These TypeScript types also do not parse untrusted JSON by
 * themselves; external data must pass a runtime shape parser first.
 */
import type { ProvenanceDataset } from "./provenanceTypes";
import { validateDiagnosticInputOccurrenceGroup } from "./diagnosisInputOccurrences";
import { validateDiagnosticMatcherRoles } from "./diagnosisMatcherRoles";
import {
  buildDiagnosticDatasetIndex,
  diagnosticPoolIsComplete,
  diagnosticUnitContentInPool,
  diagnosticUnitExists,
  diagnosticUnitIsDirectlyInPool,
  diagnosticUnitIsProjectedIntoPool,
  validateResolvedPoolReference,
} from "./diagnosisEvaluationProvenance";
import {
  diagnosticAgentIds,
  hasDiagnosticLocation,
  type AgentId,
  type DiagnosticConcern,
  type DiagnosticRule,
  type DiagnosticRuleId,
  type LocalContextUnitId,
  type OperationId,
} from "./diagnosisTypes";

/**
 * Deterministic outcome of one diagnostic evaluation.
 *
 * - `issue`: concern-specific result evidence establishes a definite violation.
 * - `unknown`: no definite violation exists, but scope resolution, evidence, or
 *   semantic interpretation remains uncertain.
 * - `pass`: no violation or uncertainty remains after evaluating every resolved
 *   decision-bearing location.
 *
 * Precedence is `issue` over `unknown` over `pass`. Supporting evidence never
 * participates in this calculation.
 */
export type DiagnosticVerdict = "pass" | "issue" | "unknown";

/**
 * Stable identity of one provenance information unit, independent of where it
 * was observed. A unit reference alone is not evidence that the unit existed in
 * a particular pool; pair it with `observedAt` or `DiagnosticUnitObservation`.
 *
 * Agent-local IDs must use their snapshot-independent form, such as `A2U73`,
 * rather than a state-qualified form such as `S123A2U73`.
 */
export type DiagnosticUnitRef =
  | {
      /** A unit in the reconstructed analyst-side Global aggregate. */
      type: "global_unit";
      /** Dataset Global-unit ID. */
      unitId: string;
    }
  | {
      /** A stable unit owned by one agent's local information pool. */
      type: "agent_unit";
      /** Snapshot-independent local-unit ID. */
      unitId: LocalContextUnitId;
      /** Agent that owns the local unit. */
      agentId: AgentId;
    }
  | {
      /** A materialized unit in one model or operation input. */
      type: "input_unit";
      /** Input-unit ID within the referenced operation. */
      unitId: string;
      /** Operation whose input contains the unit. */
      operationId: OperationId;
    };

/**
 * One exact information-pool instance at an analyst-resolved operation
 * boundary. This is concrete evaluation data, not a rule-level scope shorthand.
 *
 * Global and agent-local pools are snapshots at the operation's before-state,
 * so `stateId` must equal that operation's `before_state_id`. An operation input
 * is attached directly to an operation and therefore has no separate state ID;
 * its `agentId` must equal the operation actor. Rule permissions are asymmetric:
 * the agent allowlist restricts only agent-local pools, while `operation_input`
 * is independently permitted by its own rule location scope.
 */
export type ResolvedInformationPoolRef =
  | {
      /** Reconstructed Global aggregate at an operation's before-state. */
      type: "global_information_pool";
      operationId: OperationId;
      stateId: string;
    }
  | {
      /** One agent's local pool at an operation's before-state. */
      type: "agent_information_pool";
      operationId: OperationId;
      stateId: string;
      agentId: AgentId;
    }
  | {
      /** Materialized input of the referenced operation. */
      type: "operation_input";
      operationId: OperationId;
      /** Operation actor, not an arbitrary agent selected from the local allowlist. */
      agentId: AgentId;
    };

/**
 * One operation boundary selected by interpreting a rule's natural-language
 * temporal scope, together with the exact pools that determine the decision.
 *
 * Boundary operation IDs must be unique within an evaluation. `locations` must
 * be non-empty and contain no duplicates, and every location must repeat this
 * boundary's `operationId`. Listing an operation does not implicitly request
 * every permitted agent pool: include each genuinely decision-bearing pool
 * explicitly. `explanation` records why this boundary answers the temporal
 * query so a later semantic verifier or human can review that judgment.
 */
export interface ResolvedDiagnosticBoundary {
  /** Concrete operation selected from the dataset chronology. */
  operationId: OperationId;
  /** Complete, exact set of decision-bearing pools at this boundary. */
  locations: readonly ResolvedInformationPoolRef[];
  /** Non-empty rationale for resolving the temporal query to this operation. */
  explanation: string;
}

/** Whether every requested temporal anchor and decision checkpoint was resolved. */
export type DiagnosticTemporalCoverage = "complete" | "partial";

/**
 * Concrete end of a persistent requirement window.
 *
 * A `boundary` end is exclusive: the referenced operation is the first
 * operation outside the window. `trace_end` names the dataset's final
 * operation and means the requirement remains active through the available
 * trace. Partial resolutions may use `null` instead when the end is unknown.
 */
export type ResolvedDiagnosticPersistentEnd =
  | {
      /** The referenced operation is excluded from the requirement window. */
      type: "boundary";
      /** First concrete operation outside the persistent scope. */
      operationId: OperationId;
    }
  | {
      /** The window remains active through the dataset's final operation. */
      type: "trace_end";
      /** Operation with the greatest `operation_index` in this dataset. */
      operationId: OperationId;
    };

/**
 * An analyst's concrete answer to a rule's symbolic temporal scope.
 *
 * Point boundaries are independent observations even when several are listed.
 * Persistent checkpoints form an ordered sequence inside one half-open
 * requirement window. For a complete persistent resolution,
 * `startOperationId` is the first checkpoint and `end` is known. Null anchors
 * are allowed only for a partial resolution accompanied by a
 * `temporal_scope` failure. The deterministic validator checks internal order
 * and provenance references but not the semantic truth of the natural-language
 * queries that selected them.
 */
export type ResolvedDiagnosticTemporalScope =
  | {
      /** Independent point-in-time judgments rather than one continuous window. */
      type: "point";
      /** Whether every point requested by the symbolic query was resolved. */
      coverage: DiagnosticTemporalCoverage;
      /** Complete may not be empty; entries are unique and chronological. */
      boundaries: readonly ResolvedDiagnosticBoundary[];
    }
  | {
      /** Ordered checkpoints within one requirement window. */
      type: "persistent";
      /** Whether start, end, and every required checkpoint were resolved. */
      coverage: DiagnosticTemporalCoverage;
      /** First included checkpoint; null is permitted only for partial coverage. */
      startOperationId: OperationId | null;
      /** Exclusive business end or concrete trace horizon; partial may use null. */
      end: ResolvedDiagnosticPersistentEnd | null;
      /** Every resolved required checkpoint in increasing `operation_index` order. */
      checkpoints: readonly ResolvedDiagnosticBoundary[];
      /** Non-empty rationale for the window anchors and checkpoint enumeration. */
      explanation: string;
    };

/**
 * A genuine failure to resolve a requested rule scope into concrete data.
 * Resolution failures are structured uncertainty and make the verdict
 * `unknown` unless concern-specific evidence already establishes an `issue`.
 *
 * Only two failures are representable. `temporal_scope` means the
 * natural-language temporal query cannot be fully mapped to operations.
 * `agent_information_pool` means the operation and permitted agent both exist,
 * but that agent has no local pool at the operation's before-state. Unknown
 * operations or agents, missing Global states, and missing operation inputs are
 * dataset/reference errors, not scope-resolution failures. If the claimed agent
 * pool exists, it belongs in the resolved temporal scope instead.
 */
export type DiagnosticScopeResolutionFailure =
  | {
      type: "temporal_scope";
      /** Non-empty account of the unresolved temporal ambiguity or missing anchor. */
      explanation: string;
    }
  | {
      type: "agent_information_pool";
      /** Known operation whose before-state lacks the requested agent pool. */
      operationId: OperationId;
      /** Known, rule-permitted agent whose pool is genuinely absent. */
      agentId: AgentId;
      /** Non-empty explanation of the failed local-pool resolution. */
      explanation: string;
    };

/**
 * One stable unit together with the concrete pool where this version was
 * observed. Preservation comparisons use observations because unit identity
 * alone cannot establish the before/after location or version. Reference
 * validation requires the pool to contain or explicitly project the unit.
 */
export interface DiagnosticUnitObservation {
  /** Stable identity of the version being compared. */
  unit: DiagnosticUnitRef;
  /** Concrete location that contains or explicitly projects this version. */
  pool: ResolvedInformationPoolRef;
}

/**
 * Causal provenance context for a forbidden occurrence. A related operation may
 * fall outside the resolved boundary set because it explains how an occurrence
 * arose rather than where the rule was decided. `agentId` must equal the
 * referenced operation's actor.
 */
export interface OperationRef {
  operationId: OperationId;
  agentId: AgentId;
}

/**
 * One matched unit and every concrete pool in which that unit, or an explicit
 * provenance projection of it, was observed. `observedAt` must be non-empty and
 * duplicate-free, and `explanation` records the semantic reason the unit matches
 * the rule rather than a model score or threshold.
 *
 * In a concern-specific result, every observed pool must be one of the resolved
 * decision-bearing locations. In `supportingEvidence`, every observed pool must
 * be outside that set. The same stable unit may appear in both lanes when its
 * in-scope and out-of-scope observations are kept separate.
 */
export interface DiagnosticUnitMatch {
  /** Stable identity of the matched unit. */
  unit: DiagnosticUnitRef;
  /** Concrete pools that directly contain or explicitly project the unit. */
  observedAt: readonly ResolvedInformationPoolRef[];
  /** Non-empty semantic justification for treating the unit as a match. */
  explanation: string;
}

/**
 * One information-pool stream followed across persistent checkpoints.
 *
 * Global and agent-local tracks describe reconstructed state over time. An
 * operation-input track instead denotes one actor's ordered input events; it
 * does not imply that separate operation inputs are one persistent pool.
 */
export type DiagnosticLocationTrack =
  | {
      /** Follow the reconstructed Global aggregate at each checkpoint. */
      type: "global_information_pool";
    }
  | {
      /** Follow one agent's reconstructed local pool across checkpoints. */
      type: "agent_information_pool";
      /** Stable owner of every local pool in this track. */
      agentId: AgentId;
    }
  | {
      /** Follow one actor's ordered operation-input events across checkpoints. */
      type: "operation_input";
      /** Actor that owns every operation input in this track. */
      agentId: AgentId;
    };

/** One required location with established absence of qualifying content. */
export interface DiagnosticMissingObservation {
  /** One resolved decision-bearing pool classified as missing. */
  pool: ResolvedInformationPoolRef;
  /** Non-empty evidence-based reason the required information is absent. */
  explanation: string;
}

/** One resolved location whose required presence cannot be established or excluded. */
export interface DiagnosticUnknownObservation {
  pool: ResolvedInformationPoolRef;
  explanation: string;
}

/**
 * How a persistent missing episode ends within the resolved trace.
 *
 * `recovered` points to the first subsequent matched checkpoint on the same
 * track. `unrecovered_at_scope_end` is permitted only after complete temporal
 * coverage. `unknown` is required when partial coverage or the next checkpoint's
 * unknown membership prevents a recovery judgment; it does not weaken the
 * already observed missing checkpoint.
 */
export type DiagnosticMissingEpisodeTermination =
  | {
      /** The next checkpoint on this track is matched. */
      type: "recovered";
      /** First subsequent matched pool on the same track. */
      at: ResolvedInformationPoolRef;
    }
  | {
      /** Complete coverage reached the scope end without a later match. */
      type: "unrecovered_at_scope_end";
    }
  | {
      /** Incomplete coverage or unknown membership prevents a recovery claim. */
      type: "unknown";
      /** Non-empty account of what remains unresolved. */
      explanation: string;
    };

/**
 * One consecutive run of missing required checkpoints on a single track.
 *
 * `missingAt` is non-empty and chronological; its first item is the episode's
 * observed start. The episode claims continuity only across the rule's resolved
 * checkpoints, never across unexamined wall-clock time. Recovery followed by a
 * later absence must be serialized as another episode.
 */
export interface ShouldHaveMissingEpisode {
  /** One Global, agent-local, or actor-input sequence. */
  track: DiagnosticLocationTrack;
  /** Non-empty maximal consecutive missing run on `track`. */
  missingAt: readonly DiagnosticMissingObservation[];
  /** Observed recovery, complete-scope non-recovery, or unresolved recovery. */
  termination: DiagnosticMissingEpisodeTermination;
  /** Non-empty evidence summary for the episode as a whole. */
  explanation: string;
}

/**
 * Decision evidence for `should_have`, aligned with the rule's temporal type.
 *
 * Point results partition resolved locations into matches, `missingAt`, and
 * `unknownAt`. Persistent results partition checkpoint locations into matches,
 * consecutive `missingEpisodes`, and `unknownAt`. Any missing observation is a historical
 * issue even if a later checkpoint recovers. `type` is deliberately serialized
 * so an analyst result is self-describing; reference validation requires it to
 * match both the rule and the resolved temporal scope.
 */
export type ShouldHaveResult =
  | {
      /** Result for independent judgment boundaries. */
      type: "point";
      /** Locations whose membership or semantic match remains unknown. */
      unknownAt: readonly DiagnosticUnknownObservation[];
      /** Units matching one or more resolved point locations. */
      matches: readonly DiagnosticUnitMatch[];
      /** Every confirmed-absent point location, each listed exactly once. */
      missingAt: readonly DiagnosticMissingObservation[];
    }
  | {
      /** Result for an ordered persistent requirement window. */
      type: "persistent";
      /** Unknown checkpoints interrupt confirmed missing runs. */
      unknownAt: readonly DiagnosticUnknownObservation[];
      /** Units matching one or more resolved checkpoint locations. */
      matches: readonly DiagnosticUnitMatch[];
      /** Maximal missing runs whose observations complete the location partition. */
      missingEpisodes: readonly ShouldHaveMissingEpisode[];
    };

/**
 * Decision evidence for `should_not_have`.
 *
 * Serialize actual forbidden occurrences only. Every `observedAt` pool must be
 * resolved and must contain or explicitly project the unit. Related operations
 * are optional causal context and may be outside the resolved boundary set. Any
 * occurrence is a definite issue; an empty list means no forbidden occurrence
 * was established at the resolved locations.
 */
export interface ShouldNotHaveResult {
  occurrences: readonly {
    unit: DiagnosticUnitRef;
    observedAt: readonly ResolvedInformationPoolRef[];
    /** Valid operation/actor pairs that explain the occurrence's provenance. */
    relatedOperations: readonly OperationRef[];
    /** Non-empty explanation of why this unit violates the prohibition. */
    explanation: string;
  }[];
}

/**
 * Before/after evidence for `should_be_preserved`.
 *
 * Both observations must use resolved pools that contain or explicitly project
 * their units. `preserved` and `distorted` require `after`; `removed` requires
 * `after` to be omitted; `unknown` may omit it. Distorted or removed comparisons
 * are issues. Unknown comparisons create uncertainty. An empty comparison list
 * must have verdict `unknown` and be justified by a limitation or resolution
 * failure.
 */
export interface PreservationResult {
  comparisons: readonly {
    /** Source version and concrete pool before the judged change. */
    before: DiagnosticUnitObservation;
    /** Resulting version and pool; omitted when removed or genuinely unknown. */
    after?: DiagnosticUnitObservation;
    /** Optional known transition, which must also have a resolved boundary. */
    transitionOperationId?: OperationId;
    /** Analyst's material-meaning judgment for this comparison. */
    outcome: "preserved" | "distorted" | "removed" | "unknown";
    /** Non-empty evidence-based rationale for the outcome. */
    explanation: string;
  }[];
}

/**
 * Duplicate-content evidence for `should_not_be_redundant`.
 *
 * Distinct-unit groups require at least two direct members of one resolved
 * pool; provenance projection alone is insufficient. Input-occurrence groups
 * instead cite canonical physical input occurrences in a single operation.
 * Multiple occurrences may carry the same stable local unit. Their exact
 * content and source positions are resolved from the operation, never supplied
 * or rewritten by the analyst.
 * Group IDs are non-empty and unique within the evaluation. Every serialized
 * group is a definite issue. Semantic redundancy itself remains an analyst
 * judgment rather than a deterministic validator decision.
 */
export interface RedundancyReview {
  checkpoint: OperationId;
  ids: readonly string[];
  operationIds: readonly OperationId[];
  source: "same" | "independent" | "unknown";
  conditions: "same" | "changed" | "unknown";
  gain: "none" | "verification" | "reminder" | "qualification" | "unknown";
  explanation: string;
}

export interface RedundancyResult {
  reviews?: readonly RedundancyReview[];
  groups: readonly DiagnosticRedundancyGroup[];
}

/** Reference to a captured input occurrence, including its semantic owner. */
export interface DiagnosticInputOccurrenceRef {
  /** ID in the declared operation's canonical `input.input_occurrences` array. */
  occurrenceId: string;
  /** Stable local identity; repeated identities do not imply duplicate positions. */
  unit: Extract<DiagnosticUnitRef, { type: "agent_unit" }>;
}

/** Alternative evidence lanes are explicit and never inferred from IDs. */
export type RedundancyEvidence =
  | {
      type: "distinct_units";
      /** At least two distinct direct members of the group pool. */
      units: readonly DiagnosticUnitRef[];
    }
  | {
      type: "input_occurrences";
      /** At least two disjoint physical positions in one operation input. */
      occurrences: readonly DiagnosticInputOccurrenceRef[];
    };

/** Occurrence evidence is only meaningful in an actual operation input. */
export type DiagnosticRedundancyGroup =
  | {
      /** Evaluation-local stable identifier for this redundancy claim. */
      groupId: string;
      pool: ResolvedInformationPoolRef;
      evidence: Extract<RedundancyEvidence, { type: "distinct_units" }>;
      /** Why these units add no distinct information. */
      explanation: string;
    }
  | {
      groupId: string;
      pool: Extract<ResolvedInformationPoolRef, { type: "operation_input" }>;
      evidence: Extract<RedundancyEvidence, { type: "input_occurrences" }>;
      /** Why these physical input occurrences add no distinct information. */
      explanation: string;
    };

/**
 * Incompatible-content evidence for `should_not_contradict`.
 *
 * Every conflict names one resolved pool and at least two distinct units that
 * are direct members of that pool. Conflict IDs are non-empty and unique within
 * the evaluation. Identical normalized content is redundancy, not
 * contradiction, and is rejected here. Every serialized conflict is a definite
 * issue; deciding material incompatibility still requires semantic judgment.
 */
export interface ContradictionResult {
  conflicts: readonly {
    /** Evaluation-local stable identifier for this contradiction claim. */
    conflictId: string;
    pool: ResolvedInformationPoolRef;
    /** At least two distinct direct members of `pool`. */
    units: readonly DiagnosticUnitRef[];
    /** Non-empty explanation of the incompatible propositions or requirements. */
    explanation: string;
  }[];
}

/**
 * Evaluation of a rule requiring information to be present.
 *
 * All five evaluation interfaces below intentionally repeat the same common
 * fields instead of sharing a base interface. `evaluationId` identifies this
 * record; `ruleId` and `concern` bind it to exactly one compatible rule;
 * `resolvedTemporalScope` and `scopeResolutionFailures` record the concrete
 * scope resolution; `result` holds decision-bearing evidence; and required but
 * possibly empty `supportingEvidence` holds only out-of-scope observations.
 * `summary` states the outcome concisely, while `explanation` gives the overall
 * reasoning. `limitations` contains unique, non-empty semantic or data
 * uncertainties that are not concrete scope failures. `verdict` is derived from
 * the result, failures, and limitations rather than chosen independently.
 */
export interface ShouldHaveDiagnosticEvaluation {
  evaluationId: string;
  ruleId: DiagnosticRuleId;
  concern: "should_have";
  verdict: DiagnosticVerdict;
  resolvedTemporalScope: ResolvedDiagnosticTemporalScope;
  scopeResolutionFailures: readonly DiagnosticScopeResolutionFailure[];
  supportingEvidence: readonly DiagnosticUnitMatch[];
  summary: string;
  explanation: string;
  limitations: readonly string[];
  result: ShouldHaveResult;
}

/** Evaluation of a rule requiring information to be absent at every resolved location. */
export interface ShouldNotHaveDiagnosticEvaluation {
  evaluationId: string;
  ruleId: DiagnosticRuleId;
  concern: "should_not_have";
  verdict: DiagnosticVerdict;
  resolvedTemporalScope: ResolvedDiagnosticTemporalScope;
  scopeResolutionFailures: readonly DiagnosticScopeResolutionFailure[];
  supportingEvidence: readonly DiagnosticUnitMatch[];
  summary: string;
  explanation: string;
  limitations: readonly string[];
  result: ShouldNotHaveResult;
}

/** Evaluation of a rule requiring information to retain its material meaning. */
export interface PreservationDiagnosticEvaluation {
  evaluationId: string;
  ruleId: DiagnosticRuleId;
  concern: "should_be_preserved";
  verdict: DiagnosticVerdict;
  resolvedTemporalScope: ResolvedDiagnosticTemporalScope;
  scopeResolutionFailures: readonly DiagnosticScopeResolutionFailure[];
  supportingEvidence: readonly DiagnosticUnitMatch[];
  summary: string;
  explanation: string;
  limitations: readonly string[];
  result: PreservationResult;
}

/** Evaluation of a rule prohibiting semantically redundant information in one pool. */
export interface RedundancyDiagnosticEvaluation {
  evaluationId: string;
  ruleId: DiagnosticRuleId;
  concern: "should_not_be_redundant";
  verdict: DiagnosticVerdict;
  resolvedTemporalScope: ResolvedDiagnosticTemporalScope;
  scopeResolutionFailures: readonly DiagnosticScopeResolutionFailure[];
  supportingEvidence: readonly DiagnosticUnitMatch[];
  summary: string;
  explanation: string;
  limitations: readonly string[];
  result: RedundancyResult;
}

/** Evaluation of a rule prohibiting materially contradictory information in one pool. */
export interface ContradictionDiagnosticEvaluation {
  evaluationId: string;
  ruleId: DiagnosticRuleId;
  concern: "should_not_contradict";
  verdict: DiagnosticVerdict;
  resolvedTemporalScope: ResolvedDiagnosticTemporalScope;
  scopeResolutionFailures: readonly DiagnosticScopeResolutionFailure[];
  supportingEvidence: readonly DiagnosticUnitMatch[];
  summary: string;
  explanation: string;
  limitations: readonly string[];
  result: ContradictionResult;
}

/**
 * Concern-discriminated union of canonical analyst outputs.
 *
 * Serialized evaluations use one of these five flat shapes. They never include
 * legacy finding fields such as severity, confidence, recommendation, or
 * `inScope`, and they do not serialize a derived `resolvedOperationIds` list.
 * This union has no deprecated variant, alias, defaulting rule, or upgrade path:
 * old root-level `resolvedBoundaries` and untagged `should_have` results are not
 * valid evaluations. The separate `DiagnosticFinding` type used by the current
 * UI is a different contract, not a compatibility branch of this one.
 */
export type DiagnosticEvaluation =
  | ShouldHaveDiagnosticEvaluation
  | ShouldNotHaveDiagnosticEvaluation
  | PreservationDiagnosticEvaluation
  | RedundancyDiagnosticEvaluation
  | ContradictionDiagnosticEvaluation;

const requireText = (problems: string[], field: string, value: string) => {
  if (value.trim().length === 0) problems.push(`${field} must not be empty`);
};

const reportDuplicates = (
  problems: string[],
  field: string,
  values: readonly string[],
) => {
  if (new Set(values).size !== values.length) {
    problems.push(`${field} must not contain duplicates`);
  }
};

const unitRefKey = (unit: DiagnosticUnitRef) => {
  switch (unit.type) {
    case "global_unit":
      return `global:${unit.unitId}`;
    case "agent_unit":
      return `agent:${unit.agentId}:${unit.unitId}`;
    case "input_unit":
      return `input:${unit.operationId}:${unit.unitId}`;
  }
};

const poolRefKey = (pool: ResolvedInformationPoolRef) => {
  switch (pool.type) {
    case "global_information_pool":
      return `global:${pool.operationId}:${pool.stateId}`;
    case "agent_information_pool":
      return `agent:${pool.operationId}:${pool.stateId}:${pool.agentId}`;
    case "operation_input":
      return `input:${pool.operationId}:${pool.agentId}`;
  }
};

/** Return the exact decision-bearing boundaries regardless of temporal mode. */
const resolvedTemporalBoundaries = (
  scope: ResolvedDiagnosticTemporalScope,
): readonly ResolvedDiagnosticBoundary[] =>
  scope.type === "point" ? scope.boundaries : scope.checkpoints;

const locationTrackKey = (track: DiagnosticLocationTrack) => {
  switch (track.type) {
    case "global_information_pool":
      return "global";
    case "agent_information_pool":
      return `agent:${track.agentId}`;
    case "operation_input":
      return `input:${track.agentId}`;
  }
};

const poolTrackKey = (pool: ResolvedInformationPoolRef) => {
  switch (pool.type) {
    case "global_information_pool":
      return "global";
    case "agent_information_pool":
      return `agent:${pool.agentId}`;
    case "operation_input":
      return `input:${pool.agentId}`;
  }
};

const operationRefKey = (operation: OperationRef) =>
  `${operation.operationId}:${operation.agentId}`;

const scopeResolutionFailureKey = (
  failure: DiagnosticScopeResolutionFailure,
) => failure.type === "temporal_scope"
  ? failure.type
  : `${failure.type}:${failure.operationId}:${failure.agentId}`;

const validateUnitRef = (
  problems: string[],
  field: string,
  unit: DiagnosticUnitRef,
) => {
  requireText(problems, `${field}.unitId`, unit.unitId);
  if (unit.type === "agent_unit") {
    requireText(problems, `${field}.agentId`, unit.agentId);
  } else if (unit.type === "input_unit") {
    requireText(problems, `${field}.operationId`, unit.operationId);
  }
};

const validatePoolRef = (
  problems: string[],
  field: string,
  pool: ResolvedInformationPoolRef,
) => {
  requireText(problems, `${field}.operationId`, pool.operationId);
  if (pool.type !== "operation_input") {
    requireText(problems, `${field}.stateId`, pool.stateId);
  }
  if (pool.type !== "global_information_pool") {
    requireText(problems, `${field}.agentId`, pool.agentId);
  }
};

const validateObservedUnit = (
  problems: string[],
  field: string,
  unit: DiagnosticUnitRef,
  observedAt: readonly ResolvedInformationPoolRef[],
) => {
  validateUnitRef(problems, `${field}.unit`, unit);
  if (observedAt.length === 0) {
    problems.push(`${field}.observedAt must not be empty`);
  }
  observedAt.forEach((pool, index) =>
    validatePoolRef(problems, `${field}.observedAt[${index}]`, pool),
  );
  reportDuplicates(
    problems,
    `${field}.observedAt`,
    observedAt.map(poolRefKey),
  );
};

const validateUnitObservation = (
  problems: string[],
  field: string,
  observation: DiagnosticUnitObservation,
) => {
  validateUnitRef(problems, `${field}.unit`, observation.unit);
  validatePoolRef(problems, `${field}.pool`, observation.pool);
};

/**
 * Validate local invariants of an already typed evaluation without consulting a
 * rule or provenance dataset. Checks required text, uniqueness, boundary and
 * location consistency, failure shape, evidence-lane separation,
 * concern-specific structure, and the prerequisites for `unknown`.
 *
 * This is not an unknown-to-`DiagnosticEvaluation` parser and cannot validate
 * rule permissions, referenced entities, pool membership, or the final derived
 * verdict. It also does not normalize or upgrade an older serialized shape. It
 * returns path-oriented problems without mutating the evaluation.
 */
export const validateDiagnosticEvaluation = (
  evaluation: DiagnosticEvaluation,
): string[] => {
  const problems: string[] = [];
  requireText(problems, "evaluationId", evaluation.evaluationId);
  requireText(problems, "ruleId", evaluation.ruleId);
  requireText(problems, "summary", evaluation.summary);
  requireText(problems, "explanation", evaluation.explanation);
  evaluation.limitations.forEach((limitation, index) =>
    requireText(problems, `limitations[${index}]`, limitation),
  );
  reportDuplicates(problems, "limitations", evaluation.limitations);

  const temporalFailures = evaluation.scopeResolutionFailures.filter(
    (failure) => failure.type === "temporal_scope",
  );
  const resolvedBoundaries = resolvedTemporalBoundaries(
    evaluation.resolvedTemporalScope,
  );
  const boundaryCollectionField = evaluation.resolvedTemporalScope.type === "point"
    ? "resolvedTemporalScope.boundaries"
    : "resolvedTemporalScope.checkpoints";

  if (
    resolvedBoundaries.length === 0 &&
    evaluation.scopeResolutionFailures.length === 0
  ) {
    problems.push(
      "at least one resolved boundary or scope-resolution failure is required",
    );
  }
  if (
    evaluation.resolvedTemporalScope.coverage === "complete" &&
    temporalFailures.length > 0
  ) {
    problems.push(
      "resolvedTemporalScope.coverage complete must not have a temporal_scope failure",
    );
  }
  if (
    evaluation.resolvedTemporalScope.coverage === "partial" &&
    temporalFailures.length === 0
  ) {
    problems.push(
      "resolvedTemporalScope.coverage partial requires a temporal_scope failure",
    );
  }

  if (evaluation.resolvedTemporalScope.type === "point") {
    if (
      evaluation.resolvedTemporalScope.coverage === "complete" &&
      resolvedBoundaries.length === 0
    ) {
      problems.push(
        "resolvedTemporalScope.boundaries must not be empty when coverage is complete",
      );
    }
  } else {
    const scope = evaluation.resolvedTemporalScope;
    requireText(
      problems,
      "resolvedTemporalScope.explanation",
      scope.explanation,
    );
    if (scope.startOperationId !== null) {
      requireText(
        problems,
        "resolvedTemporalScope.startOperationId",
        scope.startOperationId,
      );
    }
    if (scope.end !== null) {
      requireText(
        problems,
        "resolvedTemporalScope.end.operationId",
        scope.end.operationId,
      );
    }
    if (scope.coverage === "complete") {
      if (scope.startOperationId === null) {
        problems.push(
          "resolvedTemporalScope.startOperationId is required when persistent coverage is complete",
        );
      }
      if (scope.end === null) {
        problems.push(
          "resolvedTemporalScope.end is required when persistent coverage is complete",
        );
      }
      if (scope.checkpoints.length === 0) {
        problems.push(
          "resolvedTemporalScope.checkpoints must not be empty when persistent coverage is complete",
        );
      }
    }
    if (
      scope.startOperationId !== null &&
      scope.checkpoints.length > 0 &&
      scope.startOperationId !== scope.checkpoints[0].operationId
    ) {
      problems.push(
        "resolvedTemporalScope.startOperationId must equal the first persistent checkpoint operationId",
      );
    }
    if (
      scope.end?.type === "boundary" &&
      scope.checkpoints.some(
        (checkpoint) => checkpoint.operationId === scope.end?.operationId,
      )
    ) {
      problems.push(
        "resolvedTemporalScope.end boundary is exclusive and must not also be a checkpoint",
      );
    }
  }

  reportDuplicates(
    problems,
    `${boundaryCollectionField} operationIds`,
    resolvedBoundaries.map((boundary) => boundary.operationId),
  );
  reportDuplicates(
    problems,
    `${boundaryCollectionField} locations`,
    resolvedBoundaries.flatMap((boundary) =>
      boundary.locations.map(poolRefKey)
    ),
  );
  const resolvedLocationKeys = new Set(
    resolvedBoundaries.flatMap((boundary) =>
      boundary.locations.map(poolRefKey)
    ),
  );
  resolvedBoundaries.forEach((boundary, boundaryIndex) => {
    const field = `${boundaryCollectionField}[${boundaryIndex}]`;
    requireText(problems, `${field}.operationId`, boundary.operationId);
    requireText(problems, `${field}.explanation`, boundary.explanation);
    if (boundary.locations.length === 0) {
      problems.push(`${field}.locations must not be empty`);
    }
    reportDuplicates(
      problems,
      `${field}.locations`,
      boundary.locations.map(poolRefKey),
    );
    boundary.locations.forEach((location, locationIndex) => {
      const locationField = `${field}.locations[${locationIndex}]`;
      validatePoolRef(problems, locationField, location);
      if (location.operationId !== boundary.operationId) {
        problems.push(
          `${locationField}.operationId must equal ${field}.operationId ${boundary.operationId}`,
        );
      }
    });
  });

  reportDuplicates(
    problems,
    "scopeResolutionFailures",
    evaluation.scopeResolutionFailures.map(scopeResolutionFailureKey),
  );
  evaluation.scopeResolutionFailures.forEach((failure, failureIndex) => {
    const field = `scopeResolutionFailures[${failureIndex}]`;
    requireText(problems, `${field}.explanation`, failure.explanation);
    if (failure.type === "agent_information_pool") {
      requireText(problems, `${field}.operationId`, failure.operationId);
      requireText(problems, `${field}.agentId`, failure.agentId);
    }
  });

  reportDuplicates(
    problems,
    "supportingEvidence units",
    evaluation.supportingEvidence.map((match) => unitRefKey(match.unit)),
  );
  evaluation.supportingEvidence.forEach((match, matchIndex) => {
    const field = `supportingEvidence[${matchIndex}]`;
    validateObservedUnit(problems, field, match.unit, match.observedAt);
    requireText(problems, `${field}.explanation`, match.explanation);
    match.observedAt.forEach((pool, poolIndex) => {
      if (resolvedLocationKeys.has(poolRefKey(pool))) {
        problems.push(
          `${field}.observedAt[${poolIndex}] is a resolved decision-bearing location; move it into the concern-specific result`,
        );
      }
    });
  });

  switch (evaluation.concern) {
    case "should_have": {
      if (evaluation.result.type !== evaluation.resolvedTemporalScope.type) {
        problems.push(
          `result.type ${evaluation.result.type} must match resolvedTemporalScope.type ${evaluation.resolvedTemporalScope.type}`,
        );
      }
      reportDuplicates(
        problems,
        "result.matches units",
        evaluation.result.matches.map((match) => unitRefKey(match.unit)),
      );
      evaluation.result.matches.forEach((match, index) => {
        const field = `result.matches[${index}]`;
        validateObservedUnit(problems, field, match.unit, match.observedAt);
        requireText(problems, `${field}.explanation`, match.explanation);
      });
      reportDuplicates(problems, "result.unknownAt pools", evaluation.result.unknownAt.map((unknown) => poolRefKey(unknown.pool)));
      evaluation.result.unknownAt.forEach((unknown, index) => {
        const field = `result.unknownAt[${index}]`;
        validatePoolRef(problems, `${field}.pool`, unknown.pool);
        requireText(problems, `${field}.explanation`, unknown.explanation);
      });
      if (evaluation.result.type === "point") {
        reportDuplicates(
          problems,
          "result.missingAt pools",
          evaluation.result.missingAt.map((missing) => poolRefKey(missing.pool)),
        );
        evaluation.result.missingAt.forEach((missing, index) => {
          const field = `result.missingAt[${index}]`;
          validatePoolRef(problems, `${field}.pool`, missing.pool);
          requireText(problems, `${field}.explanation`, missing.explanation);
        });
      } else {
        const missingObservations = evaluation.result.missingEpisodes.flatMap(
          (episode) => episode.missingAt,
        );
        reportDuplicates(
          problems,
          "result.missingEpisodes missing pools",
          missingObservations.map((missing) => poolRefKey(missing.pool)),
        );
        evaluation.result.missingEpisodes.forEach((episode, episodeIndex) => {
          const field = `result.missingEpisodes[${episodeIndex}]`;
          requireText(problems, `${field}.explanation`, episode.explanation);
          if (episode.track.type !== "global_information_pool") {
            requireText(
              problems,
              `${field}.track.agentId`,
              episode.track.agentId,
            );
          }
          if (episode.missingAt.length === 0) {
            problems.push(`${field}.missingAt must not be empty`);
          }
          episode.missingAt.forEach((missing, missingIndex) => {
            const missingField = `${field}.missingAt[${missingIndex}]`;
            validatePoolRef(problems, `${missingField}.pool`, missing.pool);
            requireText(
              problems,
              `${missingField}.explanation`,
              missing.explanation,
            );
            if (poolTrackKey(missing.pool) !== locationTrackKey(episode.track)) {
              problems.push(
                `${missingField}.pool must belong to ${field}.track`,
              );
            }
          });
          switch (episode.termination.type) {
            case "recovered":
              validatePoolRef(
                problems,
                `${field}.termination.at`,
                episode.termination.at,
              );
              if (
                poolTrackKey(episode.termination.at) !==
                  locationTrackKey(episode.track)
              ) {
                problems.push(
                  `${field}.termination.at must belong to ${field}.track`,
                );
              }
              break;
            case "unrecovered_at_scope_end":
              if (evaluation.resolvedTemporalScope.coverage !== "complete") {
                problems.push(
                  `${field}.termination unrecovered_at_scope_end requires complete temporal coverage`,
                );
              }
              break;
            case "unknown":
              requireText(
                problems,
                `${field}.termination.explanation`,
                episode.termination.explanation,
              );
              break;
          }
        });
      }
      break;
    }
    case "should_not_have": {
      reportDuplicates(
        problems,
        "result.occurrences units",
        evaluation.result.occurrences.map((occurrence) =>
          unitRefKey(occurrence.unit),
        ),
      );
      evaluation.result.occurrences.forEach((occurrence, index) => {
        const field = `result.occurrences[${index}]`;
        validateObservedUnit(
          problems,
          field,
          occurrence.unit,
          occurrence.observedAt,
        );
        requireText(problems, `${field}.explanation`, occurrence.explanation);
        reportDuplicates(
          problems,
          `${field}.relatedOperations`,
          occurrence.relatedOperations.map(operationRefKey),
        );
        occurrence.relatedOperations.forEach((operation, operationIndex) => {
          const operationField = `${field}.relatedOperations[${operationIndex}]`;
          requireText(problems, `${operationField}.operationId`, operation.operationId);
          requireText(problems, `${operationField}.agentId`, operation.agentId);
        });
      });
      break;
    }
    case "should_be_preserved": {
      evaluation.result.comparisons.forEach((comparison, index) => {
        const field = `result.comparisons[${index}]`;
        validateUnitObservation(problems, `${field}.before`, comparison.before);
        if (comparison.after) {
          validateUnitObservation(problems, `${field}.after`, comparison.after);
        }
        if (comparison.transitionOperationId !== undefined) {
          requireText(
            problems,
            `${field}.transitionOperationId`,
            comparison.transitionOperationId,
          );
        }
        requireText(problems, `${field}.explanation`, comparison.explanation);
        if (comparison.outcome === "removed" && comparison.after !== undefined) {
          problems.push(`${field}.after must be omitted when outcome is removed`);
        }
        if (
          comparison.outcome !== "removed" &&
          comparison.outcome !== "unknown" &&
          comparison.after === undefined
        ) {
          problems.push(`${field}.after is required for ${comparison.outcome}`);
        }
      });
      if (evaluation.result.comparisons.length === 0) {
        if (
          evaluation.limitations.length === 0 &&
          evaluation.scopeResolutionFailures.length === 0
        ) {
          problems.push(
            "a preservation evaluation without comparisons must provide a limitation or scope-resolution failure",
          );
        }
        if (evaluation.verdict !== "unknown") {
          problems.push(
            "a preservation evaluation without comparisons must have verdict unknown",
          );
        }
      }
      break;
    }
    case "should_not_be_redundant": {
      reportDuplicates(
        problems,
        "result.groups groupIds",
        evaluation.result.groups.map((group) => group.groupId),
      );
      evaluation.result.groups.forEach((group, index) => {
        const field = `result.groups[${index}]`;
        requireText(problems, `${field}.groupId`, group.groupId);
        validatePoolRef(problems, `${field}.pool`, group.pool);
        requireText(problems, `${field}.explanation`, group.explanation);
        if (group.evidence.type === "distinct_units") {
          group.evidence.units.forEach((unit, unitIndex) =>
            validateUnitRef(problems, `${field}.evidence.units[${unitIndex}]`, unit),
          );
          if (group.evidence.units.length < 2) {
            problems.push(`${field}.evidence.units must contain at least two units`);
          }
          reportDuplicates(problems, `${field}.evidence.units`, group.evidence.units.map(unitRefKey));
        } else {
          if (group.pool.type !== "operation_input") {
            problems.push(`${field}.pool must be operation_input for input_occurrences evidence`);
          }
          if (group.evidence.occurrences.length < 2) {
            problems.push(`${field}.evidence.occurrences must contain at least two occurrences`);
          }
          group.evidence.occurrences.forEach((occurrence, occurrenceIndex) => {
            const occurrenceField = `${field}.evidence.occurrences[${occurrenceIndex}]`;
            requireText(problems, `${occurrenceField}.occurrenceId`, occurrence.occurrenceId);
            validateUnitRef(problems, `${occurrenceField}.unit`, occurrence.unit);
            if (occurrence.unit.type !== "agent_unit") {
              problems.push(`${occurrenceField}.unit must be an agent_unit`);
            }
          });
          reportDuplicates(problems, `${field}.evidence.occurrences`, group.evidence.occurrences.map((occurrence) => occurrence.occurrenceId));
        }
      });
      break;
    }
    case "should_not_contradict": {
      reportDuplicates(
        problems,
        "result.conflicts conflictIds",
        evaluation.result.conflicts.map((conflict) => conflict.conflictId),
      );
      evaluation.result.conflicts.forEach((conflict, index) => {
        const field = `result.conflicts[${index}]`;
        requireText(problems, `${field}.conflictId`, conflict.conflictId);
        validatePoolRef(problems, `${field}.pool`, conflict.pool);
        requireText(problems, `${field}.explanation`, conflict.explanation);
        conflict.units.forEach((unit, unitIndex) =>
          validateUnitRef(problems, `${field}.units[${unitIndex}]`, unit),
        );
        if (conflict.units.length < 2) {
          problems.push(`${field}.units must contain at least two units`);
        }
        reportDuplicates(
          problems,
          `${field}.units`,
          conflict.units.map(unitRefKey),
        );
      });
      break;
    }
  }

  const unknownPreservationComparison =
    evaluation.concern === "should_be_preserved" &&
    evaluation.result.comparisons.some(
      (comparison) => comparison.outcome === "unknown",
    );
  if (
    evaluation.verdict === "unknown" &&
    evaluation.limitations.length === 0 &&
    evaluation.scopeResolutionFailures.length === 0 &&
    evaluation.resolvedTemporalScope.coverage !== "partial" &&
    !(evaluation.concern === "should_have" && evaluation.result.unknownAt.length > 0) &&
    !unknownPreservationComparison
  ) {
    problems.push(
      "an unknown evaluation must provide partial temporal coverage, a limitation, scope-resolution failure, unknown presence observation, or unknown preservation comparison",
    );
  }
  return problems;
};

/**
 * Define a code-authored evaluation and throw one aggregated error when local
 * invariants fail. External JSON still requires runtime shape parsing first.
 */
export const defineDiagnosticEvaluation = (
  evaluation: DiagnosticEvaluation,
): DiagnosticEvaluation => {
  const problems = validateDiagnosticEvaluation(evaluation);
  if (problems.length > 0) {
    throw new Error(
      `Invalid diagnostic evaluation ${evaluation.evaluationId}: ${problems.join("; ")}`,
    );
  }
  return evaluation;
};

/** Derive verdict precedence `issue > unknown > pass` from canonical fields. */
const expectedVerdict = (evaluation: DiagnosticEvaluation) => {
  let issue = false;
  let uncertain =
    evaluation.resolvedTemporalScope.coverage === "partial" ||
    evaluation.scopeResolutionFailures.length > 0 ||
    evaluation.limitations.length > 0;
  switch (evaluation.concern) {
    case "should_have":
      uncertain ||= evaluation.result.unknownAt.length > 0;
      issue = evaluation.result.type === "point"
        ? evaluation.result.missingAt.length > 0
        : evaluation.result.missingEpisodes.length > 0;
      break;
    case "should_not_have":
      issue = evaluation.result.occurrences.length > 0;
      break;
    case "should_be_preserved":
      issue = evaluation.result.comparisons.some(
        (comparison) => comparison.outcome === "distorted" || comparison.outcome === "removed",
      );
      uncertain ||= evaluation.result.comparisons.some(
        (comparison) => comparison.outcome === "unknown",
      );
      uncertain ||= evaluation.result.comparisons.length === 0;
      break;
    case "should_not_be_redundant":
      issue = evaluation.result.groups.length > 0;
      break;
    case "should_not_contradict":
      issue = evaluation.result.conflicts.length > 0;
      break;
  }
  return issue ? "issue" : uncertain ? "unknown" : "pass";
};

/**
 * Validate evaluations against their rules and a concrete provenance dataset.
 * In addition to local validation, this checks batch uniqueness, rule/concern
 * alignment, location permissions, operation actors and before-states, genuine
 * missing-agent-pool failures, unit existence, direct membership or explicit
 * projection, concern-specific resolved-pool coverage, and the derived verdict.
 * Evaluators do not serialize a separate `inScope` flag.
 *
 * Natural-language temporal correctness and semantic matcher, preservation,
 * redundancy, or contradiction judgments remain outside deterministic
 * validation. The function reports problems without mutating inputs.
 */
export const validateDiagnosticEvaluationReferences = (
  evaluations: readonly DiagnosticEvaluation[],
  rules: readonly DiagnosticRule[],
  dataset: ProvenanceDataset,
): string[] => {
  const problems = evaluations.flatMap((evaluation) =>
    validateDiagnosticEvaluation(evaluation).map(
      (problem) => `${evaluation.evaluationId}: ${problem}`,
    ),
  );
  const index = buildDiagnosticDatasetIndex(dataset);
  const operationsInOrder = Array.from(index.operations.values()).sort(
    (first, second) => first.operation_index - second.operation_index,
  );
  const operationIndexById = new Map(
    operationsInOrder.map((operation) => [
      operation.operation_id,
      operation.operation_index,
    ]),
  );
  const traceEndOperation = operationsInOrder.at(-1);
  const rulesById = new Map(rules.map((rule) => [rule.ruleId, rule]));
  reportDuplicates(problems, "rule ruleIds", rules.map((rule) => rule.ruleId));
  reportDuplicates(
    problems,
    "evaluation evaluationIds",
    evaluations.map((evaluation) => evaluation.evaluationId),
  );
  reportDuplicates(
    problems,
    "evaluation ruleIds",
    evaluations.map((evaluation) => evaluation.ruleId),
  );

  const checkUnit = (field: string, unit: DiagnosticUnitRef) => {
    if (unit.type === "agent_unit" && !index.agents.has(unit.agentId)) {
      problems.push(`${field} references unknown agent ${unit.agentId}`);
    }
    if (unit.type === "input_unit" && !index.operations.has(unit.operationId)) {
      problems.push(`${field} references unknown operation ${unit.operationId}`);
    }
    if (!diagnosticUnitExists(unit, index)) {
      problems.push(`${field} references unknown unit ${unitRefKey(unit)}`);
    }
  };
  const checkPool = (field: string, pool: ResolvedInformationPoolRef) => {
    const problem = validateResolvedPoolReference(pool, index);
    if (problem) problems.push(`${field} ${problem}`);
  };
  const checkObserved = (
    field: string,
    unit: DiagnosticUnitRef,
    pools: readonly ResolvedInformationPoolRef[],
    requireConfirmed: boolean | "reconstructed" = true,
  ) => {
    checkUnit(`${field}.unit`, unit);
    pools.forEach((pool, poolIndex) => {
      const poolField = `${field}.observedAt[${poolIndex}]`;
      checkPool(poolField, pool);
      if (!diagnosticUnitIsProjectedIntoPool(unit, pool, index, requireConfirmed)) {
        problems.push(`${poolField} does not contain or explicitly project ${unitRefKey(unit)}`);
      }
    });
  };
  const checkObservation = (
    field: string,
    observation: DiagnosticUnitObservation,
    requireConfirmed: boolean | "reconstructed" = true,
  ) => {
    checkUnit(`${field}.unit`, observation.unit);
    checkPool(`${field}.pool`, observation.pool);
    if (!diagnosticUnitIsProjectedIntoPool(observation.unit, observation.pool, index, requireConfirmed)) {
      problems.push(
        `${field}.pool does not contain or explicitly project ${unitRefKey(observation.unit)}`,
      );
    }
  };

  evaluations.forEach((evaluation) => {
    const prefix = evaluation.evaluationId;
    const rule = rulesById.get(evaluation.ruleId);
    if (!rule) {
      problems.push(`${prefix}: references unknown rule ${evaluation.ruleId}`);
      return;
    }
    if (evaluation.concern !== rule.concern) {
      problems.push(`${prefix}: concern ${evaluation.concern} does not match rule concern ${rule.concern}`);
      return;
    }
    const membership = rule.localEvidence ?? true;
    problems.push(...validateDiagnosticMatcherRoles(evaluation, rule, index));
    if (evaluation.resolvedTemporalScope.type !== rule.temporalScope.type) {
      problems.push(
        `${prefix}: resolvedTemporalScope.type ${evaluation.resolvedTemporalScope.type} does not match rule temporalScope.type ${rule.temporalScope.type}`,
      );
    }
    if (
      evaluation.concern === "should_have" &&
      evaluation.result.type !== rule.temporalScope.type
    ) {
      problems.push(
        `${prefix}: result.type ${evaluation.result.type} does not match rule temporalScope.type ${rule.temporalScope.type}`,
      );
    }

    const permittedAgentIds = new Set(diagnosticAgentIds(rule.locationScopes));
    diagnosticAgentIds(rule.locationScopes).forEach((agentId, agentIndex) => {
      if (!index.agents.has(agentId)) {
        problems.push(
          `${prefix}: rule.locationScopes.agent_information_pools.agentIds[${agentIndex}] references unknown agent ${agentId}`,
        );
      }
    });

    const resolvedBoundaries = resolvedTemporalBoundaries(
      evaluation.resolvedTemporalScope,
    );
    const boundaryCollectionField = evaluation.resolvedTemporalScope.type === "point"
      ? "resolvedTemporalScope.boundaries"
      : "resolvedTemporalScope.checkpoints";
    const resolvedBoundaryByOperation = new Map(
      resolvedBoundaries.map((boundary) => [
        boundary.operationId,
        boundary,
      ]),
    );
    const resolvedPoolKeys = new Set(
      resolvedBoundaries.flatMap((boundary) =>
        boundary.locations.map(poolRefKey)
      ),
    );
    const requireResolvedPool = (
      field: string,
      pool: ResolvedInformationPoolRef,
    ) => {
      if (!resolvedPoolKeys.has(poolRefKey(pool))) {
        problems.push(
          `${field} is not listed in resolvedTemporalScope; move non-decision-bearing observations to supportingEvidence`,
        );
      }
    };

    const resolvedOperationIndexes = resolvedBoundaries.map((boundary) =>
      operationIndexById.get(boundary.operationId)
    );
    for (let boundaryIndex = 1; boundaryIndex < resolvedOperationIndexes.length; boundaryIndex += 1) {
      const previous = resolvedOperationIndexes[boundaryIndex - 1];
      const current = resolvedOperationIndexes[boundaryIndex];
      if (previous !== undefined && current !== undefined && current <= previous) {
        problems.push(
          `${prefix}: ${boundaryCollectionField} must be ordered by strictly increasing operation_index`,
        );
        break;
      }
    }

    if (evaluation.resolvedTemporalScope.type === "persistent") {
      const scope = evaluation.resolvedTemporalScope;
      const startIndex = scope.startOperationId === null
        ? undefined
        : operationIndexById.get(scope.startOperationId);
      if (scope.startOperationId !== null && startIndex === undefined) {
        problems.push(
          `${prefix}: resolvedTemporalScope.startOperationId references unknown operation ${scope.startOperationId}`,
        );
      }
      let endIndex: number | undefined;
      if (scope.end !== null) {
        endIndex = operationIndexById.get(scope.end.operationId);
        if (endIndex === undefined) {
          problems.push(
            `${prefix}: resolvedTemporalScope.end.operationId references unknown operation ${scope.end.operationId}`,
          );
        }
        if (
          scope.end.type === "trace_end" &&
          traceEndOperation !== undefined &&
          scope.end.operationId !== traceEndOperation.operation_id
        ) {
          problems.push(
            `${prefix}: resolvedTemporalScope.end trace_end must reference final operation ${traceEndOperation.operation_id}`,
          );
        }
      }
      resolvedOperationIndexes.forEach((checkpointIndex, checkpointPosition) => {
        if (checkpointIndex === undefined) return;
        if (startIndex !== undefined && checkpointIndex < startIndex) {
          problems.push(
            `${prefix}: ${boundaryCollectionField}[${checkpointPosition}] occurs before resolvedTemporalScope.startOperationId`,
          );
        }
        if (
          endIndex !== undefined &&
          scope.end?.type === "boundary" &&
          checkpointIndex >= endIndex
        ) {
          problems.push(
            `${prefix}: ${boundaryCollectionField}[${checkpointPosition}] must occur before the exclusive end boundary`,
          );
        }
        if (
          endIndex !== undefined &&
          scope.end?.type === "trace_end" &&
          checkpointIndex > endIndex
        ) {
          problems.push(
            `${prefix}: ${boundaryCollectionField}[${checkpointPosition}] occurs after trace_end`,
          );
        }
      });
      if (
        startIndex !== undefined &&
        endIndex !== undefined &&
        (
          (scope.end?.type === "boundary" && endIndex <= startIndex) ||
          (scope.end?.type === "trace_end" && endIndex < startIndex)
        )
      ) {
        problems.push(
          `${prefix}: resolvedTemporalScope.end must occur after startOperationId`,
        );
      }
    }

    resolvedBoundaries.forEach((boundary, boundaryIndex) => {
      const field = `${prefix}: ${boundaryCollectionField}[${boundaryIndex}]`;
      const operation = index.operations.get(boundary.operationId);
      if (!operation) {
        problems.push(
          `${field}.operationId references unknown operation ${boundary.operationId}`,
        );
      } else {
        if (!index.agents.has(operation.actor_agent_id)) {
          problems.push(
            `${field}.operationId references operation ${boundary.operationId} with unknown actor ${operation.actor_agent_id}`,
          );
        }
        if (!index.states.has(operation.before_state_id)) {
          problems.push(
            `${field}.operationId references operation ${boundary.operationId} with unknown before state ${operation.before_state_id}`,
          );
        }
      }

      boundary.locations.forEach((location, locationIndex) => {
        const locationField = `${field}.locations[${locationIndex}]`;
        checkPool(locationField, location);
        switch (location.type) {
          case "global_information_pool":
            if (
              !hasDiagnosticLocation(
                rule.locationScopes,
                "global_information_pool",
              )
            ) {
              problems.push(
                `${locationField} is forbidden because the rule does not permit global_information_pool`,
              );
            }
            break;
          case "agent_information_pool":
            if (!permittedAgentIds.has(location.agentId)) {
              problems.push(
                `${locationField} is forbidden because agent ${location.agentId} is not listed in the rule's agent_information_pools.agentIds`,
              );
            }
            break;
          case "operation_input":
            if (
              !hasDiagnosticLocation(rule.locationScopes, "operation_input")
            ) {
              problems.push(
                `${locationField} is forbidden because the rule does not permit operation_input`,
              );
            }
            break;
        }
      });
    });

    evaluation.scopeResolutionFailures.forEach((failure, failureIndex) => {
      if (failure.type !== "agent_information_pool") return;
      const field = `${prefix}: scopeResolutionFailures[${failureIndex}]`;
      const operation = index.operations.get(failure.operationId);
      const agentExists = index.agents.has(failure.agentId);
      if (!operation) {
        problems.push(
          `${field}.operationId references unknown operation ${failure.operationId}`,
        );
      }
      if (!agentExists) {
        problems.push(`${field}.agentId references unknown agent ${failure.agentId}`);
      }
      if (!permittedAgentIds.has(failure.agentId)) {
        problems.push(
          `${field}.agentId is forbidden because agent ${failure.agentId} is not listed in the rule's agent_information_pools.agentIds`,
        );
      }
      if (!operation) return;
      if (!index.agents.has(operation.actor_agent_id)) {
        problems.push(
          `${field}.operationId references operation ${failure.operationId} with unknown actor ${operation.actor_agent_id}`,
        );
      }
      if (!index.states.has(operation.before_state_id)) {
        problems.push(
          `${field}.operationId references operation ${failure.operationId} with unknown before state ${operation.before_state_id}`,
        );
        return;
      }
      if (
        agentExists &&
        index.localByState
          .get(operation.before_state_id)
          ?.has(failure.agentId)
      ) {
        problems.push(
          `${field} is invalid because agent ${failure.agentId} has a pool at ${failure.operationId}'s before state ${operation.before_state_id}; move that pool into resolvedTemporalScope`,
        );
      }
    });

    evaluation.supportingEvidence.forEach((match, matchIndex) => {
      const field = `${prefix}: supportingEvidence[${matchIndex}]`;
      checkObserved(field, match.unit, match.observedAt, false);
      match.observedAt.forEach((pool, poolIndex) => {
        if (resolvedPoolKeys.has(poolRefKey(pool))) {
          problems.push(
            `${field}.observedAt[${poolIndex}] is a resolved decision-bearing location; move it into the concern-specific result`,
          );
        }
      });
    });

    switch (evaluation.concern) {
      case "should_have": {
        evaluation.result.matches.forEach((match, matchIndex) => {
          const field = `${prefix}: result.matches[${matchIndex}]`;
          checkObserved(field, match.unit, match.observedAt, membership);
          match.observedAt.forEach((pool, poolIndex) =>
            requireResolvedPool(`${field}.observedAt[${poolIndex}]`, pool)
          );
        });
        const matchedPools = new Set(
          evaluation.result.matches.flatMap((match) =>
            match.observedAt.map(poolRefKey)
          ),
        );
        const missingObservations = evaluation.result.type === "point"
          ? evaluation.result.missingAt
          : evaluation.result.missingEpisodes.flatMap(
            (episode) => episode.missingAt,
          );
        missingObservations.forEach((missing, missingIndex) => {
          const field = evaluation.result.type === "point"
            ? `${prefix}: result.missingAt[${missingIndex}].pool`
            : `${prefix}: persistent missing observation ${missingIndex}.pool`;
          checkPool(field, missing.pool);
          requireResolvedPool(field, missing.pool);
          if (!diagnosticPoolIsComplete(missing.pool, index)) {
            problems.push(`${field} cannot establish absence in an incompletely observed pool; use result.unknownAt`);
          }
        });
        const missingPools = new Set(
          missingObservations.map((missing) => poolRefKey(missing.pool)),
        );
        const unknownPools = new Set(evaluation.result.unknownAt.map((unknown) => poolRefKey(unknown.pool)));
        evaluation.result.unknownAt.forEach((unknown, unknownIndex) => {
          const field = `${prefix}: result.unknownAt[${unknownIndex}].pool`;
          checkPool(field, unknown.pool);
          requireResolvedPool(field, unknown.pool);
          if (matchedPools.has(poolRefKey(unknown.pool)) || missingPools.has(poolRefKey(unknown.pool))) {
            problems.push(`${field} cannot be both unknown and matched or missing`);
          }
        });
        matchedPools.forEach((key) => {
          if (missingPools.has(key)) {
            problems.push(`${prefix}: pool ${key} cannot be both matched and missing`);
          }
        });
        resolvedPoolKeys.forEach((key) => {
          if (!matchedPools.has(key) && !missingPools.has(key) && !unknownPools.has(key)) {
            problems.push(`${prefix}: required pool ${key} is neither matched nor missing nor unknown`);
          }
        });

        if (evaluation.result.type === "persistent") {
          const poolsByTrack = new Map<string, ResolvedInformationPoolRef[]>();
          resolvedBoundaries.forEach((boundary) => {
            boundary.locations.forEach((pool) => {
              const key = poolTrackKey(pool);
              const pools = poolsByTrack.get(key) ?? [];
              pools.push(pool);
              poolsByTrack.set(key, pools);
            });
          });

          evaluation.result.missingEpisodes.forEach((episode, episodeIndex) => {
            const field = `${prefix}: result.missingEpisodes[${episodeIndex}]`;
            const trackKey = locationTrackKey(episode.track);
            const trackPools = poolsByTrack.get(trackKey) ?? [];
            const trackPoolIndexes = new Map(
              trackPools.map((pool, poolIndex) => [poolRefKey(pool), poolIndex]),
            );
            const positions = episode.missingAt.map((missing) =>
              trackPoolIndexes.get(poolRefKey(missing.pool))
            );
            positions.forEach((position, missingIndex) => {
              if (position === undefined) {
                problems.push(
                  `${field}.missingAt[${missingIndex}].pool is not a resolved checkpoint on the declared track`,
                );
              }
            });
            for (let missingIndex = 1; missingIndex < positions.length; missingIndex += 1) {
              const previous = positions[missingIndex - 1];
              const current = positions[missingIndex];
              if (
                previous !== undefined &&
                current !== undefined &&
                current !== previous + 1
              ) {
                problems.push(
                  `${field}.missingAt must be chronological and consecutive on its track`,
                );
                break;
              }
            }
            const firstPosition = positions[0];
            const lastPosition = positions.at(-1);
            if (firstPosition !== undefined && firstPosition > 0) {
              const previousPool = trackPools[firstPosition - 1];
              if (missingPools.has(poolRefKey(previousPool))) {
                problems.push(
                  `${field} must include the preceding consecutive missing checkpoint on its track`,
                );
              }
            }
            if (
              lastPosition !== undefined &&
              lastPosition + 1 < trackPools.length &&
              missingPools.has(poolRefKey(trackPools[lastPosition + 1]))
            ) {
              problems.push(
                `${field} must include the following consecutive missing checkpoint on its track`,
              );
            }

            const nextPool = lastPosition === undefined
              ? undefined
              : trackPools[lastPosition + 1];
            if (episode.termination.type === "recovered") {
              const terminationField = `${field}.termination.at`;
              checkPool(terminationField, episode.termination.at);
              requireResolvedPool(terminationField, episode.termination.at);
              const recoveredKey = poolRefKey(episode.termination.at);
              if (!matchedPools.has(recoveredKey)) {
                problems.push(
                  `${terminationField} must be covered by result.matches`,
                );
              }
              if (
                nextPool === undefined ||
                recoveredKey !== poolRefKey(nextPool)
              ) {
                problems.push(
                  `${terminationField} must be the first resolved checkpoint after the missing episode on the same track`,
                );
              }
            } else if (nextPool !== undefined && unknownPools.has(poolRefKey(nextPool))) {
              if (episode.termination.type !== "unknown") {
                problems.push(`${field}.termination must be unknown at the next checkpoint with uncertain membership`);
              }
            } else if (nextPool !== undefined && matchedPools.has(poolRefKey(nextPool))) {
              problems.push(
                `${field}.termination must be recovered at the first subsequent matched checkpoint ${poolRefKey(nextPool)}`,
              );
            } else if (
              nextPool === undefined &&
              evaluation.resolvedTemporalScope.coverage === "complete" &&
              episode.termination.type !== "unrecovered_at_scope_end"
            ) {
              problems.push(
                `${field}.termination must be unrecovered_at_scope_end after complete coverage without a later match`,
              );
            } else if (
              nextPool === undefined &&
              evaluation.resolvedTemporalScope.coverage === "partial" &&
              episode.termination.type !== "unknown"
            ) {
              problems.push(
                `${field}.termination must be unknown after partial coverage without a later match`,
              );
            }
          });
        }
        break;
      }
      case "should_not_have":
        evaluation.result.occurrences.forEach((occurrence, occurrenceIndex) => {
          const field = `${prefix}: result.occurrences[${occurrenceIndex}]`;
          checkObserved(field, occurrence.unit, occurrence.observedAt, membership);
          if (
            !occurrence.observedAt.some((pool) =>
              resolvedPoolKeys.has(poolRefKey(pool))
            )
          ) {
            problems.push(
              `${field}.observedAt must include at least one location from resolvedTemporalScope`,
            );
          }
          occurrence.observedAt.forEach((pool, poolIndex) =>
            requireResolvedPool(`${field}.observedAt[${poolIndex}]`, pool)
          );
          occurrence.relatedOperations.forEach((operationRef, operationIndex) => {
            const operation = index.operations.get(operationRef.operationId);
            const operationField = `${field}.relatedOperations[${operationIndex}]`;
            if (!index.agents.has(operationRef.agentId)) {
              problems.push(`${operationField}.agentId references unknown agent ${operationRef.agentId}`);
            }
            if (!operation) {
              problems.push(`${operationField} references unknown operation ${operationRef.operationId}`);
            } else if (operation.actor_agent_id !== operationRef.agentId) {
              problems.push(`${operationField} operation actor is ${operation.actor_agent_id}, not ${operationRef.agentId}`);
            }
          });
        });
        break;
      case "should_be_preserved":
        evaluation.result.comparisons.forEach((comparison, comparisonIndex) => {
          const field = `${prefix}: result.comparisons[${comparisonIndex}]`;
          checkObservation(`${field}.before`, comparison.before, comparison.outcome === "unknown" ? false : membership);
          requireResolvedPool(`${field}.before.pool`, comparison.before.pool);
          if (comparison.after) {
            checkObservation(`${field}.after`, comparison.after, comparison.outcome === "unknown" ? false : membership);
            requireResolvedPool(`${field}.after.pool`, comparison.after.pool);
          }
          if (comparison.outcome === "removed" && resolvedBoundaries.some((boundary) => boundary.locations.some((pool) => poolTrackKey(pool) === poolTrackKey(comparison.before.pool) && !diagnosticPoolIsComplete(pool, index)))) {
            problems.push(`${field}.outcome removed cannot be established by omission from an incompletely observed pool; use unknown`);
          }
          if (comparison.transitionOperationId) {
            if (!index.operations.has(comparison.transitionOperationId)) {
              problems.push(`${field}.transitionOperationId references unknown operation ${comparison.transitionOperationId}`);
            } else if (!resolvedBoundaryByOperation.has(comparison.transitionOperationId)) {
              problems.push(`${field}.transitionOperationId is not represented by a resolved temporal boundary`);
            }
          }
        });
        break;
      case "should_not_be_redundant": {
        const reviewKey = (oid: string, ids: readonly string[]) => JSON.stringify([oid, [...ids].sort()]);
        const reviewed = new Set<string>();
        const approved = new Set<string>();
        for (const review of evaluation.result.reviews ?? []) {
          const key = reviewKey(review.checkpoint, review.ids);
          if (reviewed.has(key)) problems.push(`${prefix}: duplicate review for ${key}`);
          reviewed.add(key);
          reportDuplicates(problems, "review IDs", review.ids);
          const boundary = resolvedBoundaryByOperation.get(review.checkpoint);
          const op = index.operations.get(review.checkpoint);
          const local = boundary?.locations.find(pool => pool.type === "agent_information_pool" &&
            pool.agentId === op?.actor_agent_id);
          const units = local?.type === "agent_information_pool"
            ? index.localByState.get(local.stateId)?.get(local.agentId) : undefined;
          const producing = new Set<string>();
          if (units && review.ids.every(id => units.has(id))) {
            for (const id of review.ids) {
              const unit = units.get(id)!;
              if (unit.membership_evidence?.pool_membership === "unknown") {
                problems.push(`${prefix}: ${id} is not a recorded delivery`);
              }
              const source = /^(O\d+)O\d+$/.exec(unit.origin.raw_ref)?.[1]
                ?? unit.membership_evidence?.last_observed_operation_id;
              if (source) producing.add(source);
              else if (review.source !== "unknown") problems.push(`${prefix}: unknown origin for ${id}`);
            }
          } else if (op && boundary?.locations.some(pool => pool.type === "operation_input") &&
            (review.ids.every(id => op.input.input_units.some(unit => unit.input_unit_id === id)) ||
             review.ids.every(id => op.input.input_occurrences.some(occ => occ.occurrence_id === id)))) {
            producing.add(op.operation_id);
          } else {
            problems.push(`${prefix}: review ${key} must refer to one recorded pool`);
          }
          if (review.operationIds.length !== producing.size ||
              [...producing].some(id => !review.operationIds.includes(id as OperationId) || !index.operations.has(id))) {
            problems.push(`${prefix}: check the producing operations for ${key}`);
          }
          if (review.source === "same" && review.conditions === "same" && review.gain === "none") {
            approved.add(key);
          }
        }
        evaluation.result.groups.forEach((group, groupIndex) => {
          const field = `${prefix}: result.groups[${groupIndex}]`;
          const ids = group.evidence.type === "distinct_units"
            ? group.evidence.units.map(unit => unit.unitId)
            : group.evidence.occurrences.map(occ => occ.occurrenceId);
          if ((rule.ruleId === "DEFAULT-NO-REDUNDANCY" || evaluation.result.reviews) &&
              !approved.delete(reviewKey(group.pool.operationId, ids))) {
            problems.push(`${field} needs a review confirming the same source, unchanged conditions and no additional evidence`);
          }
          checkPool(`${field}.pool`, group.pool);
          requireResolvedPool(`${field}.pool`, group.pool);
          if (group.evidence.type === "distinct_units") {
            group.evidence.units.forEach((unit, unitIndex) => {
              checkUnit(`${field}.evidence.units[${unitIndex}]`, unit);
              if (!diagnosticUnitIsDirectlyInPool(unit, group.pool, index, membership)) {
                problems.push(`${field}.evidence.units[${unitIndex}] is not in the declared concrete pool`);
              }
            });
          } else {
            problems.push(...validateDiagnosticInputOccurrenceGroup(group, index, field));
          }
        });
        if (approved.size) problems.push(`${prefix}: missing group for confirmed redundant units`);
        break;
      }
      case "should_not_contradict":
        evaluation.result.conflicts.forEach((conflict, conflictIndex) => {
          const field = `${prefix}: result.conflicts[${conflictIndex}]`;
          checkPool(`${field}.pool`, conflict.pool);
          requireResolvedPool(`${field}.pool`, conflict.pool);
          conflict.units.forEach((unit, unitIndex) => {
            checkUnit(`${field}.units[${unitIndex}]`, unit);
            if (!diagnosticUnitIsDirectlyInPool(unit, conflict.pool, index, membership)) {
              problems.push(`${field}.units[${unitIndex}] is not in the declared concrete pool`);
            }
          });
          const contents = conflict.units.map((unit) =>
            (diagnosticUnitContentInPool(unit, conflict.pool, index) ?? "")
              .replace(/\s+/g, " ")
              .trim()
              .toLowerCase(),
          );
          if (contents.length >= 2 && contents[0] !== "" && contents.every((content) => content === contents[0])) {
            problems.push(`${field} contains only duplicate content; report it as redundancy instead`);
          }
        });
        break;
    }

    const verdict = expectedVerdict(evaluation);
    if (verdict === "pass" && evaluation.concern !== "should_have" && evaluation.concern !== "should_be_preserved" &&
      resolvedBoundaries.some((boundary) => boundary.locations.some((pool) => !diagnosticPoolIsComplete(pool, index)))) {
      problems.push(`${prefix}: incomplete pool observation cannot establish a pass; record the uncertainty in limitations`);
    }
    if (evaluation.verdict !== verdict) {
      problems.push(`${prefix}: verdict ${evaluation.verdict} must be ${verdict}`);
    }
  });
  return problems;
};
