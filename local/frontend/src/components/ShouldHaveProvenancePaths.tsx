import { DiagnosticNodeContent } from "./DiagnosticNodeContent";
import { useId, useMemo } from 'react';
import { buildDiagnosticUnitLineages, diagnosticLineageNodeFrame, layoutDiagnosticLineageGraph } from '../diagnosisLineage';
import type { ShouldHaveFoundInformation } from '../diagnosisPresence';
import type { ContextRole, ProvenanceDataset } from '../provenanceTypes';
import { diagnosticNodeTooltip } from './DiagnosticMetadataTooltip';

export function ShouldHaveProvenancePaths({ data, found, roleColors }: {
  data: ProvenanceDataset;
  found: readonly ShouldHaveFoundInformation[];
  roleColors: Record<ContextRole, string>;
}) {
  const markerId = `presence-path-${useId().replace(/:/g, '')}`;
  const paths = useMemo(() => buildDiagnosticUnitLineages(data, found.map(item => ({
    unit: item.unit, observedAt: item.observations.map(observation => observation.pool),
    relatedOperations: [], explanation: item.observations[0]?.explanation ?? '',
  }))).map(lineage => ({lineage, layout: layoutDiagnosticLineageGraph(lineage.nodes, lineage.links,
    [lineage.occurrenceNodeId], { nodeWidth: 118, nodeHeight: 40, minimumHeight: 0, top: 28, bottom: 16 })})), [data, found]);
  return <div className="diagnosis-preservation-paths diagnosis-presence-paths" aria-label="Provenance of required information found elsewhere">
    {paths.map(({lineage, layout}, index) => <div key={found[index].key} className="diagnosis-lineage-canvas diagnosis-redundancy-canvas">
      <svg width={layout.graphWidth} height={layout.graphHeight} viewBox={`0 0 ${layout.graphWidth} ${layout.graphHeight}`}
        role="img" aria-label={`Found information ${found[index].unit.unitId} provenance path`}>
        <defs><marker id={`${markerId}-${index}`} markerWidth="6" markerHeight="6" refX="5" refY="3" orient="auto"><path d="M0,0 L6,3 L0,6 Z" /></marker></defs>
        <text x="18" y="16" className="diagnosis-lineage-direction">SOURCE</text>
        <text x={layout.graphWidth-18} y="16" textAnchor="end" className="diagnosis-lineage-direction">FOUND · {found[index].unit.unitId}</text>
        <g className="diagnosis-lineage-links" fill="none">{lineage.links.map(link => {
          const route = layout.edgeRoutes.get(link.linkId);
          if (!route) return null;
          const label = [link.operationId, link.label].filter(Boolean).join(' · ');
          return <g key={link.linkId}><path d={route.path} markerEnd={`url(#${markerId}-${index})`}><title>{[label,link.evidence,link.sourceField].filter(Boolean).join(' · ')}</title></path>
            <text x={route.labelX} y={route.labelY+3} textAnchor="middle">{label.length>24 ? `${label.slice(0,23)}…` : label}</text></g>;
        })}</g>
        <g className="diagnosis-lineage-nodes">{[...layout.positions.values()].map(position => {
          const {node} = position;
          const {x,y,width,height} = diagnosticLineageNodeFrame(position);
          const operation = node.type === 'operation';
          return <g key={node.nodeId} {...diagnosticNodeTooltip(node)} className={`diagnosis-lineage-node is-${node.type}`}>
            {!operation &&
              <rect x={x} y={y} width={width} height={height} rx="4" fill={node.role ? roleColors[node.role] : '#80939c'} />}
            <DiagnosticNodeContent node={node} x={x} y={y} width={width} height={height} />
            {node.type==='origin' && <title>{node.detail}</title>}
          </g>;
        })}</g>
      </svg>
    </div>)}
    {!paths.length && <p className="diagnosis-redundancy-explanation">No matching information was recorded elsewhere.</p>}
  </div>;
}
