export const MODULE_ID = "niks-grid-aligner";
export const LOG = "Nik's Grid Aligner |";
export const DEFAULT_STORAGE_FOLDER = `assets/${MODULE_ID}`;
export const DEFAULT_GRID_SIZE = 100;

/** Look of the preview grid. The opacity is in percent. */
export const DEFAULT_PREVIEW = { color: "#ff40a0", opacity: 95 };
export const MIN_PREVIEW_OPACITY = 10;

/** Longest side of the grayscale copy used for grid detection. */
export const ANALYSIS_MAX_SIDE = 4096;

/** Browsers can't encode a WebP with a longer side than this. */
export const WEBP_MAX_SIDE = 16383;

/** Embedded collections that hold content placed on the map, and their document types. */
export const PLACED_COLLECTIONS = ["tokens", "walls", "tiles", "drawings", "lights", "sounds", "notes", "regions"];
export const PLACED_DOCUMENTS = [
  "Token", "Wall", "Tile", "Drawing", "AmbientLight", "AmbientSound", "Note", "Region"
];
