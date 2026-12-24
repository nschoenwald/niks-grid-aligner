import assert from "node:assert/strict";
import { test } from "node:test";
import {
  classifyGrid, detectCount, gridBounds, gridLine, homographyFromCorners, invert, orderCorners, project, refineGrid,
  sceneFit, straightenFit
} from "../scripts/solver.js";

/*
 * Run with `node --test "tests/*.test.mjs"` from the repo root (Node 22.7 or newer). Draws maps with a known grid and checks that
 * the solver finds it again. Not part of the released module.
 */

const WIDTH = 1500;
const HEIGHT = 1200;

const GRIDS = {
  straight: [34.36, 0, 5.3, 0, 34.36, 7.1, 0, 0, 1],
  stretched: [60, 0, 12, 0, 66, 9, 0, 0, 1],
  rotated: [58 * Math.cos(0.05), -58 * Math.sin(0.05), 60, 58 * Math.sin(0.05), 58 * Math.cos(0.05), -40, 0, 0, 1],
  perspective: [64, 6, 60, -3, 58, 40, 0.0016, 0.0022, 1]
};

const KINDS = { straight: "scale", stretched: "scale", rotated: "rotated", perspective: "perspective" };

/** Repeatable random numbers */
function randomizer(seed) {
  let value = seed;
  return () => {
    value = ((value * 1103515245) + 12345) % 2147483648;
    return value / 2147483648;
  };
}

function drawMap(grid, { lines = -45 } = {}) {
  const random = randomizer(5);
  const inverse = invert(grid);
  const data = new Float32Array(WIDTH * HEIGHT).fill(140);
  for ( let i = 0; i < 200; i++ ) {
    const [x, y, r, shade] = [random() * WIDTH, random() * HEIGHT, 10 + (random() * 60), (random() - 0.5) * 90];
    for ( let py = Math.max(0, Math.ceil(y - r)); py < Math.min(HEIGHT, y + r); py++ ) {
      for ( let px = Math.max(0, Math.ceil(x - r)); px < Math.min(WIDTH, x + r); px++ ) {
        if ( Math.hypot(px - x, py - y) < r ) data[(py * WIDTH) + px] += shade;
      }
    }
  }
  const cell = Math.hypot(grid[0], grid[3]);
  for ( let y = 0; y < HEIGHT; y++ ) {
    for ( let x = 0; x < WIDTH; x++ ) {
      const p = project(inverse, x + 0.5, y + 0.5);
      const off = Math.min(Math.abs(p.x - Math.round(p.x)), Math.abs(p.y - Math.round(p.y))) * cell;
      data[(y * WIDTH) + x] += ((random() - 0.5) * 14) + (Math.min(1, Math.max(0, 1.3 - off)) * lines);
    }
  }
  return { data, width: WIDTH, height: HEIGHT };
}

/** The corners of a block, each up to 1.5 px off like a click */
function clicks(grid, cols, rows) {
  const random = randomizer(cols + (rows * 31));
  return orderCorners([[3, 2], [3 + cols, 2], [3 + cols, 2 + rows], [3, 2 + rows]].map(([c, r]) => {
    const p = project(grid, c, r);
    return { x: p.x + ((random() - 0.5) * 3), y: p.y + ((random() - 0.5) * 3) };
  }));
}

for ( const [name, grid] of Object.entries(GRIDS) ) {
  test(`${name} grid: measures it, names it and counts its squares`, () => {
    const map = drawMap(grid);
    for ( const [cols, rows] of [[8, 8], [10, 6], [5, 9]] ) {
      const corners = clicks(grid, cols, rows);
      const counted = detectCount(map, corners);
      assert.deepEqual([counted?.cols, counted?.rows], [cols, rows]);

      const fit = refineGrid(map, homographyFromCorners(corners, cols, rows), cols, rows);
      assert.ok(fit, "no fit");
      for ( const [c, r] of [[0, 0], [15, 0], [15, 12], [0, 12]] ) {
        const found = project(fit.h, c - 3, r - 2);
        const real = project(grid, c, r);
        assert.ok(Math.hypot(found.x - real.x, found.y - real.y) < 0.5, `off at ${c}, ${r}`);
      }
      assert.equal(classifyGrid(fit.h, fit.inliers, cols, rows).kind, KINDS[name]);
    }
  });
}

test("a map without a grid gives no count", () => {
  const map = drawMap(GRIDS.straight, { lines: 0 });
  for ( const [cols, rows] of [[8, 8], [10, 6], [15, 20]] ) {
    assert.equal(detectCount(map, clicks(GRIDS.straight, cols, rows)), null);
  }
});

test("corners that aren't a block are rejected", () => {
  const corners = points => orderCorners(points.map(([x, y]) => ({ x, y })));
  assert.equal(homographyFromCorners(corners([[1000, 1000], [1700, 1000], [1250, 1200], [1000, 1700]]), 10, 10), null);
  assert.equal(homographyFromCorners(corners([[1000, 1000], [1700, 1000], [2400, 1000], [1000, 1700]]), 10, 10), null);
});

test("a horizon inside the image has no output", () => {
  const h = homographyFromCorners([[1500, 1000], [2500, 1000], [3000, 1600], [1000, 1600]].map(([x, y]) => ({ x, y })), 10, 10);
  assert.equal(gridBounds(h, 4000, 3000), null);
  assert.equal(straightenFit(h, 4000, 3000, 100), null);
});

test("lines are cut off at the horizon", () => {
  const h = [100, 0, 0, 0, 100, 0, 0, -0.1, 1];
  assert.equal(gridLine(h, 0, 11, 5, 11), null);
  const [, end] = gridLine(h, 1, 0, 1, 20);
  assert.ok(end.y > 0 && Number.isFinite(end.y));
});

test("scene values line the image up with the grid", () => {
  assert.deepEqual(sceneFit([50, 0, 10, 0, 25, 20, 0, 0, 1], 1000, 500, 100),
    { width: 2000, height: 2000, shiftX: 20, shiftY: -20, size: 100 });
});

test("a straightened image covers the map in whole squares", () => {
  const fit = straightenFit(GRIDS.rotated, WIDTH, HEIGHT, 100);
  assert.equal(fit.width, fit.cols * 100);
  const inverse = invert(fit.matrix);
  for ( const [x, y] of [[0, 0], [WIDTH, 0], [WIDTH, HEIGHT], [0, HEIGHT]] ) {
    const p = project(inverse, x, y);
    assert.ok((p.x > -2) && (p.y > -2) && (p.x < fit.width + 2) && (p.y < fit.height + 2));
  }
});
