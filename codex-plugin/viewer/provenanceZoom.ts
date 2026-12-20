export const MIN_PROVENANCE_ZOOM = 1;
export const MAX_PROVENANCE_ZOOM = 2;
export const PROVENANCE_ZOOM_STEP = 0.1;

export function clampProvenanceZoom(value: number): number {
  if (!Number.isFinite(value)) return 1;
  return Math.min(MAX_PROVENANCE_ZOOM, Math.max(MIN_PROVENANCE_ZOOM, Math.round(value * 10) / 10));
}

/** All distances are in the scroll viewport's unscaled layout coordinates. */
export function provenanceZoomScrollOffset(scroll: number, anchor: number, before: number, after: number): number {
  return Math.max(0, (scroll + anchor) * after / before - anchor);
}
