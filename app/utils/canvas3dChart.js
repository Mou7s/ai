import {
  initialCamera,
  vecSub,
  vecDot,
  vecCross,
  orthoUp,
  rotateAroundAxis,
  interpolateCamera
} from './chartCamera.js';

const FOVY = Math.PI / 4;
const HALF_TAN = Math.tan(FOVY / 2);
const MIN_CAM_DIST = 0.15;
const MAX_CAM_DIST = 12;
const DRAG_THRESHOLD_SQ = 16; // 4px squared
const DEFAULT_FONT_FAMILY = "system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif";

export const DEFAULT_PALETTE = {
  bg: '#ffffff',
  text: '#465366',
  grid: '#e0e6ee',
  border: '#cbd5e1',
  muted: '#64748b',
  panel: '#ffffff',
  ability: '#7b9bc9',
  cost: '#7ba58b',
  time: '#a18bc5'
};

function clamp(value, min, max) {
  return value < min ? min : value > max ? max : value;
}

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, char => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;'
  }[char]));
}

function cloneCamera(cam) {
  return {
    eye: { x: cam.eye.x, y: cam.eye.y, z: cam.eye.z },
    center: {
      x: cam.center?.x ?? 0,
      y: cam.center?.y ?? 0,
      z: cam.center?.z ?? 0
    },
    up: { x: cam.up.x, y: cam.up.y, z: cam.up.z },
    projection: { type: 'perspective' }
  };
}

function formatTickNumber(value) {
  if (Math.abs(value) < 1e-12) return '0';
  return String(Number(value.toPrecision(10)));
}

/**
 * Compute a nice [0, max] axis range for non-negative values.
 */
export function computeAxisRange(values, targetTicks = 8) {
  let maximum = 0;
  for (let i = 0; i < values.length; i++) {
    const v = values[i];
    if (typeof v === 'number' && Number.isFinite(v) && v > maximum) {
      maximum = v;
    }
  }
  if (maximum <= 0) return [0, 1];
  const roughStep = maximum / targetTicks;
  const magnitude = 10 ** Math.floor(Math.log10(roughStep));
  const step = ([1, 2, 5, 10].find(v => v * magnitude >= roughStep) || 10) * magnitude;
  return [0, Number((Math.ceil(maximum / step) * step).toPrecision(10))];
}

/**
 * Compute evenly spaced nice tick values across [range[0], range[1]].
 */
export function computeNiceTicks(range, targetTicks = 8) {
  const min = range?.[0] ?? 0;
  const max = range?.[1] ?? 1;
  const span = max - min;
  if (!Number.isFinite(span) || span <= 0) return [min];
  const rough = span / targetTicks;
  const magnitude = 10 ** Math.floor(Math.log10(rough));
  const step = ([1, 2, 5, 10].find(v => v * magnitude >= rough) || 10) * magnitude;
  const count = Math.round(span / step);
  const ticks = [];
  for (let i = 0; i <= count; i++) {
    const val = min + i * step;
    if (val <= max + step * 1e-6) {
      ticks.push(Number(val.toPrecision(10)));
    }
  }
  return ticks;
}

/**
 * Map a data-space point { x, y, z } into the centered unit cube [-0.5, 0.5]^3.
 */
export function dataToScene(point, ranges) {
  const mapCoord = (range, val) => {
    const min = range?.[0] ?? 0;
    const max = range?.[1] ?? 1;
    const span = max - min || 1;
    return (val - min) / span - 0.5;
  };
  return {
    x: mapCoord(ranges.x, point.x),
    y: mapCoord(ranges.y, point.y),
    z: mapCoord(ranges.z, point.z)
  };
}

/**
 * Compute orthonormal camera basis vectors in right-handed 3D scene space.
 * b: unit vector from center toward eye
 * u: camera up vector orthogonal to b
 * r: camera right vector (u x b)
 */
export function computeCameraBasis(camera) {
  const eye = camera.eye;
  const center = camera.center || { x: 0, y: 0, z: 0 };
  const v = vecSub(eye, center);
  const d = Math.hypot(v[0], v[1], v[2]) || 1.95;
  const b = [v[0] / d, v[1] / d, v[2] / d];
  const u = orthoUp([camera.up.x, camera.up.y, camera.up.z], b);
  const r = vecCross(u, b);
  return {
    eye: [eye.x, eye.y, eye.z],
    center: [center.x, center.y, center.z],
    b,
    u,
    r,
    d
  };
}

/**
 * Project a 3D scene-space point [-0.5, 0.5]^3 to 2D viewport coordinates.
 * Supports smooth interpolation between perspective (orthoBlend = 0) and orthographic (orthoBlend = 1).
 */
export function projectPoint(scenePt, basis, viewport, orthoBlend = 0, out = null) {
  const rx = scenePt.x - basis.eye[0];
  const ry = scenePt.y - basis.eye[1];
  const rz = scenePt.z - basis.eye[2];

  const cx = rx * basis.r[0] + ry * basis.r[1] + rz * basis.r[2];
  const cy = rx * basis.u[0] + ry * basis.u[1] + rz * basis.u[2];
  // Positive depth is in front of the camera (along -b).
  const depth = -(rx * basis.b[0] + ry * basis.b[1] + rz * basis.b[2]);

  const a = clamp(orthoBlend, 0, 1);
  const wClip = (1 - a) * depth + a * basis.d;
  const visible = wClip > 1e-4;

  const minDim = Math.min(viewport.width, viewport.height);
  const focal = (minDim * 0.5) / HALF_TAN;
  const invW = visible ? focal / wClip : 0;
  const sx = viewport.width * 0.5 + cx * invW;
  const sy = viewport.height * 0.5 - cy * invW;

  if (out) {
    out.sx = sx;
    out.sy = sy;
    out.depth = depth;
    out.wClip = wClip;
    out.visible = visible;
    return out;
  }
  return { sx, sy, depth, wClip, visible };
}

/**
 * Hit-test projected points front-to-back using the back-to-front draw order.
 * Returns the original point index in `projectedPoints`, or -1 if none hit.
 */
export function hitTestPoints(projectedPoints, order, px, py, hitPadding = 4) {
  let bestIdx = -1;
  let bestDistSq = Infinity;

  // Iterate from front-most (end of draw order) to back-most.
  for (let k = order.length - 1; k >= 0; k--) {
    const idx = order[k];
    const p = projectedPoints[idx];
    if (!p || !p.visible) continue;
    const dx = px - p.sx;
    const dy = py - p.sy;
    const distSq = dx * dx + dy * dy;
    const hitR = Math.max((p.radius || 5) + hitPadding, 10);
    if (distSq <= hitR * hitR) {
      // Prefer closer screen hit; if already very close to a front-most point, keep the front-most.
      if (bestIdx === -1 || distSq < bestDistSq - 4) {
        bestIdx = idx;
        bestDistSq = distSq;
      }
    }
  }
  return bestIdx;
}

/**
 * Orbit camera around its center in free 3D trackball style (no gimbal lock).
 */
export function orbitCamera(camera, dx, dy, sensitivity = 0.0065) {
  const basis = computeCameraBasis(camera);
  const angleH = -dx * sensitivity;
  const angleV = -dy * sensitivity;

  let dir = basis.b;
  let up = basis.u;
  if (Math.abs(angleH) > 1e-8) {
    dir = rotateAroundAxis(dir, up, angleH);
  }
  const right = vecCross(up, dir);
  const rightLen = Math.hypot(right[0], right[1], right[2]);
  if (Math.abs(angleV) > 1e-8 && rightLen > 1e-6) {
    const rUnit = [right[0] / rightLen, right[1] / rightLen, right[2] / rightLen];
    dir = rotateAroundAxis(dir, rUnit, angleV);
    up = rotateAroundAxis(up, rUnit, angleV);
  }
  const dirLen = Math.hypot(dir[0], dir[1], dir[2]) || 1;
  const nextB = [dir[0] / dirLen, dir[1] / dirLen, dir[2] / dirLen];
  const nextUp = orthoUp(up, nextB);

  return {
    center: { x: basis.center[0], y: basis.center[1], z: basis.center[2] },
    eye: {
      x: basis.center[0] + nextB[0] * basis.d,
      y: basis.center[1] + nextB[1] * basis.d,
      z: basis.center[2] + nextB[2] * basis.d
    },
    up: { x: nextUp[0], y: nextUp[1], z: nextUp[2] },
    projection: { type: 'perspective' }
  };
}

/**
 * Pan camera parallel to the screen plane.
 */
export function panCamera(camera, dx, dy, viewport) {
  const basis = computeCameraBasis(camera);
  const minDim = Math.min(viewport.width, viewport.height) || 1;
  const focal = (minDim * 0.5) / HALF_TAN;
  const worldPerPx = basis.d / focal;

  const shiftX = (-dx * basis.r[0] + dy * basis.u[0]) * worldPerPx;
  const shiftY = (-dx * basis.r[1] + dy * basis.u[1]) * worldPerPx;
  const shiftZ = (-dx * basis.r[2] + dy * basis.u[2]) * worldPerPx;

  return {
    center: {
      x: basis.center[0] + shiftX,
      y: basis.center[1] + shiftY,
      z: basis.center[2] + shiftZ
    },
    eye: {
      x: basis.eye[0] + shiftX,
      y: basis.eye[1] + shiftY,
      z: basis.eye[2] + shiftZ
    },
    up: { x: camera.up.x, y: camera.up.y, z: camera.up.z },
    projection: { type: 'perspective' }
  };
}

/**
 * Zoom camera smoothly toward an anchor point (if pinned) or toward cursor position.
 */
export function zoomCamera(camera, {
  x,
  y,
  deltaY,
  viewport,
  orthoBlend = 0,
  anchorScenePt = null,
  hoveredScenePt = null
}) {
  const zoomFactor = Math.exp(clamp(deltaY * 0.0012, -0.5, 0.5));
  const basis = computeCameraBasis(camera);
  const dNew = clamp(basis.d * zoomFactor, MIN_CAM_DIST, MAX_CAM_DIST);
  const s = dNew / basis.d;

  if (anchorScenePt) {
    const scalePos = (pos, anchor) => ({
      x: anchor.x + (pos.x - anchor.x) * s,
      y: anchor.y + (pos.y - anchor.y) * s,
      z: anchor.z + (pos.z - anchor.z) * s
    });
    return {
      center: scalePos(camera.center || { x: 0, y: 0, z: 0 }, anchorScenePt),
      eye: scalePos(camera.eye, anchorScenePt),
      up: { x: camera.up.x, y: camera.up.y, z: camera.up.z },
      projection: { type: 'perspective' }
    };
  }

  let refDepth = basis.d;
  if (orthoBlend < 0.5 && hoveredScenePt) {
    const toEye = [
      basis.eye[0] - hoveredScenePt.x,
      basis.eye[1] - hoveredScenePt.y,
      basis.eye[2] - hoveredScenePt.z
    ];
    const ptDepth = vecDot(toEye, basis.b);
    if (Number.isFinite(ptDepth) && ptDepth > 0.05) {
      refDepth = clamp(ptDepth, 0.2 * basis.d, 2.5 * basis.d);
    }
  }

  const minDim = Math.min(viewport.width, viewport.height) || 1;
  const focal = (minDim * 0.5) / HALF_TAN;
  const xCam = ((x - viewport.width * 0.5) / focal) * refDepth;
  const yCam = ((viewport.height * 0.5 - y) / focal) * refDepth;
  const move = 1 - s;

  const nextCenter = {
    x: basis.center[0] + move * (xCam * basis.r[0] + yCam * basis.u[0]),
    y: basis.center[1] + move * (xCam * basis.r[1] + yCam * basis.u[1]),
    z: basis.center[2] + move * (xCam * basis.r[2] + yCam * basis.u[2])
  };
  const nextEye = {
    x: nextCenter.x + basis.b[0] * dNew,
    y: nextCenter.y + basis.b[1] * dNew,
    z: nextCenter.z + basis.b[2] * dNew
  };

  return {
    center: nextCenter,
    eye: nextEye,
    up: { x: camera.up.x, y: camera.up.y, z: camera.up.z },
    projection: { type: 'perspective' }
  };
}

function defaultFormatTooltip(point, palette) {
  const name = escapeHtml(point.name ?? point.id ?? 'Model');
  const provider = escapeHtml(point.provider ?? point.creator ?? 'Unknown');
  const intel = Number.isFinite(point.x) ? point.x.toFixed(2) : '—';
  const cost = Number.isFinite(point.y) ? `$${point.y.toFixed(4)}` : '—';
  const time = Number.isFinite(point.z) ? `${point.z.toFixed(2)} min` : '—';
  const releaseLine = point.releaseLabel
    ? escapeHtml(point.releaseLabel)
    : `${escapeHtml(point.releaseDate ? String(point.releaseDate).slice(0, 10) : '—')} · ${point.openWeights ? 'Open-weights' : 'Proprietary'}`;
  const muted = palette?.muted || '#94a3b8';

  return (
    `<div style="font-weight:600;margin-bottom:2px;">${name}</div>` +
    `<div>Provider: ${provider}</div>` +
    `<div>Intelligence Index: ${intel}</div>` +
    `<div>Cost per Task: ${cost}</div>` +
    `<div>Time per Task: ${time}</div>` +
    `<div>Release: ${releaseLine}</div>` +
    `<div style="color:${muted};font-size:11px;margin-top:3px;">Double-click to center · Right-click to hide</div>`
  );
}

/**
 * Pure Canvas 2D 3D scatter plot renderer (zero WebGL/WebGPU).
 */
export class Canvas3DChart {
  constructor(container, options = {}) {
    if (!container) throw new Error('Canvas3DChart requires a container element');
    this.container = container;
    this.destroyed = false;

    this.palette = { ...DEFAULT_PALETTE, ...(options.palette || {}) };
    this.camera = cloneCamera(options.camera || initialCamera());
    this.orthoBlend = typeof options.orthoBlend === 'number' ? clamp(options.orthoBlend, 0, 1) : 0;
    this.view = options.view || '4';
    this.hiddenAxis = options.hiddenAxisIdx ?? options.hiddenAxis ?? null;
    this.dragMode = options.dragMode || 'orbit';
    this.fixedPointId = options.pinnedId ?? options.fixedPointId ?? null;
    this.interactive = options.interactive !== undefined ? Boolean(options.interactive) : true;
    this.canInteract = typeof options.canInteract === 'function' ? options.canInteract : null;
    this.formatTooltip = options.formatTooltip || defaultFormatTooltip;

    this.callbacks = {
      onHover: options.onHover || null,
      onClick: options.onClick || null,
      onDoubleClick: options.onDblClick || options.onDoubleClick || null,
      onContextMenu: options.onContextMenu || null,
      onCameraChange: options.onCameraChange || null,
      onInteractStart: options.onInteractStart || null
    };

    this.points = [];
    this.scenePoints = [];
    this.projectedPoints = [];
    this.drawOrder = [];
    this.targetPoint = null;
    this.targetScenePoint = null;

    this.axes = this._normalizeAxes(options.axes, options.ranges);
    this.hoveredIndex = -1;
    this.pointerPos = null;

    this.viewport = { width: 1, height: 1, dpr: 1 };
    this._dirty = true;
    this._rafId = null;
    this._animId = null;

    // Reusable scratch projection object to minimize GC in hot render paths.
    this._tmpA = { sx: 0, sy: 0, depth: 0, wClip: 0, visible: false };
    this._tmpB = { sx: 0, sy: 0, depth: 0, wClip: 0, visible: false };
    this._tmpC = { sx: 0, sy: 0, depth: 0, wClip: 0, visible: false };

    // Interaction state
    this._drag = null;
    this._suppressContextMenu = false;
    this._pinchDist = null;
    this._pinchCenter = null;

    this._initDom();
    this._bindEvents();
    this.setData({
      points: options.points || [],
      ranges: options.ranges,
      axes: options.axes,
      pinnedId: options.pinnedId ?? options.fixedPointId,
      targetPoint: options.targetPoint ?? null
    });
    this.resize();
  }

  _initDom() {
    if (typeof window !== 'undefined') {
      const style = window.getComputedStyle(this.container);
      if (style.position === 'static') {
        this.container.style.position = 'relative';
      }
    }

    this.canvas = document.createElement('canvas');
    this.canvas.style.display = 'block';
    this.canvas.style.width = '100%';
    this.canvas.style.height = '100%';
    this.canvas.style.touchAction = 'none';
    this.canvas.style.userSelect = 'none';
    this.canvas.style.cursor = this.dragMode === 'orbit' ? 'grab' : 'move';
    this.container.appendChild(this.canvas);

    this.ctx = this.canvas.getContext('2d', { alpha: false });
    if (!this.ctx) {
      throw new Error('Failed to acquire 2D canvas context');
    }

    this.tooltipEl = document.createElement('div');
    this.tooltipEl.className = 'canvas3d-tooltip';
    Object.assign(this.tooltipEl.style, {
      position: 'absolute',
      top: '0px',
      left: '0px',
      zIndex: '12',
      pointerEvents: 'none',
      display: 'none',
      padding: '7px 10px',
      borderRadius: '6px',
      fontSize: '12px',
      lineHeight: '1.45',
      fontFamily: DEFAULT_FONT_FAMILY,
      whiteSpace: 'nowrap',
      boxShadow: '0 6px 20px rgba(15, 23, 42, 0.16)',
      willChange: 'transform'
    });
    this._applyTooltipTheme();
    this.container.appendChild(this.tooltipEl);
  }

  _applyTooltipTheme() {
    if (!this.tooltipEl) return;
    this.tooltipEl.style.backgroundColor = this.palette.panel;
    this.tooltipEl.style.color = this.palette.text;
    this.tooltipEl.style.border = `1px solid ${this.palette.border}`;
  }

  _normalizeAxes(axesInput, rangesInput) {
    const defaults = [
      { key: 'x', title: 'X · Intelligence Index', range: [0, 1], hideZero: false, prefix: '' },
      { key: 'y', title: 'Y · Cost per Task (USD)', range: [0, 1], hideZero: true, prefix: '$' },
      { key: 'z', title: 'Z · Time per Task (min)', range: [0, 1], hideZero: true, prefix: '' }
    ];
    return defaults.map((def, idx) => {
      const existing = this.axes?.[idx];
      const cfg = axesInput?.[def.key] || {};
      const rangeFromRanges = rangesInput?.[def.key];
      const range =
        Array.isArray(rangeFromRanges) && rangeFromRanges.length === 2
          ? rangeFromRanges
          : Array.isArray(cfg.range) && cfg.range.length === 2
            ? cfg.range
            : existing?.range || def.range;
      const ticks = Array.isArray(cfg.ticks) ? cfg.ticks : computeNiceTicks(range);
      return {
        key: def.key,
        title: cfg.title ?? existing?.title ?? def.title,
        range: [range[0], range[1]],
        ticks,
        hideZero: cfg.hideZero ?? existing?.hideZero ?? def.hideZero,
        prefix: cfg.prefix ?? existing?.prefix ?? def.prefix,
        suffix: cfg.suffix ?? existing?.suffix ?? ''
      };
    });
  }

  _getRangesObj() {
    return {
      x: this.axes[0].range,
      y: this.axes[1].range,
      z: this.axes[2].range
    };
  }

  _getAxisColor(axisIdx) {
    if (axisIdx === 0) return this.palette.ability;
    if (axisIdx === 1) return this.palette.cost;
    return this.palette.time;
  }

  _bindEvents() {
    this._onMouseDown = this._handleMouseDown.bind(this);
    this._onMouseMove = this._handleMouseMove.bind(this);
    this._onMouseUp = this._handleMouseUp.bind(this);
    this._onMouseLeave = this._handleMouseLeave.bind(this);
    this._onWheel = this._handleWheel.bind(this);
    this._onDblClick = this._handleDblClick.bind(this);
    this._onContextMenu = this._handleContextMenu.bind(this);
    this._onTouchStart = this._handleTouchStart.bind(this);
    this._onTouchMove = this._handleTouchMove.bind(this);
    this._onTouchEnd = this._handleTouchEnd.bind(this);

    this.canvas.addEventListener('mousedown', this._onMouseDown);
    window.addEventListener('mousemove', this._onMouseMove);
    window.addEventListener('mouseup', this._onMouseUp);
    this.canvas.addEventListener('mouseleave', this._onMouseLeave);
    this.canvas.addEventListener('wheel', this._onWheel, { passive: false });
    this.canvas.addEventListener('dblclick', this._onDblClick);
    this.canvas.addEventListener('contextmenu', this._onContextMenu);
    this.canvas.addEventListener('touchstart', this._onTouchStart, { passive: false });
    this.canvas.addEventListener('touchmove', this._onTouchMove, { passive: false });
    this.canvas.addEventListener('touchend', this._onTouchEnd);
    this.canvas.addEventListener('touchcancel', this._onTouchEnd);

    if (typeof ResizeObserver !== 'undefined') {
      this._resizeObserver = new ResizeObserver(() => this.resize());
      this._resizeObserver.observe(this.container);
    } else if (typeof window !== 'undefined') {
      this._onWindowResize = () => this.resize();
      window.addEventListener('resize', this._onWindowResize);
    }
  }

  setData({ points, ranges, axes, pinnedId, targetPoint } = {}) {
    if (axes || ranges) {
      this.axes = this._normalizeAxes(axes, ranges);
    }
    if (Array.isArray(points)) {
      this.points = points;
    }
    if (pinnedId !== undefined) {
      this.fixedPointId = pinnedId ?? null;
    }
    if (targetPoint !== undefined) {
      this.targetPoint = targetPoint;
    }

    const rangesObj = this._getRangesObj();
    const n = this.points.length;
    this.scenePoints.length = n;
    this.projectedPoints.length = n;
    this.drawOrder.length = n;

    for (let i = 0; i < n; i++) {
      const p = this.points[i];
      this.scenePoints[i] = dataToScene(p, rangesObj);
      if (!this.projectedPoints[i]) {
        this.projectedPoints[i] = { sx: 0, sy: 0, depth: 0, wClip: 0, visible: false, radius: 5 };
      }
      this.drawOrder[i] = i;
    }

    this.targetScenePoint = this.targetPoint ? dataToScene(this.targetPoint, rangesObj) : null;
    this.clearHover();
    this._markDirty();
  }

  setTheme(palette) {
    this.palette = { ...this.palette, ...(palette || {}) };
    this._applyTooltipTheme();
    if (this.hoveredIndex >= 0 && this.points[this.hoveredIndex]) {
      this._updateTooltipContent(this.points[this.hoveredIndex]);
    }
    this._markDirty();
  }

  setCamera(camera, orthoBlend) {
    this.camera = cloneCamera(camera);
    if (typeof orthoBlend === 'number') {
      this.orthoBlend = clamp(orthoBlend, 0, 1);
    }
    this._markDirty();
  }

  getCamera() {
    return cloneCamera(this.camera);
  }

  getOrthoBlend() {
    return this.orthoBlend;
  }

  setViewState({ view, hiddenAxisIdx, hiddenAxis, dragMode, orthoBlend } = {}) {
    if (view !== undefined) {
      this.view = view;
    }
    if (hiddenAxisIdx !== undefined) {
      this.hiddenAxis = hiddenAxisIdx;
    } else if (hiddenAxis !== undefined) {
      this.hiddenAxis = hiddenAxis;
    }
    if (dragMode !== undefined) {
      this.dragMode = dragMode;
      this._updateCursor();
    }
    if (typeof orthoBlend === 'number') {
      this.orthoBlend = clamp(orthoBlend, 0, 1);
    }
    this._markDirty();
  }

  setPinnedId(id) {
    this.fixedPointId = id ?? null;
    this._markDirty();
  }

  setFixedPoint(id) {
    this.setPinnedId(id);
  }

  setInteractive(enabled) {
    this.interactive = Boolean(enabled);
    if (!this.interactive) {
      this._drag = null;
      this._pinchDist = null;
      this.clearHover();
    }
  }

  _isInteractive() {
    if (this.destroyed || !this.interactive) return false;
    if (this.canInteract && !this.canInteract()) return false;
    return true;
  }

  pointToScene(pt) {
    return dataToScene(pt, this._getRangesObj());
  }

  cancelAnimation() {
    if (this._animId !== null) {
      cancelAnimationFrame(this._animId);
      this._animId = null;
    }
  }

  animateCamera(targetCam, { targetOrtho = this.orthoBlend, duration = 420, dipOrtho = false, onComplete } = {}) {
    this.cancelAnimation();
    const startCam = this.getCamera();
    const startOrtho = this.orthoBlend;
    const endCam = cloneCamera(targetCam);
    const startTime = performance.now();

    const step = (now) => {
      if (this.destroyed) return;
      const raw = duration > 0 ? Math.min(1, (now - startTime) / duration) : 1;
      const t = raw < 0.5 ? 4 * raw * raw * raw : 1 - Math.pow(-2 * raw + 2, 3) / 2;
      const frameCam = interpolateCamera(startCam, endCam, t);
      let frameOrtho = startOrtho + (targetOrtho - startOrtho) * t;
      if (dipOrtho && startOrtho > 0.5 && targetOrtho > 0.5) {
        frameOrtho = 1 - 0.35 * Math.sin(Math.PI * t);
      }
      this.camera = frameCam;
      this.orthoBlend = clamp(frameOrtho, 0, 1);
      this._renderNow();

      if (raw < 1) {
        this._animId = requestAnimationFrame(step);
      } else {
        this._animId = null;
        this.camera = endCam;
        this.orthoBlend = clamp(targetOrtho, 0, 1);
        this._renderNow();
        onComplete?.(this.getCamera());
      }
    };

    this._animId = requestAnimationFrame(step);
  }

  clearHover() {
    const hadHover = this.hoveredIndex !== -1;
    this.hoveredIndex = -1;
    if (this.tooltipEl) {
      this.tooltipEl.style.display = 'none';
    }
    this._updateCursor();
    if (hadHover) {
      this.callbacks.onHover?.(null);
      this._markDirty();
    }
  }

  resize() {
    if (this.destroyed || !this.container || !this.canvas) return;
    const rect = this.container.getBoundingClientRect();
    const width = Math.max(1, Math.round(rect.width));
    const height = Math.max(1, Math.round(rect.height));
    const dpr = Math.min(window.devicePixelRatio || 1, 3);

    if (
      this.viewport.width !== width ||
      this.viewport.height !== height ||
      this.viewport.dpr !== dpr
    ) {
      this.viewport = { width, height, dpr };
      this.canvas.width = Math.round(width * dpr);
      this.canvas.height = Math.round(height * dpr);
      this._markDirty();
    }
  }

  _markDirty() {
    this._dirty = true;
    if (this._rafId === null && !this.destroyed) {
      this._rafId = requestAnimationFrame(() => {
        this._rafId = null;
        if (this._dirty && !this.destroyed) {
          this._renderNow();
        }
      });
    }
  }

  _updateCursor() {
    if (!this.canvas) return;
    if (this._drag) {
      this.canvas.style.cursor = 'grabbing';
    } else if (this.hoveredIndex >= 0) {
      this.canvas.style.cursor = 'pointer';
    } else {
      this.canvas.style.cursor = this.dragMode === 'orbit' ? 'grab' : 'move';
    }
  }

  _getLocalCoords(clientX, clientY) {
    const rect = this.canvas.getBoundingClientRect();
    return {
      x: clientX - rect.left,
      y: clientY - rect.top
    };
  }

  _updateHoverAt(x, y) {
    const idx = hitTestPoints(this.projectedPoints, this.drawOrder, x, y);
    if (idx !== this.hoveredIndex) {
      this.hoveredIndex = idx;
      if (idx >= 0) {
        const pt = this.points[idx];
        this._updateTooltipContent(pt);
        this.tooltipEl.style.display = 'block';
        this.callbacks.onHover?.(pt);
      } else {
        this.tooltipEl.style.display = 'none';
        this.callbacks.onHover?.(null);
      }
      this._updateCursor();
      this._markDirty();
    }
    if (idx >= 0) {
      const proj = this.projectedPoints[idx];
      this._positionTooltip(proj.sx, proj.sy);
    }
  }

  _updateTooltipContent(point) {
    if (!this.tooltipEl) return;
    this.tooltipEl.innerHTML = this.formatTooltip(point, this.palette);
  }

  _positionTooltip(anchorX, anchorY) {
    if (!this.tooltipEl) return;
    const pad = 12;
    const offset = 14;
    const tipW = this.tooltipEl.offsetWidth || 210;
    const tipH = this.tooltipEl.offsetHeight || 110;
    const vw = this.viewport.width;
    const vh = this.viewport.height;

    let left = anchorX + offset;
    if (left + tipW + pad > vw) {
      left = anchorX - tipW - offset;
    }
    left = clamp(left, pad, Math.max(pad, vw - tipW - pad));

    let top = anchorY - tipH * 0.5;
    if (top < pad) top = pad;
    if (top + tipH + pad > vh) top = Math.max(pad, vh - tipH - pad);

    this.tooltipEl.style.transform = `translate3d(${Math.round(left)}px, ${Math.round(top)}px, 0)`;
  }

  _handleMouseDown(event) {
    if (!this._isInteractive()) return;
    if (event.button !== 0 && event.button !== 1 && event.button !== 2) return;
    const pos = this._getLocalCoords(event.clientX, event.clientY);
    const isPan =
      event.button === 2 ||
      event.button === 1 ||
      event.shiftKey ||
      this.dragMode === 'pan';

    this._drag = {
      button: event.button,
      mode: isPan ? 'pan' : 'orbit',
      startX: pos.x,
      startY: pos.y,
      lastX: pos.x,
      lastY: pos.y,
      moved: false
    };
    this._suppressContextMenu = false;
    this._updateCursor();
  }

  _handleMouseMove(event) {
    if (!this._isInteractive()) return;
    const pos = this._getLocalCoords(event.clientX, event.clientY);
    this.pointerPos = pos;

    if (this._drag) {
      const totalDx = pos.x - this._drag.startX;
      const totalDy = pos.y - this._drag.startY;
      if (!this._drag.moved && totalDx * totalDx + totalDy * totalDy >= DRAG_THRESHOLD_SQ) {
        this._drag.moved = true;
        this.cancelAnimation();
        this.callbacks.onInteractStart?.();
        this.clearHover();
        if (this._drag.button === 2) {
          this._suppressContextMenu = true;
        }
      }
      if (this._drag.moved) {
        const dx = pos.x - this._drag.lastX;
        const dy = pos.y - this._drag.lastY;
        this._drag.lastX = pos.x;
        this._drag.lastY = pos.y;

        if (this._drag.mode === 'orbit') {
          this.camera = orbitCamera(this.camera, dx, dy);
        } else {
          this.camera = panCamera(this.camera, dx, dy, this.viewport);
        }
        this._markDirty();
        this.callbacks.onCameraChange?.(this.getCamera());
      }
      return;
    }

    // Only hover-test when pointer is inside the canvas bounds.
    if (
      pos.x >= 0 &&
      pos.y >= 0 &&
      pos.x <= this.viewport.width &&
      pos.y <= this.viewport.height
    ) {
      this._updateHoverAt(pos.x, pos.y);
    }
  }

  _handleMouseUp(event) {
    if (!this._drag) return;
    const drag = this._drag;
    this._drag = null;
    this._updateCursor();

    if (!this._isInteractive()) return;
    if (!drag.moved && drag.button === 0) {
      const pos = this._getLocalCoords(event.clientX, event.clientY);
      const idx = hitTestPoints(this.projectedPoints, this.drawOrder, pos.x, pos.y);
      const pt = idx >= 0 ? this.points[idx] : null;
      this.callbacks.onClick?.(pt, event);
    }
  }

  _handleMouseLeave() {
    this.pointerPos = null;
    if (!this._drag) {
      this.clearHover();
    }
  }

  _handleWheel(event) {
    if (!this._isInteractive()) return;
    event.preventDefault();
    this.cancelAnimation();
    this.callbacks.onInteractStart?.();

    const pos = this._getLocalCoords(event.clientX, event.clientY);
    const delta =
      event.deltaMode === 1
        ? event.deltaY * 33
        : event.deltaMode === 2
          ? event.deltaY * 300
          : event.deltaY;

    let anchorScenePt = null;
    if (this.fixedPointId !== null) {
      const fixedIdx = this.points.findIndex(p => p.id === this.fixedPointId);
      if (fixedIdx >= 0) {
        anchorScenePt = this.scenePoints[fixedIdx];
      }
    }
    const hoveredScenePt = this.hoveredIndex >= 0 ? this.scenePoints[this.hoveredIndex] : null;

    this.camera = zoomCamera(this.camera, {
      x: pos.x,
      y: pos.y,
      deltaY: delta,
      viewport: this.viewport,
      orthoBlend: this.orthoBlend,
      anchorScenePt,
      hoveredScenePt
    });
    this._markDirty();
    this.callbacks.onCameraChange?.(this.getCamera());
  }

  _handleDblClick(event) {
    if (!this._isInteractive()) return;
    event.preventDefault();
    const pos = this._getLocalCoords(event.clientX, event.clientY);
    const idx = hitTestPoints(this.projectedPoints, this.drawOrder, pos.x, pos.y);
    const pt = idx >= 0 ? this.points[idx] : null;
    this.callbacks.onDoubleClick?.(pt, event);
  }

  _handleContextMenu(event) {
    if (!this._isInteractive()) return;
    event.preventDefault();
    if (this._suppressContextMenu) {
      this._suppressContextMenu = false;
      return;
    }
    const pos = this._getLocalCoords(event.clientX, event.clientY);
    const idx = hitTestPoints(this.projectedPoints, this.drawOrder, pos.x, pos.y);
    const pt = idx >= 0 ? this.points[idx] : null;
    this.callbacks.onContextMenu?.(pt, event);
  }

  _handleTouchStart(event) {
    if (!this._isInteractive()) return;
    if (event.touches.length === 1) {
      const t = event.touches[0];
      const pos = this._getLocalCoords(t.clientX, t.clientY);
      this._drag = {
        button: 0,
        mode: this.dragMode === 'pan' ? 'pan' : 'orbit',
        startX: pos.x,
        startY: pos.y,
        lastX: pos.x,
        lastY: pos.y,
        moved: false
      };
      this._pinchDist = null;
    } else if (event.touches.length === 2) {
      event.preventDefault();
      this._drag = null;
      const t0 = event.touches[0];
      const t1 = event.touches[1];
      this._pinchDist = Math.hypot(t1.clientX - t0.clientX, t1.clientY - t0.clientY);
      this._pinchCenter = this._getLocalCoords(
        (t0.clientX + t1.clientX) * 0.5,
        (t0.clientY + t1.clientY) * 0.5
      );
    }
  }

  _handleTouchMove(event) {
    if (!this._isInteractive()) return;
    if (event.touches.length === 1 && this._drag) {
      event.preventDefault();
      const t = event.touches[0];
      const pos = this._getLocalCoords(t.clientX, t.clientY);
      const dx = pos.x - this._drag.lastX;
      const dy = pos.y - this._drag.lastY;
      this._drag.lastX = pos.x;
      this._drag.lastY = pos.y;
      if (!this._drag.moved) {
        const tdx = pos.x - this._drag.startX;
        const tdy = pos.y - this._drag.startY;
        if (tdx * tdx + tdy * tdy >= DRAG_THRESHOLD_SQ) {
          this._drag.moved = true;
          this.cancelAnimation();
          this.callbacks.onInteractStart?.();
          this.clearHover();
        }
      }
      if (this._drag.moved) {
        this.camera = this._drag.mode === 'orbit'
          ? orbitCamera(this.camera, dx, dy)
          : panCamera(this.camera, dx, dy, this.viewport);
        this._markDirty();
        this.callbacks.onCameraChange?.(this.getCamera());
      }
    } else if (event.touches.length === 2 && this._pinchDist) {
      event.preventDefault();
      this.cancelAnimation();
      this.callbacks.onInteractStart?.();
      const t0 = event.touches[0];
      const t1 = event.touches[1];
      const dist = Math.hypot(t1.clientX - t0.clientX, t1.clientY - t0.clientY);
      const center = this._getLocalCoords(
        (t0.clientX + t1.clientX) * 0.5,
        (t0.clientY + t1.clientY) * 0.5
      );
      if (dist > 0) {
        const deltaY = Math.log(this._pinchDist / dist) / 0.0012;
        this.camera = zoomCamera(this.camera, {
          x: center.x,
          y: center.y,
          deltaY,
          viewport: this.viewport,
          orthoBlend: this.orthoBlend
        });
        this._pinchDist = dist;
        this._pinchCenter = center;
        this._markDirty();
        this.callbacks.onCameraChange?.(this.getCamera());
      }
    }
  }

  _handleTouchEnd(event) {
    if (event.touches.length === 0) {
      if (this._drag && !this._drag.moved) {
        const idx = hitTestPoints(
          this.projectedPoints,
          this.drawOrder,
          this._drag.startX,
          this._drag.startY
        );
        if (idx >= 0) {
          this._updateHoverAt(this._drag.startX, this._drag.startY);
          this.callbacks.onClick?.(this.points[idx], event);
        } else {
          this.clearHover();
          this.callbacks.onClick?.(null, event);
        }
      }
      this._drag = null;
      this._pinchDist = null;
    }
  }

  _renderNow() {
    this._dirty = false;
    const ctx = this.ctx;
    const { width, height, dpr } = this.viewport;
    if (!ctx || width <= 0 || height <= 0) return;

    ctx.save();
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    // 1. Background
    ctx.fillStyle = this.palette.bg;
    ctx.fillRect(0, 0, width, height);

    const basis = computeCameraBasis(this.camera);

    // 2. 3D Cube back-face grid, borders, ticks, and axis titles
    this._drawCubeAndAxes(ctx, basis);

    // 3. Project & depth-sort points
    const n = this.points.length;
    const ortho = this.orthoBlend;
    const dRef = basis.d;

    for (let i = 0; i < n; i++) {
      const out = this.projectedPoints[i];
      projectPoint(this.scenePoints[i], basis, this.viewport, ortho, out);
      const pt = this.points[i];
      const isFixed = this.fixedPointId !== null && pt.id === this.fixedPointId;
      const baseR = isFixed ? 6.5 : (pt.size || 5);
      const depthScale = 1 + (1 - ortho) * clamp(((dRef - out.depth) / dRef) * 0.25, -0.22, 0.32);
      out.radius = Math.max(2.5, baseR * depthScale);
      this.drawOrder[i] = i;
    }

    // Back-to-front sort (larger depth = farther from camera = drawn first)
    const projArr = this.projectedPoints;
    this.drawOrder.sort((ia, ib) => projArr[ib].depth - projArr[ia].depth);

    // 4. Ideal target marker (e.g. max intelligence, 0 cost, 0 time)
    if (this.targetScenePoint) {
      this._drawTargetMarker(ctx, basis);
    }

    // 5. Draw scatter markers
    this._drawPoints(ctx);

    ctx.restore();

    // Keep tooltip glued to hovered point if camera moved programmatically
    if (this.hoveredIndex >= 0 && this.projectedPoints[this.hoveredIndex]?.visible) {
      const p = this.projectedPoints[this.hoveredIndex];
      this._positionTooltip(p.sx, p.sy);
    }
  }

  _drawCubeAndAxes(ctx, basis) {
    const back = [
      basis.b[0] >= 0 ? -0.5 : 0.5,
      basis.b[1] >= 0 ? -0.5 : 0.5,
      basis.b[2] >= 0 ? -0.5 : 0.5
    ];
    const hidden = this.hiddenAxis;
    const isPlaneMode = hidden !== null && this.orthoBlend > 0.7;

    // Precompute normalized tick positions in [-0.5, 0.5] for each axis
    const axisTickCoords = this.axes.map((ax) => {
      const min = ax.range[0];
      const span = (ax.range[1] - min) || 1;
      return ax.ticks.map((val) => ({
        val,
        pos: (val - min) / span - 0.5,
        label: ax.hideZero && Math.abs(val) < 1e-12 ? '' : `${ax.prefix}${formatTickNumber(val)}${ax.suffix}`
      }));
    });

    // Helper to project [x, y, z] array into a scratch object
    const proj3 = (x, y, z, out) => {
      return projectPoint({ x, y, z }, basis, this.viewport, this.orthoBlend, out);
    };

    // --- Grid lines on the 3 back faces (or 1 face in plane mode) ---
    ctx.strokeStyle = this.palette.grid;
    ctx.lineWidth = 1;
    ctx.beginPath();

    for (let faceAxis = 0; faceAxis < 3; faceAxis++) {
      // In planar view, only draw the single face orthogonal to the hidden axis.
      if (isPlaneMode && faceAxis !== hidden) continue;
      // Skip faces nearly edge-on to avoid z-fighting clutter.
      if (Math.abs(basis.b[faceAxis]) < 0.04 && !isPlaneMode) continue;

      const uAxis = (faceAxis + 1) % 3;
      const vAxis = (faceAxis + 2) % 3;
      const faceCoord = back[faceAxis];

      // Grid lines perpendicular to uAxis (spanning vAxis from -0.5 to 0.5)
      if (uAxis !== hidden) {
        const ticks = axisTickCoords[uAxis];
        for (let i = 0; i < ticks.length; i++) {
          const p0 = [0, 0, 0];
          const p1 = [0, 0, 0];
          p0[faceAxis] = faceCoord;
          p1[faceAxis] = faceCoord;
          p0[uAxis] = ticks[i].pos;
          p1[uAxis] = ticks[i].pos;
          p0[vAxis] = -0.5;
          p1[vAxis] = 0.5;
          proj3(p0[0], p0[1], p0[2], this._tmpA);
          proj3(p1[0], p1[1], p1[2], this._tmpB);
          if (this._tmpA.visible && this._tmpB.visible) {
            ctx.moveTo(this._tmpA.sx, this._tmpA.sy);
            ctx.lineTo(this._tmpB.sx, this._tmpB.sy);
          }
        }
      }

      // Grid lines perpendicular to vAxis (spanning uAxis from -0.5 to 0.5)
      if (vAxis !== hidden) {
        const ticks = axisTickCoords[vAxis];
        for (let i = 0; i < ticks.length; i++) {
          const p0 = [0, 0, 0];
          const p1 = [0, 0, 0];
          p0[faceAxis] = faceCoord;
          p1[faceAxis] = faceCoord;
          p0[vAxis] = ticks[i].pos;
          p1[vAxis] = ticks[i].pos;
          p0[uAxis] = -0.5;
          p1[uAxis] = 0.5;
          proj3(p0[0], p0[1], p0[2], this._tmpA);
          proj3(p1[0], p1[1], p1[2], this._tmpB);
          if (this._tmpA.visible && this._tmpB.visible) {
            ctx.moveTo(this._tmpA.sx, this._tmpA.sy);
            ctx.lineTo(this._tmpB.sx, this._tmpB.sy);
          }
        }
      }
    }
    ctx.stroke();

    // --- Subtle border frame around visible back faces ---
    ctx.strokeStyle = this.palette.border;
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (let faceAxis = 0; faceAxis < 3; faceAxis++) {
      if (isPlaneMode && faceAxis !== hidden) continue;
      if (Math.abs(basis.b[faceAxis]) < 0.04 && !isPlaneMode) continue;
      const uAxis = (faceAxis + 1) % 3;
      const vAxis = (faceAxis + 2) % 3;
      const corners = [
        [-0.5, -0.5],
        [0.5, -0.5],
        [0.5, 0.5],
        [-0.5, 0.5]
      ];
      for (let c = 0; c < 4; c++) {
        const cNext = (c + 1) % 4;
        const p0 = [0, 0, 0];
        const p1 = [0, 0, 0];
        p0[faceAxis] = back[faceAxis];
        p1[faceAxis] = back[faceAxis];
        p0[uAxis] = corners[c][0];
        p0[vAxis] = corners[c][1];
        p1[uAxis] = corners[cNext][0];
        p1[vAxis] = corners[cNext][1];
        proj3(p0[0], p0[1], p0[2], this._tmpA);
        proj3(p1[0], p1[1], p1[2], this._tmpB);
        if (this._tmpA.visible && this._tmpB.visible) {
          ctx.moveTo(this._tmpA.sx, this._tmpA.sy);
          ctx.lineTo(this._tmpB.sx, this._tmpB.sy);
        }
      }
    }
    ctx.stroke();

    // --- Ticks, tick labels, and colored axis titles ---
    const cubeCenter2D = projectPoint({ x: 0, y: 0, z: 0 }, basis, this.viewport, this.orthoBlend, this._tmpC);
    const centerSx = cubeCenter2D.sx;
    const centerSy = cubeCenter2D.sy;

    for (let axisIdx = 0; axisIdx < 3; axisIdx++) {
      if (axisIdx === hidden) continue;

      const color = this._getAxisColor(axisIdx);
      const other1 = (axisIdx + 1) % 3;
      const other2 = (axisIdx + 2) % 3;

      // Determine the best edge of the cube for this axis's ticks and title.
      let edgeCoords;
      if (isPlaneMode) {
        // Two edges on the single back face parallel to axisIdx
        const pIdx = 3 - axisIdx - hidden;
        const eLow = [0, 0, 0];
        eLow[hidden] = back[hidden];
        eLow[pIdx] = -0.5;
        const eHigh = [0, 0, 0];
        eHigh[hidden] = back[hidden];
        eHigh[pIdx] = 0.5;

        // Measure axis direction on screen
        const s0 = [...eLow]; s0[axisIdx] = -0.5;
        const s1 = [...eLow]; s1[axisIdx] = 0.5;
        const ps0 = projectPoint({ x: s0[0], y: s0[1], z: s0[2] }, basis, this.viewport, this.orthoBlend);
        const ps1 = projectPoint({ x: s1[0], y: s1[1], z: s1[2] }, basis, this.viewport, this.orthoBlend);
        const isVertical = Math.abs(ps1.sy - ps0.sy) > Math.abs(ps1.sx - ps0.sx);

        const mLow = projectPoint({ x: eLow[0], y: eLow[1], z: eLow[2] }, basis, this.viewport, this.orthoBlend);
        const mHigh = projectPoint({ x: eHigh[0], y: eHigh[1], z: eHigh[2] }, basis, this.viewport, this.orthoBlend);

        if (isVertical) {
          edgeCoords = mLow.sx <= mHigh.sx ? eLow : eHigh;
        } else {
          edgeCoords = mLow.sy >= mHigh.sy ? eLow : eHigh;
        }
      } else {
        // 3D mode: choose between the two outer edges of the back walls parallel to axisIdx.
        const candA = [0, 0, 0];
        candA[other1] = -back[other1];
        candA[other2] = back[other2];
        const candB = [0, 0, 0];
        candB[other1] = back[other1];
        candB[other2] = -back[other2];

        const a0 = [...candA]; a0[axisIdx] = -0.5;
        const a1 = [...candA]; a1[axisIdx] = 0.5;
        const pa0 = projectPoint({ x: a0[0], y: a0[1], z: a0[2] }, basis, this.viewport, this.orthoBlend);
        const pa1 = projectPoint({ x: a1[0], y: a1[1], z: a1[2] }, basis, this.viewport, this.orthoBlend);
        const isVertical = Math.abs(pa1.sy - pa0.sy) > Math.abs(pa1.sx - pa0.sx) * 1.15;

        const mA = projectPoint({ x: candA[0], y: candA[1], z: candA[2] }, basis, this.viewport, this.orthoBlend);
        const mB = projectPoint({ x: candB[0], y: candB[1], z: candB[2] }, basis, this.viewport, this.orthoBlend);

        if (isVertical) {
          edgeCoords = mA.sx <= mB.sx ? candA : candB;
        } else {
          edgeCoords = mA.sy >= mB.sy ? candA : candB;
        }
      }

      // Compute edge endpoints & outward normal in screen space
      const pStart = [...edgeCoords]; pStart[axisIdx] = -0.5;
      const pEnd = [...edgeCoords]; pEnd[axisIdx] = 0.5;
      const spStart = projectPoint({ x: pStart[0], y: pStart[1], z: pStart[2] }, basis, this.viewport, this.orthoBlend);
      const spEnd = projectPoint({ x: pEnd[0], y: pEnd[1], z: pEnd[2] }, basis, this.viewport, this.orthoBlend);
      if (!spStart.visible || !spEnd.visible) continue;

      const edgeDx = spEnd.sx - spStart.sx;
      const edgeDy = spEnd.sy - spStart.sy;
      const edgeLen = Math.hypot(edgeDx, edgeDy);
      if (edgeLen < 12) continue;

      // Unit normal perpendicular to edge, pointing away from cube center
      let nx = -edgeDy / edgeLen;
      let ny = edgeDx / edgeLen;
      const midSx = (spStart.sx + spEnd.sx) * 0.5;
      const midSy = (spStart.sy + spEnd.sy) * 0.5;
      if (nx * (midSx - centerSx) + ny * (midSy - centerSy) < 0) {
        nx = -nx;
        ny = -ny;
      }

      // Draw tick marks & labels
      const ticks = axisTickCoords[axisIdx];
      ctx.strokeStyle = this.palette.border;
      ctx.lineWidth = 1;
      ctx.fillStyle = color;
      ctx.font = `11px ${DEFAULT_FONT_FAMILY}`;
      ctx.textBaseline = 'middle';
      ctx.textAlign = Math.abs(nx) < 0.3 ? 'center' : (nx > 0 ? 'left' : 'right');

      const tickLen = 5;
      const labelGap = 13;
      let lastLabelX = -1e9;
      let lastLabelY = -1e9;

      ctx.beginPath();
      for (let i = 0; i < ticks.length; i++) {
        const t = ticks[i];
        const pt3 = [...edgeCoords];
        pt3[axisIdx] = t.pos;
        proj3(pt3[0], pt3[1], pt3[2], this._tmpA);
        if (!this._tmpA.visible) continue;

        const tx = this._tmpA.sx;
        const ty = this._tmpA.sy;
        ctx.moveTo(tx, ty);
        ctx.lineTo(tx + nx * tickLen, ty + ny * tickLen);

        if (t.label) {
          const lx = tx + nx * labelGap;
          const ly = ty + ny * labelGap;
          // Prevent overlapping labels when zoomed out or foreshortened
          if (Math.hypot(lx - lastLabelX, ly - lastLabelY) >= 22) {
            ctx.fillText(t.label, lx, ly);
            lastLabelX = lx;
            lastLabelY = ly;
          }
        }
      }
      ctx.stroke();

      // Draw axis title along the edge midpoint, offset cleanly outward
      const titleOffset = isPlaneMode ? 40 : 36;
      const titleX = clamp(midSx + nx * titleOffset, 18, this.viewport.width - 18);
      const titleY = clamp(midSy + ny * titleOffset, 18, this.viewport.height - 18);

      let angle = Math.atan2(edgeDy, edgeDx);
      if (angle > Math.PI * 0.5) angle -= Math.PI;
      if (angle < -Math.PI * 0.5) angle += Math.PI;

      ctx.save();
      ctx.translate(titleX, titleY);
      ctx.rotate(angle);
      ctx.fillStyle = color;
      ctx.font = `600 12.5px ${DEFAULT_FONT_FAMILY}`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(this.axes[axisIdx].title, 0, 0);
      ctx.restore();
    }
  }

  _drawTargetMarker(ctx, basis) {
    projectPoint(this.targetScenePoint, basis, this.viewport, this.orthoBlend, this._tmpA);
    if (!this._tmpA.visible) return;
    const { sx, sy } = this._tmpA;
    ctx.save();
    ctx.strokeStyle = this.palette.muted;
    ctx.fillStyle = this.palette.muted;
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    ctx.arc(sx, sy, 4.5, 0, Math.PI * 2);
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(sx, sy, 1.4, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }

  _drawSinglePoint(ctx, idx, bgStroke) {
    const proj = this.projectedPoints[idx];
    if (!proj || !proj.visible) return;

    const pt = this.points[idx];
    const isHovered = idx === this.hoveredIndex;
    const isFixed = this.fixedPointId !== null && pt.id === this.fixedPointId;
    const r = isHovered ? proj.radius + 1.5 : proj.radius;

    // Subtle outer halo for pinned or hovered point
    if (isFixed || isHovered) {
      ctx.beginPath();
      ctx.arc(proj.sx, proj.sy, r + 3.5, 0, Math.PI * 2);
      ctx.strokeStyle = pt.color || this.palette.ability;
      ctx.globalAlpha = isHovered ? 0.55 : 0.4;
      ctx.lineWidth = 1.8;
      ctx.stroke();
    }

    ctx.beginPath();
    ctx.arc(proj.sx, proj.sy, r, 0, Math.PI * 2);
    ctx.fillStyle = pt.color || this.palette.ability;
    ctx.globalAlpha = isHovered || isFixed ? 1 : 0.9;
    ctx.fill();

    ctx.globalAlpha = 1;
    ctx.strokeStyle = bgStroke;
    ctx.lineWidth = isHovered || isFixed ? 1.2 : 0.7;
    ctx.stroke();
  }

  _drawPoints(ctx) {
    const order = this.drawOrder;
    const n = order.length;
    const bgStroke = this.palette.bg;

    for (let k = 0; k < n; k++) {
      const idx = order[k];
      if (idx === this.hoveredIndex) continue;
      this._drawSinglePoint(ctx, idx, bgStroke);
    }
    if (this.hoveredIndex >= 0 && this.hoveredIndex < this.points.length) {
      this._drawSinglePoint(ctx, this.hoveredIndex, bgStroke);
    }
    ctx.globalAlpha = 1;
  }

  destroy() {
    if (this.destroyed) return;
    this.destroyed = true;
    this.cancelAnimation();
    if (this._rafId !== null) {
      cancelAnimationFrame(this._rafId);
      this._rafId = null;
    }

    this.canvas?.removeEventListener('mousedown', this._onMouseDown);
    window.removeEventListener('mousemove', this._onMouseMove);
    window.removeEventListener('mouseup', this._onMouseUp);
    this.canvas?.removeEventListener('mouseleave', this._onMouseLeave);
    this.canvas?.removeEventListener('wheel', this._onWheel);
    this.canvas?.removeEventListener('dblclick', this._onDblClick);
    this.canvas?.removeEventListener('contextmenu', this._onContextMenu);
    this.canvas?.removeEventListener('touchstart', this._onTouchStart);
    this.canvas?.removeEventListener('touchmove', this._onTouchMove);
    this.canvas?.removeEventListener('touchend', this._onTouchEnd);
    this.canvas?.removeEventListener('touchcancel', this._onTouchEnd);

    if (this._resizeObserver) {
      this._resizeObserver.disconnect();
      this._resizeObserver = null;
    }
    if (this._onWindowResize) {
      window.removeEventListener('resize', this._onWindowResize);
      this._onWindowResize = null;
    }

    this.canvas?.remove();
    this.tooltipEl?.remove();
    this.canvas = null;
    this.ctx = null;
    this.tooltipEl = null;
  }
}

export function createCanvas3DChart(container, options = {}) {
  return new Canvas3DChart(container, options);
}
