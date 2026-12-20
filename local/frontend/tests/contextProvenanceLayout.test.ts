import assert from "node:assert/strict";
import { describe, test } from "node:test";
import {
  calculateBalancedRoleGrid,
  calculateReadableSnapshotLayout,
} from "../src/contextProvenanceLayout";

describe("balanced role grids", () => {
  test("narrows a role group when that makes its rows even", () => {
    assert.deepEqual(calculateBalancedRoleGrid(22, 12), {
      columns: 11,
      rows: 2,
      rowUnitCounts: [11, 11],
    });
  });

  test("distributes an unavoidable remainder across balanced rows", () => {
    assert.deepEqual(calculateBalancedRoleGrid(23, 12), {
      columns: 12,
      rows: 2,
      rowUnitCounts: [12, 11],
    });
    assert.deepEqual(calculateBalancedRoleGrid(30, 14), {
      columns: 10,
      rows: 3,
      rowUnitCounts: [10, 10, 10],
    });
  });

  test("does not add rows when one row already fits", () => {
    assert.deepEqual(calculateBalancedRoleGrid(5, 12), {
      columns: 5,
      rows: 1,
      rowUnitCounts: [5],
    });
  });
});

describe("readable snapshot layout", () => {
  const baseOptions = {
    rowHeight: 60,
    targetUnitHeight: 6,
    maximumUnitHeight: 6.5,
    unitGap: 0.24,
    groupGap: 0.9,
    rowPadding: 8,
    unitAspectRatio: 1.2,
    extraColumnSpan: 0.35,
  } as const;

  test("gives dense snapshots more columns while preserving a shared unit size", () => {
    const sparse = calculateReadableSnapshotLayout({
      ...baseOptions,
      roleUnitCounts: [12, 1, 1],
      availableWidth: 400,
    });
    const dense = calculateReadableSnapshotLayout({
      ...baseOptions,
      rowHeight: 70,
      roleUnitCounts: [54, 10, 5],
      availableWidth: 800,
    });

    assert.equal(sparse.unitHeight, 6);
    assert.equal(dense.unitHeight, 6);
    assert.ok(dense.columns > sparse.columns);
    assert.ok(dense.frameWidth > sparse.frameWidth);
  });

  test("uses only the width needed to reach the readable target", () => {
    const layout = calculateReadableSnapshotLayout({
      ...baseOptions,
      roleUnitCounts: [22, 3],
      availableWidth: 400,
    });

    assert.equal(layout.unitHeight, 6);
    assert.ok(layout.frameWidth < 50);
    assert.ok(layout.horizontalPadding < 2);
  });
});
