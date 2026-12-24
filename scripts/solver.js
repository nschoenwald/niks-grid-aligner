/**
 * Grid maths. No Foundry or DOM dependencies, so it can run and be tested on its own.
 *
 * A grid is a homography `h` (9 numbers, row-major, h[8] = 1) that maps grid coordinates (column, row) to image pixels.
 */

/** Largest allowed difference from the full fit, in cells, for a simpler model to be chosen after refinement. */
export const REFINED_TOLERANCE = 0.02;

/** The same limit for a fit from clicks alone, which are far less exact. */
export const CLICK_TOLERANCE = 0.2;

/** How far a measured line may be from the fitted grid, in pixels. Large squares allow a little more. */
const MAX_LINE_ERROR = 1.5;

/** Share of the lines measured in the marked block that have to agree with the grid for it to be trusted. */
const MIN_INLIER_SHARE = 0.5;

/**
 * What a fit needs to be trusted: the share of the block's line segments that agree with it, and how many standard
 * deviations that is above chance. Set on 65 published battlemaps with known grids, where most wrong fits stay below
 * 0.2 and 2, and most right ones are above 0.3 and 10.
 */
const MIN_EVIDENCE = { share: 0.2, excess: 6 };

/** Most line segments measured in one pass. Larger grids are sampled evenly, which is just as exact and much faster. */
const MAX_EDGES = 4000;

/** Most columns or rows a grid can have on one image. More than this comes from corners that make no sense. */
const MAX_LINES = 4096;

/**
 * @typedef {object} Observation  A measured point on a grid line.
 * @property {number} c    Column of the point on the line
 * @property {number} r    Row of the point on the line
 * @property {number} nx   Line normal, x
 * @property {number} ny   Line normal, y
 * @property {number} qx   Measured image position, x
 * @property {number} qy   Measured image position, y
 */

/**
 * @typedef {object} GrayImage
 * @property {Float32Array} data
 * @property {number} width
 * @property {number} height
 */

/* -------------------------------------------- */
/*  Linear algebra                              */
/* -------------------------------------------- */

/**
 * Solve A x = b by Gaussian elimination with partial pivoting.
 * @param {number[][]} A
 * @param {number[]} b
 * @returns {number[]|null}  Null when the system is singular.
 */
export function solveLinear(A, b) {
  const n = b.length;
  const M = A.map((row, i) => [...row, b[i]]);
  for ( let k = 0; k < n; k++ ) {
    let pivot = k;
    for ( let i = k + 1; i < n; i++ ) if ( Math.abs(M[i][k]) > Math.abs(M[pivot][k]) ) pivot = i;
    if ( Math.abs(M[pivot][k]) < 1e-12 ) return null;
    [M[k], M[pivot]] = [M[pivot], M[k]];
    for ( let i = k + 1; i < n; i++ ) {
      const factor = M[i][k] / M[k][k];
      for ( let j = k; j <= n; j++ ) M[i][j] -= factor * M[k][j];
    }
  }
  const x = new Array(n).fill(0);
  for ( let i = n - 1; i >= 0; i-- ) {
    let sum = M[i][n];
    for ( let j = i + 1; j < n; j++ ) sum -= M[i][j] * x[j];
    x[i] = sum / M[i][i];
  }
  return x;
}

/**
 * @param {number[]} a  3×3, row-major
 * @param {number[]} b  3×3, row-major
 * @returns {number[]}  a × b, normalized so the last element is 1
 */
export function multiply(a, b) {
  const m = new Array(9);
  for ( let i = 0; i < 3; i++ ) {
    for ( let j = 0; j < 3; j++ ) {
      m[(i * 3) + j] = (a[i * 3] * b[j]) + (a[(i * 3) + 1] * b[j + 3]) + (a[(i * 3) + 2] * b[j + 6]);
    }
  }
  return m.map(v => v / m[8]);
}

/**
 * @param {number[]} h  3×3, row-major
 * @returns {number[]}  The inverse, normalized so the last element is 1
 */
export function invert(h) {
  const [a, b, c, d, e, f, g, i, j] = h;
  const m = [
    (e * j) - (f * i), (c * i) - (b * j), (b * f) - (c * e),
    (f * g) - (d * j), (a * j) - (c * g), (c * d) - (a * f),
    (d * i) - (e * g), (b * g) - (a * i), (a * e) - (b * d)
  ];
  return m.map(v => v / m[8]);
}

/**
 * @param {number[]} h
 * @param {number} x
 * @param {number} y
 * @returns {{x: number, y: number}}
 */
export function project(h, x, y) {
  const w = (h[6] * x) + (h[7] * y) + h[8];
  return { x: ((h[0] * x) + (h[1] * y) + h[2]) / w, y: ((h[3] * x) + (h[4] * y) + h[5]) / w };
}

/* -------------------------------------------- */
/*  Fit from four corners                       */
/* -------------------------------------------- */

/**
 * Sort four clicked points into top-left, top-right, bottom-right, bottom-left, in any click order.
 * @param {{x: number, y: number}[]} points
 * @returns {{x: number, y: number}[]}
 */
export function orderCorners(points) {
  const cx = points.reduce((s, p) => s + p.x, 0) / points.length;
  const cy = points.reduce((s, p) => s + p.y, 0) / points.length;
  const sorted = [...points].sort((a, b) => Math.atan2(a.y - cy, a.x - cx) - Math.atan2(b.y - cy, b.x - cx));
  let first = 0;
  sorted.forEach((p, i) => {
    if ( (p.x + p.y) < (sorted[first].x + sorted[first].y) ) first = i;
  });
  return sorted.map((_, i) => sorted[(first + i) % sorted.length]);
}

/**
 * @param {{x: number, y: number}[]} corners  Clockwise on screen
 * @returns {boolean}  False when a corner lies inside the others, or (nearly) on a line with its neighbours
 */
function isConvex(corners) {
  return corners.every((b, i) => {
    const a = corners[(i + 3) % 4];
    const c = corners[(i + 1) % 4];
    const cross = ((b.x - a.x) * (c.y - b.y)) - ((b.y - a.y) * (c.x - b.x));
    const lengths = Math.hypot(b.x - a.x, b.y - a.y) * Math.hypot(c.x - b.x, c.y - b.y);
    return cross > (lengths * 0.02);
  });
}

/**
 * @param {{x: number, y: number}[]} corners  Top-left, top-right, bottom-right, bottom-left, in image pixels
 * @param {number} cols                       Columns in the marked block
 * @param {number} rows                       Rows in the marked block
 * @returns {number[]|null}                   Null when the corners aren't a proper four-sided block
 */
export function homographyFromCorners(corners, cols, rows) {
  if ( !isConvex(corners) ) return null;
  const grid = [[0, 0], [cols, 0], [cols, rows], [0, rows]];
  const A = [];
  const b = [];
  corners.forEach(({ x, y }, i) => {
    const [c, r] = grid[i];
    A.push([c, r, 1, 0, 0, 0, -c * x, -r * x]);
    b.push(x);
    A.push([0, 0, 0, c, r, 1, -c * y, -r * y]);
    b.push(y);
  });
  const s = solveLinear(A, b);
  return s ? [...s, 1] : null;
}

/* -------------------------------------------- */
/*  Line measurement                            */
/* -------------------------------------------- */

/**
 * @param {GrayImage} gray
 * @param {number} x
 * @param {number} y
 * @returns {number}
 */
function sample(gray, x, y) {
  const px = x - 0.5; // Image coordinates run along pixel edges, so a pixel's centre is at +0.5
  const py = y - 0.5;
  const x0 = Math.floor(px);
  const y0 = Math.floor(py);
  const fx = px - x0;
  const fy = py - y0;
  const { data, width } = gray;
  const i = (y0 * width) + x0;
  return (((data[i] * (1 - fx)) + (data[i + 1] * fx)) * (1 - fy))
    + (((data[i + width] * (1 - fx)) + (data[i + width + 1] * fx)) * fy);
}

/**
 * @param {ArrayLike<number>} values
 * @returns {number}
 */
function median(values) {
  if ( !values.length ) return 0;
  const s = Array.from(values).sort((a, b) => a - b);
  return s[s.length >> 1];
}

/**
 * Find the strongest line in a brightness profile. Grid lines can be dark, light or both (a dark line with a light
 * edge), so it looks for the narrow band that differs most from the surroundings and takes its centre.
 * @param {number[]} profile  Evenly spaced samples
 * @param {number} band       Width of the band in samples
 * @returns {{index: number, strength: number}|null}
 */
function findRidge(profile, band) {
  const base = median(profile);
  const abs = profile.map(v => Math.abs(v - base));
  const noise = median(abs);
  let best = -1;
  let bestSum = 0;
  let sum = 0;
  for ( let i = 0; i < abs.length; i++ ) {
    sum += abs[i];
    if ( i >= band ) sum -= abs[i - band];
    if ( (i >= band - 1) && (sum > bestSum) ) {
      bestSum = sum;
      best = i - band + 1;
    }
  }
  if ( best < 0 ) return null;
  const strength = bestSum / band;
  if ( (strength < 1.5) || (strength < (noise * 2.5)) ) return null;
  let weight = 0;
  let moment = 0;
  for ( let i = best; i < best + band; i++ ) {
    weight += abs[i];
    moment += abs[i] * i;
  }
  return { index: moment / weight, strength };
}

/**
 * @param {number[]} values
 * @param {number} start
 * @param {number} length
 * @returns {Float64Array|null}  The window with its mean removed and unit length, or null when it is flat.
 */
function normalizedWindow(values, start, length) {
  const w = new Float64Array(length);
  let mean = 0;
  for ( let i = 0; i < length; i++ ) mean += values[start + i] / length;
  let norm = 0;
  for ( let i = 0; i < length; i++ ) {
    w[i] = values[start + i] - mean;
    norm += w[i] * w[i];
  }
  if ( norm < 1e-6 ) return null;
  norm = Math.sqrt(norm);
  for ( let i = 0; i < length; i++ ) w[i] /= norm;
  return w;
}

/**
 * Slide a template over a profile and return the best match.
 * @param {number[]} profile
 * @param {Float64Array} template
 * @returns {{index: number, whole: number, score: number}|null}  `index` is the sub-sample start of the best match.
 */
function matchTemplate(profile, template) {
  const length = template.length;
  const scores = new Float64Array(profile.length - length + 1);
  let best = -1;
  for ( let k = 0; k < scores.length; k++ ) {
    let sum = 0;
    let squares = 0;
    let score = 0;
    for ( let i = 0; i < length; i++ ) {
      const v = profile[k + i];
      sum += v;
      squares += v * v;
      score += v * template[i]; // The template's mean is zero, so the window's mean drops out
    }
    const norm = squares - ((sum * sum) / length);
    if ( norm < 1e-6 ) continue;
    scores[k] = score / Math.sqrt(norm);
    if ( (best < 0) || (scores[k] > scores[best]) ) best = k;
  }
  if ( best < 0 ) return null;
  let offset = 0;
  if ( (best > 0) && (best < scores.length - 1) ) {
    const denominator = scores[best - 1] - (2 * scores[best]) + scores[best + 1];
    if ( denominator < 0 ) offset = Math.max(-0.5, Math.min(0.5, 0.5 * (scores[best - 1] - scores[best + 1]) / denominator));
  }
  return { index: best + offset, whole: best, score: scores[best] };
}

/**
 * Centre of the line inside a template: the balance point of its strongest narrow band.
 * @param {Float64Array} template
 * @param {number} band
 * @returns {number}
 */
function templateCentre(template, band) {
  const base = median(template);
  const abs = Array.from(template, v => Math.abs(v - base));
  let best = 0;
  let bestSum = -1;
  for ( let k = 0; k <= abs.length - band; k++ ) {
    let sum = 0;
    for ( let i = k; i < k + band; i++ ) sum += abs[i];
    if ( sum > bestSum ) {
      bestSum = sum;
      best = k;
    }
  }
  let weight = 0;
  let moment = 0;
  for ( let i = best; i < best + band; i++ ) {
    weight += abs[i];
    moment += abs[i] * i;
  }
  return weight ? moment / weight : (abs.length - 1) / 2;
}

/**
 * Measure where the grid lines really are, near where `h` predicts them. Every map draws its grid differently (dark,
 * light, or dark with light edges), so the line's shape is learned from the map itself, and only edges that match it
 * count. The shape comes from the block the GM marked, which is known to show the grid, and is then reused for the
 * rest of the map. That keeps walls, shorelines and floor texture out of the fit.
 * @param {GrayImage} gray
 * @param {number[]} h
 * @param {{c0: number, c1: number, r0: number, r1: number}} range  Grid range to measure
 * @param {number} radius                                           Search distance in pixels
 * @param {{template: Float64Array, strength: number}} [learned]    Line shape from an earlier pass
 * @returns {{observations: Observation[], learned: {template: Float64Array, strength: number}|null, rate: number,
 *   edges: number}}  `rate` is the share of the range's line segments that was looked at, `edges` their number.
 */
export function collectObservations(gray, h, range, radius, learned = null) {
  const step = 0.5;
  const half = 8;
  const reach = Math.round(radius / step);
  const count = (2 * (reach + half)) + 1;
  const middle = reach + half;
  const span = (2 * half) + 1;
  const margin = Math.ceil((reach + half) * step) + 2;
  const inside = p => (p.x >= margin) && (p.y >= margin) && (p.x < gray.width - margin) && (p.y < gray.height - margin);
  const along = [0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8];
  const edges = [];

  const measure = (c, r, dc, dr) => {
    const a = project(h, c, r);
    const b = project(h, c + dc, r + dr);
    if ( !inside(a) || !inside(b) ) return;
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const length = Math.hypot(dx, dy);
    if ( length < 6 ) return;
    const nx = -dy / length;
    const ny = dx / length;
    const profile = new Array(count).fill(0);
    for ( const t of along ) {
      const px = a.x + (dx * t);
      const py = a.y + (dy * t);
      for ( let k = 0; k < count; k++ ) {
        const d = (k - middle) * step;
        profile[k] += sample(gray, px + (nx * d), py + (ny * d)) / along.length;
      }
    }
    edges.push({
      c: c + (dc / 2), r: r + (dr / 2), nx, ny, mx: (a.x + b.x) / 2, my: (a.y + b.y) / 2,
      profile: highPass(profile, 10)
    });
  };
  const cols = range.c1 - range.c0;
  const rows = range.r1 - range.r0;
  const rate = Math.min(1, MAX_EDGES / (((cols + 1) * rows) + ((rows + 1) * cols)));

  // An additive (R2) sequence over columns and rows picks an even spread without a repeating pattern
  const picked = (c, r) => {
    if ( rate === 1 ) return true;
    const v = (c * 0.7548776662466927) + (r * 0.5698402909980532);
    return (v - Math.floor(v)) < rate;
  };
  for ( let c = range.c0; c <= range.c1; c++ ) {
    for ( let r = range.r0; r < range.r1; r++ ) if ( picked(c, r) ) measure(c, r, 0, 1);
  }
  for ( let r = range.r0; r <= range.r1; r++ ) {
    for ( let c = range.c0; c < range.c1; c++ ) if ( picked(c, r) ) measure(c, r, 1, 0);
  }
  const none = { observations: [], learned, rate, edges: edges.length };
  if ( edges.length < 8 ) return none;

  let template = learned?.template ?? null;
  let strength = learned?.strength ?? 0;
  if ( !template ) {

    // First template: the average of all edges around its strongest band
    const average = new Array(count).fill(0);
    for ( const e of edges ) for ( let k = 0; k < count; k++ ) average[k] += e.profile[k] / edges.length;
    const ridge = findRidge(average, 4);
    const centre = ridge ? ridge.index : middle;
    const start = Math.max(0, Math.min(count - span, Math.round(centre) - half));
    template = normalizedWindow(average, start, span);
    if ( !template ) return none;

    // Sharpen it: align the edges that match, average them again
    for ( let round = 0; round < 4; round++ ) {
      const sum = new Float64Array(span);
      let used = 0;
      for ( const e of edges ) {
        const match = matchTemplate(e.profile, template);
        if ( !match || (match.score < 0.5) ) continue;
        const w = normalizedWindow(e.profile, match.whole, span);
        for ( let i = 0; i < span; i++ ) sum[i] += w[i];
        used++;
      }
      if ( used < 4 ) return none;
      template = normalizedWindow(Array.from(sum), 0, span);
      if ( !template ) return none;
    }
    const strengths = [];
    for ( const e of edges ) {
      const match = matchTemplate(e.profile, template);
      if ( match && (match.score >= 0.6) ) strengths.push(windowStrength(e.profile, match.whole, span));
    }
    strength = median(strengths);
    if ( !(strength > 0) ) return none;
  }

  const centre = templateCentre(template, 7);
  const observations = [];
  for ( const e of edges ) {
    const match = matchTemplate(e.profile, template);
    if ( !match || (match.score < 0.72) ) continue;
    if ( windowStrength(e.profile, match.whole, span) < strength * 0.45 ) continue;
    const d = (match.index + centre - middle) * step;
    observations.push({ c: e.c, r: e.r, nx: e.nx, ny: e.ny, qx: e.mx + (e.nx * d), qy: e.my + (e.ny * d) });
  }
  return { observations, learned: { template, strength }, rate, edges: edges.length };
}

/**
 * Remove slow brightness changes, so a gradient can't look like a line.
 * @param {number[]} values
 * @param {number} radius
 * @returns {number[]}
 */
function highPass(values, radius) {
  const sums = new Float64Array(values.length + 1);
  for ( let i = 0; i < values.length; i++ ) sums[i + 1] = sums[i] + values[i];
  return values.map((v, i) => {
    const from = Math.max(0, i - radius);
    const to = Math.min(values.length, i + radius + 1);
    return v - ((sums[to] - sums[from]) / (to - from));
  });
}

/**
 * @param {number[]} values
 * @param {number} start
 * @param {number} length
 * @returns {number}  Root mean square of the window
 */
function windowStrength(values, start, length) {
  let sum = 0;
  for ( let i = start; i < start + length; i++ ) sum += values[i] * values[i];
  return Math.sqrt(sum / length);
}

/* -------------------------------------------- */
/*  Counting squares                            */
/* -------------------------------------------- */

/** Most squares per side that are looked for in a marked block. */
const MAX_COUNT = 100;

/** Smallest square, in analysis pixels, that is looked for. */
const MIN_CELL = 8;

/** How well evenly spaced lines have to explain the brightness across the block for a count to be trusted. */
const MIN_COUNT_SCORE = 0.34;

/** Largest difference between a square's sides for a count to be trusted. */
const MAX_COUNT_STRETCH = 1.35;

/**
 * How line-like the block is at each position from its first to its last side. Each position is looked at in many
 * short strips, and their middle value counts, so a wall or other art that covers less than half of them drops out.
 * @param {GrayImage} gray
 * @param {number[]} unit      Maps the unit square to the block
 * @param {boolean} columns    Look for lines between columns, otherwise between rows
 * @param {number} length      Length of the block in this direction, in pixels
 * @returns {Float64Array}     One value every half pixel, never negative
 */
function lineProfile(gray, unit, columns, length) {
  const count = Math.round(length * 2) + 1;
  const strips = 32;
  const profiles = [];
  for ( let s = 0; s < strips; s++ ) {
    const values = new Array(count).fill(0);
    for ( let k = 0; k < count; k++ ) {
      const u = k / (count - 1);
      for ( let i = 0; i < 6; i++ ) {
        const v = 0.02 + (0.96 * ((s + ((i + 0.5) / 6)) / strips));
        const p = columns ? project(unit, u, v) : project(unit, v, u);
        const x = Math.max(1, Math.min(gray.width - 2, p.x));
        const y = Math.max(1, Math.min(gray.height - 2, p.y));
        values[k] += sample(gray, x, y) / 6;
      }
    }
    profiles.push(highPass(values, 12));
  }
  const out = new Float64Array(count);
  const column = new Float64Array(strips);
  for ( let k = 0; k < count; k++ ) {
    for ( let s = 0; s < strips; s++ ) column[s] = profiles[s][k];
    column.sort();
    let sum = 0;
    for ( let s = strips / 4; s < strips * 3 / 4; s++ ) sum += column[s];
    out[k] = Math.abs(sum / (strips / 2));
  }
  return out;
}

/**
 * The number of evenly spaced squares that explains a line profile best. The score is the correlation between the
 * profile and a comb of lines: a count that is too low leaves lines unexplained, one that is too high expects lines
 * where there are none.
 * @param {Float64Array} profile
 * @param {number} length   Length in pixels
 * @returns {{count: number, score: number}|null}
 */
function countCells(profile, length) {
  const size = profile.length;

  // One very strong line must not outweigh all others
  const sorted = Float64Array.from(profile).sort();
  const cap = sorted[Math.floor(size * 0.97)];
  const values = profile.map(v => Math.min(v, cap));
  const mean = values.reduce((s, v) => s + v, 0) / size;
  const deviation = Math.sqrt(values.reduce((s, v) => s + ((v - mean) ** 2), 0) / size);
  if ( !(deviation > 0.05) ) return null;

  // The line itself is the brightest of a few samples, since its width isn't known
  const wide = 5;
  const near = new Float64Array(size);
  for ( let k = 0; k < size; k++ ) {
    let sum = 0;
    let n = 0;
    for ( let i = Math.max(0, k - 2); i <= Math.min(size - 1, k + 2); i++ ) {
      sum += values[i];
      n++;
    }
    near[k] = sum / n;
  }
  const limit = Math.min(MAX_COUNT, Math.floor(length / MIN_CELL));
  let best = null;
  for ( let n = 1; n <= limit; n++ ) {
    const share = (wide * n) / size;
    const slack = Math.min(5, Math.floor(size / n / 6));
    for ( let a = -slack; a <= slack; a++ ) {
      for ( let b = -slack; b <= slack; b++ ) {
        let sum = 0;
        for ( let i = 0; i <= n; i++ ) {
          const k = Math.round(a + ((i / n) * (size - 1 + b - a)));
          sum += near[Math.max(0, Math.min(size - 1, k))];
        }
        const score = ((sum / (n + 1)) - mean) / deviation * Math.sqrt(share / (1 - share));
        if ( !best || (score > best.score) ) best = { count: n, score };
      }
    }
  }
  return best;
}

/**
 * Count the squares between four corners.
 * @param {GrayImage} gray
 * @param {{x: number, y: number}[]} corners  Top-left, top-right, bottom-right, bottom-left
 * @returns {{cols: number, rows: number, score: number}|null}  Null when the lines don't give a clear answer
 */
export function detectCount(gray, corners) {
  const unit = homographyFromCorners(corners, 1, 1);
  if ( !unit ) return null;
  const [a, b, c, d] = corners;
  const width = (Math.hypot(b.x - a.x, b.y - a.y) + Math.hypot(c.x - d.x, c.y - d.y)) / 2;
  const height = (Math.hypot(d.x - a.x, d.y - a.y) + Math.hypot(c.x - b.x, c.y - b.y)) / 2;
  if ( Math.min(width, height) < MIN_CELL ) return null;
  const cols = countCells(lineProfile(gray, unit, true, width), width);
  const rows = countCells(lineProfile(gray, unit, false, height), height);
  if ( !cols || !rows ) return null;
  const score = Math.min(cols.score, rows.score);
  const stretch = (width / cols.count) / (height / rows.count);
  if ( (score < MIN_COUNT_SCORE) || (Math.max(stretch, 1 / stretch) > MAX_COUNT_STRETCH) ) return null;
  return { cols: cols.count, rows: rows.count, score };
}

/* -------------------------------------------- */
/*  Fitting                                     */
/* -------------------------------------------- */

/** The values of a homography that each grid model may change. */
const FREE = { scale: [0, 2, 4, 5], affine: [0, 1, 2, 3, 4, 5], projective: [0, 1, 2, 3, 4, 5, 6, 7] };

/** Share of the best model's lines that a simpler model has to explain to be preferred. */
const SIMPLER_SHARE = 0.9;

/**
 * Fit the simplest grid that explains the lines. A few badly measured lines can bend a perspective grid by several
 * squares on the far side of the map, while a simpler one can't follow them.
 * @param {Observation[]} obs
 * @param {{scale: number[], affine: number[], projective: number[]}} starts
 * @param {number} tolerance   How far a line may be off, in pixels
 * @returns {{h: number[], inliers: Observation[], rms: number, model: string, starts: object}}
 */
function fitSimplest(obs, starts, tolerance) {
  const fits = Object.keys(FREE).map(model => {
    const { h } = fitProjective(obs, starts[model], FREE[model]);
    const residual = o => {
      const q = project(h, o.c, o.r);
      return (o.nx * (q.x - o.qx)) + (o.ny * (q.y - o.qy));
    };
    const inliers = obs.filter(o => Math.abs(residual(o)) <= tolerance);
    const rms = Math.sqrt(inliers.reduce((sum, o) => sum + (residual(o) ** 2), 0) / Math.max(1, inliers.length));
    return { model, h, inliers, rms };
  });
  const most = Math.max(...fits.map(f => f.inliers.length));
  const best = fits.find(f => f.inliers.length >= (most * SIMPLER_SHARE));
  return { ...best, starts: Object.fromEntries(fits.map(f => [f.model, f.h])) };
}

/**
 * Robust projective fit to line observations (Levenberg-Marquardt with Tukey weights).
 * @param {Observation[]} obs
 * @param {number[]} start
 * @param {number[]} [free]   Which of the eight values may change. The others keep their value from `start`.
 * @returns {{h: number[], inliers: Observation[], rms: number}}
 */
export function fitProjective(obs, start, free = FREE.projective) {
  const size = free.length;
  let p = start.slice(0, 8);
  const residual = (v, o) => {
    const q = project([...v, 1], o.c, o.r);
    return (o.nx * (q.x - o.qx)) + (o.ny * (q.y - o.qy));
  };
  let lambda = 1e-4;
  let scale = 1;
  for ( let iteration = 0; iteration < 12; iteration++ ) {
    const errors = obs.map(o => residual(p, o));
    scale = Math.max(0.2, 1.4826 * median(errors.map(Math.abs)));
    const cutoff = 4.685 * scale;
    const JTJ = Array.from({ length: size }, () => new Array(size).fill(0));
    const JTe = new Array(size).fill(0);
    let cost = 0;
    obs.forEach((o, n) => {
      const e = errors[n];
      if ( Math.abs(e) >= cutoff ) {
        cost += cutoff * cutoff;
        return;
      }
      cost += e * e;
      const u = 1 - ((e / cutoff) ** 2);
      const weight = u * u;
      const w = (p[6] * o.c) + (p[7] * o.r) + 1;
      const x = ((p[0] * o.c) + (p[1] * o.r) + p[2]) / w;
      const y = ((p[3] * o.c) + (p[4] * o.r) + p[5]) / w;
      const J = [
        (o.nx * o.c) / w, (o.nx * o.r) / w, o.nx / w,
        (o.ny * o.c) / w, (o.ny * o.r) / w, o.ny / w,
        -(o.c * ((o.nx * x) + (o.ny * y))) / w,
        -(o.r * ((o.nx * x) + (o.ny * y))) / w
      ];
      for ( let i = 0; i < size; i++ ) {
        const Ji = J[free[i]];
        JTe[i] += weight * Ji * e;
        for ( let j = 0; j < size; j++ ) JTJ[i][j] += weight * Ji * J[free[j]];
      }
    });

    // Scale the columns: the perspective terms are many orders of magnitude smaller than the others
    const D = JTJ.map((row, i) => Math.sqrt(row[i]) || 1);
    const A = JTJ.map((row, i) => row.map((v, j) => (v / (D[i] * D[j])) + (i === j ? lambda : 0)));
    const step = solveLinear(A, JTe.map((v, i) => -v / D[i]));
    if ( !step ) break;
    const next = [...p];
    free.forEach((index, i) => next[index] += step[i] / D[i]);
    const nextCost = obs.reduce((sum, o) => sum + Math.min(residual(next, o) ** 2, cutoff * cutoff), 0);
    if ( nextCost <= cost ) {
      const moved = step.reduce((m, v) => Math.max(m, Math.abs(v)), 0);
      p = next;
      lambda = Math.max(1e-9, lambda / 3);
      if ( moved < 1e-7 ) break;
    }
    else lambda *= 4;
  }
  const h = [...p, 1];
  const limit = Math.max(0.75, 3 * scale);
  const inliers = obs.filter(o => Math.abs(residual(p, o)) <= limit);
  const rms = Math.sqrt(inliers.reduce((s, o) => s + (residual(p, o) ** 2), 0) / Math.max(1, inliers.length));
  return { h, inliers, rms };
}

/**
 * The part of the grid that covers the image, in whole cells.
 * @param {number[]} h
 * @param {number} width
 * @param {number} height
 * @returns {{c0: number, c1: number, r0: number, r1: number}|null}  Null when the grid can't cover the image: its
 *   horizon crosses the image, or it would have an absurd number of cells.
 */
export function gridBounds(h, width, height) {
  const inverse = invert(h);
  const depth = p => (inverse[6] * p.x) + (inverse[7] * p.y) + inverse[8];
  const corners = [{ x: 0, y: 0 }, { x: width, y: 0 }, { x: width, y: height }, { x: 0, y: height }];

  // The whole image has to be on the same side of the horizon as the marked block
  const block = depth(project(h, 0, 0));
  if ( !corners.every(p => (depth(p) / block) > 0) ) return null;

  const points = corners.map(p => project(inverse, p.x, p.y));
  const eps = 1e-2;
  const bounds = {
    c0: Math.floor(Math.min(...points.map(p => p.x)) + eps),
    c1: Math.ceil(Math.max(...points.map(p => p.x)) - eps),
    r0: Math.floor(Math.min(...points.map(p => p.y)) + eps),
    r1: Math.ceil(Math.max(...points.map(p => p.y)) - eps)
  };
  const usable = n => (n >= 1) && (n <= MAX_LINES);
  return usable(bounds.c1 - bounds.c0) && usable(bounds.r1 - bounds.r0) ? bounds : null;
}

/**
 * The visible part of a grid line, in image pixels. With strong perspective, a line can run past the horizon outside
 * the image, where its points would land on the wrong side.
 * @param {number[]} h
 * @param {number} c0
 * @param {number} r0
 * @param {number} c1
 * @param {number} r1
 * @returns {[{x: number, y: number}, {x: number, y: number}]|null}
 */
export function gridLine(h, c0, r0, c1, r1) {
  const near = 1e-3;
  const w0 = (h[6] * c0) + (h[7] * r0) + h[8];
  const w1 = (h[6] * c1) + (h[7] * r1) + h[8];
  if ( (w0 < near) && (w1 < near) ) return null;
  const cut = (near - w0) / (w1 - w0);
  const at = t => project(h, c0 + ((c1 - c0) * t), r0 + ((r1 - r0) * t));
  return [at(w0 < near ? cut : 0), at(w1 < near ? cut : 1)];
}

/**
 * How clearly the lines of the marked block follow a grid. The lines are searched in a much wider band than they may
 * be off, so on a map without a grid only a known share of them lands on the grid by chance.
 * @param {GrayImage} gray
 * @param {number[]} h
 * @param {number} cols
 * @param {number} rows
 * @param {number} cell        Size of a square in pixels
 * @param {number} tolerance   How far a line may be off, in pixels
 * @param {{template: Float64Array, strength: number}} learned
 * @returns {{share: number, excess: number}}  Share of all line segments that agree, and how many standard deviations
 *   that is above chance
 */
function gridEvidence(gray, h, cols, rows, cell, tolerance, learned) {
  const radius = Math.min(12, Math.max(4, cell * 0.3));
  const { observations, edges } = collectObservations(gray, h, { c0: 0, c1: cols, r0: 0, r1: rows }, radius, learned);
  const hits = observations.filter(o => {
    const q = project(h, o.c, o.r);
    return Math.abs((o.nx * (q.x - o.qx)) + (o.ny * (q.y - o.qy))) <= tolerance;
  }).length;
  const chance = Math.min(0.9, tolerance / radius);
  const n = observations.length;
  const excess = n ? (hits - (n * chance)) / Math.sqrt(n * chance * (1 - chance)) : 0;
  return { share: edges ? hits / edges : 0, excess };
}

/**
 * Refine a fit against the image. It first settles on the marked block, then grows outward a few cells at a time, so
 * an error can never jump a whole cell.
 * @param {GrayImage} gray
 * @param {number[]} start
 * @param {number} cols
 * @param {number} rows
 * @returns {{h: number[], inliers: Observation[], rms: number, model: string, measured: number}|null}  Null if too few lines were found.
 */
export function refineGrid(gray, start, cols, rows) {
  const a = project(start, 0, 0);
  const b = project(start, cols, rows);
  const cell = Math.hypot(b.x - a.x, b.y - a.y) / Math.hypot(cols, rows);
  const range = { c0: 0, c1: cols, r0: 0, r1: rows };

  const tolerance = Math.max(MAX_LINE_ERROR, cell * 0.02);
  let starts = { ...linearModels(cornerObservations(start, cols, rows), start), projective: start };

  // Settle on the block, learning the line shape again each time as the fit sharpens
  let h = start;
  let learned = null;
  let result = null;
  let measured = 0;
  let density = 1;
  for ( let pass = 0; pass < 5; pass++ ) {
    const radius = Math.min(10, Math.max(2.5, cell * [0.24, 0.16, 0.1, 0.08, 0.08].at(pass)));
    const collected = collectObservations(gray, h, range, radius);
    if ( !collected.learned || (collected.observations.length < 12) ) break;
    const fit = fitSimplest(collected.observations, starts, tolerance);
    if ( fit.inliers.length < 10 ) break;
    h = fit.h;
    starts = fit.starts;
    learned = collected.learned;
    result = fit;
    measured = collected.observations.length;
    density = collected.rate;
  }
  if ( !result || (result.inliers.length < (measured * MIN_INLIER_SHARE)) ) return null;

  // Grow outward with the learned shape. Counts are compared per measured share, since large ranges are only sampled.
  const enough = (fit, rate) => fit.inliers.length >= (result.inliers.length * 0.6 * (rate / density));
  const radius = Math.max(2.5, Math.min(6, cell * 0.08));
  const improve = () => {
    const { observations, rate } = collectObservations(gray, h, range, radius, learned);
    if ( observations.length < 12 ) return;
    const fit = fitSimplest(observations, starts, tolerance);
    if ( !enough(fit, rate) ) return;
    h = fit.h;
    starts = fit.starts;
    result = fit;
    measured = observations.length;
    density = rate;
  };
  for ( let pass = 0; pass < 40; pass++ ) {
    const bounds = gridBounds(h, gray.width, gray.height);
    if ( !bounds ) break;
    const grow = Math.max(2, Math.ceil(Math.max(range.c1 - range.c0, range.r1 - range.r0) / 4));
    const next = {
      c0: Math.max(bounds.c0, range.c0 - grow),
      c1: Math.min(bounds.c1, range.c1 + grow),
      r0: Math.max(bounds.r0, range.r0 - grow),
      r1: Math.min(bounds.r1, range.r1 + grow)
    };
    const covered = (next.c0 >= range.c0) && (next.c1 <= range.c1) && (next.r0 >= range.r0) && (next.r1 <= range.r1);
    if ( covered ) break;
    Object.assign(range, next);
    improve();
  }

  // One last pass over everything with the final fit
  improve();
  const { inliers, rms, model } = result;
  const evidence = gridEvidence(gray, h, cols, rows, cell, tolerance, learned);
  if ( (evidence.share < MIN_EVIDENCE.share) || (evidence.excess < MIN_EVIDENCE.excess) ) return null;
  return { h: result.h, inliers, rms, model, measured };
}

/**
 * @param {Observation[]} obs
 * @param {function(Observation): number[]} design  Coefficients of one observation, each multiplied by the normal
 * @returns {number[]|null}
 */
function fitLinear(obs, design) {
  const size = design(obs[0]).length;
  const A = Array.from({ length: size }, () => new Array(size).fill(0));
  const b = new Array(size).fill(0);
  for ( const o of obs ) {
    const row = design(o);
    const rhs = (o.nx * o.qx) + (o.ny * o.qy);
    for ( let i = 0; i < size; i++ ) {
      b[i] += row[i] * rhs;
      for ( let j = 0; j < size; j++ ) A[i][j] += row[i] * row[j];
    }
  }
  return solveLinear(A, b);
}

/**
 * The best straight and the best affine grid for observations.
 * @param {Observation[]} obs
 * @param {number[]} h   Used for a model that can't be fitted
 * @returns {{scale: number[], affine: number[]}}
 */
function linearModels(obs, h) {
  const s = fitLinear(obs, o => [o.nx * o.c, o.nx, o.ny * o.r, o.ny]);
  const a = fitLinear(obs, o => [o.nx * o.c, o.nx * o.r, o.nx, o.ny * o.c, o.ny * o.r, o.ny]);
  return {
    scale: s ? [s[0], 0, s[1], 0, s[2], s[3], 0, 0, 1] : h,
    affine: a ? [a[0], a[1], a[2], a[3], a[4], a[5], 0, 0, 1] : h
  };
}

/**
 * Observations that pin down a grid from its four corners only.
 * @param {number[]} h
 * @param {number} cols
 * @param {number} rows
 * @returns {Observation[]}
 */
function cornerObservations(h, cols, rows) {
  const out = [];
  for ( const [c, r] of [[0, 0], [cols, 0], [cols, rows], [0, rows]] ) {
    const q = project(h, c, r);
    out.push({ c, r, nx: 1, ny: 0, qx: q.x, qy: q.y }, { c, r, nx: 0, ny: 1, qx: q.x, qy: q.y });
  }
  return out;
}

/**
 * Compare the grid models and choose the simplest that fits.
 * @param {number[]} h                 The full (projective) fit
 * @param {Observation[]|null} inliers Refined observations, or null for a fit from clicks
 * @param {number} cols
 * @param {number} rows
 * @returns {{kind: "scale"|"rotated"|"sheared"|"perspective", models: {scale: number[], affine: number[],
 *   projective: number[]}, drift: {scale: number, affine: number}, cell: {width: number, height: number},
 *   rotation: number, refined: boolean}}
 */
export function classifyGrid(h, inliers, cols, rows) {
  const refined = !!inliers?.length;
  const obs = refined ? inliers : cornerObservations(h, cols, rows);
  const tolerance = refined ? REFINED_TOLERANCE : CLICK_TOLERANCE;

  const { scale, affine } = linearModels(obs, h);

  const cellWidth = Math.hypot(affine[0], affine[3]);
  const cellHeight = Math.hypot(affine[1], affine[4]);
  const cellSize = (cellWidth + cellHeight) / 2;
  const points = refined ? obs.filter((_, i) => i % Math.ceil(obs.length / 2000) === 0) : obs;
  const drift = model => points.reduce((max, o) => {
    const p = project(h, o.c, o.r);
    const m = project(model, o.c, o.r);
    return Math.max(max, Math.hypot(p.x - m.x, p.y - m.y) / cellSize);
  }, 0);
  const scaleDrift = drift(scale);
  const affineDrift = drift(affine);

  const rotation = (Math.atan2(affine[3], affine[0]) * 180) / Math.PI;
  const shear = Math.abs(((Math.atan2(-affine[1], affine[4]) * 180) / Math.PI) - rotation);
  let kind = "perspective";
  if ( scaleDrift <= tolerance ) kind = "scale";
  else if ( affineDrift <= tolerance ) kind = shear < 0.25 ? "rotated" : "sheared";

  const useScale = kind === "scale";
  return {
    kind,
    models: { scale, affine, projective: h },
    drift: { scale: scaleDrift, affine: affineDrift },
    cell: { width: useScale ? scale[0] : cellWidth, height: useScale ? scale[4] : cellHeight },
    rotation,
    refined
  };
}

/* -------------------------------------------- */
/*  Results                                     */
/* -------------------------------------------- */

/**
 * Scene settings that line an image up with the grid without changing the file. Foundry's grid starts at a multiple
 * of the grid size, and a positive shift moves the image left or up.
 * @param {number[]} scale    Scale model
 * @param {number} width      Image width
 * @param {number} height     Image height
 * @param {number} target     Target grid size
 * @returns {{width: number, height: number, shiftX: number, shiftY: number, size: number}}
 */
export function sceneFit(scale, width, height, target) {
  const shift = (origin, cell) => {
    let value = Math.round((origin * target) / cell) % target;
    if ( value > target / 2 ) value -= target;
    if ( value <= -target / 2 ) value += target;
    return value === 0 ? 0 : value;
  };
  return {
    width: Math.round((width * target) / scale[0]),
    height: Math.round((height * target) / scale[4]),
    shiftX: shift(scale[2], scale[0]),
    shiftY: shift(scale[5], scale[4]),
    size: target
  };
}

/**
 * Output of a straightened image.
 * @param {number[]} h        Model used for straightening
 * @param {number} width      Image width
 * @param {number} height     Image height
 * @param {number} target     Target grid size
 * @returns {{width: number, height: number, cols: number, rows: number, matrix: number[]}|null}  `matrix` maps output
 *   pixels to image pixels. Null when the grid can't cover the image.
 */
export function straightenFit(h, width, height, target) {
  const bounds = gridBounds(h, width, height);
  if ( !bounds ) return null;
  const { c0, c1, r0, r1 } = bounds;
  const cols = c1 - c0;
  const rows = r1 - r0;
  const toGrid = [1 / target, 0, c0, 0, 1 / target, r0, 0, 0, 1];
  return { width: cols * target, height: rows * target, cols, rows, matrix: multiply(h, toGrid) };
}

/**
 * Pull a clicked point onto the nearest grid crossing.
 * @param {GrayImage} gray
 * @param {number} x
 * @param {number} y
 * @param {number} radius   Search distance in pixels
 * @returns {{x: number, y: number}}  The original point when no clear crossing is near.
 */
export function snapToCrossing(gray, x, y, radius) {
  const arm = Math.max(6, radius * 2);
  const margin = radius + arm + 2;
  if ( (x < margin) || (y < margin) || (x >= gray.width - margin) || (y >= gray.height - margin) ) return { x, y };
  const across = (horizontal) => {
    const profile = [];
    for ( let d = -radius; d <= radius; d += 0.5 ) {
      let sum = 0;
      let n = 0;
      for ( let t = -arm; t <= arm; t++ ) {
        if ( Math.abs(t) < 2 ) continue;
        sum += horizontal ? sample(gray, x + d, y + t) : sample(gray, x + t, y + d);
        n++;
      }
      profile.push(sum / n);
    }
    const ridge = findRidge(profile, 4);
    return ridge ? (ridge.index * 0.5) - radius : null;
  };
  const dx = across(true);
  const dy = across(false);
  return { x: dx === null ? x : x + dx, y: dy === null ? y : y + dy };
}
