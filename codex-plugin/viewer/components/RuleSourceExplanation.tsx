import { InfoCircleOutlined } from "@ant-design/icons";
import { Popover } from "antd";
import type { DiagnosticRule } from "../diagnosisTypes";
import { formatRoleLabels } from "../visualEncoding";

const SOURCES = {
  harness: { label: "Task instructions", explanation: "This rule is based on instructions supplied by the task environment." },
  user: { label: "User instructions", explanation: "This rule is based on a requirement supplied by the user." },
  scenario_spec: { label: "Scenario specification", explanation: "This rule is based on requirements recorded in the scenario specification." },
  system_policy: { label: "System policy", explanation: "This rule is based on a documented system policy." },
  default_policy: { label: "Built-in check", explanation: "This is a default diagnostic check, rather than a requirement specific to this task." },
  analyst: { label: "Trace", explanation: "ContextProv inferred this rule from the quoted passage in the trace." },
} as const;

export function RuleSourceExplanation({ rule }: { rule: DiagnosticRule }) {
  const source = rule.source;
  const meta = SOURCES[source.authority];
  const reference = source.type === "context_unit"
    ? `${source.ownerAgentId} · ${source.unitId}${source.rawRef ? ` · ${source.rawRef}` : ""}`
    : source.type === "document" ? source.reference
    : source.type === "built_in" ? source.name : source.reference;
  return <Popover trigger="click" placement="bottomRight" title="Where does this rule come from?"
    content={<div className="diagnosis-rule-source-content">
      <p>{meta.explanation}</p>
      <section><h4>Source text</h4><blockquote>{formatRoleLabels(source.content)}</blockquote></section>
      <section><h4>Why this becomes a rule</h4><p>{formatRoleLabels(rule.rationale)}</p></section>
      {reference && <section><h4>Reference</h4><p className="diagnosis-rule-source-reference">{reference}</p></section>}
    </div>}>
    <button type="button" className="diagnosis-source-button" aria-label={`Rule source: ${meta.label}`}>
      <InfoCircleOutlined /><span>Source: {meta.label}</span>
    </button>
  </Popover>;
}
