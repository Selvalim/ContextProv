import assert from "node:assert/strict";
import { test } from "node:test";
import {
  contextDetailVisibleSpans,
  contextDetailIntersectsVisibleSpan,
} from "../src/contextProvenanceVisibility";

test("detail clips complement overlapping, nested and out-of-range card cutouts", () => {
  const cards = [
    { x: 140, width: 30 }, { x: 130, width: 25 }, { x: 135, width: 2 },
    { x: 100, width: 15 }, { x: 190, width: 40 },
  ];
  const spans = contextDetailVisibleSpans(112, 200, cards);
  assert.deepEqual(spans, [{ x: 115.75, width: 13.5 }, { x: 170.75, width: 18.5 }]);
  // Independent point sampling protects union semantics: overlapping cutouts
  // must not expose details again as an even-odd path would.
  for (let x = 112.125; x < 200; x += 0.25) {
    const masked = cards.some((card) => x > card.x - 0.75 && x < card.x + card.width + 0.75);
    const visible = spans.some((span) => x > span.x && x < span.x + span.width);
    assert.equal(visible, !masked, `visibility at x=${x}`);
  }
});

test("culling retains expanded endpoints, crossing curves and boundary strokes", () => {
  const spans = contextDetailVisibleSpans(0, 100, [{ x: 10, width: 80 }]);
  assert.equal(contextDetailIntersectsVisibleSpan(spans, 20, 80, 1), false);
  assert.equal(contextDetailIntersectsVisibleSpan(spans, 8, 20, 1), true);
  assert.equal(contextDetailIntersectsVisibleSpan(spans, 10, 20, 1), true);
  assert.equal(contextDetailIntersectsVisibleSpan(spans, 80, 90, 1), true);
  assert.equal(contextDetailIntersectsVisibleSpan(spans, 8, 92, 0.2), true);
  assert.deepEqual(contextDetailVisibleSpans(0, 100, []), [{ x: 0, width: 100 }]);
  assert.deepEqual(contextDetailVisibleSpans(0, 100, [{ x: -10, width: 120 }]), []);
});
