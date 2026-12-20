import type { ProvenanceOperation } from "./provenanceTypes";

/** Only actual shaded cells are interactive; borrowed card space is not time. */
export function findCardOperationAtPoint(
  cells: readonly { x: number; width: number; operation: ProvenanceOperation }[],
  x: number, y: number, cardY: number, cardHeight: number,
): ProvenanceOperation | null {
  if (y < cardY + 0.65 || y > cardY + cardHeight - 0.65) return null;
  return cells.find((cell) => x >= cell.x + 0.3 && x <= cell.x + cell.width - 0.3)?.operation ?? null;
}
