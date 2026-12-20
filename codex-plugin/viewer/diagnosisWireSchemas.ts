import { z } from "zod";
import {
  parseAgentId,
  parseDiagnosticRuleId,
  parseLocalContextUnitId,
  parseOperationId,
  type DiagnosticConcern,
  type DiagnosticRule,
} from "./diagnosisTypes";
import type { DiagnosticEvaluation } from "./diagnosisEvaluationTypes";

const nonEmptyText = z.string().min(1);
const agentIdSchema = z.string().regex(/^A\d+$/).transform(parseAgentId);
const operationIdSchema = z.string().regex(/^O\d+$/).transform(parseOperationId);
const localContextUnitIdSchema = z
  .string()
  .regex(/^A\d+U\d+$/)
  .transform(parseLocalContextUnitId);
const diagnosticRuleIdSchema = z
  .string()
  .regex(/^[A-Za-z][A-Za-z0-9._:-]*$/)
  .transform(parseDiagnosticRuleId);

const contextRoleSchema = z.enum([
  "c_goal",
  "c_instr",
  "c_tools",
  "c_know",
  "c_artifact",
  "c_state",
  "c_mem",
]);

const diagnosticMatcherSchema = z
  .object({
    type: z.enum(["similarity", "reasoning"]),
    query: nonEmptyText,
    roles: z.array(contextRoleSchema).readonly(),
  })
  .strict();

const diagnosticLocationScopeSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("global_information_pool") }).strict(),
  z
    .object({
      type: z.literal("agent_information_pools"),
      agentIds: z.array(agentIdSchema).readonly(),
    })
    .strict(),
  z.object({ type: z.literal("operation_input") }).strict(),
]);

const diagnosticTemporalScopeSchema = z.discriminatedUnion("type", [
  z
    .object({
      type: z.literal("point"),
      query: nonEmptyText,
    })
    .strict(),
  z
    .object({
      type: z.literal("persistent"),
      startQuery: nonEmptyText,
      checkpointQuery: nonEmptyText,
      end: z.discriminatedUnion("type", [
        z
          .object({
            type: z.literal("boundary"),
            query: nonEmptyText,
          })
          .strict(),
        z.object({ type: z.literal("trace_end") }).strict(),
      ]),
    })
    .strict(),
]);

const diagnosticRuleSourceSchema = z.discriminatedUnion("type", [
  z
    .object({
      type: z.literal("context_unit"),
      authority: z.enum(["harness", "user"]),
      unitId: localContextUnitIdSchema,
      ownerAgentId: agentIdSchema,
      rawRef: z.string().optional(),
      content: nonEmptyText,
    })
    .strict(),
  z
    .object({
      type: z.literal("document"),
      authority: z.enum(["scenario_spec", "system_policy"]),
      reference: nonEmptyText,
      content: nonEmptyText,
    })
    .strict(),
  z
    .object({
      type: z.literal("built_in"),
      authority: z.literal("default_policy"),
      name: nonEmptyText,
      content: nonEmptyText,
    })
    .strict(),
  z
    .object({
      type: z.literal("analyst"),
      authority: z.literal("analyst"),
      reference: nonEmptyText.optional(),
      content: nonEmptyText,
    })
    .strict(),
]);

const diagnosticRuleSemanticFields = {
  concern: z.enum([
    "should_have",
    "should_not_have",
    "should_be_preserved",
    "should_not_be_redundant",
    "should_not_contradict",
  ]),
  matcher: diagnosticMatcherSchema,
  locationScopes: z.array(diagnosticLocationScopeSchema).readonly(),
  temporalScope: diagnosticTemporalScopeSchema,
  statement: nonEmptyText,
  rationale: nonEmptyText,
} as const;

/** Strict wire schema for one canonical serialized diagnostic rule. */
export const diagnosticRuleSchema = z
  .object({
    ruleId: diagnosticRuleIdSchema,
    localEvidence: z.literal("reconstructed").optional(),
    ...diagnosticRuleSemanticFields,
    source: diagnosticRuleSourceSchema,
  })
  .strict();

/** Model-facing rule shape. Identity and authority are added by the backend. */
export const diagnosticRuleProposalSchema = z
  .object(diagnosticRuleSemanticFields)
  .strict();

export type DiagnosticRuleProposal = z.infer<
  typeof diagnosticRuleProposalSchema
>;

const operationInputPoolSchema = z
  .object({
    type: z.literal("operation_input"),
    operationId: operationIdSchema,
    agentId: agentIdSchema,
  })
  .strict();

const resolvedInformationPoolSchema = z.discriminatedUnion("type", [
  z
    .object({
      type: z.literal("global_information_pool"),
      operationId: operationIdSchema,
      stateId: nonEmptyText,
    })
    .strict(),
  z
    .object({
      type: z.literal("agent_information_pool"),
      operationId: operationIdSchema,
      stateId: nonEmptyText,
      agentId: agentIdSchema,
    })
    .strict(),
  operationInputPoolSchema,
]);

const diagnosticAgentUnitRefSchema = z
  .object({
    type: z.literal("agent_unit"),
    unitId: localContextUnitIdSchema,
    agentId: agentIdSchema,
  })
  .strict();

const diagnosticUnitRefSchema = z.discriminatedUnion("type", [
  z
    .object({
      type: z.literal("global_unit"),
      unitId: nonEmptyText,
    })
    .strict(),
  diagnosticAgentUnitRefSchema,
  z
    .object({
      type: z.literal("input_unit"),
      unitId: nonEmptyText,
      operationId: operationIdSchema,
    })
    .strict(),
]);

const resolvedDiagnosticBoundarySchema = z
  .object({
    operationId: operationIdSchema,
    locations: z.array(resolvedInformationPoolSchema).readonly(),
    explanation: nonEmptyText,
  })
  .strict();

const resolvedDiagnosticTemporalScopeSchema = z.discriminatedUnion("type", [
  z
    .object({
      type: z.literal("point"),
      coverage: z.enum(["complete", "partial"]),
      boundaries: z.array(resolvedDiagnosticBoundarySchema).readonly(),
    })
    .strict(),
  z
    .object({
      type: z.literal("persistent"),
      coverage: z.enum(["complete", "partial"]),
      startOperationId: operationIdSchema.nullable(),
      end: z
        .discriminatedUnion("type", [
          z
            .object({
              type: z.literal("boundary"),
              operationId: operationIdSchema,
            })
            .strict(),
          z
            .object({
              type: z.literal("trace_end"),
              operationId: operationIdSchema,
            })
            .strict(),
        ])
        .nullable(),
      checkpoints: z.array(resolvedDiagnosticBoundarySchema).readonly(),
      explanation: nonEmptyText,
    })
    .strict(),
]);

const diagnosticScopeResolutionFailureSchema = z.discriminatedUnion("type", [
  z
    .object({
      type: z.literal("temporal_scope"),
      explanation: nonEmptyText,
    })
    .strict(),
  z
    .object({
      type: z.literal("agent_information_pool"),
      operationId: operationIdSchema,
      agentId: agentIdSchema,
      explanation: nonEmptyText,
    })
    .strict(),
]);

const diagnosticUnitObservationSchema = z
  .object({
    unit: diagnosticUnitRefSchema,
    pool: resolvedInformationPoolSchema,
  })
  .strict();

const operationRefSchema = z
  .object({
    operationId: operationIdSchema,
    agentId: agentIdSchema,
  })
  .strict();

const diagnosticUnitMatchSchema = z
  .object({
    unit: diagnosticUnitRefSchema,
    observedAt: z.array(resolvedInformationPoolSchema).readonly(),
    explanation: nonEmptyText,
  })
  .strict();

const diagnosticLocationTrackSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("global_information_pool") }).strict(),
  z
    .object({
      type: z.literal("agent_information_pool"),
      agentId: agentIdSchema,
    })
    .strict(),
  z
    .object({
      type: z.literal("operation_input"),
      agentId: agentIdSchema,
    })
    .strict(),
]);

const diagnosticMissingObservationSchema = z
  .object({
    pool: resolvedInformationPoolSchema,
    explanation: nonEmptyText,
  })
  .strict();

const diagnosticMissingEpisodeTerminationSchema = z.discriminatedUnion(
  "type",
  [
    z
      .object({
        type: z.literal("recovered"),
        at: resolvedInformationPoolSchema,
      })
      .strict(),
    z.object({ type: z.literal("unrecovered_at_scope_end") }).strict(),
    z
      .object({
        type: z.literal("unknown"),
        explanation: nonEmptyText,
      })
      .strict(),
  ],
);

const shouldHaveMissingEpisodeSchema = z
  .object({
    track: diagnosticLocationTrackSchema,
    missingAt: z.array(diagnosticMissingObservationSchema).readonly(),
    termination: diagnosticMissingEpisodeTerminationSchema,
    explanation: nonEmptyText,
  })
  .strict();

const shouldHaveResultSchema = z.discriminatedUnion("type", [
  z
    .object({
      type: z.literal("point"),
      matches: z.array(diagnosticUnitMatchSchema).readonly(),
      unknownAt: z.array(diagnosticMissingObservationSchema).readonly(),
      missingAt: z.array(diagnosticMissingObservationSchema).readonly(),
    })
    .strict(),
  z
    .object({
      type: z.literal("persistent"),
      matches: z.array(diagnosticUnitMatchSchema).readonly(),
      unknownAt: z.array(diagnosticMissingObservationSchema).readonly(),
      missingEpisodes: z.array(shouldHaveMissingEpisodeSchema).readonly(),
    })
    .strict(),
]);

const shouldNotHaveResultSchema = z
  .object({
    occurrences: z
      .array(
        z
          .object({
            unit: diagnosticUnitRefSchema,
            observedAt: z.array(resolvedInformationPoolSchema).readonly(),
            relatedOperations: z.array(operationRefSchema).readonly(),
            explanation: nonEmptyText,
          })
          .strict(),
      )
      .readonly(),
  })
  .strict();

const preservationResultSchema = z
  .object({
    comparisons: z
      .array(
        z
          .object({
            before: diagnosticUnitObservationSchema,
            after: diagnosticUnitObservationSchema.optional(),
            transitionOperationId: operationIdSchema.optional(),
            outcome: z.enum(["preserved", "distorted", "removed", "unknown"]),
            explanation: nonEmptyText,
          })
          .strict(),
      )
      .readonly(),
  })
  .strict();

/**
 * Codex Structured Outputs requires every object property to be required. The
 * model therefore emits explicit nulls for the two optional preservation
 * fields; this transform restores the canonical omission-based domain shape.
 */
const preservationProposalResultSchema = z
  .object({
    comparisons: z
      .array(
        z
          .object({
            before: diagnosticUnitObservationSchema,
            after: diagnosticUnitObservationSchema.nullable(),
            transitionOperationId: operationIdSchema.nullable(),
            outcome: z.enum(["preserved", "distorted", "removed", "unknown"]),
            explanation: nonEmptyText,
          })
          .strict()
          .transform(
            ({ after, transitionOperationId, ...comparison }) => ({
              ...comparison,
              ...(after === null ? {} : { after }),
              ...(transitionOperationId === null
                ? {}
                : { transitionOperationId }),
            }),
          ),
      )
      .readonly(),
  })
  .strict();

const redundancyGroupFields = {
  groupId: nonEmptyText,
  explanation: nonEmptyText,
} as const;

/**
 * Keep the pool/evidence relationship in the schema itself so Codex Structured
 * Outputs enforces it too. Dataset-bound validation, not this wire schema,
 * proves direct membership and distinct physical input positions.
 */
const redundancyGroupSchema = z.union([
  z
    .object({
      ...redundancyGroupFields,
      pool: resolvedInformationPoolSchema,
      evidence: z
        .object({
          type: z.literal("distinct_units"),
          units: z.array(diagnosticUnitRefSchema).min(2).readonly(),
        })
        .strict(),
    })
    .strict(),
  z
    .object({
      ...redundancyGroupFields,
      pool: operationInputPoolSchema,
      evidence: z
        .object({
          type: z.literal("input_occurrences"),
          occurrences: z
            .array(
              z
                .object({
                  occurrenceId: nonEmptyText,
                  unit: diagnosticAgentUnitRefSchema,
                })
                .strict(),
            )
            .min(2)
            .readonly(),
        })
        .strict(),
    })
    .strict(),
]);

const redundancyResultSchema = z
  .object({
    groups: z.array(redundancyGroupSchema).readonly(),
    reviews: z.array(z.object({
      checkpoint: operationIdSchema,
      ids: z.array(nonEmptyText).min(2).readonly(),
      operationIds: z.array(operationIdSchema).readonly(),
      source: z.enum(["same", "independent", "unknown"]),
      conditions: z.enum(["same", "changed", "unknown"]),
      gain: z.enum(["none", "verification", "reminder", "qualification", "unknown"]),
      explanation: nonEmptyText,
    }).strict()).readonly().optional(),
  })
  .strict();

const contradictionResultSchema = z
  .object({
    conflicts: z
      .array(
        z
          .object({
            conflictId: nonEmptyText,
            pool: resolvedInformationPoolSchema,
            units: z.array(diagnosticUnitRefSchema).readonly(),
            explanation: nonEmptyText,
          })
          .strict(),
      )
      .readonly(),
  })
  .strict();

const evaluationCommonFields = {
  evaluationId: nonEmptyText,
  ruleId: diagnosticRuleIdSchema,
  verdict: z.enum(["pass", "issue", "unknown"]),
  resolvedTemporalScope: resolvedDiagnosticTemporalScopeSchema,
  scopeResolutionFailures: z
    .array(diagnosticScopeResolutionFailureSchema)
    .readonly(),
  supportingEvidence: z.array(diagnosticUnitMatchSchema).readonly(),
  summary: nonEmptyText,
  explanation: nonEmptyText,
  limitations: z.array(nonEmptyText).readonly(),
} as const;

const shouldHaveEvaluationSchema = z
  .object({
    ...evaluationCommonFields,
    concern: z.literal("should_have"),
    result: shouldHaveResultSchema,
  })
  .strict();
const shouldNotHaveEvaluationSchema = z
  .object({
    ...evaluationCommonFields,
    concern: z.literal("should_not_have"),
    result: shouldNotHaveResultSchema,
  })
  .strict();
const preservationEvaluationSchema = z
  .object({
    ...evaluationCommonFields,
    concern: z.literal("should_be_preserved"),
    result: preservationResultSchema,
  })
  .strict();
const redundancyEvaluationSchema = z
  .object({
    ...evaluationCommonFields,
    concern: z.literal("should_not_be_redundant"),
    result: redundancyResultSchema,
  })
  .strict();
const contradictionEvaluationSchema = z
  .object({
    ...evaluationCommonFields,
    concern: z.literal("should_not_contradict"),
    result: contradictionResultSchema,
  })
  .strict();

/** Strict concern-discriminated schema for canonical evaluation JSON. */
export const diagnosticEvaluationSchema = z.discriminatedUnion("concern", [
  shouldHaveEvaluationSchema,
  shouldNotHaveEvaluationSchema,
  preservationEvaluationSchema,
  redundancyEvaluationSchema,
  contradictionEvaluationSchema,
]);

const proposalCommonFields = {
  verdict: evaluationCommonFields.verdict,
  resolvedTemporalScope: evaluationCommonFields.resolvedTemporalScope,
  scopeResolutionFailures: evaluationCommonFields.scopeResolutionFailures,
  supportingEvidence: evaluationCommonFields.supportingEvidence,
  summary: evaluationCommonFields.summary,
  explanation: evaluationCommonFields.explanation,
  limitations: evaluationCommonFields.limitations,
} as const;

const evaluationProposalSchemas = {
  should_have: z
    .object({ ...proposalCommonFields, result: shouldHaveResultSchema })
    .strict(),
  should_not_have: z
    .object({ ...proposalCommonFields, result: shouldNotHaveResultSchema })
    .strict(),
  should_be_preserved: z
    .object({
      ...proposalCommonFields,
      result: preservationProposalResultSchema,
    })
    .strict(),
  should_not_be_redundant: z
    .object({ ...proposalCommonFields, result: redundancyResultSchema })
    .strict(),
  should_not_contradict: z
    .object({ ...proposalCommonFields, result: contradictionResultSchema })
    .strict(),
} as const;

/** Model-facing evaluation shape. The backend binds identity and concern. */
export const diagnosticEvaluationProposalSchemaForConcern = (
  concern: DiagnosticConcern,
) => evaluationProposalSchemas[concern];

/** Strict external JSON boundaries; wrapper objects and unknown keys fail. */
export const diagnosticRuleArraySchema = z.array(diagnosticRuleSchema).readonly();
export const diagnosticEvaluationArraySchema = z
  .array(diagnosticEvaluationSchema)
  .readonly();

export const parseDiagnosticRule = (value: unknown): DiagnosticRule =>
  diagnosticRuleSchema.parse(value);
export const parseDiagnosticRules = (
  value: unknown,
): readonly DiagnosticRule[] => diagnosticRuleArraySchema.parse(value);
export const parseDiagnosticEvaluation = (
  value: unknown,
): DiagnosticEvaluation => diagnosticEvaluationSchema.parse(value);
export const parseDiagnosticEvaluations = (
  value: unknown,
): readonly DiagnosticEvaluation[] => diagnosticEvaluationArraySchema.parse(value);
