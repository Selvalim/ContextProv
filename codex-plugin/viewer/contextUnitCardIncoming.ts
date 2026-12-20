import type { ContextUnitOccurrence, ContextUnitOperationCellFrame, ContextUnitProvenanceGraph, ContextUnitProvenanceTrace, ContextUnitLifespanSpan } from "./contextUnitProvenance";

export interface IncomingCardGlyph {
  key: string;
  unitId: string;
  status: string;
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface IncomingCard {
  agentId: string;
  regionLeft: number;
  regionRight: number;
  /** Snapshot interval represented by this flipped action, independent of
   * expanded endpoint glyph coordinates in the underlying unit scene. */
  startStateIndex?: number;
  endStateIndex?: number;
  displayLeft?: number;
  displayRight?: number;
  displayTop?: number;
  displayBottom?: number;
  glyphs: readonly IncomingCardGlyph[];
  operationIds: readonly string[];
}

/** Geometry only. The semantic graph and the expanded unit layout stay intact. */
export function measureIncomingCards(root: HTMLElement): IncomingCard[] {
  const inverse = root.querySelector<SVGSVGElement>("svg.local-context-matrix")?.getScreenCTM()?.inverse();
  if (!inverse) return [];
  return Array.from(root.querySelectorAll<SVGGElement>(".context-action-card-overlay")).map((card) => {
    const surface = card.querySelector(".context-action-card-surface")?.getBoundingClientRect();
    return ({
    agentId: card.dataset.agentId!,
    regionLeft: Number(card.dataset.unitRegionLeft),
    regionRight: Number(card.dataset.unitRegionRight),
    startStateIndex: card.dataset.startStateIndex === undefined ? undefined : Number(card.dataset.startStateIndex),
    endStateIndex: card.dataset.endStateIndex === undefined ? undefined : Number(card.dataset.endStateIndex),
    displayLeft: surface ? new DOMPoint(surface.left, surface.top).matrixTransform(inverse).x : undefined,
    displayRight: surface ? new DOMPoint(surface.right, surface.top).matrixTransform(inverse).x : undefined,
    displayTop: surface ? new DOMPoint(surface.left, surface.top).matrixTransform(inverse).y : undefined,
    displayBottom: surface ? new DOMPoint(surface.left, surface.bottom).matrixTransform(inverse).y : undefined,
    operationIds: Array.from(card.querySelectorAll<SVGElement>(".context-action-card-operation-cell"))
      .map((cell) => cell.dataset.operationId!),
    glyphs: Array.from(card.querySelectorAll<HTMLElement>(".action-unit-glyph")).flatMap((glyph) => {
      const rect = glyph.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return [];
      const topLeft = new DOMPoint(rect.left, rect.top).matrixTransform(inverse);
      const bottomRight = new DOMPoint(rect.right, rect.bottom).matrixTransform(inverse);
      return [{
        key: `${card.dataset.actionId}:${glyph.dataset.deltaStatus}:${glyph.dataset.unitId}`,
        unitId: glyph.dataset.unitId!, status: glyph.dataset.deltaStatus!,
        x: topLeft.x, y: topLeft.y,
        width: bottomRight.x - topLeft.x, height: bottomRight.y - topLeft.y,
      }];
    }),
  }); });
}

/** Only flipped cards shorten the frame; expanded operation cells keep their bounds. */
export function operationFrameBounds(
  cards: readonly IncomingCard[],
  cell: ContextUnitOperationCellFrame,
  inset = 0.7,
) {
  const card = cards.find((candidate) => candidate.agentId === cell.agentId &&
    candidate.operationIds.includes(cell.operationId));
  const top = card?.displayTop ?? cell.y;
  const bottom = card?.displayBottom ?? (cell.y + cell.height);
  return {
    x: cell.x + inset,
    y: top + inset,
    width: Math.max(0, cell.width - inset * 2),
    height: Math.max(0, bottom - top - inset * 2),
  };
}

function cardContainingUnit(cards: readonly IncomingCard[], node: ContextUnitOccurrence) {
  const centerX = (node.x1 + node.x2) / 2;
  const sameOwnerCards = cards.filter((card) => card.agentId === node.agentId);
  // Prefer the geometrically containing card at shared action boundaries.
  // A flipped endpoint can retain an expanded glyph position outside that
  // rectangle; resolve it by the action's actual snapshot interval instead.
  return sameOwnerCards.find((card) => centerX >= card.regionLeft && centerX <= card.regionRight) ??
    sameOwnerCards.find((card) => card.startStateIndex !== undefined &&
      card.endStateIndex !== undefined && node.stateIndex >= card.startStateIndex &&
      node.stateIndex <= card.endStateIndex);
}

function visibleCardGlyph(card: IncomingCard, node: ContextUnitOccurrence, graph?: ContextUnitProvenanceGraph) {
  const matches = card.glyphs.filter((glyph) => glyph.unitId === node.stableId);
  if (matches.length === 1) return matches[0];
  // Do not guess between several delta versions of the same stable unit.
  if (node.unchanged && matches.some((glyph) => glyph.status === "unchanged"))
    return matches.find((glyph) => glyph.status === "unchanged");
  // Added and modified blocks can contain the same stable ID (especially
  // Global). Follow this occurrence's continuity to its version boundary,
  // rather than falling back to the hidden detail glyph.
  let current = node.key;
  const visited = new Set<string>();
  while (graph && !visited.has(current)) {
    visited.add(current);
    const edges = graph.backwardByNode?.get(current) ?? [];
    if (edges.some((edge) => edge.relation === "modified"))
      return matches.find((glyph) => glyph.status === "modified");
    const previous = edges.find((edge) => edge.relation === "continuity");
    if (!previous) return matches.find((glyph) => glyph.status === "added");
    current = previous.sourceKey;
  }
}

/** An external source entering a card with an unambiguous visible glyph. */
export function incomingCardGlyph(
  cards: readonly IncomingCard[],
  source: ContextUnitOccurrence | ContextUnitOperationCellFrame,
  target: ContextUnitOccurrence,
  graph?: ContextUnitProvenanceGraph,
): IncomingCardGlyph | undefined {
  const sourceInCard = "key" in source
    ? cardContainingUnit(cards, source)
    : cards.find((card) => card.operationIds.includes(source.operationId));
  const targetCard = cardContainingUnit(cards, target);
  if (!targetCard || sourceInCard === targetCard) return;
  return visibleCardGlyph(targetCard, target, graph);
}

/** Leave a card from its visible source glyph; retain the destination geometry. */
export function outgoingCardGlyph(
  cards: readonly IncomingCard[],
  source: ContextUnitOccurrence,
  target: ContextUnitOccurrence | ContextUnitOperationCellFrame,
  graph?: ContextUnitProvenanceGraph,
): IncomingCardGlyph | undefined {
  return incomingCardGlyph(cards, target, source, graph);
}

/** The operation highlight already locates an internal card operation. */
export function cardGlyphForOwnOperation(
  cards: readonly IncomingCard[], node: ContextUnitOccurrence, operation: ContextUnitOperationCellFrame,
  graph?: ContextUnitProvenanceGraph,
): IncomingCardGlyph | undefined {
  const card = cardContainingUnit(cards, node);
  if (!card || card.agentId !== operation.agentId || !card.operationIds.includes(operation.operationId)) return;
  return visibleCardGlyph(card, node, graph);
}

/** Project every occurrence already in the trace, including initial/local origins.
 * This changes geometry only: no new lineage branches are discovered here.
 */
export function cardSuccessors(
  cards: readonly IncomingCard[], graph: ContextUnitProvenanceGraph, trace: ContextUnitProvenanceTrace,
) {
  const reached = new Map<string, { card: IncomingCard; glyph: IncomingCardGlyph }>();
  // Lifespan rendering includes carried occurrences beyond the explicitly
  // traversed nodes. They must use the same card projection as the endpoints.
  const renderedKeys = new Set([
    ...trace.nodeKeys,
    ...trace.lifespanSpans.flatMap((span) => span.points.map((point) => point.nodeKey)),
  ]);
  for (const key of renderedKeys) {
    const node = graph.nodesByKey.get(key);
    if (!node) continue;
    const card = cardContainingUnit(cards, node);
    if (!card) continue;
    const glyph = visibleCardGlyph(card, node, graph);
    if (glyph) reached.set(key, { card, glyph });
  }
  return {
    reached,
    lifespanPoints(points: ContextUnitLifespanSpan["points"]) {
      const result: ContextUnitLifespanSpan["points"][number][] = [];
      let lastAnchor: { card: IncomingCard; index: number } | undefined;
      for (const point of points) {
        const anchor = reached.get(point.nodeKey);
        const node = graph.nodesByKey.get(point.nodeKey);
        // Borrowed card space hides idle timeline samples too. Connecting to
        // those old coordinates can turn back through the visible card glyph
        // before continuing forward, especially after a resize.
        if (!anchor && node?.unchanged && cards.some((card) =>
          card.agentId === node.agentId &&
          point.x >= (card.displayLeft ?? card.regionLeft) &&
          point.x <= (card.displayRight ?? card.regionRight)
        )) continue;
        if (anchor && lastAnchor && anchor.card !== lastAnchor.card &&
          anchor.card.agentId === lastAnchor.card.agentId) {
          const gap = (anchor.card.displayLeft ?? anchor.card.regionLeft) -
            (lastAnchor.card.displayRight ?? lastAnchor.card.regionRight);
          // A card may borrow idle space. Its covered timeline samples are not
          // visible detail nodes: bridge the two glyphs without folding back.
          // A genuine expanded interval leaves a larger gap and remains intact.
          if (gap >= -0.1 && gap <= 3) result.length = lastAnchor.index + 1;
        }
        result.push(point);
        if (anchor) lastAnchor = { card: anchor.card, index: result.length - 1 };
      }
      return result;
    },
    internalPair(sourceKey: string, targetKey: string) {
      const source = reached.get(sourceKey), target = reached.get(targetKey);
      return source && target && source.card === target.card
        ? { source: source.glyph, target: target.glyph } : undefined;
    },
  };
}
