import type {
  DiagnosticMissingObservation,
  DiagnosticMissingEpisodeTermination,
  DiagnosticUnitRef,
  ResolvedInformationPoolRef,
  ShouldHaveDiagnosticEvaluation,
} from "./diagnosisEvaluationTypes";
import type { DiagnosticDatasetIndex } from "./diagnosisEvaluationProvenance";
import type { ContextRole } from "./provenanceTypes";

export interface ShouldHaveFoundInformation {
  key: string;
  unit: DiagnosticUnitRef;
  role?: ContextRole;
  /** Exact content at the recorded observation, not the unit's latest version. */
  content?: string;
  observations: {
    pool: ResolvedInformationPoolRef;
    lane: "match" | "supporting";
    explanation: string;
  }[];
}

export interface ShouldHaveMissingGroup {
  key: string;
  agentId?: string;
  observations: readonly DiagnosticMissingObservation[];
  /**
   * Distinct temporal/location tracks retained inside this agent-level group.
   * A persistent local-pool track and operation-input track therefore share
   * one agent card without losing their individual episode boundaries.
   */
  episodes: readonly {
    key: string;
    observations: readonly DiagnosticMissingObservation[];
    termination?: DiagnosticMissingEpisodeTermination;
    explanation?: string;
  }[];
}

export const diagnosticPresenceUnitKey = (unit: DiagnosticUnitRef) =>
  `${unit.type}:${unit.type === "agent_unit" ? unit.agentId : unit.type === "input_unit" ? unit.operationId : ""}:${unit.unitId}`;

export const diagnosticPresencePoolKey = (pool: ResolvedInformationPoolRef) =>
  `${pool.type}:${pool.operationId}:${pool.type === "operation_input" ? "" : pool.stateId}:${pool.type === "global_information_pool" ? "" : pool.agentId}`;

const unitAtObservation = (
  unit: DiagnosticUnitRef,
  pool: ResolvedInformationPoolRef,
  index: DiagnosticDatasetIndex,
) => {
  const stateId = pool.type === "operation_input"
    ? index.operations.get(pool.operationId)?.before_state_id
    : pool.stateId;
  switch (unit.type) {
    case "agent_unit":
      // A projected observation still refers to the source agent unit; do not
      // replace its content with the whole operation input or another unit.
      return index.localByState.get(stateId ?? "")?.get(unit.agentId)
        ?.get(unit.unitId.replace(/^S\d+(?=A\d+U)/, ""));
    case "global_unit":
      return index.globalByState.get(stateId ?? "")
        ?.get(unit.unitId.replace(/^S\d+(?=GU)/, ""));
    case "input_unit":
      return index.inputUnits.get(unit.operationId)?.get(unit.unitId);
  }
};

/**
 * Present recorded should-have evidence without searching for new matches or
 * assigning a found unit to a missing destination. Those pairings are not part
 * of the evaluation schema. Supporting observations never satisfy missingAt.
 */
export function buildShouldHaveEvidence(
  index: DiagnosticDatasetIndex,
  evaluation: ShouldHaveDiagnosticEvaluation,
) {
  const foundByVersion = new Map<string, ShouldHaveFoundInformation>();
  const evidenceLanes = [
    { lane: "supporting" as const, matches: evaluation.supportingEvidence },
    { lane: "match" as const, matches: evaluation.result.matches },
  ];
  evidenceLanes.forEach(({ lane, matches }) => {
    matches.forEach((match) => {
      match.observedAt.forEach((pool) => {
        const value = unitAtObservation(match.unit, pool, index);
        const content = value && "content" in value
          ? value.content || value.summary
          : value?.summary;
        // Merge repeated observations, but never merge different unit IDs or
        // silently substitute a different content version at another state.
        const key = JSON.stringify([
          diagnosticPresenceUnitKey(match.unit), value?.role, content,
        ]);
        const found = foundByVersion.get(key) ?? {
          key,
          unit: match.unit,
          role: value?.role,
          content,
          observations: [],
        };
        found.observations.push({ pool, lane, explanation: match.explanation });
        foundByVersion.set(key, found);
      });
    });
  });
  const found = Array.from(foundByVersion.values());
  found.forEach((unit) => unit.observations.sort((first, second) =>
    (index.operations.get(first.pool.operationId)?.operation_index ?? 0) -
    (index.operations.get(second.pool.operationId)?.operation_index ?? 0)
  ));

  const missingGroups: ShouldHaveMissingGroup[] = [];
  if (evaluation.result.type === "persistent") {
    const groups = new Map<string, ShouldHaveMissingGroup>();
    evaluation.result.missingEpisodes.forEach((episode, episodeIndex) => {
      const agentId = episode.track.type === "global_information_pool"
        ? undefined : episode.track.agentId;
      const key = agentId ?? "GLOBAL";
      const group = groups.get(key) ?? {
        key,
        agentId,
        observations: [],
        episodes: [],
      };
      const episodeDetail = {
        key: `episode:${episodeIndex}`,
        observations: episode.missingAt,
        termination: episode.termination,
        explanation: episode.explanation,
      };
      group.observations = [...group.observations, ...episode.missingAt];
      group.episodes = [...group.episodes, episodeDetail];
      groups.set(key, group);
    });
    missingGroups.push(...groups.values());
  } else {
    const groups = new Map<string, ShouldHaveMissingGroup>();
    evaluation.result.missingAt.forEach((missing) => {
      const agentId = missing.pool.type === "global_information_pool"
        ? undefined : missing.pool.agentId;
      const key = agentId ?? "GLOBAL";
      const group = groups.get(key) ?? {
        key,
        agentId,
        observations: [],
        episodes: [],
      };
      group.observations = [...group.observations, missing];
      groups.set(key, group);
    });
    groups.forEach((group) => {
      group.episodes = [{
        key: `${group.key}:points`,
        observations: group.observations,
      }];
    });
    missingGroups.push(...groups.values());
  }
  return {
    found,
    foundUnitCount: new Set(found.map(({ unit }) => diagnosticPresenceUnitKey(unit))).size,
    missingGroups,
    unknownAt: evaluation.result.unknownAt,
    unknownLocationCount: evaluation.result.unknownAt.length,
    missingLocationCount: missingGroups.reduce(
      (count, group) => count + group.observations.length, 0,
    ),
  };
}
