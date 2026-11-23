import { gridBounds, project } from "../solver.js";

const HANDLE_RADIUS = 7;
const CLICK_DISTANCE = 4;
const LOUPE_SIZE = 168;
const LOUPE_ZOOM = 6;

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

  view = { zoom: 1, x: 0, y: 0 };

  #drag = null;

  #pointer = null;

  #frame = null;

  #observer;

  #listeners;

  /**
   * @param {HTMLCanvasElement} canvas
   * @param {object} callbacks
   * @param {function({x: number, y: number}, boolean): {x: number, y: number}} callbacks.snap  Snap a point (image
   *   pixels); the flag is true when the user holds Alt to place it exactly.
   * @param {function(): void} callbacks.onCornersChanged  A corner was added or dropped.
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
      contextmenu: event => event.preventDefault()
    };
    for ( const [name, fn] of Object.entries(this.#listeners) ) {
      canvas.addEventListener(name, fn, name === "wheel" ? { passive: false } : undefined);
    }
    this.#observer = new ResizeObserver(() => this.resize());
    this.#observer.observe(canvas.parentElement);
    this.resize();
  }

  /* -------------------------------------------- */

  destroy() {
    this.#observer.disconnect();
    for ( const [name, fn] of Object.entries(this.#listeners) ) this.canvas.removeEventListener(name, fn);
    if ( this.#frame ) cancelAnimationFrame(this.#frame);
    this.map = null;
  }

  /* -------------------------------------------- */

  /**
   * @param {{element: CanvasImageSource, width: number, height: number}} map
   */
  setMap(map) {
    this.map = map;
    this.fit();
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

  requestDraw() {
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
  /*  Input                                       */
  /* -------------------------------------------- */

  #onPointerDown(event) {
    if ( !this.map ) return;
    const point = this.#eventPoint(event);
    this.canvas.setPointerCapture(event.pointerId);
    const handle = event.button === 0 ? this.#handleAt(point) : -1;
    this.#drag = handle >= 0
      ? { type: "handle", index: handle, moved: false }
      : { type: "pan", start: point, viewX: this.view.x, viewY: this.view.y, button: event.button, moved: false };
    this.#pointer = point;
    this.requestDraw();
  }

  #onPointerMove(event) {
    if ( !this.map ) return;
    const point = this.#eventPoint(event);
    this.#pointer = point;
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
    this.requestDraw();
  }

  #onPointerUp(event) {
    const drag = this.#drag;
    this.#drag = null;
    if ( !drag || !this.map ) return;
    if ( this.canvas.hasPointerCapture(event.pointerId) ) this.canvas.releasePointerCapture(event.pointerId);
    if ( event.type === "pointercancel" ) return;
    if ( drag.type === "handle" && drag.moved ) {
      this.corners[drag.index] = this.#clamp(this.snap(this.corners[drag.index], event.altKey));
      this.onCornersChanged();
    }
    else if ( (drag.type === "pan") && !drag.moved && (drag.button === 0) && (this.corners.length < 4) ) {
      const point = this.#eventPoint(event);
      const image = this.#toImage(point.x, point.y);
      if ( (image.x >= 0) && (image.y >= 0) && (image.x <= this.map.width) && (image.y <= this.map.height) ) {
        this.corners.push(this.#clamp(this.snap(image, event.altKey)));
        this.onCornersChanged();
      }
    }
    this.requestDraw();
  }

  #onPointerLeave() {
    if ( this.#drag ) return;
    this.#pointer = null;
    this.requestDraw();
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
    const { ctx, canvas, map, view } = this;
    const ratio = canvas.width / Math.max(1, canvas.clientWidth);
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    if ( !map ) return;
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0);

    ctx.save();
    ctx.translate(view.x, view.y);
    ctx.scale(view.zoom, view.zoom);
    ctx.imageSmoothingEnabled = view.zoom < 3;
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(map.element, 0, 0, map.width, map.height);
    ctx.restore();

    if ( this.grid ) this.#drawGrid(ctx, p => this.#toScreen(p));
    this.#drawBlock();
    this.#drawHandles();
    if ( this.#pointer && (this.#drag?.type !== "pan") ) this.#drawLoupe();
  }

  #drawGrid(ctx, toScreen) {
    const { c0, c1, r0, r1 } = gridBounds(this.grid, this.map.width, this.map.height);
    const line = (color, width) => {
      ctx.strokeStyle = color;
      ctx.lineWidth = width;
      ctx.beginPath();
      for ( let c = c0; c <= c1; c++ ) {
        const a = toScreen(project(this.grid, c, r0));
        const b = toScreen(project(this.grid, c, r1));
        ctx.moveTo(a.x, a.y);
        ctx.lineTo(b.x, b.y);
      }
      for ( let r = r0; r <= r1; r++ ) {
        const a = toScreen(project(this.grid, c0, r));
        const b = toScreen(project(this.grid, c1, r));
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
    line("rgba(0, 0, 0, 0.55)", 2.5);
    line("rgba(255, 64, 160, 0.95)", 1);
    ctx.restore();
  }

  #drawBlock() {
    if ( this.corners.length < 2 ) return;
    const { ctx } = this;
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

  #drawHandles() {
    const { ctx } = this;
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
      ctx.strokeStyle = "#35e0ff";
      ctx.stroke();
      ctx.fillStyle = "#ffffff";
      ctx.fillText(String(i + 1), p.x, p.y + 0.5);
    });
    ctx.restore();
  }

  #drawLoupe() {
    const { ctx, map, canvas } = this;
    const focus = this.#drag?.type === "handle" ? this.corners[this.#drag.index]
      : this.#toImage(this.#pointer.x, this.#pointer.y);
    if ( (focus.x < 0) || (focus.y < 0) || (focus.x > map.width) || (focus.y > map.height) ) return;

    const size = LOUPE_SIZE;
    const pad = 12;
    const nearLeft = (this.#pointer.x < (size + (pad * 3))) && (this.#pointer.y < (size + (pad * 3)));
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
