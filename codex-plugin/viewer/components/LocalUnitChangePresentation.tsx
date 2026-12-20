import { formatRoleLabels } from "../visualEncoding";
import { LEGACY_UNIT_CHANGE_DESCRIPTION, type LocalUnitChange } from "../localUnitChange";

export function LocalUnitChangePresentation({ change }: { change: LocalUnitChange }) {
  const description = change.description?.trim();
  const hasExplanation = Boolean(description && description !== LEGACY_UNIT_CHANGE_DESCRIPTION);
  return <div className="local-unit-change">
    {hasExplanation && <section><strong>What changed</strong><p>{formatRoleLabels(description ?? "")}</p></section>}
    <section><strong>Before{change.beforeStateId ? ` (${change.beforeStateId})` : ""}</strong><pre>{formatRoleLabels(change.before?.content ?? "Content unavailable at this state.")}</pre></section>
    <section><strong>After ({change.afterStateId})</strong><pre>{formatRoleLabels(change.after?.content ?? "Content unavailable at this state.")}</pre></section>
  </div>;
}
