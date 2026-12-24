import { DEFAULT_PREVIEW } from "../constants.js";
import { gridBounds, gridLine } from "../solver.js";

const HANDLE_RADIUS = 7;
const CLICK_DISTANCE = 4;
const LOUPE_SIZE = 168;
const LOUPE_ZOOM = 6;

/** Longest side of the largest reduced copy kept for drawing, and the size below which no smaller copy is made. */
const COPY_MAX_SIDE = 4096;
const COPY_MIN_SIDE = 512;

const MAX_UNDO = 100;

/**
 * The map view: pan, zoom, corner handles, magnifier and live grid overlay. It knows nothing about Foundry.
 */
export default class AlignerWorkspace {

  /** @type {HTMLCanvasElement} */
  canvas;

  /** @type {CanvasRenderingContext2D} */
  ctx;

  /** @type {{element: CanvasImageSource, width: number, height: number}|null} */
  map = null;

  /** @type {{x: number, y: number}[]} Corner handles, in image pixels */
  corners = [];

  /** @type {number[]|null} Grid to draw */
  grid = null;

  /** Look of the preview grid: a #rrggbb color, and an opacity from 0 to 1 */
  gridStyle = { color: DEFAULT_PREVIEW.color, opacity: DEFAULT_PREVIEW.opacity / 100 };

  view = { zoom: 1, x: 0, y: 0 };

  /** While true, corners can't be placed or moved. Panning and zooming still work. */
  locked = false;

  /** @type {{element: CanvasImageSource, scale: number}[]} The map and reduced copies of it, largest first */
  #copies = [];

  /** Everything but the magnifier, so moving the mouse doesn't draw the map again. */
  #layer = document.createElement("canvas");

  #layerDirty = true;

  #drag = null;

  #pointer = null;

  /** @type {{x: number, y: number}|null} The corner that the arrow keys move */
  #selected = null;

  /** Whether the magnifier shows the selected corner, because it was just moved with the keyboard */
  #nudging = false;

  /** @type {{x: number, y: number}[][]} Corners before each change, for undo */
  #history = [];

  #frame = null;

  #observer;

  #listeners;

  /**
   * @param {HTMLCanvasElement} canvas
   * @param {object} callbacks
   * @param {function({x: number, y: number}, boolean): {x: number, y: number}} callbacks.snap  Snap a point (image
   *   pixels); the flag is true when the user holds Alt to place it exactly.
   * @param {function(boolean): void} callbacks.onCornersChanged  A corner was added, dropped or removed; the flag is
   *   true while a corner is being moved with the keyboard, when more changes are likely to follow.
   */
  constructor(canvas, { snap, onCornersChanged }) {
    this.canvas = canvas;
    this.ctx = canvas.getContext("2d");
    this.snap = snap;
    this.onCornersChanged = onCornersChanged;
    this.#listeners = {
      pointerdown: this.#onPointerDown.bind(this),
      pointermove: this.#onPointerMove.bind(this),
      pointerup: this.#onPointerUp.bind(this),
      pointercancel: this.#onPointerUp.bind(this),
      pointerleave: this.#onPointerLeave.bind(this),
      wheel: this.#onWheel.bind(this),
      keydown: this.#onKeyDown.bind(this),
      blur: () => this.requestDraw(),
      contextmenu: event => event.preventDefault()
    };
    for ( const [name, fn] of Object.entries(this.#listeners) ) {
      canvas.addEventListener(name, fn, name === "wheel" ? { passive: false } : undefined);
    }
    canvas.ownerDocument.addEventListener("pointerdown", this.#onOutsidePointerDown, { capture: true });
    this.#observer = new ResizeObserver(() => this.resize());
    this.#observer.observe(canvas.parentElement);
    this.resize();
  }

  /* -------------------------------------------- */

  destroy() {
    this.#observer.disconnect();
    this.canvas.ownerDocument.removeEventListener("pointerdown", this.#onOutsidePointerDown, { capture: true });
    for ( const [name, fn] of Object.entries(this.#listeners) ) this.canvas.removeEventListener(name, fn);
    if ( this.#frame ) cancelAnimationFrame(this.#frame);
    this.map = null;
    this.#copies = [];
    this.#layer.width = this.#layer.height = 0;
  }

  /**
   * Take over the map, corners and view of another workspace whose canvas was replaced.
   * @param {AlignerWorkspace} other
   */
  adopt(other) {
    this.map = other.map;
    this.corners = other.corners;
    this.grid = other.grid;
    this.gridStyle = other.gridStyle;
    this.view = other.view;
    this.locked = other.locked;
    this.#copies = other.#copies;
    this.#history = other.#history;
    this.#selected = other.#selected;
    this.requestDraw();
  }

  /* -------------------------------------------- */

  /**
   * Show another map, without any corners.
   * @param {{element: CanvasImageSource, width: number, height: number}|null} map
   */
  setMap(map) {
    this.map = map;
    this.corners = [];
    this.grid = null;
    this.#drag = null;
    this.#selected = null;
    this.#nudging = false;
    this.#history = [];
    this.#copies = [];
    if ( !map ) {
      this.requestDraw();
      return;
    }
    this.#copies = [{ element: map.element, scale: 1 }];
    this.#makeCopies();
    this.fit();
  }

  /** Halve the map step by step. Drawing a large image much smaller is slow, and has to happen on every redraw. */
  #makeCopies() {
    const side = Math.max(this.map.width, this.map.height);
    let scale = Math.min(0.5, COPY_MAX_SIDE / side);
    let source = this.map.element;
    while ( (side * scale) >= COPY_MIN_SIDE ) {
      const copy = document.createElement("canvas");
      copy.width = Math.max(1, Math.round(this.map.width * scale));
      copy.height = Math.max(1, Math.round(this.map.height * scale));
      const ctx = copy.getContext("2d");
      if ( !ctx ) break;
      ctx.imageSmoothingQuality = "high";
      ctx.drawImage(source, 0, 0, copy.width, copy.height);
      this.#copies.push({ element: copy, scale });
      source = copy;
      scale /= 2;
    }
  }

  /** Fit the whole map in the view. */
  fit() {
    if ( !this.map ) return;
    const { clientWidth: w, clientHeight: h } = this.canvas;
    const zoom = Math.min(w / this.map.width, h / this.map.height) * 0.96;
    this.view = { zoom, x: (w - (this.map.width * zoom)) / 2, y: (h - (this.map.height * zoom)) / 2 };
    this.requestDraw();
  }

  resize() {
    const parent = this.canvas.parentElement;
    const ratio = window.devicePixelRatio || 1;
    const width = Math.max(1, parent.clientWidth);
    const height = Math.max(1, parent.clientHeight);
    const wasEmpty = this.canvas.width <= 1;
    this.canvas.width = Math.round(width * ratio);
    this.canvas.height = Math.round(height * ratio);
    this.canvas.style.width = `${width}px`;
    this.canvas.style.height = `${height}px`;
    if ( wasEmpty ) this.fit();
    this.requestDraw();
  }

  /**
   * @param {boolean} [all=true]  False when only the magnifier moved
   */
  requestDraw(all = true) {
    if ( all ) this.#layerDirty = true;
    if ( this.#frame ) return;
    this.#frame = requestAnimationFrame(() => {
      this.#frame = null;
      this.draw();
    });
  }

  /* -------------------------------------------- */
  /*  Coordinates                                 */
  /* -------------------------------------------- */

  #toImage(sx, sy) {
    return { x: (sx - this.view.x) / this.view.zoom, y: (sy - this.view.y) / this.view.zoom };
  }

  #toScreen(p) {
    return { x: (p.x * this.view.zoom) + this.view.x, y: (p.y * this.view.zoom) + this.view.y };
  }

  #eventPoint(event) {
    const rect = this.canvas.getBoundingClientRect();
    const scaleX = rect.width ? this.canvas.clientWidth / rect.width : 1;
    const scaleY = rect.height ? this.canvas.clientHeight / rect.height : 1;
    return { x: (event.clientX - rect.left) * scaleX, y: (event.clientY - rect.top) * scaleY };
  }

  #handleAt(point) {
    let index = -1;
    let best = HANDLE_RADIUS + 5;
    this.corners.forEach((corner, i) => {
      const s = this.#toScreen(corner);
      const distance = Math.hypot(s.x - point.x, s.y - point.y);
      if ( distance < best ) {
        best = distance;
        index = i;
      }
    });
    return index;
  }

  #clamp(p) {
    return { x: Math.max(0, Math.min(this.map.width, p.x)), y: Math.max(0, Math.min(this.map.height, p.y)) };
  }

  /* -------------------------------------------- */
  /*  Corners                                     */
  /* -------------------------------------------- */

  /** @returns {boolean} */
  get canUndo() {
    return !this.locked && (this.#history.length > 0);
  }

  /** Take back the last change to the corners. */
  undo() {
    if ( !this.canUndo ) return;
    this.#selected = null;
    this.#nudging = false;
    this.#drag = null;
    this.corners = this.#history.pop();
    this.onCornersChanged(false);
  }

  /** Remove all corners. */
  clear() {
    if ( this.locked || !this.corners.length ) return;
    this.#change([], null);
  }

  /**
   * @param {{x: number, y: number}[]} corners
   * @param {{x: number, y: number}|null} selected   One of the corners
   * @param {object} [options]
   * @param {boolean} [options.nudge=false]          Moved with the keyboard. A row of these is undone in one step.
   */
  #change(corners, selected, { nudge = false } = {}) {
    if ( !nudge || !this.#nudging ) {
      this.#history.push(this.corners);
      if ( this.#history.length > MAX_UNDO ) this.#history.shift();
    }
    this.corners = corners;
    this.#selected = selected;
    this.#nudging = nudge;
    this.onCornersChanged(nudge);
  }

  /* -------------------------------------------- */
  /*  Input                                       */
  /* -------------------------------------------- */

  /** Clicking anywhere else gives the keyboard back to Foundry, even where the click itself doesn't move the focus. */
  #onOutsidePointerDown = event => {
    if ( event.target !== this.canvas ) this.canvas.blur();
  };

  #onKeyDown(event) {
    const undo = (event.key.toLowerCase() === "z") && (event.ctrlKey || event.metaKey) && !event.shiftKey;
    const direction = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[event.key];
    if ( !undo && !direction ) return;

    // Foundry would pan the scene or undo something on it
    event.preventDefault();
    event.stopPropagation();
    if ( this.locked || !this.map || this.#drag ) return;
    if ( undo ) {
      this.undo();
      return;
    }
    const selected = this.#selected;
    if ( !this.corners.includes(selected) ) return;
    const step = event.shiftKey ? 10 : 1;
    const moved = this.#clamp({ x: selected.x + (direction[0] * step), y: selected.y + (direction[1] * step) });
    this.#change(this.corners.map(c => (c === selected ? moved : c)), moved, { nudge: true });
    this.requestDraw();
  }

  #onPointerDown(event) {
    if ( !this.map ) return;
    const point = this.#eventPoint(event);
    this.canvas.focus({ preventScroll: true });
    this.canvas.setPointerCapture(event.pointerId);
    const handle = (event.button === 0) && !this.locked ? this.#handleAt(point) : -1;
    this.#drag = handle >= 0
      ? { type: "handle", index: handle, corners: this.corners, moved: false }
      : { type: "pan", start: point, viewX: this.view.x, viewY: this.view.y, button: event.button, moved: false };
    if ( handle >= 0 ) {
      this.#selected = this.corners[handle];
      this.corners = [...this.corners]; // The drag changes this copy, so the old corners stay for undo
    }
    this.#nudging = false;
    this.#pointer = point;
    this.requestDraw();
  }

  #onPointerMove(event) {
    if ( !this.map ) return;
    const point = this.#eventPoint(event);
    this.#pointer = point;
    if ( event.movementX || event.movementY || this.#drag ) this.#nudging = false;
    const drag = this.#drag;
    if ( drag?.type === "handle" ) {
      drag.moved = true;
      this.corners[drag.index] = this.#clamp(this.#toImage(point.x, point.y));
    }
    else if ( drag?.type === "pan" ) {
      const dx = point.x - drag.start.x;
      const dy = point.y - drag.start.y;
      if ( drag.moved || (Math.hypot(dx, dy) >= CLICK_DISTANCE) ) {
        drag.moved = true;
        this.view.x = drag.viewX + dx;
        this.view.y = drag.viewY + dy;
      }
    }
    else this.canvas.style.cursor = this.#handleAt(point) >= 0 ? "grab" : "crosshair";
    this.requestDraw(!!drag);
  }

  #onPointerUp(event) {
    const drag = this.#drag;
    this.#drag = null;
    if ( !drag || !this.map ) return;
    if ( this.canvas.hasPointerCapture(event.pointerId) ) this.canvas.releasePointerCapture(event.pointerId);
    if ( event.type === "pointercancel" ) {
      if ( drag.type === "handle" ) {
        this.corners = drag.corners;
        this.onCornersChanged(false);
      }
      this.requestDraw();
      return;
    }
    if ( drag.type === "handle" ) {
      const moved = this.#clamp(this.snap(this.corners[drag.index], event.altKey));
      this.corners = drag.corners;
      if ( drag.moved ) this.#change(drag.corners.map((c, i) => (i === drag.index ? moved : c)), moved);
      else this.onCornersChanged(false); // The click may have interrupted a measurement
    }
    else if ( (drag.type === "pan") && !drag.moved && (drag.button === 0) && !this.locked
      && (this.corners.length < 4) ) {
      const point = this.#eventPoint(event);
      const image = this.#toImage(point.x, point.y);
      if ( (image.x >= 0) && (image.y >= 0) && (image.x <= this.map.width) && (image.y <= this.map.height) ) {
        const corner = this.#clamp(this.snap(image, event.altKey));
        this.#change([...this.corners, corner], corner);
      }
    }
    this.requestDraw();
  }

  #onPointerLeave() {
    if ( this.#drag ) return;
    this.#pointer = null;
    this.requestDraw(false);
  }

  #onWheel(event) {
    if ( !this.map ) return;
    event.preventDefault();
    event.stopPropagation();
    const point = this.#eventPoint(event);
    const anchor = this.#toImage(point.x, point.y);
    const minZoom = Math.min(this.canvas.clientWidth / this.map.width, this.canvas.clientHeight / this.map.height) * 0.5;
    const zoom = Math.max(minZoom, Math.min(16, this.view.zoom * Math.exp(-event.deltaY * 0.0015)));
    this.view = { zoom, x: point.x - (anchor.x * zoom), y: point.y - (anchor.y * zoom) };
    this.requestDraw();
  }

  /* -------------------------------------------- */
  /*  Drawing                                     */
  /* -------------------------------------------- */

  draw() {
    const { ctx, canvas, map } = this;
    const layer = this.#layer;
    if ( this.#layerDirty || (layer.width !== canvas.width) || (layer.height !== canvas.height) ) this.#drawLayer();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    if ( !map ) return;
    ctx.drawImage(layer, 0, 0);
    const ratio = canvas.width / Math.max(1, canvas.clientWidth);
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
    if ( (this.#pointer && (this.#drag?.type !== "pan")) || this.#nudging ) this.#drawLoupe();
  }

  /** Draw the map, grid and corners. */
  #drawLayer() {
    const { canvas, map, view } = this;
    const layer = this.#layer;
    if ( layer.width !== canvas.width ) layer.width = canvas.width;
    if ( layer.height !== canvas.height ) layer.height = canvas.height;
    this.#layerDirty = false;
    const ctx = layer.getContext("2d");
    const ratio = canvas.width / Math.max(1, canvas.clientWidth);
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, layer.width, layer.height);
    if ( !map ) return;
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0);

    // The smallest copy that still has a pixel for every screen pixel
    const copy = this.#copies.findLast(c => c.scale >= (view.zoom * ratio)) ?? this.#copies[0];
    ctx.save();
    ctx.translate(view.x, view.y);
    ctx.scale(view.zoom, view.zoom);
    ctx.imageSmoothingEnabled = view.zoom < 3;
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(copy.element, 0, 0, map.width, map.height);
    ctx.restore();

    if ( this.grid ) this.#drawGrid(ctx, p => this.#toScreen(p));
    this.#drawBlock(ctx);
    this.#drawHandles(ctx);
  }

  #drawGrid(ctx, toScreen) {
    const bounds = gridBounds(this.grid, this.map.width, this.map.height);
    if ( !bounds ) return;
    const { c0, c1, r0, r1 } = bounds;
    const lines = [];
    for ( let c = c0; c <= c1; c++ ) lines.push(gridLine(this.grid, c, r0, c, r1));
    for ( let r = r0; r <= r1; r++ ) lines.push(gridLine(this.grid, c0, r, c1, r));
    const segments = lines.filter(Boolean).map(([a, b]) => [toScreen(a), toScreen(b)]);
    const line = (color, width) => {
      ctx.strokeStyle = color;
      ctx.lineWidth = width;
      ctx.beginPath();
      for ( const [a, b] of segments ) {
        ctx.moveTo(a.x, a.y);
        ctx.lineTo(b.x, b.y);
      }
      ctx.stroke();
    };
    ctx.save();
    ctx.beginPath();
    const tl = toScreen({ x: 0, y: 0 });
    const br = toScreen({ x: this.map.width, y: this.map.height });
    ctx.rect(tl.x, tl.y, br.x - tl.x, br.y - tl.y);
    ctx.clip();
    // An outline in the opposite brightness keeps every color visible on any map
    const { color, opacity } = this.gridStyle;
    const [r, g, b] = [1, 3, 5].map(i => parseInt(color.slice(i, i + 2), 16));
    const dark = ((0.299 * r) + (0.587 * g) + (0.114 * b)) < 90;
    ctx.globalAlpha = opacity * 0.58;
    line(dark ? "#ffffff" : "#000000", 2.5);
    ctx.globalAlpha = opacity;
    line(color, 1);
    ctx.restore();
  }

  #drawBlock(ctx) {
    if ( this.corners.length < 2 ) return;
    const points = this.corners.map(c => this.#toScreen(c));
    ctx.save();
    ctx.strokeStyle = "#35e0ff";
    ctx.lineWidth = 1.5;
    ctx.setLineDash([6, 4]);
    ctx.beginPath();
    points.forEach((p, i) => (i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y)));
    if ( points.length === 4 ) ctx.closePath();
    ctx.stroke();
    ctx.restore();
  }

  #drawHandles(ctx) {
    ctx.save();
    ctx.font = "600 10px sans-serif";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    this.corners.forEach((corner, i) => {
      const p = this.#toScreen(corner);
      ctx.beginPath();
      ctx.arc(p.x, p.y, HANDLE_RADIUS, 0, Math.PI * 2);
      ctx.fillStyle = "rgba(10, 20, 26, 0.8)";
      ctx.fill();
      ctx.lineWidth = 2;
      const selected = (corner === this.#selected) && (this.canvas.ownerDocument.activeElement === this.canvas);
      ctx.strokeStyle = selected ? "#ffd24a" : "#35e0ff";
      ctx.stroke();
      ctx.fillStyle = "#ffffff";
      ctx.fillText(String(i + 1), p.x, p.y + 0.5);
    });
    ctx.restore();
  }

  #drawLoupe() {
    const { ctx, map, canvas } = this;
    let focus = this.#drag?.type === "handle" ? this.corners[this.#drag.index] : null;
    if ( !focus && this.#nudging ) focus = this.#selected;
    focus ??= this.#toImage(this.#pointer.x, this.#pointer.y);
    const spot = this.#nudging ? this.#toScreen(focus) : this.#pointer;
    if ( (focus.x < 0) || (focus.y < 0) || (focus.x > map.width) || (focus.y > map.height) ) return;

    const size = LOUPE_SIZE;
    const pad = 12;
    const nearLeft = (spot.x < (size + (pad * 3))) && (spot.y < (size + (pad * 3)));
    const x = nearLeft ? canvas.clientWidth - size - pad : pad;
    const y = pad;
    const scale = Math.max(LOUPE_ZOOM, this.view.zoom * 2);
    const toLoupe = p => ({
      x: x + (size / 2) + ((p.x - focus.x) * scale),
      y: y + (size / 2) + ((p.y - focus.y) * scale)
    });

    ctx.save();
    ctx.beginPath();
    ctx.rect(x, y, size, size);
    ctx.fillStyle = "#101014";
    ctx.fill();
    ctx.clip();
    ctx.imageSmoothingEnabled = false;
    const half = size / (2 * scale);
    ctx.drawImage(map.element, focus.x - half, focus.y - half, half * 2, half * 2, x, y, size, size);
    if ( this.grid ) this.#drawGrid(ctx, toLoupe);
    ctx.strokeStyle = "rgba(53, 224, 255, 0.95)";
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(x + (size / 2), y);
    ctx.lineTo(x + (size / 2), y + size);
    ctx.moveTo(x, y + (size / 2));
    ctx.lineTo(x + size, y + (size / 2));
    ctx.stroke();
    ctx.restore();

    ctx.save();
    ctx.strokeStyle = "rgba(255, 255, 255, 0.75)";
    ctx.lineWidth = 1;
    ctx.strokeRect(x + 0.5, y + 0.5, size - 1, size - 1);
    ctx.restore();
  }
}
