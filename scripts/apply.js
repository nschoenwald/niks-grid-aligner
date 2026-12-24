import { LOG, MODULE_ID, PLACED_COLLECTIONS } from "./constants.js";
import { project } from "./solver.js";
import {
  contentUpdates, documentLevels, imageCorners, placementMatrix, projectBack, projectiveMover, sceneMatrix, stretchMatrix
} from "./transform.js";

/**
 * Writing a result to a scene, and undoing it.
 *
 * A result either belongs to the whole scene, which gets a new size and grid, or to one level, whose image is placed on
 * the grid the scene already has. The flag `calibration` on the scene or on the level keeps the source image, the
 * clicks and the values from before the first apply, so it can be calibrated again from the original image or reverted.
 */

const TEXTURE_RESET = { anchorX: 0.5, anchorY: 0.5, offsetX: 0, offsetY: 0, fit: "fill", scaleX: 1, scaleY: 1, rotation: 0 };

/* -------------------------------------------- */
/*  Reading                                     */
/* -------------------------------------------- */

/**
 * @param {Scene} scene
 * @returns {Level[]}  The levels with a background image, from bottom to top
 */
export function imageLevels(scene) {
  return scene.levels.sorted.filter(l => l.background?.src);
}

/**
 * @param {Scene} scene
 * @param {Level|null} [level]   Count only what moves when this level is aligned on its own
 * @returns {number}  How many documents are placed on the scene
 */
export function placedCount(scene, level = null) {
  return PLACED_COLLECTIONS.reduce((sum, name) => {
    const docs = scene[name];
    return sum + (level ? docs.filter(d => isOnlyOn(name, d, level)).length : docs.size);
  }, 0);
}

function isOnlyOn(name, doc, level) {
  const ids = documentLevels(name, doc);
  return (ids.length === 1) && (ids[0] === level.id);
}

/** The image a record's scene or level shows as long as nobody replaced it */
const shownSrc = record => record.outputSrc ?? record.sourceSrc;

/**
 * @param {Level} level
 * @returns {object|null}  The level's own calibration, unless its image was replaced since
 */
function levelRecord(level) {
  const record = level.getFlag(MODULE_ID, "calibration");
  return record && (level.background?.src === shownSrc(record)) ? record : null;
}

/**
 * @param {Scene} scene
 * @returns {{record: object|null, levels: Level[]}}  The scene's calibration and the levels it belongs to
 */
function sceneRecord(scene) {
  const record = scene.getFlag(MODULE_ID, "calibration") ?? null;
  const levels = record ? scene.levels.filter(l => (l.background?.src === shownSrc(record)) && !levelRecord(l)) : [];
  return { record: levels.length ? record : null, levels };
}

/**
 * The image to calibrate: the original when the level shows the file an earlier straightening made.
 * @param {Scene} scene
 * @param {Level|null} level
 * @returns {{src: string|null, record: object|null, scope: "scene"|"level"|null}}  `scope` tells whose record it is
 */
export function calibrationSource(scene, level) {
  const own = level ? levelRecord(level) : null;
  if ( own ) return { src: own.sourceSrc, record: own, scope: "level" };
  const shared = sceneRecord(scene);
  if ( shared.levels.includes(level) ) return { src: shared.record.sourceSrc, record: shared.record, scope: "scene" };
  return { src: level?.background?.src ?? null, record: null, scope: null };
}

/**
 * @param {Scene} scene
 * @param {Level} level
 * @param {"scene"|"level"} scope
 * @returns {Level[]}  The levels whose image is changed together
 */
function changedLevels(scene, level, scope) {
  if ( scope === "level" ) return [level];
  return scene.levels.filter(l => (l === level) || ((l.background?.src === level.background.src) && !levelRecord(l)));
}

/**
 * @param {Scene} scene
 * @param {Level} level
 * @returns {{count: number, aligned: boolean}}  The levels with another image, and whether one of them was aligned
 */
export function otherImages(scene, level) {
  const changed = changedLevels(scene, level, "scene");
  const others = imageLevels(scene).filter(l => !changed.includes(l));
  return { count: others.length, aligned: others.some(l => calibrationSource(scene, l).record) };
}

/**
 * @param {Scene} scene
 * @param {Level} level
 * @param {"scene"|"level"} scope
 * @returns {boolean}    Whether a changed level has other images that a straightened background would no longer match
 */
export function hasOverlay(scene, level, scope) {
  return changedLevels(scene, level, scope).some(l => l.foreground?.src || l.fog?.src);
}

/**
 * What keeps placed content from following the image.
 * @param {Scene} scene
 * @param {Level} level
 * @param {"scene"|"level"} scope
 * @returns {string|null}  Localization key
 */
export function contentProblem(scene, level, scope) {
  const { record } = calibrationSource(scene, level);

  // Versions before 14.1.0 didn't save how the image was straightened
  if ( !record?.outputSrc || record.output ) return null;
  return placedCount(scene, scope === "level" ? level : null) ? "NGA.Blocked.OldCopy" : null;
}

/* -------------------------------------------- */
/*  Placing one level's image                   */
/* -------------------------------------------- */

/**
 * Put a level's image on the scene's grid, as close as possible to where it is now.
 * @param {Scene} scene
 * @param {Level} level
 * @param {{width: number, height: number}} image  Size of the original image
 * @param {{width: number, height: number, cellWidth: number, cellHeight: number, originX: number, originY: number,
 *   output: object|null}} next   The image to show: its size, its grid, and the straightened output if it is one
 * @returns {{x: number, y: number, width: number, height: number, textures: object}}  Position in the scene area, and
 *   Level#textures
 */
export function placeLevel(scene, level, image, next) {
  const { record } = calibrationSource(scene, level);
  const d = scene.dimensions;
  const { size } = scene.grid;
  const from = record?.output ?? null;

  // The middle of the map stays where it is, apart from moving onto the grid
  const middle = { x: image.width / 2, y: image.height / 2 };
  const shown = from ? projectBack(from.matrix, middle.x, middle.y) : middle;
  const at = project(placementMatrix(level.textures, d, from ?? image), shown.x, shown.y);
  const pixel = next.output ? projectBack(next.output.matrix, middle.x, middle.y) : middle;

  const axis = (sceneStart, sceneLength, length, cell, origin, position, offset) => {
    const scale = size / cell;
    const line = position - (offset * scale) + (origin * scale); // Where a grid line of the image would be
    const start = (Math.round(line / size) * size) - (origin * scale) - sceneStart;
    const shownLength = length * scale;

    // Offsets are whole pixels, so the anchor takes up the rest
    const centre = sceneLength / 2;
    const shift = Math.round(start + (shownLength / 2) - centre);
    return { start, length: shownLength, shift, anchor: (centre + shift - start) / shownLength, scale: shownLength / sceneLength };
  };
  const h = axis(d.sceneX, d.sceneWidth, next.width, next.cellWidth, next.originX, at.x, pixel.x);
  const v = axis(d.sceneY, d.sceneHeight, next.height, next.cellHeight, next.originY, at.y, pixel.y);
  return {
    x: h.start, y: v.start, width: h.length, height: v.length,
    textures: {
      anchorX: h.anchor, anchorY: v.anchor, offsetX: h.shift, offsetY: v.shift, fit: "fill",
      scaleX: h.scale, scaleY: v.scale, rotation: 0
    }
  };
}

/** Texture settings from when the scene area had another size */
function rescaled(textures, fromWidth, fromHeight, toWidth, toHeight) {
  return {
    ...textures,
    offsetX: Math.round((textures.offsetX * toWidth) / fromWidth),
    offsetY: Math.round((textures.offsetY * toHeight) / fromHeight)
  };
}

/* -------------------------------------------- */
/*  Moving what is on the map                   */
/* -------------------------------------------- */

/** Whether an image is drawn exactly over the scene area */
function coversScene(placement, image, { sceneX, sceneY, sceneWidth, sceneHeight }) {
  const area = [[0, 0], [1, 0], [1, 1], [0, 1]].map(([u, v]) => ({ x: sceneX + (u * sceneWidth), y: sceneY + (v * sceneHeight) }));
  return imageCorners(placement, image).every((p, i) => Math.hypot(p.x - area[i].x, p.y - area[i].y) <= 1.5);
}

/**
 * Keep the saved initial view on the same spot of the map.
 * @param {Scene} scene
 * @param {number[]} matrix   How positions move
 * @returns {object}  An update with `initial`, or an empty one when there is nothing to move
 */
function movedInitialView(scene, matrix) {
  const { x, y, scale } = scene.initial;
  if ( !Number.isFinite(x) || !Number.isFinite(y) ) return {};
  const moved = project(matrix, x, y);
  if ( !Number.isFinite(moved.x) || !Number.isFinite(moved.y) ) return {};
  const initial = { x: Math.round(moved.x), y: Math.round(moved.y) };
  if ( Number.isFinite(scale) ) {
    const next = project(matrix, x + 100, y);
    const ratio = Math.hypot(next.x - moved.x, next.y - moved.y) / 100;
    if ( Number.isFinite(ratio) && (ratio > 0) ) initial.scale = scale / ratio;
  }
  return { initial };
}

/**
 * The part of a scene update that keeps placed content and the initial view on their spot of the map.
 * @param {Scene} scene
 * @param {object} values      The new width, height, shiftX, shiftY and grid
 * @param {Level[]} changed    Levels whose image changes. Content that is only on other levels is stretched with them.
 * @param {{width: number, height: number}|null} image   Size of the original image
 * @param {{textures: object, output: object|null}} from  What the levels show now
 * @param {{textures: object, output: object|null}} to    What they show afterwards
 * @returns {{update: object, autoReposition: boolean}}
 */
function followScene(scene, values, changed, image, from, to) {
  const placed = placedCount(scene) > 0;
  const after = scene.clone(foundry.utils.deepClone(values));
  const before = scene.dimensions;
  const stretch = stretchMatrix(before, after.dimensions);
  if ( !image ) return { update: placed ? {} : movedInitialView(scene, stretch), autoReposition: placed };

  const place = ({ textures, output }, dimensions) => ({ placement: placementMatrix(textures, dimensions, output ?? image), output });
  const now = place(from, before);
  const next = place(to, after.dimensions);
  const plain = !from.output && !to.output && coversScene(now.placement, image, before)
    && coversScene(next.placement, image, after.dimensions);
  const matrix = sceneMatrix(now, next);

  // Foundry can do it as long as everything is only stretched
  if ( plain && placed ) return { update: {}, autoReposition: true };
  const update = movedInitialView(scene, matrix);
  if ( placed ) {
    const corners = imageCorners(now.placement, from.output ?? image);
    const withImage = projectiveMover(matrix, corners);
    const withScene = projectiveMover(stretch, corners);
    const ids = new Set(changed.map(l => l.id));
    Object.assign(update, contentUpdates(scene, after, (name, doc) => {
      const own = documentLevels(name, doc);
      return !own.length || own.some(id => ids.has(id)) ? withImage : withScene;
    }));
  }
  return { update, autoReposition: false };
}

/**
 * Updates that move what is only on one level along with its image.
 * @param {Scene} scene
 * @param {Level} level
 * @param {{width: number, height: number}} image   Size of the original image
 * @param {{textures: object, output: object|null}} from
 * @param {{textures: object, output: object|null}} to
 * @returns {object}
 */
function followLevel(scene, level, image, from, to) {
  if ( !placedCount(scene, level) ) return {};
  const place = ({ textures, output }) => ({ placement: placementMatrix(textures, scene.dimensions, output ?? image), output });
  const now = place(from);
  const mover = projectiveMover(sceneMatrix(now, place(to)), imageCorners(now.placement, from.output ?? image));
  return contentUpdates(scene, scene, (name, doc) => isOnlyOn(name, doc, level) ? mover : null);
}

/* -------------------------------------------- */
/*  Writing                                     */
/* -------------------------------------------- */

/**
 * Write the levels and the scene in one request, so a failure can't leave a scene with only half of the change.
 * @param {Scene} scene
 * @param {object[]} levels   Level updates
 * @param {object} update     Scene update, may be empty
 * @param {boolean} [autoReposition]  Whether Foundry moves the placed content
 * @throws {Error}            When the new values weren't written. A refused update leaves the scene as before.
 */
async function writeScene(scene, levels, update, autoReposition = false) {
  const before = levels.map(({ _id }) => {
    const level = scene.levels.get(_id);
    const { background, textures } = level._source;
    const calibration = foundry.utils.deepClone(level.getFlag(MODULE_ID, "calibration"));
    return {
      _id, background: { src: background.src }, textures: foundry.utils.deepClone(textures),
      flags: { [MODULE_ID]: { calibration: calibration ?? _del } }
    };
  });
  const pack = scene.pack ?? null;
  const operations = [];
  if ( levels.length ) {
    operations.push({ action: "update", documentName: "Level", updates: [...levels], parent: scene, pack });
  }
  const batchId = foundry.utils.randomID();
  if ( !foundry.utils.isEmpty(update) ) {
    operations.push({
      action: "update", documentName: "Scene", updates: [{ _id: scene.id, ...update }], pack, autoReposition,
      [MODULE_ID]: batchId
    });
  }

  // Foundry asks other modules about every update before it sends the batch, and takes out what they refuse, levels
  // first. The scene must not change without its levels, so then it is refused as well.
  const levelOperation = levels.length ? operations[0] : null;
  const hook = Hooks.on("preUpdateScene", (doc, changes, options) => {
    if ( (options[MODULE_ID] !== batchId) || !levelOperation ) return;
    const allowed = new Set(levelOperation.updates.map(u => u._id));
    if ( levels.some(l => !allowed.has(l._id) && !isLevelWritten(scene, l)) ) return false;
  });
  try {
    await foundry.documents.modifyBatch(operations);
  } finally {
    Hooks.off("preUpdateScene", hook);
  }

  // The batch reports server errors only as notifications
  const written = levels.filter(l => isLevelWritten(scene, l));
  if ( !isWritten(scene, update) ) {
    const ids = new Set(written.map(l => l._id));
    const changed = before.filter(l => ids.has(l._id));
    if ( changed.length ) await scene.updateEmbeddedDocuments("Level", changed);
    throw new Error("The scene update was refused");
  }
  if ( written.length < levels.length ) throw new Error("The level update was refused or changed");
}

/**
 * @param {Scene} scene
 * @param {object} update   Level update
 * @returns {boolean}       Whether the level has the values of the update
 */
function isLevelWritten(scene, { _id, background, textures, flags }) {
  const level = scene.levels.get(_id);
  if ( !level ) return false;
  const source = level._source;
  if ( background && (source.background.src !== background.src) ) return false;
  const same = (a, b) => (typeof b === "number" ? Math.abs(a - b) < 1e-6 : a === b);
  if ( textures && !Object.entries(textures).every(([key, value]) => same(source.textures[key], value)) ) return false;
  const calibration = flags?.[MODULE_ID]?.calibration;
  if ( !calibration ) return true;
  const record = level.getFlag(MODULE_ID, "calibration");
  if ( calibration === _del ) return !record;
  return (record?.sourceSrc === calibration.sourceSrc) && ((record.outputSrc ?? null) === (calibration.outputSrc ?? null));
}

function isWritten(scene, update) {
  if ( "width" in update ) {
    const { width, height, shiftX, shiftY, grid } = scene._source;
    return (width === update.width) && (height === update.height) && (shiftX === update.shiftX)
      && (shiftY === update.shiftY) && (grid.size === update.grid.size) && (grid.type === update.grid.type);
  }

  // Without new scene values there is only content to look at
  return PLACED_COLLECTIONS.every(name => (update[name] ?? []).every(u => {
    const source = scene[name].get(u._id)?._source;
    if ( !source ) return true; // Deleted in the meantime
    if ( u.c ) return u.c.every((v, i) => v === source.c[i]);
    return !("x" in u) || ((Math.abs(source.x - u.x) < 1) && (Math.abs(source.y - u.y) < 1));
  }));
}

/**
 * Redraw the scene's sidebar thumbnail after its image changed. Not worth failing over.
 * @param {Scene} scene
 */
async function refreshThumbnail(scene) {
  if ( !scene.thumb || game.settings.get("core", "noCanvas") || !game.user.can("FILES_UPLOAD") ) return;
  try {
    const { thumb } = await scene.createThumbnail();
    await scene.update({ thumb });
  } catch (err) {
    console.warn(`${LOG} Could not update the scene thumbnail.`, err);
  }
}

/**
 * @param {Scene} scene
 * @param {Level[]} levels   Levels that aren't changed
 * @param {object} values    The scene's new width and height
 * @returns {object[]}       Updates that keep their images on the same part of the scene area
 */
function stretchLevels(scene, levels, values) {
  return levels.filter(l => l.textures.offsetX || l.textures.offsetY).map(l => ({
    _id: l.id,
    textures: rescaled(foundry.utils.deepClone(l._source.textures), scene.width, scene.height, values.width, values.height)
  }));
}

/**
 * What reverting the whole scene restores: how everything was before the first apply. A level that got another image
 * since, or was added, keeps what it shows now.
 * @param {Scene} scene
 * @returns {object}
 */
function previousScene(scene) {
  const { record, levels: aligned } = sceneRecord(scene);
  const now = l => ({
    src: l.background?.src ?? null,
    textures: foundry.utils.deepClone(l._source.textures),
    calibration: foundry.utils.deepClone(levelRecord(l))
  });
  if ( !record?.previous ) {
    return {
      width: scene.width,
      height: scene.height,
      shiftX: scene.shiftX,
      shiftY: scene.shiftY,
      gridSize: scene.grid.size,
      gridType: scene.grid.type,
      levels: scene.levels.map(l => ({ _id: l.id, ...now(l) }))
    };
  }
  const { previous } = record;
  const levels = scene.levels.map(l => {
    const saved = previous.levels.find(p => p._id === l.id);

    // A level's own alignment doesn't count as another image: what matters is what it showed before that
    const own = levelRecord(l);
    const src = own ? own.previous?.src : l.background?.src;
    const same = aligned.includes(l) || (src === saved?.src) || (src === record.shown?.[l.id]);
    if ( saved && same ) return saved;
    const current = now(l);
    const textures = rescaled(current.textures, scene.width, scene.height, previous.width, previous.height);
    return { _id: l.id, ...current, textures };
  });
  return { ...previous, levels };
}

/**
 * A scene remembers one calibration. When another level's image takes over, levels that show a straightened copy keep
 * the old one themselves, or nobody would know their original image anymore.
 * @param {Scene} scene
 * @param {Level[]} changed    The levels that are calibrated now
 * @returns {object[]}         Level updates
 */
function keepRecords(scene, changed) {
  const { record, levels } = sceneRecord(scene);
  if ( !record?.outputSrc || !record.previous ) return [];
  const { previous, shown, ...calibration } = foundry.utils.deepClone(record);
  return levels.filter(l => !changed.includes(l)).map(l => {
    const saved = previous.levels.find(p => p._id === l.id)
      ?? { src: record.sourceSrc, textures: { ...TEXTURE_RESET }, calibration: null };
    const before = {
      src: saved.src, output: saved.calibration?.output ?? null, textures: saved.textures,
      width: previous.width, height: previous.height
    };
    return { _id: l.id, flags: { [MODULE_ID]: { calibration: { ...calibration, previous: before } } } };
  });
}

/**
 * Give the whole scene the size and grid of a level's image.
 * @param {Scene} scene
 * @param {Level} level         The level that was calibrated
 * @param {object} calibration  What to remember: sourceSrc, image, corners, cols, rows, target, mode
 * @param {object} fit          Scene values: width, height, shiftX, shiftY, size
 * @param {{src: string, width: number, height: number, matrix: number[]}|null} output  The straightened file, or null
 *   when the original image is shown
 */
export async function applyToScene(scene, level, calibration, fit, output = null) {
  const { src: sourceSrc, record } = calibrationSource(scene, level);
  const changed = changedLevels(scene, level, "scene");
  const others = scene.levels.filter(l => !changed.includes(l));
  const shown = level.background.src;

  // The values belong to the original image, so a scene that shows a straightened copy has to go back to it
  const src = output?.src ?? sourceSrc;
  const values = {
    width: fit.width,
    height: fit.height,
    shiftX: fit.shiftX,
    shiftY: fit.shiftY,
    grid: { size: fit.size, type: CONST.GRID_TYPES.SQUARE }
  };
  const straightened = output ? { width: output.width, height: output.height, matrix: output.matrix } : null;
  const { update, autoReposition } = followScene(scene, values, changed, calibration.image,
    { textures: level.textures, output: record?.output ?? null }, { textures: TEXTURE_RESET, output: straightened });

  const previous = previousScene(scene);
  const kept = new Map(keepRecords(scene, changed).map(u => [u._id, u]));
  for ( const u of stretchLevels(scene, others, values) ) kept.set(u._id, { ...kept.get(u._id), ...u });
  const levels = [
    ...changed.map(l => ({
      _id: l.id,
      textures: { ...TEXTURE_RESET },
      ...(src === shown ? {} : { background: { src } }),
      ...(l.getFlag(MODULE_ID, "calibration") ? { flags: { [MODULE_ID]: { calibration: _del } } } : {})
    })),
    ...kept.values()
  ];
  await writeScene(scene, levels, {
    ...values,
    ...update,
    flags: {
      [MODULE_ID]: {
        calibration: {
          ...calibration,
          outputSrc: output?.src ?? null,
          output: straightened,
          previous,
          shown: Object.fromEntries(scene.levels.map(l => [l.id, changed.includes(l) ? src : (l.background?.src ?? null)]))
        }
      }
    }
  }, autoReposition);
  if ( src !== shown ) await refreshThumbnail(scene);
}

/**
 * Put one level's image on the scene's grid. The scene and its other levels stay as they are.
 * @param {Scene} scene
 * @param {Level} level
 * @param {object} calibration  What to remember: sourceSrc, image, corners, cols, rows, target, mode
 * @param {object} textures     From `placeLevel`
 * @param {{src: string, width: number, height: number, matrix: number[]}|null} output  The straightened file, or null
 *   when the original image is shown
 */
export async function applyToLevel(scene, level, calibration, textures, output = null) {
  const { src: sourceSrc, record, scope } = calibrationSource(scene, level);
  const shown = level.background.src;
  const src = output?.src ?? sourceSrc;
  const from = record?.output ?? null;
  const straightened = output ? { width: output.width, height: output.height, matrix: output.matrix } : null;
  const previous = (scope === "level") ? record.previous : {
    src: shown,
    output: from,
    textures: foundry.utils.deepClone(level._source.textures),
    width: scene.width,
    height: scene.height
  };
  const content = followLevel(scene, level, calibration.image, { textures: level.textures, output: from },
    { textures, output: straightened });
  await writeScene(scene, [{
    _id: level.id,
    textures,
    ...(src === shown ? {} : { background: { src } }),
    flags: { [MODULE_ID]: { calibration: { ...calibration, outputSrc: output?.src ?? null, output: straightened, previous } } }
  }], content);
  if ( src !== shown ) await refreshThumbnail(scene);
}

/* -------------------------------------------- */
/*  Reverting                                   */
/* -------------------------------------------- */

/**
 * What reverting would restore: the level's own alignment, or else the whole scene's.
 * @param {Scene} scene
 * @param {Level|null} level
 * @returns {{record: object, scope: "scene"|"level"}|null}   Null once the aligned background was replaced
 */
function revertTarget(scene, level) {
  const own = level ? levelRecord(level) : null;
  if ( own?.previous ) return { record: own, scope: "level" };
  const { record } = sceneRecord(scene);
  return record?.previous ? { record, scope: "scene" } : null;
}

/**
 * @param {Scene} scene
 * @param {Level|null} level
 * @returns {{scope: "scene"|"level", contentStays: boolean}|null}  What a revert would do, and whether placed content
 *   can't follow. Null when there is nothing to revert.
 */
export function revertInfo(scene, level) {
  const target = revertTarget(scene, level);
  if ( !target ) return null;
  const { record, scope } = target;
  const oldCopy = !!record.outputSrc && !record.output;
  return { scope, contentStays: oldCopy && (placedCount(scene, scope === "level" ? level : null) > 0) };
}

/**
 * Put the scene or the level back the way it was before the first apply.
 * @param {Scene} scene
 * @param {Level} level
 * @param {{width: number, height: number}|null} size  Size of the original image, for records without it
 */
export async function revert(scene, level, size) {
  const target = revertTarget(scene, level);
  if ( !target ) return;
  const { record, scope } = target;
  const image = record.image ?? size;
  if ( scope === "level" ) await revertLevel(scene, level, record, image);
  else await revertScene(scene, level, record, image);
}

async function revertLevel(scene, level, record, image) {
  const { previous } = record;
  const shown = level.background.src;
  const textures = rescaled(previous.textures, previous.width, previous.height, scene.width, scene.height);
  const content = followLevel(scene, level, image, { textures: level.textures, output: record.output ?? null },
    { textures, output: previous.output ?? null });
  await writeScene(scene, [{
    _id: level.id,
    textures,
    ...(previous.src === shown ? {} : { background: { src: previous.src } }),
    flags: { [MODULE_ID]: { calibration: _del } }
  }], content);
  if ( previous.src !== shown ) await refreshThumbnail(scene);
}

async function revertScene(scene, level, record, image) {
  const { previous } = record;
  const values = {
    width: previous.width,
    height: previous.height,
    shiftX: previous.shiftX,
    shiftY: previous.shiftY,
    grid: { size: previous.gridSize, type: previous.gridType }
  };

  // Only levels that still show what they did after aligning. Others have a new image or their own alignment by now.
  const saved = new Map(previous.levels.filter(l => l.src).map(l => [l._id, l]));
  const restored = scene.levels.filter(l => {
    if ( !saved.has(l.id) || levelRecord(l) ) return false;
    return l.background?.src === (record.shown ? record.shown[l.id] : shownSrc(record));
  });
  const others = scene.levels.filter(l => !restored.includes(l));
  const aligned = sceneRecord(scene).levels;
  const guides = restored.filter(l => aligned.includes(l));
  const guide = guides.includes(level) ? level : guides[0];
  const old = guide ? saved.get(guide.id) : null;

  const { update, autoReposition } = followScene(scene, values, aligned, old ? image : null,
    { textures: (guide ?? level).textures, output: record.output ?? null },
    { textures: old?.textures, output: old?.calibration?.output ?? null });
  const levels = [
    ...restored.map(l => {
      const { src, textures, calibration } = saved.get(l.id);
      return {
        _id: l.id,
        textures,
        ...(src === l.background.src ? {} : { background: { src } }),
        ...(calibration ? { flags: { [MODULE_ID]: { calibration } } } : {})
      };
    }),
    ...stretchLevels(scene, others, values)
  ];
  await writeScene(scene, levels, { ...values, ...update, flags: { [MODULE_ID]: { calibration: _del } } }, autoReposition);
  if ( levels.some(l => l.background) ) await refreshThumbnail(scene);
}
