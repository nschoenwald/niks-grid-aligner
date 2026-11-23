import { LOG, MODULE_ID } from "../constants.js";
import {
  applyToScene, backgroundLevel, calibrationSource, getCalibration, hasOtherLayers, placedCount, revertScene
} from "../apply.js";
import { loadMap, readGray } from "../image-loader.js";
import { classifyGrid, homographyFromCorners, multiply, orderCorners, refineGrid, sceneFit, snapToCrossing,
  straightenFit } from "../solver.js";
import { downloadAligned, saveAligned } from "../storage.js";
import { maxOutputSide, warpImage } from "../warp.js";
import AlignerWorkspace from "./workspace.js";

const { ApplicationV2, DialogV2, HandlebarsApplicationMixin } = foundry.applications.api;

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
      contentClasses: ["nga-content"]
    },
    position: { width: 1180, height: 820 },
    actions: {
      fitView: GridAlignerApp.#onFitView,
      clearCorners: GridAlignerApp.#onClearCorners,
      refine: GridAlignerApp.#onRefine,
      applyFit: GridAlignerApp.#onApply,
      revertFit: GridAlignerApp.#onRevert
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

  cols = 10;

  rows = 10;

  target = 100;

  /** "auto", "scene" or "straighten" */
  mode = "auto";

  /** The current grid fit from classifyGrid. */
  fit = null;

  /** Largest output side this browser can make. */
  maxSide = 0;

  busy = false;

  /** Status message key and data. */
  status = { key: "NGA.Status.Loading" };

  /**
   * @param {object} options
   * @param {Scene} options.scene
   */
  constructor({ scene, ...options }) {
    super(options);
    this.scene = scene;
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
      mode: this.mode
    });
  }

  /** @inheritDoc */
  async _onRender(context, options) {
    await super._onRender(context, options);
    if ( !options.isFirstRender ) return;
    const canvas = this.element.querySelector("canvas.nga-canvas");
    this.workspace = new AlignerWorkspace(canvas, {
      snap: (point, exact) => this.#snap(point, exact),
      onCornersChanged: () => this.#onCornersChanged()
    });
    this.element.querySelector("[name=target]").addEventListener("change", e => this.#onTargetChange(e));
    this.element.querySelector("[name=cols]").addEventListener("change", e => this.#onBlockChange(e));
    this.element.querySelector("[name=rows]").addEventListener("change", e => this.#onBlockChange(e));
    this.element.querySelector("[name=mode]").addEventListener("change", e => {
      this.mode = e.target.value;
      this.#syncAll();
    });
    this.maxSide = maxOutputSide();
    await this.#loadSource();
  }

  /** @inheritDoc */
  async _preClose(options) {
    await super._preClose(options);
    this.workspace?.destroy();
    this.workspace = null;
    this.gray = null;
  }

  /* -------------------------------------------- */
  /*  Loading                                     */
  /* -------------------------------------------- */

  async #loadSource() {
    const { src, record } = calibrationSource(this.scene);
    this.sourceSrc = src;
    if ( !src ) {
      this.status = { key: "NGA.Status.NoImage", level: "warning" };
      this.#syncAll();
      return;
    }
    try {
      this.map = await loadMap(src);
    } catch (err) {
      console.error(`${LOG} Could not load ${src}`, err);
      this.status = { key: "NGA.Status.LoadFailed", level: "error" };
      this.#syncAll();
      return;
    }
    if ( !this.workspace ) return;
    this.gray = readGray(this.map);
    this.workspace.setMap(this.map);

    if ( record?.corners?.length === 4 ) {
      this.cols = record.cols;
      this.rows = record.rows;
      this.target = record.target;
      this.mode = record.mode ?? "auto";
      this.workspace.corners = record.corners.map(c => ({ ...c }));
      this.element.querySelector("[name=target]").value = this.target;
      this.element.querySelector("[name=cols]").value = this.cols;
      this.element.querySelector("[name=rows]").value = this.rows;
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

  #onCornersChanged() {
    if ( this.workspace.corners.length === 4 ) {
      this.workspace.corners = orderCorners(this.workspace.corners);
      this.#solve();
    }
    else {
      this.fit = null;
      this.workspace.grid = null;
      this.status = { key: "NGA.Status.Mark" };
      this.#syncAll();
    }
  }

  async #solve() {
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
    await new Promise(resolve => requestAnimationFrame(() => setTimeout(resolve, 0)));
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
    this.status = { key: "NGA.Status.Ready" };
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
    if ( !this.fit || this.busy ) return "busy";
    const output = this.output;
    if ( this.method === "scene" ) return null;
    if ( !this.map?.readable ) return "NGA.Blocked.Unreadable";
    if ( this.map.isVideo ) return "NGA.Blocked.Video";
    if ( !this.maxSide ) return "NGA.Blocked.NoWebGL";
    if ( placedCount(this.scene) > 0 ) return "NGA.Blocked.Content";
    if ( hasOtherLayers(this.scene, backgroundLevel(this.scene)?.background.src) ) return "NGA.Blocked.Layers";
    if ( Math.max(output.width, output.height) > this.maxSide ) return "NGA.Blocked.TooLarge";
    if ( Math.max(this.map.width, this.map.height) > this.maxSide ) return "NGA.Blocked.TooLarge";
    return null;
  }

  /**
   * @returns {object|null}  Scene values for a scale fix, or the output of a straightening.
   */
  get output() {
    if ( !this.fit || !this.map ) return null;
    if ( this.method === "scene" ) return sceneFit(this.fit.models.scale, this.map.width, this.map.height, this.target);
    return straightenFit(this.model, this.map.width, this.map.height, this.target);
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
    if ( this.workspace?.corners.length === 4 ) {
      this.workspace.corners = [...this.workspace.corners];
      this.#solve();
    }
  }

  /* -------------------------------------------- */
  /*  Display                                     */
  /* -------------------------------------------- */

  #syncAll() {
    if ( !this.element || !this.workspace ) return;
    this.workspace.grid = this.model;
    this.workspace.requestDraw();

    const i18n = game.i18n;
    const set = (name, value) => {
      const el = this.element.querySelector(`[data-out="${name}"]`);
      if ( el ) el.textContent = value;
    };
    const statusEl = this.element.querySelector(".nga-status");
    statusEl.textContent = i18n.format(this.status.key, { count: 4 - this.workspace.corners.length });
    statusEl.dataset.level = this.status.level ?? "";

    const fit = this.fit;
    const output = this.output;
    const method = this.method;
    set("cell", fit ? `${fit.cell.width.toFixed(2)} × ${fit.cell.height.toFixed(2)} px` : "–");
    set("kind", fit ? i18n.localize(`NGA.Kind.${fit.kind}`) : "–");
    set("accuracy", fit?.confidence === "refined"
      ? i18n.format("NGA.Result.Measured", { count: fit.measured, error: fit.rms.toFixed(2) })
      : (fit ? i18n.localize("NGA.Result.ClicksOnly") : "–"));
    set("method", method ? i18n.localize(`NGA.Method.${method}`) : "–");
    set("size", output ? `${output.width} × ${output.height} px` : "–");
    set("squares", output ? (method === "scene"
      ? `${(output.width / this.target).toFixed(1)} × ${(output.height / this.target).toFixed(1)}`
      : `${output.cols} × ${output.rows}`) : "–");
    set("shift", output && (method === "scene") ? `${output.shiftX}, ${output.shiftY}` : "–");

    const blocker = this.blocker;
    const notice = this.element.querySelector(".nga-blocked");
    const showBlocker = blocker && (blocker !== "busy");
    notice.hidden = !showBlocker;
    notice.textContent = showBlocker ? i18n.localize(blocker) : "";
    this.element.querySelector("[data-action=applyFit]").disabled = !!blocker;
    this.element.querySelector("[data-action=refine]").disabled = !fit || !this.gray || this.busy;
    this.element.querySelector("[data-action=clearCorners]").disabled = !this.workspace.corners.length || this.busy;
    this.element.querySelector("[data-action=revertFit]").disabled = !getCalibration(this.scene)?.previous || this.busy;
  }

  /* -------------------------------------------- */
  /*  Actions                                     */
  /* -------------------------------------------- */

  static #onFitView() {
    this.workspace?.fit();
  }

  static #onClearCorners() {
    if ( !this.workspace ) return;
    this.workspace.corners = [];
    this.#onCornersChanged();
  }

  static #onRefine() {
    if ( !this.workspace ) return;
    this.workspace.corners = [...this.workspace.corners];
    this.#solve();
  }

  static async #onApply() {
    if ( this.blocker || !game.user.isGM ) return;
    const method = this.method;
    const placed = placedCount(this.scene);
    if ( (method === "scene") && placed ) {
      const proceed = await DialogV2.confirm({
        window: { title: "NGA.Confirm.MoveTitle" },
        content: `<p>${game.i18n.format("NGA.Confirm.MoveContent", { count: placed })}</p>`
      });
      if ( !proceed ) return;
    }

    this.busy = true;
    this.status = { key: method === "scene" ? "NGA.Status.Applying" : "NGA.Status.Straightening" };
    this.#syncAll();
    const calibration = {
      version: 1,
      sourceSrc: this.sourceSrc,
      corners: this.workspace.corners.map(c => ({ x: c.x, y: c.y })),
      cols: this.cols,
      rows: this.rows,
      target: this.target,
      mode: this.mode
    };

    try {
      if ( method === "scene" ) {
        await applyToScene(this.scene, calibration, this.output);
      }
      else {
        await this.#applyStraightened(calibration);
      }
    } catch (err) {
      console.error(`${LOG} Could not apply the fit`, err);
      this.status = { key: "NGA.Status.ApplyFailed", level: "error" };
      ui.notifications.error("NGA.Status.ApplyFailed", { localize: true });
    }
    this.busy = false;
    if ( ["NGA.Status.ApplyFailed", "NGA.Status.Downloaded"].includes(this.status.key) ) {
      this.#syncAll();
      return;
    }
    ui.notifications.info("NGA.Notify.Applied", { localize: true });
    await this.close();
  }

  /**
   * @param {object} calibration
   */
  async #applyStraightened(calibration) {
    const output = this.output;
    await new Promise(resolve => requestAnimationFrame(() => setTimeout(resolve, 0)));
    const blob = await warpImage(this.map.element, this.map.width, this.map.height, output.matrix,
      output.width, output.height);
    let saved;
    try {
      saved = await saveAligned(blob, this.sourceSrc);
    } catch (err) {
      console.error(`${LOG} Could not save the straightened image`, err);
      downloadAligned(blob, this.sourceSrc);
      this.status = { key: "NGA.Status.Downloaded", level: "warning" };
      ui.notifications.warn("NGA.Status.Downloaded", { localize: true });
      return;
    }
    if ( saved.fallback ) ui.notifications.info("NGA.Notify.StorageFallback", { localize: true });
    await applyToScene(this.scene, calibration, {
      width: output.width,
      height: output.height,
      shiftX: 0,
      shiftY: 0,
      size: this.target
    }, saved.path);
  }

  static async #onRevert() {
    const record = getCalibration(this.scene);
    if ( !record?.previous ) return;
    const straightened = !!record.outputSrc;
    const placed = placedCount(this.scene);
    const key = straightened && placed ? "NGA.Confirm.RevertContentWarning" : "NGA.Confirm.RevertContent";
    const proceed = await DialogV2.confirm({
      window: { title: "NGA.Confirm.RevertTitle" },
      content: `<p>${game.i18n.localize(key)}</p>`
    });
    if ( !proceed ) return;
    this.busy = true;
    this.#syncAll();
    try {
      await revertScene(this.scene);
    } catch (err) {
      console.error(`${LOG} Could not revert`, err);
      ui.notifications.error("NGA.Status.ApplyFailed", { localize: true });
      this.busy = false;
      this.#syncAll();
      return;
    }
    this.busy = false;
    ui.notifications.info("NGA.Notify.Reverted", { localize: true });
    await this.close();
  }
}
