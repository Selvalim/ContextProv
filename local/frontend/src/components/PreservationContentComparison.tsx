import { useMemo } from "react";
import { preservationTextDiff } from "../preservationTextDiff";
import { resolveDiagnosticTooltipUnit } from "./DiagnosticMetadataTooltip";
import { diagnosticSelectionTargets } from "../diagnosisSelection";
import type { PreservationComparison } from "../diagnosisPreservation";
import type { ProvenanceDataset } from "../provenanceTypes";
import type { ContextUnitHighlightTarget } from "../contextUnitProvenance";

/** Compare recorded observations, not abbreviated graph labels or generated summaries. */
export function PreservationContentComparison({ data, comparison, onSelectProvenanceUnits }: {
  data: ProvenanceDataset;
  comparison: PreservationComparison;
  onSelectProvenanceUnits?: (units: readonly ContextUnitHighlightTarget[]) => void;
}) {
  const sides = useMemo(() => [
    { label: "Before · source content", observation: comparison.before },
    { label: "After · compared content", observation: comparison.after },
  ].map(side => ({ ...side, resolved: side.observation ? resolveDiagnosticTooltipUnit(data, side.observation) : null })), [data, comparison]);
  const diff = useMemo(() => sides[0].resolved && sides[1].resolved
    ? preservationTextDiff(sides[0].resolved.unit.content, sides[1].resolved.unit.content) : null, [sides]);
  return <section className="preservation-content-comparison" aria-label="Content comparison">
    <header className="preservation-content-heading">
      <strong>Content comparison</strong>
      <span>Wording differences · not a semantic verdict</span>
      {diff && <span className="preservation-diff-legend">
        <mark className="is-removed">Before: removed / replaced</mark>
        <mark className="is-added">After: added / replaced</mark>
        {diff.identical ? "Identical wording" : diff.coarse ? "Large content: changed-block highlighting" : ""}
      </span>}
    </header>
    <div className="preservation-content-columns">
      {sides.map(({ label, observation, resolved }, sideIndex) => {
        const targets = observation && resolved ? diagnosticSelectionTargets(data, [observation]) : [];
        return <section className="preservation-content-side" aria-label={label} key={label}>
          <header>
            <strong>{label}</strong>
            {onSelectProvenanceUnits && targets.length > 0 && <button type="button"
              aria-label={`Trace ${label.toLowerCase()}`}
              onClick={() => onSelectProvenanceUnits(targets)}>Trace ↗</button>}
          </header>
          <div className="preservation-content-meta">
            {observation ? <>
              <b>{observation.unit.unitId}</b>
              <span>{resolved?.context.owner ?? (observation.unit.type === "agent_unit" ? observation.unit.agentId : observation.unit.type === "global_unit" ? "GLOBAL" : "Operation input")}</span>
              <span>{observation.pool.operationId}{"stateId" in observation.pool ? ` · ${observation.pool.stateId}` : ""}</span>
              <span>{observation.pool.type === "operation_input" ? "Operation input" : observation.pool.type === "global_information_pool" ? "Global context" : "Agent context"}</span>
            </> : <span>No after observation</span>}
          </div>
          <div className="preservation-content-text" tabIndex={0} role="region" aria-label={`${label} text`}>
            {resolved ? diff ? diff[sideIndex === 0 ? "before" : "after"].map((part, index) => part.changed
              ? <mark key={index} className={sideIndex === 0 ? "is-removed" : "is-added"}>{part.text}</mark>
              : part.text) : resolved.unit.content : <span className="preservation-content-empty">
              {observation ? "Content unavailable at this recorded observation."
                : comparison.outcome === "removed" ? "This comparison reports removal; no after content is recorded."
                  : "No after content is recorded for this comparison."}
            </span>}
          </div>
        </section>;
      })}
    </div>
  </section>;
}
