import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  initialCamera,
  viewCamera,
  vecDot
} from '../app/utils/chartCamera.js';
import {
  computeAxisRange,
  computeNiceTicks,
  dataToScene,
  computeCameraBasis,
  projectPoint,
  hitTestPoints,
  orbitCamera,
  panCamera,
  zoomCamera
} from '../app/utils/canvas3dChart.js';

const VIEWPORT = { width: 1200, height: 800 };

test('computeAxisRange and computeNiceTicks produce clean ranges without float artifacts', () => {
  assert.deepEqual(computeAxisRange([]), [0, 1]);
  assert.deepEqual(computeAxisRange([0, 0]), [0, 1]);
  assert.deepEqual(computeAxisRange([12, 74.3]), [0, 80]);
  assert.deepEqual(computeAxisRange([0.02, 0.37]), [0, 0.4]);

  const ticks = computeNiceTicks([0, 0.4]);
  assert.equal(ticks[0], 0);
  assert.equal(ticks.at(-1), 0.4);
  for (const t of ticks) {
    assert.ok(!String(t).includes('0000000'), `Unexpected float artifact in tick ${t}`);
  }
});

test('dataToScene maps data ranges into [-0.5, 0.5]^3', () => {
  const ranges = { x: [0, 100], y: [0, 10], z: [0, 20] };
  assert.deepEqual(dataToScene({ x: 0, y: 0, z: 0 }, ranges), { x: -0.5, y: -0.5, z: -0.5 });
  assert.deepEqual(dataToScene({ x: 50, y: 5, z: 10 }, ranges), { x: 0, y: 0, z: 0 });
  assert.deepEqual(dataToScene({ x: 100, y: 10, z: 20 }, ranges), { x: 0.5, y: 0.5, z: 0.5 });

  // Degenerate zero-span range should not produce NaN
  const safe = dataToScene({ x: 5, y: 0, z: 0 }, { x: [5, 5], y: [0, 0], z: [0, 0] });
  assert.ok(Number.isFinite(safe.x) && Number.isFinite(safe.y) && Number.isFinite(safe.z));
});

test('computeCameraBasis produces an orthonormal frame for all views', () => {
  for (const view of ['1', '2', '3', '4']) {
    const cam = viewCamera(view);
    const { b, u, r, d } = computeCameraBasis(cam);
    assert.ok(d > 0);
    assert.ok(Math.abs(Math.hypot(...b) - 1) < 1e-6);
    assert.ok(Math.abs(Math.hypot(...u) - 1) < 1e-6);
    assert.ok(Math.abs(Math.hypot(...r) - 1) < 1e-6);
    assert.ok(Math.abs(vecDot(b, u)) < 1e-6);
    assert.ok(Math.abs(vecDot(b, r)) < 1e-6);
    assert.ok(Math.abs(vecDot(u, r)) < 1e-6);
  }
});

test('projectPoint projects center to viewport center and matches planar view orientations', () => {
  // View 1: Intelligence (X) vs Time (Z), looking from +Y -> +X is left, +Z is up
  const b1 = computeCameraBasis(viewCamera('1'));
  const c1 = projectPoint({ x: 0, y: 0, z: 0 }, b1, VIEWPORT, 1);
  assert.ok(c1.visible);
  assert.ok(Math.abs(c1.sx - VIEWPORT.width / 2) < 1e-6);
  assert.ok(Math.abs(c1.sy - VIEWPORT.height / 2) < 1e-6);

  const pXPlus1 = projectPoint({ x: 0.5, y: 0, z: 0 }, b1, VIEWPORT, 1);
  const pZPlus1 = projectPoint({ x: 0, y: 0, z: 0.5 }, b1, VIEWPORT, 1);
  assert.ok(pXPlus1.sx < c1.sx, 'View 1: +X should project to the left');
  assert.ok(pZPlus1.sy < c1.sy, 'View 1: +Z should project upward');

  // In pure orthographic mode (orthoBlend = 1), depth along Y should not change screen coordinates
  const pFront1 = projectPoint({ x: 0.3, y: 0.5, z: 0.2 }, b1, VIEWPORT, 1);
  const pBack1 = projectPoint({ x: 0.3, y: -0.5, z: 0.2 }, b1, VIEWPORT, 1);
  assert.ok(Math.abs(pFront1.sx - pBack1.sx) < 1e-6);
  assert.ok(Math.abs(pFront1.sy - pBack1.sy) < 1e-6);

  // In pure perspective mode (orthoBlend = 0), nearer point should project farther from center
  const pFrontPersp = projectPoint({ x: 0.3, y: 0.5, z: 0.2 }, b1, VIEWPORT, 0);
  const pBackPersp = projectPoint({ x: 0.3, y: -0.5, z: 0.2 }, b1, VIEWPORT, 0);
  assert.ok(Math.abs(pFrontPersp.sx - c1.sx) > Math.abs(pBackPersp.sx - c1.sx));

  // View 2: Cost (Y) vs Time (Z), looking from +X -> +Y is right, +Z is up
  const b2 = computeCameraBasis(viewCamera('2'));
  const c2 = projectPoint({ x: 0, y: 0, z: 0 }, b2, VIEWPORT, 1);
  const pYPlus2 = projectPoint({ x: 0, y: 0.5, z: 0 }, b2, VIEWPORT, 1);
  const pZPlus2 = projectPoint({ x: 0, y: 0, z: 0.5 }, b2, VIEWPORT, 1);
  assert.ok(pYPlus2.sx > c2.sx, 'View 2: +Y should project to the right');
  assert.ok(pZPlus2.sy < c2.sy, 'View 2: +Z should project upward');

  // View 3: Intelligence (X) vs Cost (Y), looking from +Z with up=-Y -> +X is left, +Y is down
  const b3 = computeCameraBasis(viewCamera('3'));
  const c3 = projectPoint({ x: 0, y: 0, z: 0 }, b3, VIEWPORT, 1);
  const pXPlus3 = projectPoint({ x: 0.5, y: 0, z: 0 }, b3, VIEWPORT, 1);
  const pYPlus3 = projectPoint({ x: 0, y: 0.5, z: 0 }, b3, VIEWPORT, 1);
  assert.ok(pXPlus3.sx < c3.sx, 'View 3: +X should project to the left');
  assert.ok(pYPlus3.sy > c3.sy, 'View 3: +Y should project downward');

  // Point behind the camera in perspective mode should be clipped
  const behind = projectPoint({ x: 0, y: 5, z: 0 }, b1, VIEWPORT, 0);
  assert.equal(behind.visible, false);
});

test('hitTestPoints picks the closest/front-most visible point within radius', () => {
  const projected = [
    { sx: 100, sy: 100, depth: 3.0, visible: true, radius: 5 }, // back
    { sx: 101, sy: 100, depth: 1.5, visible: true, radius: 5 }, // front
    { sx: 300, sy: 300, depth: 1.0, visible: false, radius: 5 } // hidden
  ];
  // Draw order is back-to-front: [0, 1, 2]
  const order = [0, 1, 2];

  assert.equal(hitTestPoints(projected, order, 100.5, 100), 1);
  assert.equal(hitTestPoints(projected, order, 300, 300), -1);
  assert.equal(hitTestPoints(projected, order, 500, 500), -1);
});

test('orbitCamera preserves camera distance and orthogonality', () => {
  const cam0 = initialCamera();
  const d0 = computeCameraBasis(cam0).d;
  const cam1 = orbitCamera(cam0, 80, -45);
  const b1 = computeCameraBasis(cam1);

  assert.ok(Math.abs(b1.d - d0) < 1e-6, 'Orbit should preserve eye-center distance');
  assert.ok(Math.abs(vecDot(b1.b, b1.u)) < 1e-6, 'Orbit should preserve up orthogonality');
  assert.deepEqual(cam1.center, cam0.center);
});

test('panCamera shifts eye and center equally while preserving distance', () => {
  const cam0 = viewCamera('1');
  const d0 = computeCameraBasis(cam0).d;
  const cam1 = panCamera(cam0, 100, -50, VIEWPORT);
  const d1 = computeCameraBasis(cam1).d;

  assert.ok(Math.abs(d1 - d0) < 1e-6);
  const dxCenter = cam1.center.x - cam0.center.x;
  const dxEye = cam1.eye.x - cam0.eye.x;
  assert.ok(Math.abs(dxCenter - dxEye) < 1e-6);
});

test('zoomCamera keeps pinned anchor fixed on screen and clamps zoom distance', () => {
  const cam0 = initialCamera();
  const anchor = { x: 0.2, y: -0.15, z: 0.1 };
  const pBefore = projectPoint(anchor, computeCameraBasis(cam0), VIEWPORT, 0);

  const camZoomed = zoomCamera(cam0, {
    x: 600,
    y: 400,
    deltaY: -240,
    viewport: VIEWPORT,
    orthoBlend: 0,
    anchorScenePt: anchor
  });
  const pAfter = projectPoint(anchor, computeCameraBasis(camZoomed), VIEWPORT, 0);

  assert.ok(Math.abs(pBefore.sx - pAfter.sx) < 1e-4, 'Anchored point X should stay fixed on screen');
  assert.ok(Math.abs(pBefore.sy - pAfter.sy) < 1e-4, 'Anchored point Y should stay fixed on screen');
  assert.ok(computeCameraBasis(camZoomed).d < computeCameraBasis(cam0).d, 'Negative deltaY should zoom in');

  // Extreme zoom in/out should clamp within [0.15, 12]
  let cam = cam0;
  for (let i = 0; i < 40; i++) {
    cam = zoomCamera(cam, { x: 600, y: 400, deltaY: -1000, viewport: VIEWPORT, orthoBlend: 0 });
  }
  assert.ok(computeCameraBasis(cam).d >= 0.15 - 1e-6);
  for (let i = 0; i < 80; i++) {
    cam = zoomCamera(cam, { x: 600, y: 400, deltaY: 1000, viewport: VIEWPORT, orthoBlend: 0 });
  }
  assert.ok(computeCameraBasis(cam).d <= 12 + 1e-6);
});

test('canvas3dChart.js contains zero WebGL/WebGPU calls and English-only text', () => {
  const src = readFileSync(new URL('../app/utils/canvas3dChart.js', import.meta.url), 'utf8');
  assert.ok(!/getContext\s*\(\s*['"](?:webgl|webgl2|experimental-webgl|webgpu)['"]/i.test(src));
  assert.ok(!/plotly/i.test(src));
  assert.ok(!/[\u4e00-\u9fff]/.test(src), 'canvas3dChart.js must remain English-only');
});
