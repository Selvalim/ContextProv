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
  .object({ groups: z.array(redundancyGroupSchema).readonly() })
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

type JsonObject = Record<string, unknown>;

const isJsonObject = (value: unknown): value is JsonObject =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const CODEX_SCHEMA_LIMITS = {
  objectProperties: 5_000,
  objectDepth: 10,
  stringCharacters: 120_000,
} as const;

const CODEX_SCHEMA_KEYWORDS = new Set([
  "$defs",
  "$ref",
  "additionalProperties",
  "anyOf",
  "const",
  "description",
  "enum",
  "format",
  "items",
  "maxItems",
  "maxLength",
  "maximum",
  "minItems",
  "minLength",
  "minimum",
  "multipleOf",
  "pattern",
  "properties",
  "required",
  "type",
]);

export class CodexOutputSchemaError extends Error {
  constructor(path: string, message: string) {
    super(`${path}: ${message}`);
    this.name = "CodexOutputSchemaError";
  }
}

const codexSchemaPath = (path: string, key: string) =>
  /^[A-Za-z_$][A-Za-z0-9_$-]*$/.test(key)
    ? `${path}.${key}`
    : `${path}[${JSON.stringify(key)}]`;

/** Convert Zod's JSON Schema dialect into the strict Codex subset. */
const normalizeCodexSchema = (value: unknown, path = "$"): unknown => {
  if (Array.isArray(value)) {
    return value.map((item, index) =>
      normalizeCodexSchema(item, `${path}[${index}]`),
    );
  }
  if (!isJsonObject(value)) return value;

  const normalized: JsonObject = {};
  for (const [key, child] of Object.entries(value)) {
    if (key === "$schema" || key === "readOnly") continue;
    if (key === "oneOf") {
      if ("anyOf" in value) {
        throw new CodexOutputSchemaError(
          path,
          "cannot contain both oneOf and anyOf",
        );
      }
      normalized.anyOf = normalizeCodexSchema(child, `${path}.anyOf`);
      continue;
    }
    normalized[key] = normalizeCodexSchema(
      child,
      codexSchemaPath(path, key),
    );
  }
  return normalized;
};

const decodeJsonPointerSegment = (value: string) =>
  value.replaceAll("~1", "/").replaceAll("~0", "~");

const resolveLocalDefinition = (
  root: JsonObject,
  reference: string,
): unknown => {
  if (!reference.startsWith("#/$defs/")) return undefined;
  const name = decodeJsonPointerSegment(reference.slice("#/$defs/".length));
  const definitions = root.$defs;
  return isJsonObject(definitions) ? definitions[name] : undefined;
};

/**
 * Fail locally when a schema cannot be accepted by Codex Structured Outputs.
 * This validator intentionally covers only the documented dialect used by the
 * diagnosis proposal schemas rather than pretending to implement JSON Schema.
 */
export const assertCodexOutputSchema = (schema: unknown): JsonObject => {
  if (!isJsonObject(schema)) {
    throw new CodexOutputSchemaError("$", "must be an object schema");
  }
  if (schema.type !== "object" || "anyOf" in schema) {
    throw new CodexOutputSchemaError(
      "$",
      "root must have type object and cannot use anyOf",
    );
  }

  let propertyCount = 0;
  let stringCharacters = 0;
  let maximumObjectDepth = 0;
  const countedNodes = new Set<object>();

  const visit = (
    value: unknown,
    path: string,
    objectDepth: number,
    resolvingReferences: ReadonlySet<string>,
  ): void => {
    if (Array.isArray(value)) {
      value.forEach((item, index) =>
        visit(item, `${path}[${index}]`, objectDepth, resolvingReferences),
      );
      return;
    }
    if (!isJsonObject(value)) return;

    for (const key of Object.keys(value)) {
      if (!CODEX_SCHEMA_KEYWORDS.has(key)) {
        throw new CodexOutputSchemaError(
          codexSchemaPath(path, key),
          "uses an unsupported Structured Outputs keyword",
        );
      }
    }

    const currentObjectDepth = value.type === "object"
      ? objectDepth + 1
      : objectDepth;
    maximumObjectDepth = Math.max(maximumObjectDepth, currentObjectDepth);

    if (value.type === "object") {
      if (!isJsonObject(value.properties)) {
        throw new CodexOutputSchemaError(
          `${path}.properties`,
          "object schemas require properties",
        );
      }
      if (value.additionalProperties !== false) {
        throw new CodexOutputSchemaError(
          `${path}.additionalProperties`,
          "object schemas require additionalProperties: false",
        );
      }
      const propertyNames = Object.keys(value.properties);
      if (
        !Array.isArray(value.required) ||
        value.required.some((entry) => typeof entry !== "string")
      ) {
        throw new CodexOutputSchemaError(
          `${path}.required`,
          "must list every object property",
        );
      }
      const required = value.required as string[];
      if (
        required.length !== propertyNames.length ||
        new Set(required).size !== required.length ||
        propertyNames.some((name) => !required.includes(name))
      ) {
        throw new CodexOutputSchemaError(
          `${path}.required`,
          `must contain exactly ${propertyNames.join(", ") || "the empty property set"}`,
        );
      }
      if (!countedNodes.has(value)) {
        countedNodes.add(value);
        propertyCount += propertyNames.length;
        stringCharacters += propertyNames.join("").length;
      }
    }

    if (isJsonObject(value.$defs)) {
      if (!countedNodes.has(value.$defs)) {
        countedNodes.add(value.$defs);
        stringCharacters += Object.keys(value.$defs).join("").length;
      }
    }
    if (Array.isArray(value.enum) && !countedNodes.has(value.enum)) {
      countedNodes.add(value.enum);
      stringCharacters += value.enum
        .filter((entry): entry is string => typeof entry === "string")
        .join("").length;
    }
    if (typeof value.const === "string") stringCharacters += value.const.length;

    if (typeof value.$ref === "string") {
      const target = resolveLocalDefinition(schema, value.$ref);
      if (target === undefined) {
        throw new CodexOutputSchemaError(
          `${path}.$ref`,
          `does not resolve: ${value.$ref}`,
        );
      }
      if (!resolvingReferences.has(value.$ref)) {
        visit(
          target,
          `${path}.$ref(${value.$ref})`,
          objectDepth,
          new Set([...resolvingReferences, value.$ref]),
        );
      }
    }

    if (isJsonObject(value.properties)) {
      Object.entries(value.properties).forEach(([name, child]) =>
        visit(
          child,
          codexSchemaPath(`${path}.properties`, name),
          currentObjectDepth,
          resolvingReferences,
        ),
      );
    }
    if (isJsonObject(value.$defs)) {
      Object.entries(value.$defs).forEach(([name, child]) =>
        visit(
          child,
          codexSchemaPath(`${path}.$defs`, name),
          0,
          resolvingReferences,
        ),
      );
    }
    if ("items" in value) {
      visit(value.items, `${path}.items`, currentObjectDepth, resolvingReferences);
    }
    if (Array.isArray(value.anyOf)) {
      value.anyOf.forEach((child, index) =>
        visit(
          child,
          `${path}.anyOf[${index}]`,
          currentObjectDepth,
          resolvingReferences,
        ),
      );
    }
  };

  visit(schema, "$", 0, new Set());
  if (propertyCount > CODEX_SCHEMA_LIMITS.objectProperties) {
    throw new CodexOutputSchemaError(
      "$",
      `contains ${propertyCount} object properties; maximum is ${CODEX_SCHEMA_LIMITS.objectProperties}`,
    );
  }
  if (maximumObjectDepth > CODEX_SCHEMA_LIMITS.objectDepth) {
    throw new CodexOutputSchemaError(
      "$",
      `has object depth ${maximumObjectDepth}; maximum is ${CODEX_SCHEMA_LIMITS.objectDepth}`,
    );
  }
  if (stringCharacters > CODEX_SCHEMA_LIMITS.stringCharacters) {
    throw new CodexOutputSchemaError(
      "$",
      `contains ${stringCharacters} schema string characters; maximum is ${CODEX_SCHEMA_LIMITS.stringCharacters}`,
    );
  }
  return schema;
};

const freezeSchema = (value: unknown): void => {
  if (!value || typeof value !== "object" || Object.isFrozen(value)) return;
  Object.values(value).forEach(freezeSchema);
  Object.freeze(value);
};

const codexOutputSchemaCache = new WeakMap<z.ZodType, JsonObject>();

/** JSON Schema uses the pre-transform wire form, so branded IDs remain strings. */
export const toCodexOutputSchema = (schema: z.ZodType): JsonObject => {
  const cached = codexOutputSchemaCache.get(schema);
  if (cached) return cached;
  const generated = z.toJSONSchema(schema, {
    io: "input",
    reused: "ref",
    unrepresentable: "throw",
  });
  const converted = assertCodexOutputSchema(normalizeCodexSchema(generated));
  freezeSchema(converted);
  codexOutputSchemaCache.set(schema, converted);
  return converted;
};

/** Validate every model-facing contract before accepting HTTP traffic. */
export const preflightDiagnosisCodexOutputSchemas = (): void => {
  toCodexOutputSchema(diagnosticRuleProposalSchema);
  (Object.keys(evaluationProposalSchemas) as DiagnosticConcern[]).forEach(
    (concern) => toCodexOutputSchema(evaluationProposalSchemas[concern]),
  );
};

type Assert<T extends true> = T;
type RuleSchemaToDomain = Assert<
  z.output<typeof diagnosticRuleSchema> extends DiagnosticRule ? true : false
>;
type RuleDomainToSchema = Assert<
  DiagnosticRule extends z.output<typeof diagnosticRuleSchema> ? true : false
>;
type EvaluationSchemaToDomain = Assert<
  z.output<typeof diagnosticEvaluationSchema> extends DiagnosticEvaluation
    ? true
    : false
>;
type EvaluationDomainToSchema = Assert<
  DiagnosticEvaluation extends z.output<typeof diagnosticEvaluationSchema>
    ? true
    : false
>;

// Keep the bidirectional checks live without emitting runtime code.
export type DiagnosisWireSchemaParity = [
  RuleSchemaToDomain,
  RuleDomainToSchema,
  EvaluationSchemaToDomain,
  EvaluationDomainToSchema,
];
