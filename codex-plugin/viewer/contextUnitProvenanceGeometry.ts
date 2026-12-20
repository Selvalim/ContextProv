export interface ContextUnitHorizontalPortBounds {
  isOutlined: boolean;
  left: number;
  right: number;
  centerX: number;
}

export type ContextUnitHorizontalPortEnd = "source" | "target";

/**
 * Selects the horizontal attachment point shared by lifespan, lineage-edge,
 * and operation-origin paths. A carried-forward unit has no visible outline,
 * so every incident path must meet at its center instead of opposite sides of
 * an invisible rectangle.
 */
export const contextUnitHorizontalPortX = (
  bounds: ContextUnitHorizontalPortBounds,
  forward: boolean,
  end: ContextUnitHorizontalPortEnd,
) => {
  if (!bounds.isOutlined) return bounds.centerX;
  if (end === "source") return forward ? bounds.right : bounds.left;
  return forward ? bounds.left : bounds.right;
};
