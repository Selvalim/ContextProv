import { DiagnosticTagContent } from "./DiagnosticTagContent";
import { formatRoleLabels } from "../visualEncoding";
import { ShouldHaveProvenancePaths } from "./ShouldHaveProvenancePaths";
import { diagnosticSelectionTargets } from "../diagnosisSelection";
import type { ContextUnitHighlightTarget } from "../contextUnitProvenance";
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { diagnosticUnitTooltip } from "./DiagnosticMetadataTooltip";
import type {
  ResolvedInformationPoolRef,
  ShouldHaveDiagnosticEvaluation,
} from "../diagnosisEvaluationTypes";
import { buildDiagnosticDatasetIndex } from "../diagnosisEvaluationProvenance";
import {
  buildShouldHaveTimeline,
  groupShouldHaveTimelineByAgent,
} from "../diagnosisPresenceTimeline";
import { ShouldHaveProvenanceTimeline } from "./ShouldHaveProvenanceTimeline";
import {
  buildShouldHaveEvidence,
  diagnosticPresencePoolKey,
} from "../diagnosisPresence";
import type { ContextRole, ProvenanceDataset } from "../provenanceTypes";
import { VISUAL_STATE_COLORS } from "../visualEncoding";

const poolLabel = (pool: ResolvedInformationPoolRef) => {
  switch (pool.type) {
    case "global_information_pool":
      return `Global · ${pool.operationId} · ${pool.stateId}`;
    case "agent_information_pool":
      return `${pool.agentId} local · ${pool.operationId} · ${pool.stateId}`;
    case "operation_input":
      return `${pool.agentId} input · ${pool.operationId}`;
  }
};

export function ShouldHaveEvidenceDetail({
  data,
  evaluation,
  roleColors,
  children,
  onSelectProvenanceUnits,
  onMissingLocationsChange,
}: {
  data: ProvenanceDataset;
  evaluation: ShouldHaveDiagnosticEvaluation;
  roleColors: Record<ContextRole, string>;
  children: ReactNode;
  onMissingLocationsChange?: (pools: readonly ResolvedInformationPoolRef[]) => void;
  onSelectProvenanceUnits?: (units: readonly ContextUnitHighlightTarget[]) => void;
}) {
  const index = useMemo(() => buildDiagnosticDatasetIndex(data), [data]);
  const evidence = useMemo(
    () => buildShouldHaveEvidence(index, evaluation), [index, evaluation],
  );
  const tags = useMemo(() => [
    ...evidence.missingGroups.flatMap(group => group.episodes.map(episode => ({
      key: episode.key,
      label: 'Missing',
      location: episode.observations[0] ? poolLabel(episode.observations[0].pool) : group.agentId ?? 'Global',
      count: `${episode.observations.length} locations`,
      explanation: episode.explanation || [...new Set(episode.observations.map(item => item.explanation))].join(' '),
      missing: true,
      pools: episode.observations.map(observation => observation.pool),
    }))),
  ], [evidence]);
  const [selectedTagKey, setSelectedTagKey] = useState<string>();
  useEffect(() => setSelectedTagKey(undefined), [evaluation.evaluationId]);
  const selectedTag = tags.find(tag => tag.key === selectedTagKey) ?? tags[0];
  useEffect(() => () => onMissingLocationsChange?.([]), [evaluation.evaluationId, onMissingLocationsChange]);
  const timeline = useMemo(() => buildShouldHaveTimeline(data, evaluation), [data, evaluation]);
  const timelinesByAgent = useMemo(
    () => groupShouldHaveTimelineByAgent(data, timeline, evaluation),
    [data, evaluation, timeline],
  );
  const agentLabel = (agentId?: string) => {
    if (!agentId) return "Global information pool";
    const agent = data.description.agents.find((item) => item.agent_id === agentId);
    const name = agent?.description.replace(/^\/root\/?/, "") || "root";
    return agent ? `${agentId}: ${name}` : agentId;
  };

  return (
    <div className="diagnosis-presence-detail" data-evaluation-id={evaluation.evaluationId}>
      {children}
      {selectedTag && <>
        <div className="diagnosis-redundancy-groups diagnosis-presence-tags diagnosis-unified-tags" role="tablist" aria-label="Missing required information">
          {tags.map((tag, index) => <button key={tag.key} type="button" role="tab"
            aria-selected={selectedTag.key === tag.key}
            className={selectedTag.key === tag.key ? 'is-selected' : undefined}
            data-presence-missing={tag.missing}
            onClick={() => {
              setSelectedTagKey(tag.key);
              onSelectProvenanceUnits?.(diagnosticSelectionTargets(data, evidence.found.flatMap(found =>
                found.observations.slice(0, 1).map(observation => ({ unit: found.unit, pool: observation.pool }))
              )));
              onMissingLocationsChange?.(tag.pools);
            }}
            title={`${tag.label} · ${tag.location} · ${tag.count}`}>
            <DiagnosticTagContent index={index + 1} title={tag.label} detail={tag.location} />
          </button>)}
        </div>
        <p className="diagnosis-redundancy-explanation diagnosis-presence-explanation">
          {formatRoleLabels(selectedTag.explanation)}
        </p>
      </>}
      <ShouldHaveProvenancePaths data={data} found={evidence.found} roleColors={roleColors} />
      <details className="diagnosis-presence-recorded-details">
        <summary>Required-location timelines</summary>
      <ShouldHaveProvenanceTimeline
        timelines={timelinesByAgent}
        data={data}
        roleColors={roleColors}
      />
      </details>
      <details className="diagnosis-presence-recorded-details">
        <summary>Unit content and recorded location details</summary>
      <div className="diagnosis-presence-columns">
        <section className="diagnosis-presence-found" aria-label="Found information">
          <h3>Found information <span>{evidence.foundUnitCount} units</span></h3>
          <p className="diagnosis-presence-note">
            Recorded matches and supporting evidence. Finding content elsewhere
            does not satisfy a missing required location.
          </p>
          {evidence.found.length === 0 ? (
            <p className="diagnosis-presence-empty">
              No found units are recorded in this evaluation. This does not
              establish that the information is absent from the entire trace.
            </p>
          ) : evidence.found.map((found) => (
            <article
              className="diagnosis-presence-unit"
              key={found.key}
              data-unit-id={found.unit.unitId}
              data-unit-type={found.unit.type}
            >
              <header>
                <span
                  className="diagnosis-presence-unit-badge"
                  {...diagnosticUnitTooltip({ unit: found.unit, pool: found.observations[0]?.pool, role: found.role, detail: found.content })}
                  style={{
                    background: found.role
                      ? roleColors[found.role]
                      : VISUAL_STATE_COLORS.unclassifiedUnit,
                  }}
                >{found.unit.unitId}</span>
                <strong>
                  {agentLabel(found.unit.type === "agent_unit"
                    ? found.unit.agentId
                    : found.unit.type === "input_unit"
                      ? index.operations.get(found.unit.operationId)?.actor_agent_id
                      : undefined)}
                </strong>
                <span>{formatRoleLabels(found.role ?? "Unknown role")}</span>
              </header>
              <pre className="diagnosis-presence-content">
                {formatRoleLabels(found.content || "Unit content is unavailable at the recorded observation.")}
              </pre>
              {(["supporting", "match"] as const).map((lane) => {
                const observations = found.observations.filter((item) => item.lane === lane);
                if (observations.length === 0) return null;
                return (
                  <div className={`diagnosis-presence-observations is-${lane}`} key={lane}>
                    <strong>{lane === "supporting"
                      ? "Found outside required locations"
                      : "Matched at other required locations"}</strong>
                    <div className="diagnosis-presence-pools">
                      {observations.map(({ pool }) => (
                        <span key={diagnosticPresencePoolKey(pool)} data-pool-type={pool.type}>
                          {poolLabel(pool)}
                        </span>
                      ))}
                    </div>
                    {Array.from(new Set(observations.map((item) => item.explanation)))
                      .map((explanation) => <p key={explanation}>{formatRoleLabels(explanation)}</p>)}
                  </div>
                );
              })}
            </article>
          ))}
        </section>
        <section className="diagnosis-presence-missing" aria-label="Missing at required locations">
          <h3>Missing where required <span>{evidence.missingLocationCount} locations</span></h3>
          <p className="diagnosis-presence-note">
            Required pools with no qualifying content at the specified checkpoint.
          </p>
          {evidence.missingGroups.map((group) => (
            <article className="diagnosis-presence-missing-group" key={group.key}>
              <h4>{agentLabel(group.agentId)}</h4>
              {group.episodes.map((episode) => {
                const poolTypes = Array.from(new Set(episode.observations.map(({ pool }) =>
                  pool.type === "operation_input"
                    ? "Operation input"
                    : pool.type === "agent_information_pool"
                      ? "Local pool"
                      : "Global pool"
                )));
                return (
                  <section className="diagnosis-presence-missing-track" key={episode.key}>
                    {group.episodes.length > 1 && (
                      <strong className="diagnosis-presence-missing-track-label">
                        {poolTypes.join(" + ")} · {episode.observations.length} checkpoint{episode.observations.length === 1 ? "" : "s"}
                      </strong>
                    )}
                    {episode.observations.map(({ pool, explanation }) => (
                      <div
                        className="diagnosis-presence-missing-location"
                        key={diagnosticPresencePoolKey(pool)}
                        data-missing-pool={diagnosticPresencePoolKey(pool)}
                      >
                        <strong><span aria-hidden="true">−</span> {poolLabel(pool)}</strong>
                        <p>{formatRoleLabels(explanation)}</p>
                      </div>
                    ))}
                    {episode.termination && (
                      <p className={`diagnosis-presence-termination is-${episode.termination.type}`}>
                        {episode.termination.type === "recovered"
                          ? `Recovered at ${poolLabel(episode.termination.at)}. Earlier missing checkpoints remain issues.`
                          : episode.termination.type === "unrecovered_at_scope_end"
                            ? "No recovery recorded before the requirement scope ended."
                            : `Recovery unknown: ${episode.termination.explanation}`}
                      </p>
                    )}
                    {episode.explanation && (
                      <details className="diagnosis-presence-episode-explanation">
                        <summary>Missing episode explanation</summary>
                        <p>{formatRoleLabels(episode.explanation)}</p>
                      </details>
                    )}
                  </section>
                );
              })}
            </article>
          ))}
        </section>
        {evidence.unknownAt.length > 0 && (
          <section className="diagnosis-presence-unknown" aria-label="Unknown membership at required locations">
            <h3>Membership unknown <span>{evidence.unknownLocationCount} locations</span></h3>
            <p className="diagnosis-presence-note">The available evidence cannot establish whether these required pools contain qualifying information.</p>
            {evidence.unknownAt.map(({ pool, explanation }) => (
              <article key={diagnosticPresencePoolKey(pool)} data-unknown-pool={diagnosticPresencePoolKey(pool)}>
                <strong>? {poolLabel(pool)}</strong>
                <p>{formatRoleLabels(explanation)}</p>
              </article>
            ))}
          </section>
        )}
      </div>
      </details>

    </div>
  );
}
