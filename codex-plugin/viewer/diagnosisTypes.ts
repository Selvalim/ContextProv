import type { ContextRole, InputEvidenceRef, LocalContextUnit, ProvenanceDataset } from "./provenanceTypes";

/**
 * TypeScript brands make identifiers from different namespaces incompatible at
 * compile time while preserving their ordinary string representation in JSON.
 * They do not validate external data at runtime, so values crossing a JSON or
 * API boundary must go through the parsing functions below.
 */
declare const agentIdBrand: unique symbol;
declare const operationIdBrand: unique symbol;
declare const localContextUnitIdBrand: unique symbol;
declare const diagnosticRuleIdBrand: unique symbol;

export type AgentId = string & { readonly [agentIdBrand]: true };
export type OperationId = string & { readonly [operationIdBrand]: true };
export type LocalContextUnitId = string & {
  readonly [localContextUnitIdBrand]: true;
};
export type DiagnosticRuleId = string & {
  readonly [diagnosticRuleIdBrand]: true;
};

const assertIdentifier = (
  namespace: string,
  value: string,
  pattern: RegExp,
): void => {
  if (!pattern.test(value)) {
    throw new Error(`Invalid ${namespace} ${JSON.stringify(value)}`);
  }
};

/** Parse a stable Guide agent identifier such as `A2`. */
export const parseAgentId = (value: string): AgentId => {
  assertIdentifier("AgentId", value, /^A\d+$/);
  return value as AgentId;
};

/** Parse a stable Guide operation identifier such as `O135`. */
export const parseOperationId = (value: string): OperationId => {
  assertIdentifier("OperationId", value, /^O\d+$/);
  return value as OperationId;
};

/**
 * Parse a stable agent-local information unit identifier such as `A2U73`.
 * State-qualified snapshot identifiers such as `S123A2U73` must be normalized
 * before they enter a rule because a rule should survive across state snapshots.
 */
export const parseLocalContextUnitId = (value: string): LocalContextUnitId => {
  assertIdentifier("LocalContextUnitId", value, /^A\d+U\d+$/);
  return value as LocalContextUnitId;
};

/** Parse a durable rule identifier such as `R04N` or `D-PRESERVE`. */
export const parseDiagnosticRuleId = (value: string): DiagnosticRuleId => {
  assertIdentifier(
    "DiagnosticRuleId",
    value,
    /^[A-Za-z][A-Za-z0-9._:-]*$/,
  );
  return value as DiagnosticRuleId;
};

/**
 * The normative property that a rule asks the diagnostic process to check.
 *
 * - `should_have`: the target must be present at every required location and
 *   selected operation boundary.
 * - `should_not_have`: the target must be absent from every forbidden location
 *   and selected operation boundary.
 * - `should_be_preserved`: the target's material meaning and qualifications
 *   must survive the selected transformations or state transitions.
 * - `should_not_be_redundant`: the selected context must not simultaneously
 *   contain semantically duplicate units that add no distinct information.
 * - `should_not_contradict`: the selected context must not simultaneously
 *   contain incompatible propositions without an explicit conflict marker.
 *
 * A concern states what should hold. It is not itself a finding, verdict,
 * severity, or confidence score.
 */
export type DiagnosticConcern =
  | "should_have"
  | "should_not_have"
  | "should_be_preserved"
  | "should_not_be_redundant"
  | "should_not_contradict";

/**
 * One observable information location reconstructed by MASsemble.
 * `agent_information_pools` contains the exact agent-local information pools
 * selected by the rule. `global_information_pool` is the
 * analyst-side aggregate and does not mean that every agent saw the information.
 * `operation_input` is an independent location permission and is not restricted
 * by the agent-local ID list. The rule's temporal scope separately describes
 * whether locations are judged at isolated boundaries or throughout a sequence
 * of required checkpoints.
 */
export type DiagnosticLocationScope =
  | { type: "global_information_pool" }
  | { type: "agent_information_pools"; agentIds: readonly AgentId[] }
  | { type: "operation_input" };

/**
 * A symbolic temporal requirement interpreted by an analyst against one trace.
 * It never contains resolved operation IDs; those belong to evaluation data.
 *
 * A `point` scope asks for one or more isolated decision boundaries. Multiple
 * selected boundaries, such as each role's first model call, do not imply that
 * the requirement holds continuously between them.
 *
 * A `persistent` scope asks for an ordered series of checkpoints beginning at
 * the first boundary described by `startQuery`. `checkpointQuery` says which
 * boundaries must be checked while the requirement is active. A boundary end
 * is exclusive: it is the first operation outside the requirement window.
 * `trace_end` means the requirement remains active through the available trace.
 * The current frontend stores but does not execute these natural-language
 * queries; a DiagnosticEvaluation records the analyst's concrete resolution.
 */
export type DiagnosticTemporalScope =
  | {
      /** Judge isolated boundaries; this does not create an interval. */
      type: "point";
      /** Non-empty natural-language selector for all independent judgment points. */
      query: string;
    }
  | {
      /** Judge every required checkpoint throughout one requirement window. */
      type: "persistent";
      /** Non-empty selector for the first checkpoint included in the window. */
      startQuery: string;
      /** Non-empty selector for every checkpoint that must be examined. */
      checkpointQuery: string;
      /** Symbolic exclusive business boundary, or the available trace horizon. */
      end:
        | {
            /** The selected operation is the first operation outside the window. */
            type: "boundary";
            /** Non-empty selector for that exclusive operation. */
            query: string;
          }
        | {
            /** Keep the requirement active through the available provenance trace. */
            type: "trace_end";
          };
    };

/**
 * Describes how an evaluator should select and judge candidate context units at
 * the rule's locations and temporal boundaries.
 *
 * - `similarity` performs a mechanical search for units similar to `query`.
 *   The concrete algorithm, model, and acceptance threshold are evaluator
 *   configuration and deliberately do not belong to the rule.
 * - `reasoning` treats `query` as the question a reasoning-capable evaluator
 *   should answer using the rule and the selected evidence together.
 * - `roles` is a non-empty list of alternative ContextRole classifications used
 *   to restrict candidate units before either matching strategy is applied.
 *
 * Use `similarity` only when resemblance to the target proposition is enough to
 * decide candidacy. Use `reasoning` when the judgment depends on provenance,
 * sender/receiver identity, direct access versus projected information,
 * complete coverage of multiple clauses, or exact polarity and numeric values.
 * Choose roles by the unit's semantic function. A tracked pre-existing resource
 * is `c_know`; one successfully created, modified, or renamed in this run is
 * `c_artifact`, including for later readers. Messages, quotations, and retained
 * observations about resources are distinct units and may be `c_mem` when no
 * more specific role applies. Memory includes ordinary retained history and
 * tool results without requiring a deliberate save or persistent memory store.
 *
 * Check the selected dataset's actual representation before restricting roles.
 * A coarse `c_goal` prompt or `c_mem` message may contain an instruction that
 * was not separately segmented. Admit such legitimate candidates with a
 * concrete semantic and dataset justification in the rule rationale. Broad
 * memory semantics does not justify indiscriminately selecting every role.
 * Use provenance to distinguish direct resource access from a mere mention.
 *
 * This field describes evaluation intent only. It does not store a finding,
 * executable prompt, model choice, score, or implementation parameter.
 */
export interface DiagnosticMatcher {
  type: "similarity" | "reasoning";
  /** Search text for similarity, or the evaluation question for reasoning. */
  query: string;
  /** Candidate roles are alternatives; each context unit still has one role. */
  roles: readonly ContextRole[];
}

/**
 * The authoritative origin of a rule. A context-unit ID is valid here because
 * it identifies the rule source; units found by a matcher belong in evaluation
 * results or supporting evidence.
 */
export type DiagnosticRuleSource =
  | {
      type: "context_unit";
      authority: "harness" | "user";
      unitId: LocalContextUnitId;
      ownerAgentId: AgentId;
      rawRef?: string;
      content: string;
    }
  | {
      type: "document";
      authority: "scenario_spec" | "system_policy";
      reference: string;
      content: string;
    }
  | {
      type: "built_in";
      authority: "default_policy";
      name: string;
      content: string;
    }
  | {
      type: "analyst";
      authority: "analyst";
      reference?: string;
      content: string;
    };

/**
 * A normative, scoped, and temporally anchored diagnosis rule. `statement` is
 * the human-readable requirement; `matcher` describes how candidate units are
 * selected and judged. Resolved unit IDs and evidence stay in evaluation data.
 */
export interface DiagnosticRule {
  /** Reconstructed history is distinct from verified retained memory. */
  localEvidence?: "reconstructed";
  ruleId: DiagnosticRuleId;
  concern: DiagnosticConcern;
  matcher: DiagnosticMatcher;
  locationScopes: readonly DiagnosticLocationScope[];
  temporalScope: DiagnosticTemporalScope;
  /** Normative rule text shown to reviewers. */
  statement: string;
  /** Why the source authorizes this interpretation and scope. */
  rationale: string;
  source: DiagnosticRuleSource;
}

export const diagnosticAgentIds = (
  scopes: readonly DiagnosticLocationScope[],
): readonly AgentId[] =>
  scopes.find((scope) => scope.type === "agent_information_pools")?.agentIds ?? [];

export const hasDiagnosticLocation = (
  scopes: readonly DiagnosticLocationScope[],
  location: DiagnosticLocationScope["type"],
) => scopes.some((scope) => scope.type === location);

export const validateDiagnosticRule = (rule: DiagnosticRule): string[] => {
  const problems: string[] = [];
  const requireText = (field: string, value: string) => {
    if (value.trim().length === 0) problems.push(`${field} must not be empty`);
  };
  const reportDuplicates = (field: string, values: readonly string[]) => {
    if (new Set(values).size !== values.length) {
      problems.push(`${field} must not contain duplicates`);
    }
  };

  requireText("statement", rule.statement);
  requireText("rationale", rule.rationale);
  requireText("matcher.query", rule.matcher.query);
  if (rule.temporalScope.type === "point") {
    requireText("temporalScope.query", rule.temporalScope.query);
  } else {
    requireText("temporalScope.startQuery", rule.temporalScope.startQuery);
    requireText(
      "temporalScope.checkpointQuery",
      rule.temporalScope.checkpointQuery,
    );
    if (rule.temporalScope.end.type === "boundary") {
      requireText("temporalScope.end.query", rule.temporalScope.end.query);
    } else if ("query" in rule.temporalScope.end) {
      problems.push("temporalScope.end.query is not allowed for trace_end");
    }
  }
  requireText("source.content", rule.source.content);

  if (rule.locationScopes.length === 0) {
    problems.push("locationScopes must not be empty");
  }
  reportDuplicates(
    "locationScopes types",
    rule.locationScopes.map((scope) => scope.type),
  );

  const agentIds = diagnosticAgentIds(rule.locationScopes);
  if (
    rule.locationScopes.some(
      (scope) => scope.type === "agent_information_pools",
    ) && agentIds.length === 0
  ) {
    problems.push("agent_information_pools.agentIds must not be empty");
  }
  reportDuplicates("agent_information_pools.agentIds", agentIds);

  if (rule.matcher.roles.length === 0) {
    problems.push("matcher.roles must not be empty");
  }
  reportDuplicates("matcher.roles", rule.matcher.roles);

  return problems;
};

const sameSourcePart = (left: InputEvidenceRef, right: InputEvidenceRef) =>
  left.content_location === "input" && right.content_location === "input" &&
  left.content_id === right.content_id && left.field_path === right.field_path &&
  left.source_id === right.source_id && left.occurrence_id === right.occurrence_id &&
  left.variant_id === right.variant_id && left.part_index === right.part_index &&
  left.mapping_type === "span" && right.mapping_type === "span" &&
  left.span?.start === right.span?.start && left.span?.end === right.span?.end;

/** Bind content and raw reference jointly to one complete observed realization. */
const matchesContextUnitSource = (
  source: Extract<DiagnosticRuleSource, { type: "context_unit" }>,
  unit: LocalContextUnit,
  dataset: ProvenanceDataset,
): boolean => {
  const normalize = (value: string) => value.replace(/\s+/g, " ").trim();
  if (!Array.isArray(unit.raw_variants) || !Array.isArray(unit.occurrence_evidence) || !Array.isArray(unit.raw_content_mappings)) return false;
  return unit.raw_variants.some((variant) => {
    if (!variant || typeof variant.content !== "string" || !Array.isArray(variant.content_parts)) return false;
    const parts = variant.content_parts;
    if (normalize(variant.content) !== normalize(source.content) || !parts.length || parts.some((part) => !part || !part.span || typeof part.text !== "string") ||
      parts.map((part) => part.text).join("") !== variant.content) return false;
    return (unit.occurrence_evidence ?? []).some((realization) => {
      if (!realization || realization.variant_id !== variant.variant_id || !Array.isArray(realization.occurrence_ids) || realization.occurrence_ids.length !== parts.length) return false;
      const mappings: InputEvidenceRef[] = [];
      for (const [index, part] of parts.entries()) {
        const matches = (unit.raw_content_mappings ?? []).filter((mapping) =>
          mapping && mapping.occurrence_id === realization.occurrence_ids[index] &&
          mapping.variant_id === variant.variant_id && mapping.part_index === index);
        const mapping = matches.length === 1 ? matches[0] : undefined;
        if (!mapping || typeof mapping.content_id !== "string" || !/^O\d+I\d+$/.test(mapping.content_id) ||
          (mapping.field_path !== null && typeof mapping.field_path !== "string") ||
          mapping.content_location !== "input" || mapping.mapping_type !== "span" ||
          mapping.source_id !== part.source_id || !mapping.span ||
          mapping.span.start !== part.span.start || mapping.span.end !== part.span.end ||
          (source.rawRef !== undefined && mapping.content_id !== source.rawRef)) return false;
        mappings.push(mapping);
      }
      // One raw reference identifies one actual message, including multipart bodies.
      const contentId = mappings[0].content_id;
      if (mappings.some((mapping) => mapping.content_id !== contentId)) return false;
      return dataset.operations.some((operation) => {
        if (operation.operation_type !== "model_call" || operation.actor_agent_id !== source.ownerAgentId ||
          !contentId.startsWith(`${operation.operation_id}I`) ||
          (operation.conversation_scope?.scope_id ?? null) !== (unit.conversation_scope?.scope_id ?? null) ||
          !Array.isArray(operation.input?.input_occurrences) || !Array.isArray(operation.input.source_contents)) return false;
        const observed = operation.input.input_occurrences.some((occurrence) =>
          occurrence && occurrence.source_unit_id === source.unitId && occurrence.content === variant.content && Array.isArray(occurrence.raw_content_mappings) &&
          occurrence.raw_content_mappings.length === mappings.length &&
          occurrence.raw_content_mappings.every((mapping, index) => mapping && sameSourcePart(mapping, mappings[index])));
        let previousBodyIndex = -1;
        let previousEnd = 0;
        return observed && mappings.every((mapping, index) => {
          const bodies = operation.input.source_contents.filter((body) =>
            body && typeof body.content === "string" && body.content_id === mapping.content_id && body.field_path === mapping.field_path && body.source_id === mapping.source_id);
          if (bodies.length !== 1 || !mapping.span) return false;
          const { start, end } = mapping.span;
          const text = Array.from(bodies[0].content);
          const bodyIndex = operation.input.source_contents.indexOf(bodies[0]);
          if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || start >= end || end > text.length ||
            bodyIndex < previousBodyIndex || (bodyIndex === previousBodyIndex && start < previousEnd) ||
            text.slice(start, end).join("") !== parts[index].text) return false;
          previousBodyIndex = bodyIndex;
          previousEnd = end;
          return true;
        });
      });
    });
  });
};

/**
 * Check references and exact complete input realizations in public provenance.
 * Native authority and filesystem-backed sources require the extraction CLI's
 * independently bound inventory. A canonical wording's origin cannot certify
 * or reject another supported variant's native author.
 */
export const validateDiagnosticRuleReferences = (
  rule: DiagnosticRule,
  dataset: ProvenanceDataset,
): string[] => {
  const problems: string[] = [];
  const agentIds = new Set(
    dataset.description.agents.map((agent) => agent.agent_id),
  );
  const operationIds = new Set(
    dataset.operations.map((operation) => operation.operation_id),
  );

  diagnosticAgentIds(rule.locationScopes).forEach((agentId, index) => {
    if (!agentIds.has(agentId)) {
      problems.push(
        `locationScopes.agent_information_pools.agentIds[${index}] references unknown agent ${agentId}`,
      );
    }
  });

  if (rule.source.type === "context_unit") {
    const source = rule.source;
    const { ownerAgentId, unitId } = source;
    if (!agentIds.has(ownerAgentId)) {
      problems.push(`source.ownerAgentId references unknown agent ${ownerAgentId}`);
    } else if (!String(unitId).startsWith(`${ownerAgentId}U`)) {
      problems.push(`source.unitId ${unitId} does not belong to ${ownerAgentId}`);
    } else {
      const versions = dataset.states.flatMap((state) =>
        state.agents
          .filter((agent) => agent.agent_id === ownerAgentId)
          .flatMap((agent) => [...agent.units, ...(agent.snapshot_units ?? [])])
          .filter(
            (unit) => unit.unit_id.replace(/^S\d+(?=A\d+U)/, "") === unitId,
          ),
      );
      if (versions.length === 0) {
        problems.push(`source.unitId ${unitId} is absent from ${ownerAgentId}'s states`);
      } else if (!versions.some((unit) => matchesContextUnitSource(source, unit, dataset))) {
        problems.push(
          `source.content and source.rawRef do not jointly match a complete observed input realization of ${unitId}`,
        );
      }
    }
  }

  const temporalQueries = rule.temporalScope.type === "point"
    ? [rule.temporalScope.query]
    : [
        rule.temporalScope.startQuery,
        rule.temporalScope.checkpointQuery,
        rule.temporalScope.end.type === "boundary"
          ? rule.temporalScope.end.query
          : undefined,
      ];
  temporalQueries.forEach((query) => {
    if (!query) return;
    for (const match of query.matchAll(/\bO\d+\b/g)) {
      if (!operationIds.has(match[0])) {
        problems.push(`temporalScope references unknown operation ${match[0]}`);
      }
    }
  });
  return problems;
};

/**
 * Define a code-authored rule and fail immediately when its semantic invariants
 * are invalid. This complements TypeScript's compile-time checks. A future JSON
 * sidecar loader will still need a full unknown-to-DiagnosticRule parser.
 */
export const defineDiagnosticRule = (
  rule: DiagnosticRule,
): DiagnosticRule => {
  const problems = validateDiagnosticRule(rule);
  if (problems.length > 0) {
    throw new Error(
      `Invalid diagnostic rule ${rule.ruleId}: ${problems.join("; ")}`,
    );
  }
  return rule;
};
