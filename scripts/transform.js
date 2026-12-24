/**
 * Moving placed content along with an image that gets straightened, or goes back to the original.
 *
 * Foundry's own repositioning only stretches the scene. Straightening also turns, shears or tilts the image, so every
 * position goes through the same 3×3 matrix as the pixels under it. Points, walls and polygons end up exactly on their
 * spot. Tiles and simple shapes can only be moved, turned and resized, so they get the closest match.
 */

/** Shapes may miss their exact outline by this many pixels before a region gets a polygon instead. */
const MAX_SHAPE_ERROR = 2;

const DEGREES = 180 / Math.PI;

/* -------------------------------------------- */
/*  The map from old to new scene positions     */
/* -------------------------------------------- */

/** a × b for row-major 3×3 matrices. Not normalized: the horizon may run through the scene's origin. */
function product(a, b) {
  return a.map((_, i) => {
    const row = i - (i % 3);
    const col = i % 3;
    return (a[row] * b[col]) + (a[row + 1] * b[col + 3]) + (a[row + 2] * b[col + 6]);
  });
}

/** The inverse of a 3×3 matrix up to a factor, which makes no difference for projecting points. */
function adjugate([a, b, c, d, e, f, g, h, i]) {
  return [
    (e * i) - (f * h), (c * h) - (b * i), (b * f) - (c * e),
    (f * g) - (d * i), (a * i) - (c * g), (c * d) - (a * f),
    (d * h) - (e * g), (b * g) - (a * h), (a * e) - (b * d)
  ];
}

function apply(m, x, y) {
  const w = (m[6] * x) + (m[7] * y) + m[8];
  return { x: ((m[0] * x) + (m[1] * y) + m[2]) / w, y: ((m[3] * x) + (m[4] * y) + m[5]) / w };
}

/**
 * Where Foundry draws a level's image.
 * @param {object} textures   Level#textures
 * @param {{sceneX: number, sceneY: number, sceneWidth: number, sceneHeight: number}} dimensions  Scene#dimensions
 * @param {{width: number, height: number}} image  Size of the shown file
 * @returns {number[]}  3×3, row-major, from image pixels to scene positions
 */
export function placementMatrix(textures, dimensions, image) {
  const { sceneX, sceneY, sceneWidth, sceneHeight } = dimensions;
  let sx = sceneWidth / image.width;
  let sy = sceneHeight / image.height;
  if ( textures.fit === "cover" ) sx = sy = Math.max(sx, sy);
  else if ( textures.fit === "contain" ) sx = sy = Math.min(sx, sy);
  else if ( textures.fit === "width" ) sy = sx;
  else if ( textures.fit === "height" ) sx = sy;
  sx *= textures.scaleX;
  sy *= textures.scaleY;
  const cos = Math.cos(textures.rotation / DEGREES);
  const sin = Math.sin(textures.rotation / DEGREES);
  const ax = textures.anchorX * image.width * sx;
  const ay = textures.anchorY * image.height * sy;
  return [
    cos * sx, -sin * sy, sceneX + (sceneWidth / 2) + textures.offsetX - (cos * ax) + (sin * ay),
    sin * sx, cos * sy, sceneY + (sceneHeight / 2) + textures.offsetY - (sin * ax) - (cos * ay),
    0, 0, 1
  ];
}

/**
 * @typedef {object} ShownImage
 * @property {number[]} placement       From `placementMatrix`
 * @property {{matrix: number[]}|null} output  Straightened output that is shown, or null for the original image
 */

/**
 * How positions in a scene move when its image changes.
 * @param {ShownImage} from
 * @param {ShownImage} to
 * @returns {number[]}  3×3, row-major, up to a factor
 */
export function sceneMatrix(from, to) {
  let m = adjugate(from.placement);
  if ( from.output ) m = product(from.output.matrix, m);
  if ( to.output ) m = product(adjugate(to.output.matrix), m);
  return product(to.placement, m);
}

/**
 * How positions move when the scene area is only stretched.
 * @param {object} before   Scene#dimensions now
 * @param {object} after    Scene#dimensions afterwards
 * @returns {number[]}
 */
export function stretchMatrix(before, after) {
  const sx = after.sceneWidth / before.sceneWidth;
  const sy = after.sceneHeight / before.sceneHeight;
  return [sx, 0, after.sceneX - (before.sceneX * sx), 0, sy, after.sceneY - (before.sceneY * sy), 0, 0, 1];
}

/**
 * @param {number[]} matrix  3×3, row-major, up to a factor
 * @param {number} x
 * @param {number} y
 * @returns {{x: number, y: number}}
 */
export function projectBack(matrix, x, y) {
  return apply(adjugate(matrix), x, y);
}

/**
 * @param {number[]} placement   From `placementMatrix`
 * @param {{width: number, height: number}} image
 * @returns {{x: number, y: number}[]}  The image's corners in the scene
 */
export function imageCorners(placement, { width, height }) {
  return [[0, 0], [width, 0], [width, height], [0, height]].map(([x, y]) => apply(placement, x, y));
}

/**
 * @typedef {object} Mover
 * @property {function(number, number): {x: number, y: number}} point   Old to new position
 * @property {function(number, number): {x: number, y: number}} back    New to old position
 * @property {function(number, number): {angle: number, scale: number}} local  Turn in degrees and scale around a point
 */

/**
 * @param {function(number, number): {x: number, y: number}} point
 * @param {function(number, number): {x: number, y: number}} back
 * @returns {Mover}
 */
function createMover(point, back) {
  const local = (x, y) => {
    const [l, r, t, b] = [point(x - 1, y), point(x + 1, y), point(x, y - 1), point(x, y + 1)];
    const [xx, xy, yx, yy] = [r.x - l.x, r.y - l.y, b.x - t.x, b.y - t.y].map(v => v / 2);
    return { angle: Math.atan2(xy - yx, xx + yy) * DEGREES, scale: Math.sqrt(Math.abs((xx * yy) - (xy * yx))) };
  };
  return { point, back, local };
}

/**
 * @param {number[]} matrix  From `sceneMatrix`
 * @param {{x: number, y: number}[]} corners   Corners of the image as it is shown now
 * @returns {Mover}
 */
export function projectiveMover(matrix, corners) {
  const cx = corners.reduce((sum, p) => sum + p.x, 0) / 4;
  const cy = corners.reduce((sum, p) => sum + p.y, 0) / 4;
  const depth = (x, y) => (matrix[6] * x) + (matrix[7] * y) + matrix[8];
  const centre = depth(cx, cy);
  const limit = Math.max(0.02, Math.min(...corners.map(p => depth(p.x, p.y) / centre)) / 2);

  // Content far outside a tilted image can lie near or behind the horizon, where positions run off to infinity.
  // It is pulled toward the image just enough to stay in reach.
  const point = (x, y) => {
    const d = depth(x, y) / centre;
    if ( d < limit ) {
      const t = (1 - limit) / (1 - d);
      x = cx + ((x - cx) * t);
      y = cy + ((y - cy) * t);
    }
    return apply(matrix, x, y);
  };
  const inverse = adjugate(matrix);
  return createMover(point, (x, y) => apply(inverse, x, y));
}

/**
 * Moves things rigidly along with a point, e.g. a region with the token it is attached to.
 * @param {{x: number, y: number}} from
 * @param {{x: number, y: number}} to
 * @param {number} scale
 * @param {number} angle   In degrees
 * @returns {Mover}
 */
function rigidMover(from, to, scale, angle) {
  const cos = Math.cos(angle / DEGREES);
  const sin = Math.sin(angle / DEGREES);
  return createMover((x, y) => {
    const dx = (x - from.x) * scale;
    const dy = (y - from.y) * scale;
    return { x: to.x + (cos * dx) - (sin * dy), y: to.y + (sin * dx) + (cos * dy) };
  }, (x, y) => {
    const dx = (x - to.x) / scale;
    const dy = (y - to.y) / scale;
    return { x: from.x + (cos * dx) + (sin * dy), y: from.y + (cos * dy) - (sin * dx) };
  });
}

/* -------------------------------------------- */
/*  Geometry helpers                            */
/* -------------------------------------------- */

const clamp = (value, min, max) => Math.min(max, Math.max(min, value));

/** Three decimals, without -0 */
const tidy = value => (Math.round(value * 1000) / 1000) + 0;

const whole = value => Math.round(value) + 0;

const tidyAngle = angle => tidy(((angle % 360) + 360) % 360) % 360;

function rotate(x, y, angle) {
  const cos = Math.cos(angle / DEGREES);
  const sin = Math.sin(angle / DEGREES);
  return { x: (cos * x) - (sin * y), y: (sin * x) + (cos * y) };
}

/** Centre of a rectangle that is placed and turned by its anchor */
function centreFromAnchor({ x, y, width, height, anchorX, anchorY, rotation }) {
  const d = rotate((0.5 - anchorX) * width, (0.5 - anchorY) * height, rotation);
  return { x: x + d.x, y: y + d.y };
}

function anchorFromCentre(centre, width, height, anchorX, anchorY, rotation) {
  const d = rotate((0.5 - anchorX) * width, (0.5 - anchorY) * height, rotation);
  return { x: centre.x - d.x, y: centre.y - d.y };
}

/**
 * The rectangle that comes closest to where a rectangle's corners go.
 * @param {Mover} mover
 * @param {{x: number, y: number}} centre
 * @param {number} width
 * @param {number} height
 * @param {number} rotation
 * @returns {{centre: {x: number, y: number}, width: number, height: number, rotation: number,
 *   corners: {x: number, y: number}[], error: number}}  `corners` are the exact ones, `error` is how far they are from
 *   the returned rectangle
 */
function moveBox(mover, centre, width, height, rotation) {
  // Lines and points still need a direction
  const w = Math.max(width, 1);
  const h = Math.max(height, 1);
  const units = [[-0.5, -0.5], [0.5, -0.5], [0.5, 0.5], [-0.5, 0.5]];
  const corners = units.map(([u, v]) => {
    const d = rotate(u * w, v * h, rotation);
    return mover.point(centre.x + d.x, centre.y + d.y);
  });
  const [a, b, c, d] = corners;
  const across = { x: (b.x - a.x + c.x - d.x) / 2, y: (b.y - a.y + c.y - d.y) / 2 };
  const down = { x: (d.x - a.x + c.x - b.x) / 2, y: (d.y - a.y + c.y - b.y) / 2 };
  const newW = Math.hypot(across.x, across.y);
  const newH = Math.hypot(down.x, down.y);
  const turned = Math.atan2((across.y / newW) - (down.x / newH), (across.x / newW) + (down.y / newH)) * DEGREES;
  const middle = { x: (a.x + b.x + c.x + d.x) / 4, y: (a.y + b.y + c.y + d.y) / 4 };
  const error = Math.max(...units.map(([u, v], i) => {
    const o = rotate(u * newW, v * newH, turned);
    return Math.hypot(middle.x + o.x - corners[i].x, middle.y + o.y - corners[i].y);
  }));
  return { centre: middle, width: newW * (width / w), height: newH * (height / h), rotation: turned, corners, error };
}

/* -------------------------------------------- */
/*  Documents                                   */
/* -------------------------------------------- */

/**
 * @param {string} name     Collection
 * @param {Document} doc    Placed document
 * @returns {string[]}      Ids of the levels it belongs to. Empty when it's on all of them.
 */
export function documentLevels(name, doc) {
  return name === "tokens" ? [doc.level] : [...doc.levels];
}

/**
 * @param {Scene} scene
 * @param {Scene} after    The scene with its new size and grid
 * @param {function(string, Document): Mover|null} moverFor   How a document of a collection moves. Null if it stays.
 * @returns {Record<string, object[]>}  Updates for placed documents, to be part of the scene's update
 */
export function contentUpdates(scene, after, moverFor) {
  const moved = new Map();
  const steps = {
    tokens: (t, mover) => moveToken(t, after.tokens.get(t.id), mover, moved),
    walls: (w, mover) => {
      const a = mover.point(w.c[0], w.c[1]);
      const b = mover.point(w.c[2], w.c[3]);
      return { _id: w.id, c: [a.x, a.y, b.x, b.y].map(whole) };
    },
    tiles: moveTile,
    drawings: moveDrawing,
    lights: (l, mover) => {
      const p = mover.point(l.x, l.y);
      return { _id: l.id, x: whole(p.x), y: whole(p.y), rotation: tidyAngle(l.rotation + mover.local(l.x, l.y).angle) };
    },
    sounds: (s, mover) => {
      const p = mover.point(s.x, s.y);
      return { _id: s.id, x: whole(p.x), y: whole(p.y) };
    },
    notes: (n, mover) => {
      const p = mover.point(n.x, n.y);
      const { scale } = mover.local(n.x, n.y);
      return {
        _id: n.id, x: whole(p.x), y: whole(p.y),
        iconSize: Math.max(32, Math.round(n.iconSize * scale)),
        fontSize: clamp(Math.round(n.fontSize * scale), 8, 128)
      };
    },
    regions: (r, mover) => ({
      _id: r.id, shapes: r.toObject().shapes.map(s => moveShape(s, mover, scene.grid, after.grid)), _shapeConstraints: null
    })
  };

  const updates = {};
  for ( const [name, step] of Object.entries(steps) ) { // Tokens first: attached regions go where their token goes
    const list = [];
    for ( const doc of scene[name] ) {
      const token = name === "regions" ? doc.attachment?.token : null;
      const mover = token && scene.tokens.get(token) ? moved.get(token) : moverFor(name, doc);
      if ( mover ) list.push(step(doc, mover));
    }
    if ( list.length ) updates[name] = list;
  }
  return updates;
}

/**
 * Tokens keep their size in squares and stay on their spot of the map. One that was on the grid is on it again after.
 * @param {TokenDocument} token
 * @param {TokenDocument} copy                 The same token in the scene's changed copy
 * @param {Mover} mover
 * @param {Map<string, Mover>} moved           Receives how the token moved, for regions attached to it
 */
function moveToken(token, copy, mover, moved) {
  const { x, y } = token;
  const size = token.getSize();
  const newSize = copy.getSize();
  const centre = { x: x + (size.width / 2), y: y + (size.height / 2) };
  const p = mover.point(centre.x, centre.y);
  let position = { x: p.x - (newSize.width / 2), y: p.y - (newSize.height / 2) };
  const snapped = token.getSnappedPosition({ x, y });
  if ( (Math.abs(snapped.x - x) <= 1) && (Math.abs(snapped.y - y) <= 1) ) position = copy.getSnappedPosition(position);
  const update = { _id: token.id, x: whole(position.x), y: whole(position.y), _movementHistory: [] };

  // The art stays upright on the new grid. Only a cone of light or sight has to keep pointing at the same thing.
  const { light, sight } = token;
  const pointed = (sight.enabled && (sight.angle < 360)) || ((light.angle < 360) && ((light.dim > 0) || (light.bright > 0)));
  const angle = pointed ? mover.local(centre.x, centre.y).angle : 0;
  if ( pointed ) update.rotation = tidyAngle(token.rotation + angle);

  const target = { x: update.x + (newSize.width / 2), y: update.y + (newSize.height / 2) };
  moved.set(token.id, rigidMover(centre, target, newSize.width / size.width, angle));
  return update;
}

function moveTile(tile, mover) {
  const { x, y, width, height, rotation } = tile;
  const { anchorX, anchorY } = tile.texture;
  const box = moveBox(mover, centreFromAnchor({ x, y, width, height, anchorX, anchorY, rotation }), width, height, rotation);
  const size = [box.width, box.height].map((v, i) => Math.max(Math.round(v), Math.min(1, [width, height][i])));
  const angle = tidyAngle(box.rotation);
  const p = anchorFromCentre(box.centre, size[0], size[1], anchorX, anchorY, angle);
  return { _id: tile.id, x: whole(p.x), y: whole(p.y), width: size[0], height: size[1], rotation: angle };
}

function moveDrawing(drawing, mover) {
  const { x, y, rotation } = drawing;
  const { type, radius } = drawing.shape;
  const width = drawing.shape.width ?? 0;
  const height = drawing.shape.height ?? 0;
  const points = drawing.shape.points ?? [];
  const centre = { x: x + (width / 2), y: y + (height / 2) };
  const box = moveBox(mover, centre, width, height, rotation);
  const angle = tidyAngle(box.rotation);
  if ( (type !== "p") || !points.length ) {
    const shape = { width: whole(box.width), height: whole(box.height) };
    if ( radius ) shape.radius = Math.max(1, Math.round(radius * mover.local(centre.x, centre.y).scale));
    return {
      _id: drawing.id, x: tidy(box.centre.x - (shape.width / 2)), y: tidy(box.centre.y - (shape.height / 2)),
      rotation: angle, shape
    };
  }

  // Every point moves on its own. The points are saved without the drawing's rotation, which turns them again.
  const flat = [];
  for ( let i = 0; i < points.length; i += 2 ) {
    const d = rotate(points[i] - (width / 2), points[i + 1] - (height / 2), rotation);
    const p = mover.point(centre.x + d.x, centre.y + d.y);
    flat.push(rotate(p.x, p.y, -angle));
  }
  const left = Math.min(...flat.map(p => p.x));
  const top = Math.min(...flat.map(p => p.y));
  const shape = {
    width: whole(Math.max(...flat.map(p => p.x)) - left),
    height: whole(Math.max(...flat.map(p => p.y)) - top),
    points: flat.flatMap(p => [tidy(p.x - left), tidy(p.y - top)])
  };
  const middle = rotate(left + (shape.width / 2), top + (shape.height / 2), angle);
  return {
    _id: drawing.id, x: tidy(middle.x - (shape.width / 2)), y: tidy(middle.y - (shape.height / 2)), rotation: angle, shape
  };
}

/* -------------------------------------------- */
/*  Region shapes                               */
/* -------------------------------------------- */

/**
 * @param {object} shape        Source data of a region shape
 * @param {Mover} mover
 * @param {BaseGrid} grid       The scene's grid now
 * @param {BaseGrid} newGrid    The scene's grid afterwards
 * @returns {object}            Source data of the moved shape
 */
function moveShape(shape, mover, grid, newGrid) {
  switch ( shape.type ) {
    case "polygon": {
      const points = [];
      for ( let i = 0; i < shape.points.length; i += 2 ) {
        const p = mover.point(shape.points[i], shape.points[i + 1]);
        points.push(tidy(p.x), tidy(p.y));
      }
      return { ...shape, points, origin: moveOrigin(shape.origin, mover) };
    }
    case "grid": return { ...shape, offsets: moveCells(shape.offsets, mover, grid, newGrid), origin: moveOrigin(shape.origin, mover) };
    case "emanation": {
      const base = moveShape(shape.base, mover, grid, newGrid);
      const at = shapeCentre(shape.base);
      const scale = shape.gridBased ? newGrid.size / grid.size : mover.local(at.x, at.y).scale;
      return { ...shape, base, radius: tidy(shape.radius * scale) };
    }
    case "token": {
      const half = { x: (shape.width * grid.sizeX) / 2, y: (shape.height * grid.sizeY) / 2 };
      const p = mover.point(shape.x + half.x, shape.y + half.y);
      const corner = { x: p.x - ((shape.width * newGrid.sizeX) / 2), y: p.y - ((shape.height * newGrid.sizeY) / 2) };
      const { x, y } = snapLike(shape, corner, grid, newGrid);
      return { ...shape, x: whole(x), y: whole(y) };
    }
  }
  if ( shape.gridBased ) return moveGridBased(shape, mover, grid, newGrid);
  if ( shape.type === "rectangle" ) return moveRectangle(shape, mover);

  const { angle, scale } = mover.local(shape.x, shape.y);
  const p = mover.point(shape.x, shape.y);
  const result = { ...shape, x: tidy(p.x), y: tidy(p.y) };
  switch ( shape.type ) {
    case "ellipse": {
      const box = moveBox(mover, shape, shape.radiusX * 2, shape.radiusY * 2, shape.rotation);
      return {
        ...shape, x: tidy(box.centre.x), y: tidy(box.centre.y), radiusX: tidy(box.width / 2), radiusY: tidy(box.height / 2),
        rotation: tidyAngle(box.rotation)
      };
    }
    case "line":
    case "cone": {
      // Both ends of the axis stay on their spot
      const key = shape.type === "line" ? "length" : "radius";
      const d = rotate(shape[key], 0, shape.rotation);
      const end = mover.point(shape.x + d.x, shape.y + d.y);
      const long = Math.hypot(end.x - p.x, end.y - p.y);
      result[key] = tidy(long);
      result.rotation = tidyAngle(long > 0 ? Math.atan2(end.y - p.y, end.x - p.x) * DEGREES : shape.rotation + angle);
      if ( shape.type === "line" ) result.width = tidy(shape.width * scale);
      return result;
    }
    case "ring":
      result.innerWidth = tidy(shape.innerWidth * scale);
      result.outerWidth = tidy(shape.outerWidth * scale);
      // Falls through: rings also have a radius
    case "circle":
      result.radius = tidy(shape.radius * scale);
      return result;
  }
  throw new Error(`Unknown region shape "${shape.type}"`);
}

function moveOrigin(origin, mover) {
  if ( !origin ) return origin;
  const p = mover.point(origin.x, origin.y);
  return { x: tidy(p.x), y: tidy(p.y) };
}

/** A point somewhere inside a shape, to measure the local scale at */
function shapeCentre(shape) {
  if ( shape.type === "polygon" ) return { x: shape.points[0] ?? 0, y: shape.points[1] ?? 0 };
  if ( shape.type === "grid" ) return shape.origin ?? { x: 0, y: 0 };
  return { x: shape.x, y: shape.y };
}

function moveRectangle(shape, mover) {
  const { width, height, anchorX, anchorY, rotation } = shape;
  const box = moveBox(mover, centreFromAnchor(shape), width, height, rotation);

  // A tilted or sheared rectangle isn't one anymore
  if ( (box.error > MAX_SHAPE_ERROR) && (width >= 1) && (height >= 1) ) {
    return {
      type: "polygon", hole: shape.hole, points: box.corners.flatMap(p => [tidy(p.x), tidy(p.y)]),
      origin: moveOrigin({ x: shape.x, y: shape.y }, mover)
    };
  }
  const angle = tidyAngle(box.rotation);
  const p = anchorFromCentre(box.centre, box.width, box.height, anchorX, anchorY, angle);
  return { ...shape, x: tidy(p.x), y: tidy(p.y), width: tidy(box.width), height: tidy(box.height), rotation: angle };
}

/** Shapes measured in squares, e.g. spell areas, keep their size in squares. */
function moveGridBased(shape, mover, grid, newGrid) {
  const ratio = newGrid.size / grid.size;
  const { x, y } = snapLike(shape, mover.point(shape.x, shape.y), grid, newGrid);
  const result = { ...shape, x: tidy(x), y: tidy(y) };
  for ( const key of ["width", "height", "radius", "radiusX", "radiusY", "innerWidth", "outerWidth", "length"] ) {
    if ( key in shape ) result[key] = tidy(shape[key] * ratio);
  }

  // One that is parallel to the grid stays parallel
  const parallel = (shape.type === "rectangle") && ((shape.rotation % 90) === 0);
  if ( ("rotation" in shape) && !parallel ) result.rotation = tidyAngle(shape.rotation + mover.local(shape.x, shape.y).angle);
  return result;
}

/**
 * Put a point back on the grid if it was on the grid before.
 * @param {{x: number, y: number}} old
 * @param {{x: number, y: number}} point   Its new position
 * @param {BaseGrid} grid
 * @param {BaseGrid} newGrid
 * @returns {{x: number, y: number}}
 */
function snapLike(old, point, grid, newGrid) {
  if ( grid.isGridless || newGrid.isGridless ) return point;
  const { VERTEX, CENTER, EDGE_MIDPOINT } = CONST.GRID_SNAPPING_MODES;
  const mode = [VERTEX, CENTER, EDGE_MIDPOINT].find(m => {
    const s = grid.getSnappedPoint({ x: old.x, y: old.y }, { mode: m });
    return (Math.abs(s.x - old.x) <= 1) && (Math.abs(s.y - old.y) <= 1);
  });
  return mode ? newGrid.getSnappedPoint(point, { mode }) : point;
}

/**
 * The squares of the new grid whose centre was in one of the old squares.
 * @param {{i: number, j: number}[]} offsets
 * @param {Mover} mover
 * @param {BaseGrid} grid
 * @param {BaseGrid} newGrid
 * @returns {{i: number, j: number}[]}
 */
function moveCells(offsets, mover, grid, newGrid) {
  const key = ({ i, j }) => `${i}.${j}`;
  const old = new Set(offsets.map(key));
  const cells = new Map();
  const seen = new Set();
  for ( const offset of offsets ) {
    const centre = grid.getCenterPoint(offset);
    const at = newGrid.getOffset(mover.point(centre.x, centre.y));
    const reach = clamp(Math.ceil((mover.local(centre.x, centre.y).scale * grid.size) / newGrid.size), 1, 10);
    for ( let i = at.i - reach; i <= at.i + reach; i++ ) {
      for ( let j = at.j - reach; j <= at.j + reach; j++ ) {
        const cell = { i, j };
        if ( seen.has(key(cell)) ) continue;
        seen.add(key(cell));
        const c = newGrid.getCenterPoint(cell);
        if ( old.has(key(grid.getOffset(mover.back(c.x, c.y)))) ) cells.set(key(cell), cell);
      }
    }
  }

  // Squares much smaller than the new ones can all miss a centre
  if ( !cells.size ) {
    for ( const offset of offsets ) {
      const centre = grid.getCenterPoint(offset);
      const { i, j } = newGrid.getOffset(mover.point(centre.x, centre.y));
      cells.set(key({ i, j }), { i, j });
    }
  }
  return [...cells.values()];
}
