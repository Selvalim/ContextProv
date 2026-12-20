import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { contextUnitHorizontalPortX } from "../src/contextUnitProvenanceGeometry";

describe("context unit provenance path ports", () => {
  const unoutlined = {
    isOutlined: false,
    left: 10,
    right: 16,
    centerX: 13,
  };
  const outlined = { ...unoutlined, isOutlined: true };

  test("joins every path at the center of an unoutlined unchanged unit", () => {
    const incomingLifespanEnd = contextUnitHorizontalPortX(
      unoutlined,
      true,
      "target",
    );
    const outgoingModifiedEdgeStart = contextUnitHorizontalPortX(
      unoutlined,
      true,
      "source",
    );

    assert.equal(incomingLifespanEnd, unoutlined.centerX);
    assert.equal(outgoingModifiedEdgeStart, unoutlined.centerX);
    assert.equal(incomingLifespanEnd, outgoingModifiedEdgeStart);
    assert.equal(
      contextUnitHorizontalPortX(unoutlined, false, "source"),
      unoutlined.centerX,
    );
    assert.equal(
      contextUnitHorizontalPortX(unoutlined, false, "target"),
      unoutlined.centerX,
    );
  });

  test("keeps paths on the perimeter when a unit outline is visible", () => {
    assert.equal(
      contextUnitHorizontalPortX(outlined, true, "source"),
      outlined.right,
    );
    assert.equal(
      contextUnitHorizontalPortX(outlined, true, "target"),
      outlined.left,
    );
    assert.equal(
      contextUnitHorizontalPortX(outlined, false, "source"),
      outlined.left,
    );
    assert.equal(
      contextUnitHorizontalPortX(outlined, false, "target"),
      outlined.right,
    );
  });
});
