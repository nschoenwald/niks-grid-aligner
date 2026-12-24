import { DEFAULT_PREVIEW, LOG, MIN_PREVIEW_OPACITY, MODULE_ID, PLACED_DOCUMENTS } from "../constants.js";
import {
  applyToLevel, applyToScene, calibrationSource, contentProblem, hasOverlay, imageLevels, otherImages, placedCount,
  placeLevel, revert, revertInfo
} from "../apply.js";
import { loadMap, readGray } from "../image-loader.js";
import {
  classifyGrid, detectCount, homographyFromCorners, multiply, orderCorners, refineGrid, sceneFit, snapToCrossing,
  straightenFit
} from "../solver.js";
import { downloadAligned, saveAligned } from "../storage.js";
import { maxOutputSide, OutputTooLargeError, warpImage } from "../warp.js";
import AlignerWorkspace from "./workspace.js";

const { ApplicationV2, DialogV2, HandlebarsApplicationMixin } = foundry.applications.api;

/** How long to wait for more key presses before measuring, in milliseconds. */
const NUDGE_DELAY = 250;

/**
 * Calibration window: mark a block of squares, choose the grid size, preview, apply.
 */
export default class GridAlignerApp extends HandlebarsApplicationMixin(ApplicationV2) {

  static DEFAULT_OPTIONS = {
    id: "niks-grid-aligner-{id}",
    classes: ["niks-grid-aligner"],
    window: {
      icon: "fa-solid fa-border-all",
      resizable: true,
      contentClasses: ["standard-form", "nga-content"]
    },
    position: { width: 1180, height: 820 },
    actions: {
      fitView: GridAlignerApp.#onFitView,
      undoCorner: GridAlignerApp.#onUndo,
      clearCorners: GridAlignerApp.#onClearCorners,
      refine: GridAlignerApp.#onRefine,
      applyFit: GridAlignerApp.#onApply,
      revertFit: GridAlignerApp.#onRevert,
      resetPreview: GridAlignerApp.#onResetPreview
    }
  };

  static PARTS = {
    main: { template: `modules/${MODULE_ID}/templates/grid-aligner.hbs` }
  };

  /** @type {Scene} */
  scene;

  /** @type {import("../image-loader.js").LoadedMap|null} */
  map = null;

  gray = null;

  /** @type {AlignerWorkspace|null} */
  workspace = null;

  sourceSrc = null;

  /** Id of the level whose image is aligned */
  levelId = null;

  /** What the GM chose to apply the result to: "scene" or "level" */
  #scope = "scene";

  cols = 10;

  rows = 10;

  /** Whether the GM entered the number of squares, so counting doesn't change it anymore. */
  countEntered = false;

  /** @type {{cols: number, rows: number, score: number}|null} The number of squares counted between the corners */
  counted = null;

  target = 100;

  /** "auto", "scene" or "straighten" */
  mode = "auto";

  /** The current grid fit from classifyGrid. */
  fit = null;

  /** Largest output side this browser can make. */
  maxSide = 0;

  busy = false;

  /** Status message: key, level, data, and whether the fit is `ready` to be checked and applied. */
  status = { key: "NGA.Status.Loading" };

  /** Numbers the loads, so a slow one can't replace a newer one. */
  #load = 0;

  /** @type {[string, number][]} Registered hooks, as name and id */
  #hooks = [];

  /**
   * @param {object} options
   * @param {Scene} options.scene
   * @param {string} [options.level]   Id of the level to start with
   */
  constructor({ scene, level, ...options }) {
    super(options);
    this.scene = scene;
    this.#chooseLevel(level);
    this.target = game.settings.get(MODULE_ID, "defaultGridSize");
  }

  /** @override */
  get title() {
    return game.i18n.format("NGA.App.Title", { scene: this.scene.name });
  }

  /* -------------------------------------------- */

  /** @inheritDoc */
  async _prepareContext(options) {
    const context = await super._prepareContext(options);
    return Object.assign(context, {
      rootId: this.id,
      target: this.target,
      minTarget: CONST.GRID_MIN_SIZE,
      cols: this.cols,
      rows: this.rows,
      modes: {
        auto: "NGA.Mode.Auto",
        scene: "NGA.Mode.Scene",
        straighten: "NGA.Mode.Straighten"
      },
      mode: this.mode,
      scopes: {
        scene: "NGA.Scope.Scene",
        level: "NGA.Scope.Level"
      },
      scope: this.scope,
      previewColor: game.settings.get(MODULE_ID, "previewColor"),
      previewOpacity: game.settings.get(MODULE_ID, "previewOpacity"),
      minOpacity: MIN_PREVIEW_OPACITY
    });
  }

  /** @inheritDoc */
  async _onRender(context, options) {
    await super._onRender(context, options);
    const previous = this.workspace;
    this.workspace = new AlignerWorkspace(this.element.querySelector("canvas.nga-canvas"), {
      snap: (point, exact) => this.#snap(point, exact),
      onCornersChanged: nudge => this.#onCornersChanged(nudge)
    });
    this.element.querySelector("[name=target]").addEventListener("change", e => this.#onTargetChange(e));
    this.element.querySelector("[name=cols]").addEventListener("change", e => this.#onBlockChange(e));
    this.element.querySelector("[name=rows]").addEventListener("change", e => this.#onBlockChange(e));
    this.element.querySelector("[name=mode]").addEventListener("change", e => {
      this.mode = e.target.value;
      this.#syncAll();
    });
    this.element.querySelector("[name=level]").addEventListener("change", e => this.showLevel(e.target.value));
    this.element.querySelector("[name=scope]").addEventListener("change", e => {
      this.#scope = e.target.value;
      this.#syncAll();
    });

    // Rendering again replaces the canvas, so the new one takes over what the old one showed
    if ( previous ) {
      this.workspace.adopt(previous);
      previous.destroy();
    }
    for ( const input of this.element.querySelectorAll("[name=previewColor], [name=previewOpacity]") ) {
      input.addEventListener("input", () => this.#showPreviewStyle());
      input.addEventListener("change", () => this.#savePreviewStyle());
    }
    this.#showPreviewStyle();
    if ( !options.isFirstRender ) {
      this.#syncAll();
      return;
    }
    this.maxSide = maxOutputSide();
    this.#watchScene();
    await this.#loadSource();
  }

  /** @inheritDoc */
  async _preClose(options) {
    await super._preClose(options);
    this.workspace?.destroy();
    this.workspace = null;
    this.gray = null;
    this.map?.release();
    for ( const [name, id] of this.#hooks ) Hooks.off(name, id);
    this.#hooks = [];
  }

  /* -------------------------------------------- */
  /*  Following the scene                         */
  /* -------------------------------------------- */

  /** Changes to the scene decide what can be applied, and may replace the image. */
  #watchScene() {
    const changed = foundry.utils.debounce(() => this.#onSceneChanged(), 100);
    const on = (name, fn) => this.#hooks.push([name, Hooks.on(name, fn)]);
    const onChild = doc => {
      if ( doc.parent === this.scene ) changed();
    };
    on("updateScene", scene => {
      if ( scene === this.scene ) changed();
    });
    on("deleteScene", scene => {
      if ( scene === this.scene ) this.close();
    });
    on("updateLevel", onChild);
    for ( const type of ["Level", ...PLACED_DOCUMENTS] ) {
      on(`create${type}`, onChild);
      on(`delete${type}`, onChild);
    }
  }

  #onSceneChanged() {
    if ( !this.workspace || this.busy ) return; // Applying ends with another check
    const level = this.level;
    if ( !level?.background?.src ) this.#chooseLevel();
    if ( (this.level === level) && (calibrationSource(this.scene, level).src === this.sourceSrc) ) this.#syncAll();
    else this.#loadSource();
  }

  /**
   * Switch to another level of the scene.
   * @param {string} id
   */
  showLevel(id) {
    if ( this.busy || (id === this.levelId) ) return;
    this.#chooseLevel(id);
    if ( this.workspace ) this.#loadSource();
  }

  /* -------------------------------------------- */
  /*  Loading                                     */
  /* -------------------------------------------- */

  async #loadSource() {
    const load = ++this.#load;
    const { src, record } = calibrationSource(this.scene, this.level);
    this.sourceSrc = src;
    this.map?.release();
    this.map = null;
    this.gray = null;
    this.fit = null;
    this.counted = null;
    this.countEntered = false;
    this.workspace.setMap(null);
    this.status = { key: "NGA.Status.Loading" };
    this.#syncAll();
    if ( !src ) {
      this.status = { key: "NGA.Status.NoImage", level: "warning" };
      this.#syncAll();
      return;
    }
    let map;
    try {
      map = await loadMap(src);
    } catch (err) {
      console.error(`${LOG} Could not load ${src}`, err);
      if ( load !== this.#load ) return;
      this.status = { key: "NGA.Status.LoadFailed", level: "error" };
      this.#syncAll();
      return;
    }
    if ( !this.workspace || (load !== this.#load) ) {
      map.release();
      return;
    }
    this.map = map;
    this.gray = readGray(this.map);
    this.workspace.setMap(this.map);

    if ( record?.corners?.length === 4 ) {
      this.cols = record.cols;
      this.rows = record.rows;
      this.target = record.target;
      this.mode = record.mode ?? "auto";
      this.countEntered = true;
      this.workspace.corners = record.corners.map(c => ({ ...c }));
      this.element.querySelector("[name=target]").value = this.target;
      this.#showCount();
      this.#count();
      this.element.querySelector("[name=mode]").value = this.mode;
      await this.#solve();
    }
    else {
      this.status = { key: this.gray ? "NGA.Status.Mark" : "NGA.Status.NoPixels", level: this.gray ? null : "warning" };
      this.#syncAll();
    }
  }

  /* -------------------------------------------- */
  /*  Fitting                                     */
  /* -------------------------------------------- */

  /**
   * @param {{x: number, y: number}} point
   * @param {boolean} exact   Alt is held: don't snap.
   * @returns {{x: number, y: number}}
   */
  #snap(point, exact) {
    if ( exact || !this.gray ) return point;
    const k = this.gray.scale;
    const screenRadius = 10 / this.workspace.view.zoom;
    const radius = Math.max(2, Math.min(10, screenRadius * k));
    const snapped = snapToCrossing(this.gray, point.x * k, point.y * k, radius);
    return { x: snapped.x / k, y: snapped.y / k };
  }

  /**
   * Count the squares between the corners, and use the result unless the GM entered a number.
   */
  #count() {
    const k = this.gray?.scale;
    this.counted = k ? detectCount(this.gray, this.workspace.corners.map(c => ({ x: c.x * k, y: c.y * k }))) : null;
    if ( !this.counted || this.countEntered ) return;
    this.cols = this.counted.cols;
    this.rows = this.counted.rows;
    this.#showCount();
  }

  #showCount() {
    this.element.querySelector("[name=cols]").value = this.cols;
    this.element.querySelector("[name=rows]").value = this.rows;
  }

  /**
   * @returns {object}  Status for a measured grid, with what is known about the number of squares
   */
  #readyStatus() {
    const { counted, cols, rows } = this;
    if ( counted && ((counted.cols !== cols) || (counted.rows !== rows)) ) {
      const data = { cols, rows, foundCols: counted.cols, foundRows: counted.rows };
      return { key: "NGA.Status.CountDiffers", level: "warning", data, ready: true };
    }
    if ( this.countEntered ) return { key: "NGA.Status.Ready", ready: true };
    if ( !counted ) return { key: "NGA.Status.NotCounted", level: "warning", data: { cols, rows }, ready: true };
    return { key: "NGA.Status.Counted", data: { cols, rows }, ready: true };
  }

  /**
   * @param {boolean} [nudge]   More changes are likely to follow at once
   */
  #onCornersChanged(nudge = false) {
    if ( this.workspace.corners.length === 4 ) {
      this.workspace.corners = orderCorners(this.workspace.corners);
      this.#count();
      this.#solve(nudge ? NUDGE_DELAY : 0);
    }
    else {
      if ( !this.workspace.corners.length ) this.countEntered = false;
      this.counted = null;
      this.fit = null;
      this.workspace.grid = null;
      this.status = { key: "NGA.Status.Mark" };
      this.#syncAll();
    }
  }

  /**
   * @param {number} [delay]   Milliseconds to wait before measuring
   */
  async #solve(delay = 0) {
    const corners = this.workspace?.corners;
    if ( corners?.length !== 4 ) return;
    const start = homographyFromCorners(corners, this.cols, this.rows);
    if ( !start ) {
      this.fit = null;
      this.workspace.grid = null;
      this.status = { key: "NGA.Status.BadCorners", level: "warning" };
      this.#syncAll();
      return;
    }

    // Show the click-based grid at once, then refine on the next frame so the window stays responsive
    this.fit = { ...classifyGrid(start, null, this.cols, this.rows), confidence: "clicks", measured: 0 };
    this.status = { key: "NGA.Status.Refining" };
    this.#syncAll();
    if ( !this.gray ) {
      this.status = { key: "NGA.Status.ClicksOnly", level: "warning" };
      this.#syncAll();
      return;
    }
    await new Promise(resolve => requestAnimationFrame(() => setTimeout(resolve, delay)));
    if ( !this.workspace || (this.workspace.corners !== corners) ) return;

    const k = this.gray.scale;
    const toAnalysis = [k, 0, 0, 0, k, 0, 0, 0, 1];
    const toImage = [1 / k, 0, 0, 0, 1 / k, 0, 0, 0, 1];
    let refined = null;
    try {
      refined = refineGrid(this.gray, multiply(toAnalysis, start), this.cols, this.rows);
    } catch (err) {
      console.error(`${LOG} Grid refinement failed`, err);
    }
    if ( !refined ) {
      this.status = { key: "NGA.Status.ClicksOnly", level: "warning" };
      this.#syncAll();
      return;
    }
    const h = multiply(toImage, refined.h);
    const inliers = refined.inliers.map(o => ({
      c: o.c, r: o.r, nx: o.nx, ny: o.ny, qx: o.qx / k, qy: o.qy / k
    }));
    this.fit = {
      ...classifyGrid(h, inliers, this.cols, this.rows),
      confidence: "refined",
      measured: refined.inliers.length,
      rms: refined.rms / k
    };
    this.status = this.#readyStatus();
    this.#syncAll();
  }

  /**
   * @returns {"scene"|"straighten"|null}  How the current fit would be applied.
   */
  get method() {
    if ( !this.fit ) return null;
    if ( this.mode !== "auto" ) return this.mode;
    return this.fit.kind === "scale" ? "scene" : "straighten";
  }

  /**
   * @returns {number[]|null}  The grid model in use.
   */
  get model() {
    if ( !this.fit ) return null;
    if ( this.method === "scene" ) return this.fit.models.scale;
    if ( this.fit.kind === "perspective" ) return this.fit.models.projective;
    return this.fit.models.affine;
  }

  /**
   * @returns {string|null}  Localization key of what stops the current fit from being applied.
   */
  get blocker() {
    if ( !this.fit || this.busy || (this.status.key === "NGA.Status.Refining") ) return "busy";
    const { scene, level, scope, output } = this;
    if ( !level ) return "busy";
    if ( this.method === "scene" ) {
      // The fit belongs to the original image, which anything added to the straightened copy wouldn't match
      if ( calibrationSource(scene, level).record?.outputSrc && hasOverlay(scene, level, scope) ) {
        return "NGA.Blocked.Straightened";
      }
      return contentProblem(scene, level, scope);
    }
    if ( !output ) return "NGA.Blocked.Perspective";
    if ( !this.map.readable ) return "NGA.Blocked.Unreadable";
    if ( this.map.isVideo ) return "NGA.Blocked.Video";
    if ( !this.maxSide ) return "NGA.Blocked.NoWebGL";
    if ( hasOverlay(scene, level, scope) ) return "NGA.Blocked.Layers";
    if ( Math.max(this.map.width, this.map.height) > this.maxSide ) return "NGA.Blocked.SourceTooLarge";
    if ( Math.max(output.width, output.height) > this.maxSide ) return "NGA.Blocked.TooLarge";
    return contentProblem(scene, level, scope);
  }

  /**
   * @returns {object|null}  Scene values for a scale fix, or the output of a straightening. For a single level also its
   *   `placement` on the scene's grid. Null when the grid can't cover the image.
   */
  get output() {
    if ( !this.fit || !this.map || !this.level ) return null;
    const { map, cell } = this;
    const { width, height } = map;
    const straight = this.method === "scene" ? null : straightenFit(this.model, width, height, cell);
    if ( (this.method !== "scene") && !straight ) return null;
    if ( this.scope === "scene" ) return straight ?? sceneFit(this.fit.models.scale, width, height, cell);
    const { scale } = this.fit.models;
    const next = straight
      ? { ...straight, cellWidth: cell, cellHeight: cell, originX: 0, originY: 0, output: straight }
      : { width, height, cellWidth: scale[0], cellHeight: scale[4], originX: scale[2], originY: scale[5], output: null };
    return { ...straight, placement: placeLevel(this.scene, this.level, map, next) };
  }

  /* -------------------------------------------- */
  /*  Levels                                      */
  /* -------------------------------------------- */

  /** @returns {Level|null}  The level whose image is aligned */
  get level() {
    return this.scene.levels.get(this.levelId) ?? null;
  }

  /** @returns {boolean}  Whether a level can be aligned on its own: it needs others beside it, and a grid to go on */
  get hasScopes() {
    return (this.scene.grid.type === CONST.GRID_TYPES.SQUARE) && (imageLevels(this.scene).length > 1);
  }

  /** @returns {"scene"|"level"}  What the result is applied to */
  get scope() {
    return this.hasScopes ? this.#scope : "scene";
  }

  /** @returns {number}  The grid size to fit to. A single level has to use the scene's. */
  get cell() {
    return this.scope === "level" ? this.scene.grid.size : this.target;
  }

  /**
   * Choose the level to align, and what fits it best: once another level is aligned, the scene shouldn't change anymore.
   * @param {string|null} [id]   Falls back to the viewed level, then to the first one with an image
   */
  #chooseLevel(id = null) {
    const levels = imageLevels(this.scene);
    const viewed = canvas.scene === this.scene ? canvas.level?.id : null;
    const level = levels.find(l => l.id === id) ?? levels.find(l => l.id === viewed) ?? levels[0] ?? null;
    this.levelId = level?.id ?? null;
    this.#scope = "scene";
    if ( !level ) return;
    const { scope } = calibrationSource(this.scene, level);
    if ( (scope === "level") || (!scope && otherImages(this.scene, level).aligned) ) this.#scope = "level";
  }

  /** Show the levels there are now. The choice only appears when there is one. */
  #syncLevels() {
    const levels = imageLevels(this.scene);
    const select = this.element.querySelector("[name=level]");
    select.replaceChildren(...levels.map(l => {
      const option = document.createElement("option");
      option.value = l.id;
      option.textContent = l.name;
      option.selected = l.id === this.levelId;
      return option;
    }));
    select.closest(".form-group").hidden = levels.length < 2;
    const scope = this.element.querySelector("[name=scope]");
    scope.value = this.scope;
    scope.closest(".form-group").hidden = !this.hasScopes;
  }

  /* -------------------------------------------- */
  /*  Inputs                                      */
  /* -------------------------------------------- */

  #onTargetChange(event) {
    const value = Math.round(Number(event.target.value));
    this.target = Number.isFinite(value) ? Math.max(CONST.GRID_MIN_SIZE, value) : this.target;
    event.target.value = this.target;
    this.#syncAll();
  }

  #onBlockChange(event) {
    const value = Math.round(Number(event.target.value));
    const clean = Number.isFinite(value) ? Math.max(1, value) : this[event.target.name];
    event.target.value = clean;
    this[event.target.name] = clean;
    this.countEntered = true;
    if ( this.workspace?.corners.length === 4 ) {
      this.workspace.corners = [...this.workspace.corners];
      this.#solve();
    }
  }

  /** Draw the preview grid the way the inputs say. */
  #showPreviewStyle() {
    const color = this.element.querySelector("[name=previewColor]").value;
    const opacity = Number(this.element.querySelector("[name=previewOpacity]").value);
    this.element.querySelector('[data-out="opacity"]').textContent = `${opacity}%`;
    this.workspace.gridStyle = { color, opacity: opacity / 100 };
    this.workspace.requestDraw();
  }

  #savePreviewStyle() {
    for ( const name of ["previewColor", "previewOpacity"] ) {
      const { value } = this.element.querySelector(`[name=${name}]`);
      game.settings.set(MODULE_ID, name, name === "previewOpacity" ? Number(value) : value);
    }
  }

  /* -------------------------------------------- */
  /*  Display                                     */
  /* -------------------------------------------- */

  #syncAll() {
    if ( !this.element || !this.workspace ) return;
    this.workspace.grid = this.model;
    this.workspace.locked = this.busy;
    this.#syncLevels();
    this.workspace.requestDraw();
    for ( const input of this.element.querySelectorAll(".nga-sidebar :is(input, select)") ) input.disabled = this.busy;
    const single = this.scope === "level";
    const targetInput = this.element.querySelector("[name=target]");
    if ( targetInput !== document.activeElement ) targetInput.value = this.cell;
    if ( single ) targetInput.disabled = true;

    const i18n = game.i18n;
    const set = (name, value) => {
      const el = this.element.querySelector(`[data-out="${name}"]`);
      if ( el ) el.textContent = value;
    };
    const fit = this.fit;
    const output = this.output;

    // Without an output there is no grid to check
    const status = fit && !output && this.status.ready
      ? { key: "NGA.Status.BadCorners", level: "warning" } : this.status;
    const statusEl = this.element.querySelector(".nga-status");
    statusEl.textContent = i18n.format(status.key, { count: 4 - this.workspace.corners.length, ...status.data });
    statusEl.dataset.level = status.level ?? "";

    const method = this.method;
    set("cell", fit ? `${fit.cell.width.toFixed(2)} × ${fit.cell.height.toFixed(2)} px` : "–");
    set("kind", fit ? i18n.localize(`NGA.Kind.${fit.kind}`) : "–");
    set("accuracy", fit?.confidence === "refined"
      ? i18n.format("NGA.Result.Measured", { count: fit.measured, error: fit.rms.toFixed(2) })
      : (fit ? i18n.localize("NGA.Result.ClicksOnly") : "–"));
    set("method", method ? i18n.localize(`NGA.Method.${method}`) : "–");
    const size = output?.placement ?? output;
    set("sizeLabel", i18n.localize(`NGA.Result.${single ? "ImageSize" : "Size"}`));
    set("shiftLabel", i18n.localize(`NGA.Result.${single ? "ImagePosition" : "Shift"}`));
    set("applyLabel", i18n.localize(`NGA.App.${single ? "ApplyLevel" : "Apply"}`));
    set("size", size ? `${Math.round(size.width)} × ${Math.round(size.height)} px` : "–");
    set("squares", output ? (method === "scene"
      ? `${(size.width / this.cell).toFixed(1)} × ${(size.height / this.cell).toFixed(1)}`
      : `${output.cols} × ${output.rows}`) : "–");
    if ( output?.placement ) set("shift", `${Math.round(size.x)}, ${Math.round(size.y)}`);
    else set("shift", output && (method === "scene") ? `${output.shiftX}, ${output.shiftY}` : "–");

    const blocker = this.blocker;
    const notice = this.element.querySelector(".nga-blocked");
    const showBlocker = blocker && (blocker !== "busy");
    notice.hidden = !showBlocker;
    notice.textContent = showBlocker ? i18n.localize(blocker) : "";
    this.element.querySelector("[data-action=applyFit]").disabled = !!blocker;
    this.element.querySelector("[data-action=refine]").disabled = !fit || !this.gray || this.busy;
    this.element.querySelector("[data-action=undoCorner]").disabled = !this.workspace.canUndo;
    this.element.querySelector("[data-action=clearCorners]").disabled = !this.workspace.corners.length || this.busy;
    this.element.querySelector("[data-action=revertFit]").disabled = !revertInfo(this.scene, this.level) || this.busy;
  }

  /* -------------------------------------------- */
  /*  Actions                                     */
  /* -------------------------------------------- */

  static #onFitView() {
    this.workspace?.fit();
  }

  static #onUndo() {
    this.workspace?.undo();
  }

  static #onClearCorners() {
    this.workspace?.clear();
  }

  static #onResetPreview() {
    this.element.querySelector("[name=previewColor]").value = DEFAULT_PREVIEW.color;
    this.element.querySelector("[name=previewOpacity]").value = DEFAULT_PREVIEW.opacity;
    this.#showPreviewStyle();
    this.#savePreviewStyle();
  }

  static #onRefine() {
    if ( !this.workspace || this.busy ) return;
    this.workspace.corners = [...this.workspace.corners];
    this.#solve();
  }

  static async #onApply() {
    if ( this.blocker || !game.user.isGM ) return;

    // Everything is taken as the GM sees it now, and the inputs are locked until it's done
    const { method, output, level, scope } = this;
    const calibration = {
      version: 1,
      sourceSrc: this.sourceSrc,
      image: { width: this.map.width, height: this.map.height },
      corners: this.workspace.corners.map(c => ({ x: c.x, y: c.y })),
      cols: this.cols,
      rows: this.rows,
      target: this.cell,
      mode: this.mode
    };
    const ready = this.status;
    this.busy = true;
    this.#syncAll();

    let problem = null;
    try {
      const questions = this.#applyQuestions(method, level, scope);
      if ( questions.length ) {
        const proceed = await DialogV2.confirm({
          window: { title: "NGA.Confirm.ApplyTitle" },
          content: [...questions, game.i18n.localize("NGA.Confirm.Continue")].map(text => `<p>${text}</p>`).join("")
        });
        if ( !proceed ) {
          this.busy = false;
          this.#onSceneChanged(); // Changes were ignored while the question was open
          return;
        }
      }
      this.status = { key: method === "scene" ? "NGA.Status.Applying" : "NGA.Status.Straightening" };
      this.#syncAll();
      if ( this.#sourceReplaced(level, calibration) ) problem = { key: "NGA.Blocked.Replaced", level: "warn" };
      else if ( method !== "scene" ) problem = await this.#applyStraightened(level, scope, calibration, output);
      else if ( scope === "level" ) await applyToLevel(this.scene, level, calibration, output.placement.textures);
      else await applyToScene(this.scene, level, calibration, output);
    } catch (err) {
      console.error(`${LOG} Could not apply the fit`, err);
      problem = { key: "NGA.Status.ApplyFailed", level: "error" };
    }
    this.busy = false;
    if ( problem ) {
      ui.notifications[problem.level](problem.key, { localize: true });
      this.status = problem.key.startsWith("NGA.Blocked.") ? ready
        : { key: problem.key, level: problem.level === "warn" ? "warning" : problem.level };
      this.#syncAll();
      this.#onSceneChanged();
      return;
    }
    ui.notifications.info("NGA.Notify.Applied", { localize: true });
    await this.close();
  }

  /**
   * @param {"scene"|"straighten"} method
   * @param {Level} level
   * @param {"scene"|"level"} scope
   * @returns {string[]}  What the GM should know before the result is applied
   */
  #applyQuestions(method, level, scope) {
    const single = scope === "level";
    const placed = placedCount(this.scene, single ? level : null);
    const questions = [];
    const ask = (key, count) => questions.push(game.i18n.format(`NGA.Confirm.${key}`, { count }));
    if ( placed ) ask(single ? "LevelContent" : "MoveContent", placed);
    if ( placed && (method === "straighten") ) ask("Skewed");
    if ( !single ) {
      const { count, aligned } = otherImages(this.scene, level);
      if ( count && (aligned || (method === "straighten")) ) ask("OtherLevels", count);
    }
    return questions;
  }

  /**
   * @param {Level} level
   * @param {object} calibration
   * @returns {boolean}  Whether the level is gone or got another background since the fit was made
   */
  #sourceReplaced(level, calibration) {
    return !this.scene.levels.has(level.id) || (calibrationSource(this.scene, level).src !== calibration.sourceSrc);
  }

  /**
   * @param {Level} level
   * @param {"scene"|"level"} scope
   * @param {object} calibration
   * @param {object} output       From straightenFit
   * @returns {Promise<{key: string, level: string}|null>}  What kept the scene from being changed, if anything
   */
  async #applyStraightened(level, scope, calibration, output) {
    await new Promise(resolve => requestAnimationFrame(() => setTimeout(resolve, 0)));
    let blob;
    try {
      blob = await warpImage(this.map.element, this.map.width, this.map.height, output.matrix, output.width,
        output.height);
    } catch (err) {
      if ( !(err instanceof OutputTooLargeError) ) throw err;
      console.warn(`${LOG} The straightened image is too large.`, err);
      return { key: "NGA.Blocked.TooLarge", level: "warn" };
    }
    let saved;
    try {
      saved = await saveAligned(blob, calibration.sourceSrc);
    } catch (err) {
      console.error(`${LOG} Could not save the straightened image`, err);
      downloadAligned(blob, calibration.sourceSrc);
      return { key: "NGA.Status.Downloaded", level: "warn" };
    }
    if ( saved.fallback ) ui.notifications.info("NGA.Notify.StorageFallback", { localize: true });

    // Someone may have changed the scene while the image was being made
    if ( this.#sourceReplaced(level, calibration) ) return { key: "NGA.Blocked.Replaced", level: "warn" };
    const stuck = contentProblem(this.scene, level, scope);
    if ( stuck ) return { key: stuck, level: "warn" };
    const file = { src: saved.path, width: output.width, height: output.height, matrix: output.matrix };
    if ( scope === "level" ) await applyToLevel(this.scene, level, calibration, output.placement.textures, file);
    else await applyToScene(this.scene, level, calibration, {
      width: output.width,
      height: output.height,
      shiftX: 0,
      shiftY: 0,
      size: calibration.target
    }, file);
    return null;
  }

  static async #onRevert() {
    const { level, map } = this;
    const info = revertInfo(this.scene, level);
    if ( this.busy || !game.user.isGM || !info ) return;
    const key = info.contentStays ? "NGA.Confirm.RevertContentWarning"
      : `NGA.Confirm.${info.scope === "level" ? "RevertLevel" : "RevertContent"}`;
    this.busy = true;
    this.#syncAll();
    const proceed = await DialogV2.confirm({
      window: { title: "NGA.Confirm.RevertTitle" },
      content: `<p>${game.i18n.localize(key)}</p>`
    });
    if ( !proceed ) {
      this.busy = false;
      this.#onSceneChanged();
      return;
    }
    try {
      await revert(this.scene, level, map);
    } catch (err) {
      console.error(`${LOG} Could not revert`, err);
      ui.notifications.error("NGA.Status.ApplyFailed", { localize: true });
      this.busy = false;
      this.#syncAll();
      this.#onSceneChanged();
      return;
    }
    this.busy = false;
    ui.notifications.info("NGA.Notify.Reverted", { localize: true });
    await this.close();
  }
}
