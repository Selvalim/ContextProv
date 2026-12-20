import assert from "node:assert/strict";
import { test } from "node:test";
import { cardGlyphForOwnOperation, cardSuccessors, incomingCardGlyph, outgoingCardGlyph, operationFrameBounds, type IncomingCard } from "../src/contextUnitCardIncoming";
import type { ContextUnitOccurrence, ContextUnitProvenanceEdge, ContextUnitProvenanceGraph, ContextUnitProvenanceTrace } from "../src/contextUnitProvenance";

const node = (agentId: string, x: number, stableId = "A1U1"): ContextUnitOccurrence => ({
  key: `${agentId}:${x}:${stableId}`, agentId, stableId, stateId: `S${x}`, stateIndex: x,
  role: "c_instr", x1: x, x2: x + 4, y: 20, centerY: 22,
  visualHeight: 4, verticalInset: 0, unchanged: true,
});
const glyph = { key: "AC1:unchanged:A1U1", unitId: "A1U1", status: "unchanged", x: 110, y: 50, width: 6, height: 6 };
const card: IncomingCard = { agentId: "A1", regionLeft: 100, regionRight: 200, glyphs: [glyph], operationIds: ["O20"] };

test("operation frames inset inside flipped cards without changing detail frames", () => {
  const cell = { operationId: "O20", agentId: "A1", x: 120, y: 40, width: 12, height: 40 };
  const flipped = { ...card, displayTop: 42.5, displayBottom: 77.5 };
  assert.deepEqual(operationFrameBounds([flipped], cell), {
    x: 120.7, y: 43.2, width: 10.6, height: 33.6,
  });
  const expanded = { x: 120.7, y: 40.7, width: 10.6, height: 38.6 };
  assert.deepEqual(operationFrameBounds([], cell), expanded);
  assert.deepEqual(operationFrameBounds([{ ...flipped, agentId: "A0" }], cell), expanded);
  assert.deepEqual(operationFrameBounds([{ ...flipped, operationIds: ["O21"] }], cell), expanded);
});

test("same stable ID in added and modified blocks uses its occurrence version", () => {
  const added = { ...glyph, status: "added", key: "added" };
  const modified = { ...glyph, status: "modified", key: "modified" };
  const first = { ...node("A1", 110), unchanged: false };
  const next = { ...node("A1", 120), unchanged: false };
  const carried = node("A1", 130);
  const graph = {
    nodesByKey: new Map([first, next, carried].map((value) => [value.key, value])),
    backwardByNode: new Map([
      [next.key, [{ relation: "modified", sourceKey: first.key }]],
      [carried.key, [{ relation: "continuity", sourceKey: next.key }]],
    ]),
  } as unknown as ContextUnitProvenanceGraph;
  const trace = { nodeKeys: new Set([first.key, next.key, carried.key]), lifespanSpans: [] } as unknown as ContextUnitProvenanceTrace;
  const result = cardSuccessors([{ ...card, glyphs: [added, modified] }], graph, trace);
  assert.equal(result.reached.get(first.key)?.glyph, added);
  assert.equal(result.reached.get(next.key)?.glyph, modified);
  assert.equal(result.reached.get(carried.key)?.glyph, modified);
});

test("card hover and selection project endpoint occurrences by state, not old expanded coordinates", () => {
  const flippedCard = { ...card, startStateIndex: 10, endStateIndex: 20 };
  const first = { ...node("A1", 80), stateIndex: 10 };
  const last = { ...node("A1", 220), stateIndex: 20 };
  const outside = { ...node("A1", 250), stateIndex: 21 };
  const graph = { nodesByKey: new Map([first, last, outside].map((value) => [value.key, value])) } as ContextUnitProvenanceGraph;
  const trace = { nodeKeys: new Set([first.key, last.key, outside.key]), lifespanSpans: [] } as unknown as ContextUnitProvenanceTrace;
  const result = cardSuccessors([flippedCard], graph, trace);
  assert.equal(result.reached.get(first.key)?.glyph, glyph);
  assert.equal(result.reached.get(last.key)?.glyph, glyph);
  assert.ok(!result.reached.has(outside.key), "an actual expanded occurrence outside the card keeps its position");
  assert.equal(incomingCardGlyph([flippedCard], node("A0", 20), last), glyph);
  assert.equal(outgoingCardGlyph([flippedCard], last, outside), glyph);
  assert.equal(cardSuccessors([], graph, trace).reached.size, 0, "unflipped mode is unchanged");
});

test("only an expanded source entering a card resolves to its visible unit", () => {
  assert.equal(incomingCardGlyph([card], node("A0", 20), node("A1", 120)), glyph);
  assert.equal(incomingCardGlyph([card], node("A1", 80), node("A1", 120)), glyph);
  assert.equal(incomingCardGlyph([card], node("A0", 20), node("A1", 80)), undefined);
  assert.equal(incomingCardGlyph([card], node("A1", 120), node("A1", 140)), undefined);
  assert.equal(incomingCardGlyph([card], node("A1", 120), node("A0", 220)), undefined);
});

test("missing, filtered, and other-agent glyphs do not acquire invented endpoints", () => {
  assert.equal(incomingCardGlyph([card], node("A0", 20), node("A1", 120, "A1U2")), undefined);
  assert.equal(incomingCardGlyph([{ ...card, glyphs: [] }], node("A0", 20), node("A1", 120)), undefined);
  assert.equal(incomingCardGlyph([card], node("A0", 20), node("A2", 120)), undefined);
});

test("operation origins only redirect when the operation is outside cards", () => {
  const operation = { operationId: "O19", agentId: "A0", x: 30, y: 10, width: 10, height: 40 };
  assert.equal(incomingCardGlyph([card], operation, node("A1", 120)), glyph);
  assert.equal(incomingCardGlyph([card], { ...operation, operationId: "O20" }, node("A1", 120)), undefined);
});

test("another card may be the source; only same-card internal edges are excluded", () => {
  const sourceCard: IncomingCard = {
    ...card, agentId: "A0", regionLeft: 10, regionRight: 80, operationIds: ["O19"],
  };
  const cards = [sourceCard, card];
  assert.equal(incomingCardGlyph(cards, node("A0", 20), node("A1", 120)), glyph);
  assert.equal(incomingCardGlyph(cards, {
    operationId: "O19", agentId: "A0", x: 30, y: 10, width: 10, height: 40,
  }, node("A1", 120)), glyph);
  assert.equal(incomingCardGlyph(cards, node("A1", 120), node("A1", 140)), undefined);
});

test("outgoing edges anchor at the source glyph for expanded and other-card destinations", () => {
  const source = node("A1", 120);
  const expanded = node("A1", 220);
  assert.equal(outgoingCardGlyph([card], source, expanded), glyph);
  assert.equal(expanded.x1, 220);
  const destination: IncomingCard = { ...card, regionLeft: 210, regionRight: 300 };
  assert.equal(outgoingCardGlyph([card, destination], source, expanded), glyph);
  assert.equal(outgoingCardGlyph([card], source, node("A2", 120)), glyph);
  assert.equal(outgoingCardGlyph([card], source, node("A1", 140)), undefined);
  assert.equal(outgoingCardGlyph([card], node("A1", 80), expanded), undefined);
  assert.equal(outgoingCardGlyph([{ ...card, glyphs: [] }], source, expanded), undefined);
});

test("only a visible glyph and its own card operation suppress the connecting line", () => {
  const operation = { operationId: "O20", agentId: "A1", x: 130, y: 10, width: 10, height: 40 };
  assert.equal(cardGlyphForOwnOperation([card], node("A1", 120), operation), glyph);
  assert.equal(cardGlyphForOwnOperation([card], node("A1", 120), { ...operation, operationId: "O21" }), undefined);
  assert.equal(cardGlyphForOwnOperation([card], node("A1", 120), { ...operation, agentId: "A2" }), undefined);
  assert.equal(cardGlyphForOwnOperation([card], node("A1", 80), operation), undefined);
  assert.equal(cardGlyphForOwnOperation([{ ...card, glyphs: [] }], node("A1", 120), operation), undefined);
});

test("ambiguous changed versions retain the existing endpoint", () => {
  const multiple = { ...card, glyphs: [glyph, { ...glyph, key: "modified", status: "modified" }] };
  assert.equal(incomingCardGlyph([multiple], node("A0", 20), node("A1", 120)), glyph);
  assert.equal(incomingCardGlyph([multiple], node("A0", 20), { ...node("A1", 120), unchanged: false }), undefined);
});

test("after entry, follows only selected same-card successors and collapses repeated glyphs", () => {
  const outside = node("A0", 20), entry = node("A1", 120), continued = node("A1", 130);
  const changed = node("A1", 140, "A1U2"), exit = node("A1", 220, "A1U3");
  const sibling = node("A1", 150, "A1U4"), unrelated = node("A1", 160, "A1U9");
  const nodes = [outside, entry, continued, changed, exit, sibling, unrelated];
  const makeEdge = (source: ContextUnitOccurrence, target: ContextUnitOccurrence, relation: ContextUnitProvenanceEdge["relation"]): ContextUnitProvenanceEdge => ({
    id: `${source.key}->${target.key}`, sourceKey: source.key, targetKey: target.key, relation,
  });
  const edges = [
    makeEdge(outside, entry, "cross_agent"), makeEdge(entry, continued, "continuity"),
    makeEdge(continued, changed, "modified"), makeEdge(changed, exit, "derivation"),
    makeEdge(continued, sibling, "derivation"), makeEdge(unrelated, sibling, "derivation"),
  ];
  const graph: ContextUnitProvenanceGraph = {
    nodesByKey: new Map(nodes.map((n) => [n.key, n])), occurrencesByOwnerAndStableId: new Map(),
    edgesById: new Map(edges.map((e) => [e.id, e])),
    forwardByNode: new Map(nodes.map((n) => [n.key, edges.filter((e) => e.sourceKey === n.key)])),
    backwardByNode: new Map(),
  };
  const trace: ContextUnitProvenanceTrace = {
    nodeKeys: new Set([outside, entry, continued, changed, exit].map((n) => n.key)),
    edgeIds: new Set(edges.slice(0, 4).map((e) => e.id)),
    identityNodeKeys: new Set(), identityEdgeIds: new Set(), operationMarkers: [], inputMarkers: [],
    lifespanSpans: [], removalMarkers: [], usageOperationIds: new Set(), hiddenAgentIds: new Set(),
    hiddenRoles: new Set(), outsideBeforeCount: 0, outsideAfterCount: 0, terminals: [],
  };
  const result = cardSuccessors([{ ...card, glyphs: [glyph,
    ...["A1U2", "A1U3", "A1U4", "A1U9"].map((unitId) => ({ ...glyph, unitId, key: unitId })),
  ] }], graph, trace);
  assert.deepEqual([...result.reached.keys()], [entry.key, continued.key, changed.key]);
  const repeated = result.internalPair(entry.key, continued.key)!;
  assert.equal(repeated.source.key, repeated.target.key);
  assert.equal(result.internalPair(continued.key, changed.key)?.target.unitId, "A1U2");
  assert.equal(result.internalPair(changed.key, exit.key), undefined);
  assert.equal(result.internalPair(unrelated.key, sibling.key), undefined);
  // Regression: initial units or internally created units may have no incoming
  // edge. Their detailed continuity must still collapse into the card glyph.
  const locallyOriginating = cardSuccessors([card], graph, {
    ...trace, nodeKeys: new Set([entry.key, continued.key]), edgeIds: new Set([edges[1].id]),
  });
  assert.equal(locallyOriginating.internalPair(entry.key, continued.key)?.source.key, glyph.key);
  assert.equal(locallyOriginating.internalPair(entry.key, continued.key)?.target.key, glyph.key);
  const extendedLifespan = cardSuccessors([card], graph, {
    ...trace, nodeKeys: new Set([entry.key]), edgeIds: new Set(),
    lifespanSpans: [{
      lifespanId: "local-lifespan", identity: "self", x1: entry.x1, x2: continued.x2,
      y: entry.centerY, height: 4, occurrenceCount: 2,
      points: [entry, continued].map((n) => ({ nodeKey: n.key, x: (n.x1 + n.x2) / 2, x1: n.x1, x2: n.x2, y: n.centerY })),
    }],
  });
  assert.equal(extendedLifespan.internalPair(entry.key, continued.key)?.target.key, glyph.key);
  const transit = node("A1", 205);
  const nextCardUnit = node("A1", 260);
  const bridgeGraph = { ...graph, nodesByKey: new Map([...graph.nodesByKey, [transit.key, transit], [nextCardUnit.key, nextCardUnit]]) };
  const bridgeTrace = { ...trace, nodeKeys: new Set([entry.key, transit.key, nextCardUnit.key]), edgeIds: new Set<string>() };
  const bridgePoints = [entry, transit, nextCardUnit].map((n) => ({
    nodeKey: n.key, x: (n.x1 + n.x2) / 2, x1: n.x1, x2: n.x2, y: n.centerY,
  }));
  const firstCard = { ...card, displayLeft: 100, displayRight: 210 };
  const nextCard = { ...card, regionLeft: 240, regionRight: 300, displayLeft: 211.5, displayRight: 300,
    glyphs: [{ ...glyph, key: "next-card-unit", x: 245 }] };
  const compact = cardSuccessors([firstCard, nextCard], bridgeGraph, bridgeTrace);
  assert.deepEqual(compact.lifespanPoints(bridgePoints).map((p) => p.nodeKey), [entry.key, nextCardUnit.key]);
  const withVisibleDetail = cardSuccessors([{ ...firstCard, displayRight: 200 }, { ...nextCard, displayLeft: 240 }], bridgeGraph, bridgeTrace);
  assert.deepEqual(withVisibleDetail.lifespanPoints(bridgePoints), bridgePoints);
});

test("lifespan skips idle samples hidden by borrowed card space, including a trailing card", () => {
  const entry = node("A1", 190);
  const hidden = node("A1", 205);
  const visible = node("A1", 260);
  const changed = { ...node("A1", 215), unchanged: false };
  const otherAgent = node("A2", 205);
  const nodes = [entry, hidden, changed, otherAgent, visible];
  const graph = { nodesByKey: new Map(nodes.map((n) => [n.key, n])) } as ContextUnitProvenanceGraph;
  const trace = { nodeKeys: new Set(nodes.map((n) => n.key)), lifespanSpans: [] } as unknown as ContextUnitProvenanceTrace;
  const points = nodes.map((n) => ({ nodeKey: n.key, x: n.x1 + 2, x1: n.x1, x2: n.x2, y: n.centerY }));
  // Content extends past the action's real end, and its glyph is to the
  // right of the first hidden sample: previously the path folded backward.
  const borrowed = { ...card, displayLeft: 100, displayRight: 250,
    glyphs: [{ ...glyph, x: 220 }] };
  const result = cardSuccessors([borrowed], graph, trace);
  assert.deepEqual(result.lifespanPoints(points).map((p) => p.nodeKey),
    [entry.key, changed.key, otherAgent.key, visible.key]);
  assert.deepEqual(cardSuccessors([], graph, trace).lifespanPoints(points), points);
  assert.deepEqual(cardSuccessors([card], graph, trace).lifespanPoints(points), points);
});
