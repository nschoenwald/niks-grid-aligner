export const MODULE_ID = "niks-grid-aligner";
export const LOG = "Nik's Grid Aligner |";
export const DEFAULT_STORAGE_FOLDER = `assets/${MODULE_ID}`;
export const DEFAULT_GRID_SIZE = 100;

/** Longest side of the grayscale copy used for grid detection. */
export const ANALYSIS_MAX_SIDE = 4096;

/** Browsers can't encode a WebP with a longer side than this. */
export const WEBP_MAX_SIDE = 16383;

/** Embedded collections that hold content placed on the map. */
export const PLACED_COLLECTIONS = ["tokens", "walls", "tiles", "drawings", "lights", "sounds", "notes", "regions"];
