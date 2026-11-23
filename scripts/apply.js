import { MODULE_ID, PLACED_COLLECTIONS } from "./constants.js";

/**
 * Writing a result to a scene, and undoing it.
 *
 * The flag `calibration` keeps the source image, the clicks and the scene's values from before the first apply, so a
 * scene can be calibrated again from the original image or reverted.
 */

const TEXTURE_RESET = { anchorX: 0.5, anchorY: 0.5, offsetX: 0, offsetY: 0, fit: "fill", scaleX: 1, scaleY: 1, rotation: 0 };

/**
 * @param {Scene} scene
 * @returns {Level|null}  The first level with a background image
 */
export function backgroundLevel(scene) {
  return scene.levels.find(l => l.background?.src) ?? null;
}

/**
 * @param {Scene} scene
 * @returns {number}  How many documents are placed on the scene
 */
export function placedCount(scene) {
  return PLACED_COLLECTIONS.reduce((sum, name) => sum + (scene[name]?.size ?? 0), 0);
}

/**
 * @param {Scene} scene
 * @param {string} src   The image being straightened
 * @returns {boolean}    Whether the scene holds other images that a straightened background would no longer match
 */
export function hasOtherLayers(scene, src) {
  return scene.levels.some(l => {
    if ( l.foreground?.src || l.fog?.src ) return true;
    return !!l.background?.src && (l.background.src !== src);
  });
}

/**
 * @param {Scene} scene
 * @returns {object|null}
 */
export function getCalibration(scene) {
  return scene.getFlag(MODULE_ID, "calibration") ?? null;
}

/**
 * The image to calibrate: the original when this scene shows the file an earlier straightening made.
 * @param {Scene} scene
 * @returns {{src: string|null, record: object|null}}
 */
export function calibrationSource(scene) {
  const current = backgroundLevel(scene)?.background.src ?? null;
  const record = getCalibration(scene);
  if ( record && (current === (record.outputSrc ?? record.sourceSrc)) ) return { src: record.sourceSrc, record };
  return { src: current, record: null };
}

/**
 * @param {Scene} scene
 * @param {object|null} record
 * @returns {object}  The scene's values to restore on revert
 */
function previousValues(scene, record) {
  if ( record?.previous ) return record.previous;
  return {
    width: scene.width,
    height: scene.height,
    shiftX: scene.shiftX,
    shiftY: scene.shiftY,
    gridSize: scene.grid.size,
    gridType: scene.grid.type,
    levels: scene.levels.map(l => ({
      _id: l.id,
      src: l.background?.src ?? null,
      textures: foundry.utils.deepClone(l._source.textures)
    }))
  };
}

/**
 * @param {Scene} scene
 * @param {object} calibration  What to remember: sourceSrc, corners, cols, rows, target, mode
 * @param {object} fit          Scene values: width, height, shiftX, shiftY, size
 * @param {string|null} outputSrc  The straightened file, or null when the image itself is kept
 */
export async function applyToScene(scene, calibration, fit, outputSrc = null) {
  const record = calibrationSource(scene).record;
  const previous = previousValues(scene, record);
  const level = backgroundLevel(scene);

  const levels = scene.levels
    .filter(l => l.background?.src && ((l === level) || (l.background.src === level.background.src)))
    .map(l => ({ _id: l.id, textures: TEXTURE_RESET, ...(outputSrc ? { background: { src: outputSrc } } : {}) }));

  const update = {
    width: fit.width,
    height: fit.height,
    shiftX: fit.shiftX,
    shiftY: fit.shiftY,
    grid: { size: fit.size, type: CONST.GRID_TYPES.SQUARE },
    flags: { [MODULE_ID]: { calibration: { ...calibration, outputSrc, previous } } }
  };

  // Levels go through their own update: an array in Scene#update would stand for the whole collection.
  await scene.updateEmbeddedDocuments("Level", levels);

  // Only scale fixes get here with placed content; Foundry moves it along with the scene size
  await scene.update(update, { autoReposition: placedCount(scene) > 0 });
}

/**
 * Put the scene back the way it was before the first apply.
 * @param {Scene} scene
 */
export async function revertScene(scene) {
  const record = getCalibration(scene);
  if ( !record?.previous ) return;
  const { previous } = record;
  const levels = previous.levels
    .filter(l => scene.levels.has(l._id))
    .map(l => ({ _id: l._id, textures: l.textures, ...(l.src ? { background: { src: l.src } } : {}) }));
  await scene.updateEmbeddedDocuments("Level", levels);
  await scene.update({
    width: previous.width,
    height: previous.height,
    shiftX: previous.shiftX,
    shiftY: previous.shiftY,
    grid: { size: previous.gridSize, type: previous.gridType }
  }, { autoReposition: placedCount(scene) > 0 });
  await scene.unsetFlag(MODULE_ID, "calibration");
}
