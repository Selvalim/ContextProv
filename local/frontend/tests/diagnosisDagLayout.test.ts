import assert from 'node:assert/strict';
import { test } from 'node:test';
import { layoutDiagnosticLineageGraph, diagnosticLineageNodeFrame, type DiagnosticLineageNode, type DiagnosticLineageLink } from '../src/diagnosisLineage';
const node = (nodeId: string, type: DiagnosticLineageNode['type']): DiagnosticLineageNode => ({nodeId, type, label: nodeId, meta: '', detail: '', isOccurrence: nodeId === 'after'});
const edge = (sourceNodeId: string, targetNodeId: string): DiagnosticLineageLink => ({linkId: `${sourceNodeId}-${targetNodeId}`,sourceNodeId,targetNodeId,type:'modified',label:'modified'});
const nodes = [node('before','unit'),node('O36','operation'),node('O37','operation'),node('after','unit')];
const links = [edge('O36','before'),edge('before','O37'),edge('O37','after'),edge('O36','after')];
test('shortcut edges never reverse the dependency order or pass through other nodes', () => {
 const layout = layoutDiagnosticLineageGraph(nodes,links,['after']);
 for(const link of links) {
  const source=diagnosticLineageNodeFrame(layout.positions.get(link.sourceNodeId)!);
  const target=diagnosticLineageNodeFrame(layout.positions.get(link.targetNodeId)!);
  assert.ok(source.x + source.width < target.x);
  const route=layout.edgeRoutes.get(link.linkId)!;
  assert.ok(Number.isFinite(route.labelX) && Number.isFinite(route.labelY));
  for(let i=1;i<route.points.length;i++) {
   const a=route.points[i-1],b=route.points[i];
   assert.ok(b.x>=a.x);
   for(const n of nodes.filter(n=>n.nodeId!==link.sourceNodeId && n.nodeId!==link.targetNodeId)) {
    const f=diagnosticLineageNodeFrame(layout.positions.get(n.nodeId)!);
    for(let t=0;t<=1;t+=0.02) {
     const x=a.x+(b.x-a.x)*t,y=a.y+(b.y-a.y)*t;
     assert.ok(!(x>f.x && x<f.x+f.width && y>f.y && y<f.y+f.height), `${link.linkId} crosses ${n.nodeId}`);
    }
   }
  }
 }
 assert.deepEqual(layoutDiagnosticLineageGraph([...nodes].reverse(),[...links].reverse(),['after']).edgeRoutes,layout.edgeRoutes);
});
test('empty, disconnected, parallel and cyclic evidence retain valid routed geometry', () => {
 assert.equal(layoutDiagnosticLineageGraph([],[],[]).positions.size,0);
 const mixed=[...links, {...edge('O36','after'),linkId:'parallel'},edge('after','before')];
 const layout=layoutDiagnosticLineageGraph([...nodes,node('isolated','unit')],mixed,['after']);
 assert.equal(layout.positions.size,5);
 assert.equal(layout.edgeRoutes.size,mixed.length);
 for(const route of layout.edgeRoutes.values())assert.ok(!/NaN|Infinity/.test(route.path));
});
