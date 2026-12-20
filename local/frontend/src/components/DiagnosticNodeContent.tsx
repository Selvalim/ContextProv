import type { DiagnosticLineageNode } from "../diagnosisLineage";
import { UNIT_ROLE_META, formatRoleLabels } from "../visualEncoding";
import { OperationTypeIcon } from "./OperationTypeIcon";

export function DiagnosticNodeContent({ node, x, y, width, height }: {
  node: DiagnosticLineageNode; x: number; y: number; width: number; height: number;
}) {
  if (node.type === "operation") return <>
    {node.operationType ? <OperationTypeIcon operationType={node.operationType} operationId={node.operationId}
      cx={x + width / 2} cy={y + height / 2} diameter={width} /> :
      <circle cx={x + width / 2} cy={y + height / 2} r={width / 2} />}
    <text x={x + width / 2} y={y + height + 9} textAnchor="middle" className="diagnosis-lineage-node-id">{node.label}</text>
  </>;
  const label = node.role ? UNIT_ROLE_META[node.role].label : formatRoleLabels(node.label);
  const meta = formatRoleLabels(node.meta).split(" · ").filter(part => !node.role || part !== UNIT_ROLE_META[node.role].label).join(" · ");
  const compact = (text: string, limit: number) => text.length > limit ? `${text.slice(0, limit - 1)}…` : text;
  return <>
    <text x={x + 8} y={y + 16} className="diagnosis-lineage-node-label">{compact(label, Math.floor((width - 16) / 6))}</text>
    <text x={x + 8} y={y + 29} className="diagnosis-lineage-node-meta">{compact(meta, Math.floor((width - 16) / 4.8))}</text>
    {node.unit && <text x={x + width - 6} y={y + height - 3} textAnchor="end" className="diagnosis-lineage-node-id">{node.unit.unitId}</text>}
  </>;
}
