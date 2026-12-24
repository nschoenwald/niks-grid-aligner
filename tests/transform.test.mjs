/**
 * Moving placed content with a straightened image. Run with: node --test "tests/*.test.mjs"
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { project, straightenFit } from "../scripts/solver.js";
import {
  contentUpdates, imageCorners, placementMatrix, projectiveMover, sceneMatrix, stretchMatrix
} from "../scripts/transform.js";

globalThis.CONST = { GRID_SNAPPING_MODES: { CENTER: 0x1, EDGE_MIDPOINT: 0x2, VERTEX: 0xF0 } };

const IMAGE = { width: 1500, height: 1200 };
const FILL = { anchorX: 0.5, anchorY: 0.5, offsetX: 0, offsetY: 0, fit: "fill", scaleX: 1, scaleY: 1, rotation: 0 };
const ROTATED = [70 * Math.cos(0.04), -70 * Math.sin(0.04), 90, 70 * Math.sin(0.04), 70 * Math.cos(0.04), -40, 0, 0, 1];
const PERSPECTIVE = [64, 6, 60, -3, 58, 40, 0.0016, 0.0022, 1];

/** A square grid with the few methods the transform needs */
function squareGrid(size) {
  return {
    size, sizeX: size, sizeY: size, isGridless: false,
    getOffset: ({ x, y }) => ({ i: Math.floor(y / size), j: Math.floor(x / size) }),
    getCenterPoint: ({ i, j }) => ({ x: (j + 0.5) * size, y: (i + 0.5) * size }),
    getSnappedPoint: ({ x, y }, { mode }) => {
      const half = mode === 0xF0 ? 0 : size / 2;
      return { x: (Math.round((x - half) / size) * size) + half, y: (Math.round((y - half) / size) * size) + half };
    }
  };
}

function makeScene(width, height, size, content = {}) {
  const grid = squareGrid(size);
  const pad = length => Math.ceil((length * 0.25) / size) * size;
  const scene = { grid, dimensions: { sceneX: pad(width), sceneY: pad(height), sceneWidth: width, sceneHeight: height } };
  for ( const name of ["tokens", "walls", "tiles", "drawings", "lights", "sounds", "notes", "regions"] ) {
    scene[name] = (content[name] ?? []).map((d, i) => ({ id: `${name}${i}`, toObject: () => structuredClone(d), level: "a", levels: new Set(), ...d }));
    scene[name].get = id => scene[name].find(d => d.id === id);
  }
  for ( const t of scene.tokens ) {
    t.getSize = () => ({ width: t.width * size, height: t.height * size });
    t.getSnappedPosition = p => grid.getSnappedPoint(p, { mode: 0xF0 });
  }
  return scene;
}

/** Straighten a scene of the image's own size to 100 px squares, and back again */
function setup(h, content) {
  const before = makeScene(1500, 1200, 100, content);
  const to = straightenFit(h, 1500, 1200, 100);
  const after = makeScene(to.width, to.height, 100, content);
  const old = { placement: placementMatrix(FILL, before.dimensions, IMAGE), output: null };
  const next = { placement: placementMatrix(FILL, after.dimensions, to), output: to };
  const there = projectiveMover(sceneMatrix(old, next), imageCorners(old.placement, IMAGE));
  const back = projectiveMover(sceneMatrix(next, old), imageCorners(next.placement, to));
  const onImage = ({ x, y }) => project(to.matrix, x - after.dimensions.sceneX, y - after.dimensions.sceneY);
  return { before, after, there, back, onImage, updates: contentUpdates(before, after, () => there) };
}

const near = (a, b, tolerance, message) =>
  assert.ok(Math.hypot(a.x - b.x, a.y - b.y) <= tolerance, `${message ?? "off"}: ${JSON.stringify([a, b])}`);

// The scene's image starts at 400, 300
const at = (x, y) => ({ x: x + 400, y: y + 300 });

for ( const [name, h] of Object.entries({ rotated: ROTATED, perspective: PERSPECTIVE }) ) {
  test(`${name}: points and walls stay on their spot of the image, also on the way back`, () => {
    const wall = [at(100, 150), at(1300, 1000)];
    const { updates, onImage, there, back } = setup(h, {
      walls: [{ c: wall.flatMap(p => [p.x, p.y]) }], lights: [{ ...at(700, 500), rotation: 0 }], sounds: [at(20, 1180)]
    });
    const { c } = updates.walls[0];
    near(onImage({ x: c[0], y: c[1] }), { x: 100, y: 150 }, 1);
    near(onImage({ x: c[2], y: c[3] }), { x: 1300, y: 1000 }, 1);
    near(onImage(updates.lights[0]), { x: 700, y: 500 }, 1);
    near(onImage(updates.sounds[0]), { x: 20, y: 1180 }, 1);
    for ( const p of wall ) {
      const q = there.point(p.x, p.y);
      near(back.point(q.x, q.y), p, 1e-6);
    }
  });

  test(`${name}: a token on the grid is on the grid again, and its aura stays on it`, () => {
    const { updates } = setup(h, {
      tokens: [{ x: 1000, y: 800, width: 1, height: 1, rotation: 90, light: { angle: 360 }, sight: { angle: 360 } }],
      regions: [{
        attachment: { token: "tokens0" },
        shapes: [{ type: "emanation", radius: 200, gridBased: true, base: { type: "token", x: 1000, y: 800, width: 1, height: 1 } }]
      }]
    });
    const [token] = updates.tokens;
    assert.deepEqual([token.x % 100, token.y % 100, token.rotation], [0, 0, undefined]);
    const [aura] = updates.regions[0].shapes;
    assert.deepEqual([aura.base.x, aura.base.y, aura.radius], [token.x, token.y, 200]);
  });

  test(`${name}: every point of a rotated polygon drawing stays on its spot`, () => {
    const points = [0, 0, 200, 40, 120, 100, 30, 80];
    const world = d => {
      const { width, height } = d.shape;
      const a = (d.rotation * Math.PI) / 180;
      return [0, 2, 4, 6].map(i => {
        const [x, y] = [d.shape.points[i] - (width / 2), d.shape.points[i + 1] - (height / 2)];
        return {
          x: d.x + (width / 2) + (x * Math.cos(a)) - (y * Math.sin(a)),
          y: d.y + (height / 2) + (x * Math.sin(a)) + (y * Math.cos(a))
        };
      });
    };
    const drawing = { ...at(700, 500), rotation: 20, shape: { type: "p", width: 200, height: 100, points } };
    const { updates, onImage } = setup(h, { drawings: [drawing] });
    const old = world(drawing);
    world(updates.drawings[0]).forEach((p, i) => near(onImage(p), { x: old[i].x - 400, y: old[i].y - 300 }, 0.05));
  });
}

test("a tile turns with a rotated image", () => {
  const tile = { ...at(700, 500), width: 300, height: 200, rotation: 0, texture: { anchorX: 0.5, anchorY: 0.5 } };
  const { updates, onImage } = setup(ROTATED, { tiles: [tile] });
  const [t] = updates.tiles;
  near(onImage(t), { x: 700, y: 500 }, 1);
  assert.ok(Math.abs(t.rotation - (360 - ((0.04 * 180) / Math.PI))) < 0.01);
  assert.ok(Math.abs(t.width - ((300 * 100) / 70)) <= 1);
});

test("a rectangular region becomes a polygon only where the image is tilted", () => {
  const regions = [{ shapes: [{ type: "rectangle", ...at(300, 300), width: 600, height: 400, anchorX: 0, anchorY: 0, rotation: 0 }] }];
  assert.equal(setup(ROTATED, { regions }).updates.regions[0].shapes[0].type, "rectangle");
  const { updates, onImage } = setup(PERSPECTIVE, { regions });
  const [shape] = updates.regions[0].shapes;
  assert.equal(shape.type, "polygon");
  near(onImage({ x: shape.points[4], y: shape.points[5] }), { x: 900, y: 700 }, 0.05);
});

test("content far outside a tilted image stays in reach", () => {
  const { there } = setup(PERSPECTIVE, {});
  for ( const [x, y] of [[-5000, -5000], [9000, 9000], [0, 0], [-90000, 400]] ) {
    const p = there.point(x, y);
    assert.ok(Math.hypot(p.x, p.y) < 50000, JSON.stringify(p));
  }
});

test("an image is placed like Foundry draws it", () => {
  const d = { sceneX: 400, sceneY: 300, sceneWidth: 1500, sceneHeight: 1200 };
  // Half size, moved 100 px right, turned by 90° around its middle, which is the middle of the scene
  const m = placementMatrix({ ...FILL, scaleX: 0.5, scaleY: 0.5, offsetX: 100, rotation: 90 }, d, IMAGE);
  near(project(m, 750, 600), { x: 1250, y: 900 }, 1e-9);
  near(project(m, 0, 0), { x: 1250 + 300, y: 900 - 375 }, 1e-9);
});

test("only content with a mover is updated", () => {
  const scene = makeScene(1500, 1200, 100, {
    walls: [{ c: [500, 500, 600, 600], levels: new Set(["a"]) }, { c: [500, 500, 600, 600], levels: new Set(["b"]) }],
    tokens: [{ x: 1000, y: 800, width: 1, height: 1, level: "b", light: { angle: 360 }, sight: { angle: 360 } }]
  });
  const d = scene.dimensions;
  const shift = projectiveMover(stretchMatrix(d, { ...d, sceneX: d.sceneX + 100 }), imageCorners(placementMatrix(FILL, d, IMAGE), IMAGE));
  const updates = contentUpdates(scene, scene, (name, doc) => (name === "tokens" ? doc.level === "a" : doc.levels.has("a")) ? shift : null);
  assert.deepEqual(updates, { walls: [{ _id: "walls0", c: [600, 500, 700, 600] }] });
});
