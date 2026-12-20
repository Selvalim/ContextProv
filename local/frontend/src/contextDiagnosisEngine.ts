import type {
  ContextRole,
  LocalContextUnit,
  ProvenanceDataset,
} from "./provenanceTypes";
import {
  defineDiagnosticRule,
  parseAgentId,
  parseDiagnosticRuleId,
  parseLocalContextUnitId,
  type DiagnosticConcern,
  type DiagnosticLocationScope,
  type DiagnosticRule,
} from "./diagnosisTypes";

export type DiagnosticSeverity = "high" | "medium" | "low";
export type DiagnosticEvidenceStage =
  | "source"
  | "global"
  | "local"
  | "input"
  | "finding";

export interface DiagnosticEvidenceNode {
  nodeId: string;
  stage: DiagnosticEvidenceStage;
  label: string;
  detail: string;
  role?: ContextRole;
  ownerId?: string;
  stateId?: string;
  operationId?: string;
  status: "source" | "present" | "missing" | "suspect" | "changed";
}

export interface DiagnosticEvidenceLink {
  sourceNodeId: string;
  targetNodeId: string;
  relation: string;
  suspicious?: boolean;
}

export interface DiagnosticFinding {
  findingId: string;
  ruleId: string;
  concern: DiagnosticConcern;
  severity: DiagnosticSeverity;
  confidence: number;
  title: string;
  explanation: string;
  recommendation: string;
  operationIds: string[];
  agentIds: string[];
  evidenceNodes: DiagnosticEvidenceNode[];
  evidenceLinks: DiagnosticEvidenceLink[];
}

export interface ContextDiagnosisResult {
  rules: DiagnosticRule[];
  findings: DiagnosticFinding[];
  findingsByRuleId: Map<string, DiagnosticFinding[]>;
}

const EXTRACTABLE_KINDS = new Set([
  "goal",
  "requirement",
  "files_allowed",
  "files_forbidden",
  "role",
  "collab",
  "deliverable",
  "dependency",
]);

const stableLocalId = (id: string) => id.replace(/^S\d+(?=A\d+U)/, "");

const compact = (value: string, limit = 118) => {
  const normalized = value.replace(/\s+/g, " ").trim();
  return normalized.length > limit
    ? `${normalized.slice(0, limit - 1).trimEnd()}…`
    : normalized;
};

const extractForbiddenQuery = (value: string) => {
  const normalized = value.replace(/\s+/g, " ").trim();
  const match = normalized.match(
    /(?:must|should|may|can)\s+not\s+(.+)|(?:never|do not)\s+(.+)/i,
  );
  return compact(match?.[1] ?? match?.[2] ?? normalized, 180);
};

const unique = <T,>(values: readonly T[]) => Array.from(new Set(values));

const agentIdsMentionedBy = (data: ProvenanceDataset, content: string) => {
  const normalized = content.toLowerCase();
  if (/\b(?:the team|all agents|every agent|workers)\b/.test(normalized)) {
    return data.description.agents.map((agent) => agent.agent_id);
  }
  const matches = data.description.agents.flatMap((agent) => {
    const labels = unique([
      agent.agent_type,
      agent.description.split("/").filter(Boolean).at(-1) ?? "",
      agent.description,
    ]).filter(Boolean);
    const positions = labels.flatMap((label) => {
      const candidate = label.toLowerCase();
      const expression =
        candidate === "/root"
          ? /(^|\s)\/root(?:\s|$)/
          : new RegExp(
              `\\b${candidate.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`,
            );
      const match = expression.exec(normalized);
      return match ? [match.index] : [];
    });
    return positions.length
      ? [{ agentId: agent.agent_id, position: Math.min(...positions) }]
      : [];
  });
  const firstPosition = Math.min(...matches.map((match) => match.position));
  return unique(
    matches
      .filter((match) => match.position === firstPosition)
      .map((match) => match.agentId),
  );
};

const agentInformationPoolScope = (
  agentIds: readonly string[],
): DiagnosticLocationScope => ({
  type: "agent_information_pools",
  agentIds: agentIds.map(parseAgentId),
});

export const extractDefaultDiagnosticRules = (
  data: ProvenanceDataset,
): DiagnosticRule[] => {
  const candidates = new Map<
    string,
    { unit: LocalContextUnit; ownerAgentId: string; firstStateIndex: number }
  >();
  data.states.forEach((state) => {
    state.agents.forEach((agentState) => {
      [...(agentState.snapshot_units ?? []), ...agentState.units].forEach(
        (unit) => {
          const origin = unit.origin?.source_type?.toLowerCase();
          if (
            (origin === "harness" || origin === "user") &&
            (unit.role === "c_goal" || unit.role === "c_instr") &&
            EXTRACTABLE_KINDS.has(unit.kind)
          ) {
            const stableId = stableLocalId(unit.unit_id);
            const existing = candidates.get(stableId);
            if (!existing || state.state_index < existing.firstStateIndex) {
              candidates.set(stableId, {
                unit,
                ownerAgentId: agentState.agent_id,
                firstStateIndex: state.state_index,
              });
            }
          }
        },
      );
    });
  });

  const rules: DiagnosticRule[] = [];
  Array.from(candidates)
    .sort(([a], [b]) => a.localeCompare(b, undefined, { numeric: true }))
    .forEach(([stableId, { unit, ownerAgentId }], index) => {
      const mentionedAgentIds = agentIdsMentionedBy(data, unit.content);
      const agentIds =
        mentionedAgentIds.length > 0
          ? mentionedAgentIds
          : unit.role === "c_instr"
            ? [ownerAgentId]
            : [];
      const locationScopes: DiagnosticLocationScope[] =
        agentIds.length > 0
          ? [agentInformationPoolScope(agentIds), { type: "operation_input" }]
          : [{ type: "global_information_pool" }];
      const originType = unit.origin?.source_type ?? "trace";
      const targetUnitId = parseLocalContextUnitId(stableId);
      const typedOwnerAgentId = parseAgentId(ownerAgentId);
      const authority = originType === "user" ? "user" : "harness";
      rules.push(defineDiagnosticRule({
        ruleId: parseDiagnosticRuleId(`R${String(index).padStart(2, "0")}`),
        matcher: {
          type: "similarity",
          query: unit.content,
          roles: [unit.role],
        },
        locationScopes,
        temporalScope: {
          type: "persistent",
          startQuery: agentIds.length > 0
            ? "first operation by a scoped agent"
            : "first operation in the run",
          checkpointQuery: agentIds.length > 0
            ? "operations by scoped agents"
            : "full run",
          end: { type: "trace_end" },
        },
        concern: "should_have",
        statement: unit.content,
        rationale: `Explicit ${originType} ${unit.kind} should be available where it is needed.`,
        source: {
          type: "context_unit",
          authority,
          unitId: targetUnitId,
          ownerAgentId: typedOwnerAgentId,
          rawRef: unit.origin?.raw_ref,
          content: unit.content,
        },
      }));

      const declaresForbiddenInformation =
        unit.kind === "files_forbidden" ||
        /\b(?:must|should|may|can)\s+not\s+(?:read|inspect|access|receive|include|use)\b/i.test(
          unit.content,
        ) ||
        /\b(?:never|do not)\s+(?:read|inspect|access|receive|include|use)\b/i.test(
          unit.content,
        );
      if (declaresForbiddenInformation) {
        const forbiddenQuery = extractForbiddenQuery(unit.content);
        const forbiddenAgentIds =
          agentIds.length > 0
            ? agentIds
            : data.description.agents.map((agent) => agent.agent_id);
        rules.push(defineDiagnosticRule({
          ruleId: parseDiagnosticRuleId(
            `R${String(index).padStart(2, "0")}N`,
          ),
          matcher: {
            type: "similarity",
            query: forbiddenQuery,
            roles: ["c_know", "c_artifact"],
          },
          locationScopes: [
            agentInformationPoolScope(forbiddenAgentIds),
            { type: "operation_input" },
          ],
          temporalScope: {
            type: "persistent",
            startQuery: "first resource-access operation by a scoped agent",
            checkpointQuery: "resource access by scoped agents",
            end: { type: "trace_end" },
          },
          concern: "should_not_have",
          statement: `${forbiddenQuery} should not enter the scoped workspace or operation input.`,
          rationale:
            "Negative constraints concern accessed resources and acquired knowledge, not the constraint sentence itself.",
          source: {
            type: "context_unit",
            authority,
            unitId: targetUnitId,
            ownerAgentId: typedOwnerAgentId,
            rawRef: unit.origin?.raw_ref,
            content: unit.content,
          },
        }));
      }
    });

  const allAgentIds = data.description.agents.map((agent) => agent.agent_id);
  rules.push(
    defineDiagnosticRule({
      ruleId: parseDiagnosticRuleId("D-PRESERVE"),
      matcher: {
        type: "similarity",
        query: "harness and user constraints",
        roles: ["c_goal", "c_instr"],
      },
      locationScopes: [
        { type: "global_information_pool" },
        agentInformationPoolScope(allAgentIds),
        { type: "operation_input" },
      ],
      temporalScope: {
        type: "persistent",
        startQuery: "first operation in the run",
        checkpointQuery: "full run",
        end: { type: "trace_end" },
      },
      concern: "should_be_preserved",
      statement: "Harness and user goals/instructions should retain their meaning over time.",
      rationale: "Covers removal, distortion, and meaning loss across explicit unit lineage.",
      source: {
        type: "built_in",
        authority: "default_policy",
        name: "constraint-integrity",
        content: "Integrity rule over all extracted constraints",
      },
    }),
    defineDiagnosticRule({
      ruleId: parseDiagnosticRuleId("D-REDUNDANCY"),
      matcher: {
        type: "similarity",
        query: "semantically duplicated information",
        roles: ["c_goal", "c_instr", "c_mem", "c_know", "c_artifact"],
      },
      locationScopes: [
        agentInformationPoolScope(allAgentIds),
        { type: "operation_input" },
      ],
      temporalScope: {
        type: "persistent",
        startQuery: "first model-call input in the run",
        checkpointQuery: "model-call inputs",
        end: { type: "trace_end" },
      },
      concern: "should_not_be_redundant",
      statement: "A model-visible context should not contain semantically redundant units.",
      rationale: "Applies to repeated same-role units at model-call boundaries.",
      source: {
        type: "built_in",
        authority: "default_policy",
        name: "context-economy",
        content: "Context composition rule",
      },
    }),
    defineDiagnosticRule({
      ruleId: parseDiagnosticRuleId("D-CONTRADICTION"),
      matcher: {
        type: "similarity",
        query: "conflicting goals or instructions",
        roles: ["c_goal", "c_instr"],
      },
      locationScopes: [
        agentInformationPoolScope(allAgentIds),
        { type: "operation_input" },
      ],
      temporalScope: {
        type: "persistent",
        startQuery: "first model-call input in the run",
        checkpointQuery: "model-call inputs",
        end: { type: "trace_end" },
      },
      concern: "should_not_contradict",
      statement: "A model-visible context should not contain contradictory goals or instructions.",
      rationale: "Applies to opposite-polarity statements with overlapping semantic subjects.",
      source: {
        type: "built_in",
        authority: "default_policy",
        name: "context-consistency",
        content: "Context composition rule",
      },
    }),
  );
  return rules;
};

export const runContextDiagnosis = (
  data: ProvenanceDataset,
): ContextDiagnosisResult => {
  const rules = extractDefaultDiagnosticRules(data);
  const findings: DiagnosticFinding[] = [];
  const findingsByRuleId = new Map<string, DiagnosticFinding[]>(
    rules.map((rule) => [rule.ruleId, []]),
  );
  return { rules, findings, findingsByRuleId };
};

export interface SemanticScreeningRequest {
  ruleId: string;
  query: string;
  candidates: Array<{ candidateId: string; content: string }>;
}

export interface SemanticScreeningResponse {
  ruleId: string;
  scores: Array<{ candidateId: string; score: number; explanation?: string }>;
}

/**
 * Optional API boundary for a future evaluator. Rules currently remain
 * descriptive until an evaluator resolves their temporal queries and produces
 * findings without mutating source provenance.
 */
export type DiagnosticSemanticScreeningApi = (
  request: SemanticScreeningRequest,
) => Promise<SemanticScreeningResponse>;

export const createHttpDiagnosticSemanticScreeningApi = (
  endpoint: string,
): DiagnosticSemanticScreeningApi =>
  async (request) => {
    const response = await fetch(endpoint, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(request),
    });
    if (!response.ok) {
      throw new Error(`Diagnostic screening API failed: HTTP ${response.status}`);
    }
    const result = (await response.json()) as SemanticScreeningResponse;
    if (result.ruleId !== request.ruleId || !Array.isArray(result.scores)) {
      throw new Error("Diagnostic screening API returned an invalid response");
    }
    return result;
  };
