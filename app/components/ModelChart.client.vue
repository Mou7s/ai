<script setup>
import { onMounted, onBeforeUnmount, nextTick, ref, computed, watch } from 'vue';
import {
  getStoredHiddenIds,
  saveStoredHiddenIds,
  clearStoredHiddenIds,
  canPlot,
  formatMetric,
  formatReleaseDate,
  missingMetrics,
  computeParetoIds,
  linkifyModelsInText,
  searchModels
} from '../utils/chartFilters';
import {
  initialCamera,
  planeViews,
  viewCamera,
  vecSub,
  vecDot,
  vecCross,
  orthoUp,
  interpolateCamera
} from '../utils/chartCamera';
import { SITE_ORIGIN, formatUtcTimestamp } from '../utils/seoData';

const props = defineProps({
  initialView: { type: String, default: '4' },
  initialPareto: { type: Boolean, default: false },
  initialWeights: { type: String, default: 'all' },
  embedMode: { type: Boolean, default: false },
  showScrollCta: { type: Boolean, default: true }
});

let Plotly = null;
let data = { retrievedAt: null, models: [] };
let themeMedia = null;

function palette() {
  const dark = themeMedia?.matches ?? window.matchMedia('(prefers-color-scheme: dark)').matches;
  return dark
    ? { bg: '#101722', text: '#dbe5f2', grid: '#29394e', border: '#40516a', muted: '#a2b1c6', panel: '#182333', ability: '#9db9e5', cost: '#9ac8ae', time: '#c3a7e8' }
    : { bg: '#ffffff', text: '#465366', grid: '#e0e6ee', border: '#cbd5e1', muted: '#64748b', panel: '#ffffff', ability: '#7b9bc9', cost: '#7ba58b', time: '#a18bc5' };
}

async function applySystemTheme() {
  if (!ready || !chart.value) return;
  const p = palette();
  const patch = {
    paper_bgcolor: p.bg,
    plot_bgcolor: p.bg,
    'font.color': p.text,
    hoverlabel: { bgcolor: p.panel, bordercolor: p.border, font: { color: p.text, size: 12 } }
  };
  const axes = [['scene.xaxis', p.ability], ['scene.yaxis', p.cost], ['scene.zaxis', p.time]];
  for (const [axis, color] of axes) {
    patch[axis + '.gridcolor'] = p.grid;
    patch[axis + '.linecolor'] = p.border;
    patch[axis + '.tickfont.color'] = color;
    patch[axis + '.title.font.color'] = color;
    patch[axis + '.color'] = color;
  }
  // Update presentation only: retain camera, axis ranges, and hidden models.
  await Plotly.relayout(chart.value, patch);
  await Plotly.restyle(chart.value, { 'marker.line.color': p.bg });
  await Plotly.restyle(chart.value, { 'marker.color': p.muted, 'marker.line.color': p.muted }, [chart.value.data.length - 1]);
  syncSceneState(getLiveCamera(), currentView.value);
}

const chart = ref(null);
const failed = ref(false);
const updatedAt = ref(null);
const updatedAtLabel = computed(() => formatUtcTimestamp(updatedAt.value));

const searchQuery = ref('');
const searchOpen = ref(false);
const searchInput = ref(null);
const searchResultsList = ref(null);
const chatMessages = ref([]);
const chatLoading = ref(false);
const chatError = ref('');
const chatThread = ref(null);
let chatAbort = null;
let searchReturnFocus = null;

const weightsFilter = ref(props.initialWeights || 'all'); // 'all' | 'open' | 'proprietary'
const paretoOnly = ref(Boolean(props.initialPareto));
const currentView = ref(['1', '2', '3', '4'].includes(props.initialView) ? props.initialView : '4');
const hiddenIds = ref(getStoredHiddenIds());
const hiddenCount = computed(() => hiddenIds.value.size);

const shareMenuOpen = ref(false);
const copyFeedback = ref('');
let copyTimer = null;

let ready = false;
let hoveredModelId = null;
let hoveredPoint = null;
const fixedModelId = ref(null);

let models = [];
const plottableModelsRef = ref([]);
let providers = [];

function parseSseChunk(buffer, onDelta) {
  const lines = buffer.split('\n');
  const remainder = lines.pop() ?? '';
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line.startsWith('data:')) continue;
    const payloadStr = line.slice(5).trim();
    if (!payloadStr || payloadStr === '[DONE]') continue;
    try {
      const parsed = JSON.parse(payloadStr);
      const token = typeof parsed?.response === 'string'
        ? parsed.response
        : parsed?.choices?.[0]?.delta?.content || '';
      if (token) onDelta(token);
    } catch {}
  }
  return remainder;
}

async function openSearch() {
  if (searchOpen.value) {
    searchInput.value?.focus();
    return;
  }
  searchReturnFocus = document.activeElement;
  searchOpen.value = true;
  await nextTick();
  searchInput.value?.focus();
}

function closeSearch() {
  searchOpen.value = false;
  searchQuery.value = '';
  chatError.value = '';
  chatAbort?.abort();
  chatAbort = null;
  chatLoading.value = false;
  searchReturnFocus?.focus();
}

function clearChat() {
  chatAbort?.abort();
  chatAbort = null;
  chatLoading.value = false;
  chatMessages.value = [];
  chatError.value = '';
  searchInput.value?.focus();
}

async function askAi(promptText = searchQuery.value) {
  const content = promptText.trim();
  if (!content || chatLoading.value) return;
  chatError.value = '';
  chatMessages.value.push({ role: 'user', content });
  const requestMessages = chatMessages.value.map(m => ({ role: m.role, content: m.content }));
  searchQuery.value = '';
  chatLoading.value = true;
  await nextTick();
  if (chatThread.value) chatThread.value.scrollTop = chatThread.value.scrollHeight;

  chatAbort?.abort();
  const controller = new AbortController();
  chatAbort = controller;
  try {
    const response = await fetch('/api/chat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ messages: requestMessages, stream: true }),
      signal: controller.signal
    });
    const contentType = response.headers.get('content-type') || '';
    if (!response.ok) {
      if (response.status === 404 && import.meta.dev) {
        throw new Error('Local dev server does not run the Cloudflare Worker /api/chat endpoint. Run "bunx wrangler dev" to test AI chat locally.');
      }
      const payload = await response.json().catch(() => ({}));
      throw new Error(payload?.error || `AI request failed (HTTP ${response.status})`);
    }

    if (contentType.includes('text/event-stream') && response.body) {
      const assistantMsg = { role: 'assistant', content: '' };
      chatMessages.value.push(assistantMsg);
      const msgIndex = chatMessages.value.length - 1;
      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        buffer = parseSseChunk(buffer, token => {
          chatMessages.value[msgIndex].content += token;
        });
        if (chatThread.value) chatThread.value.scrollTop = chatThread.value.scrollHeight;
      }
      if (buffer.trim()) {
        parseSseChunk(buffer + '\n', token => {
          chatMessages.value[msgIndex].content += token;
        });
      }
      chatMessages.value[msgIndex].content = chatMessages.value[msgIndex].content.trim() || 'No response received.';
    } else {
      const payload = await response.json().catch(() => ({}));
      chatMessages.value.push({ role: 'assistant', content: payload.reply || 'No response received.' });
    }
  } catch (error) {
    if (error?.name !== 'AbortError') {
      chatError.value = error?.message || 'Unable to reach Cloudflare Workers AI.';
    }
  } finally {
    if (chatAbort === controller) {
      chatLoading.value = false;
      chatAbort = null;
    }
    await nextTick();
    if (chatThread.value) chatThread.value.scrollTop = chatThread.value.scrollHeight;
    searchInput.value?.focus();
  }
}

function trapSearchFocus(event) {
  if (searchQuery.value.trim() && !event.shiftKey && event.target === searchInput.value) {
    return;
  }
  const controls = [...event.currentTarget.querySelectorAll('input, button:not(:disabled)')];
  const first = controls[0];
  const last = controls.at(-1);
  if (event.shiftKey && document.activeElement === first) {
    event.preventDefault();
    last?.focus();
  } else if (!event.shiftKey && document.activeElement === last) {
    event.preventDefault();
    first?.focus();
  }
}

async function handleSearchKey(event) {
  if (event.isComposing || event.repeat || event.ctrlKey || event.metaKey || event.altKey) return;
  if (event.key === 'Escape' && searchOpen.value) {
    event.preventDefault();
    closeSearch();
    return;
  }
  if (event.key !== '/' || event.target instanceof Element && event.target.closest('input, textarea, select, [contenteditable]:not([contenteditable="false"])')) return;
  event.preventDefault();
  await openSearch();
}

const searchData = ref(data.models);
const searchResults = computed(() => searchModels(searchData.value, searchQuery.value));

const activeResult = ref(-1);
watch(searchResults, async results => {
  if (!searchQuery.value.trim()) {
    activeResult.value = -1;
    return;
  }
  const firstPlottable = results.findIndex(canPlot);
  activeResult.value = firstPlottable >= 0 ? firstPlottable : results.length;
  await nextTick();
  if (searchResultsList.value) {
    searchResultsList.value.scrollTop = 0;
  }
});

async function handleResultKey(event) {
  if (event.isComposing) return;
  if (event.key === 'Tab' && !event.shiftKey && searchQuery.value.trim() && event.target === searchInput.value) {
    event.preventDefault();
    await askAi();
    return;
  }
  if (!['ArrowDown', 'ArrowUp', 'Enter'].includes(event.key)) return;
  // Native Enter already activates focused result buttons.
  if (event.key === 'Enter' && event.target instanceof HTMLButtonElement) return;
  if (!searchQuery.value.trim()) return;
  event.preventDefault();
  const askIndex = searchResults.value.length;
  const available = [
    ...searchResults.value.map((model, index) => canPlot(model) ? index : -1).filter(index => index >= 0),
    askIndex
  ];
  if (!available.length) return;
  if (event.key === 'Enter') {
    if (activeResult.value === askIndex || !available.includes(activeResult.value)) {
      await askAi();
      return;
    }
    const model = searchResults.value[activeResult.value];
    if (model && canPlot(model) && ready) await locateModel(model);
    return;
  }
  const current = available.indexOf(activeResult.value);
  const direction = event.key === 'ArrowDown' ? 1 : -1;
  activeResult.value = available[(current + direction + available.length) % available.length];
  await nextTick();
  const targetId = activeResult.value === askIndex ? 'model-result-ask-ai' : `model-result-${activeResult.value}`;
  document.getElementById(targetId)?.scrollIntoView({ block: 'nearest' });
}

function isModelVisibleByFilter(model, paretoSet = null) {
  if (hiddenIds.value.has(model.id)) return false;
  if (weightsFilter.value === 'open' && !model.openWeights) return false;
  if (weightsFilter.value === 'proprietary' && model.openWeights) return false;
  if (paretoOnly.value && paretoSet && !paretoSet.has(model.id)) return false;
  return true;
}

function getVisibleModels() {
  const baseCandidates = models.filter(m => {
    if (hiddenIds.value.has(m.id)) return false;
    if (weightsFilter.value === 'open' && !m.openWeights) return false;
    if (weightsFilter.value === 'proprietary' && m.openWeights) return false;
    return true;
  });
  if (!paretoOnly.value) return baseCandidates;
  const paretoSet = computeParetoIds(baseCandidates, currentView.value);
  return baseCandidates.filter(m => paretoSet.has(m.id));
}

function syncUrlState() {
  if (typeof window === 'undefined' || props.embedMode) return;
  const url = new URL(window.location.href);
  const defaultView = ['1', '2', '3', '4'].includes(props.initialView) ? props.initialView : '4';
  const defaultWeights = props.initialWeights || 'all';
  const defaultPareto = Boolean(props.initialPareto);

  if (currentView.value !== defaultView) url.searchParams.set('view', currentView.value);
  else url.searchParams.delete('view');

  const fixedModel = models.find(m => m.id === fixedModelId.value && !hiddenIds.value.has(m.id));
  if (fixedModel) url.searchParams.set('model', fixedModel.slug || fixedModel.id);
  else url.searchParams.delete('model');

  if (weightsFilter.value !== defaultWeights) url.searchParams.set('weights', weightsFilter.value);
  else url.searchParams.delete('weights');

  if (paretoOnly.value !== defaultPareto) url.searchParams.set('pareto', paretoOnly.value ? '1' : '0');
  else url.searchParams.delete('pareto');

  window.history.replaceState(null, '', url.pathname + url.search + url.hash);
}

async function refreshPlotKeepCamera() {
  if (!ready || !chart.value) return;
  const savedCamera = getLiveCamera();
  const layout = getLayout(false);
  layout.scene.camera = savedCamera;
  await Plotly.react(chart.value, createTraces(), layout, config).catch(console.error);
  syncSceneState(savedCamera, currentView.value);
}

async function cycleWeightsFilter() {
  const order = ['all', 'open', 'proprietary'];
  weightsFilter.value = order[(order.indexOf(weightsFilter.value) + 1) % order.length];
  syncUrlState();
  await refreshPlotKeepCamera();
}

async function toggleParetoOnly() {
  paretoOnly.value = !paretoOnly.value;
  syncUrlState();
  await refreshPlotKeepCamera();
}

async function locateModel(model) {
  if (!ready || !canPlot(model)) return;
  let needsReact = false;
  if (hiddenIds.value.has(model.id)) {
    hiddenIds.value = new Set([...hiddenIds.value].filter(id => id !== model.id));
    saveStoredHiddenIds(hiddenIds.value);
    needsReact = true;
  }
  if ((weightsFilter.value === 'open' && !model.openWeights) || (weightsFilter.value === 'proprietary' && model.openWeights)) {
    weightsFilter.value = 'all';
    needsReact = true;
  }
  if (paretoOnly.value) {
    const visibleIds = new Set(getVisibleModels().map(m => m.id));
    if (!visibleIds.has(model.id)) {
      paretoOnly.value = false;
      needsReact = true;
    }
  }
  if (needsReact) {
    await refreshPlotKeepCamera();
  }
  centerOnPoint({ x: model.intelligence, y: model.cost, z: model.timeSeconds / 60 }, model.id);
  closeSearch();
}

let orthoBlend = currentView.value === '4' ? 0 : 1;
let animFrameId = null;

function installProjectionHook() {
  const sceneObj = chart.value?._fullLayout?.scene?._scene;
  const glplot = sceneObj?.glplot;
  if (!glplot?.cameraParams) return;
  if (sceneObj.camera) {
    sceneObj.camera.enableWheel = false;
  }
  if (!glplot.cameraParams._orthoHooked) {
    const rawProjection = glplot.cameraParams.projection;
    Object.defineProperty(glplot.cameraParams, '_orthoHooked', { value: true });
    Object.defineProperty(glplot.cameraParams, 'projection', {
      enumerable: true,
      configurable: true,
      get() {
        if (orthoBlend > 1e-4 && rawProjection[11] === -1 && rawProjection[15] === 0) {
          const cam = glplot.camera;
          const d = cam?.distance || Math.hypot(
            (cam?.eye?.[0] ?? 1.65) - (cam?.center?.[0] ?? 0),
            (cam?.eye?.[1] ?? 1.65) - (cam?.center?.[1] ?? 0),
            (cam?.eye?.[2] ?? 1.1) - (cam?.center?.[2] ?? 0)
          ) || 1.95;
          const a = orthoBlend;
          rawProjection[10] = (1 - a) * rawProjection[10] - 0.1 * a;
          rawProjection[11] = -(1 - a);
          rawProjection[14] = (1 - a) * rawProjection[14] - 0.1 * a * d;
          rawProjection[15] = a * d;
        }
        return rawProjection;
      }
    });
  }
  const axes = glplot.axes;
  if (axes && !axes._planeDrawHooked) {
    Object.defineProperty(axes, '_planeDrawHooked', { value: true });
    const origAxesDraw = axes.draw.bind(axes);
    axes.draw = function (cameraParams) {
      if (axes._lines && !axes._lines._planeHooked) {
        const linesObj = axes._lines;
        const origDrawAxisTicks = linesObj.drawAxisTicks.bind(linesObj);
        Object.defineProperty(linesObj, '_planeHooked', { value: true });
        linesObj.drawAxisTicks = function (axisIdx, offset, tickVec, color, width) {
          const hIdx = planeViews[currentView.value]?.hiddenIdx;
          if (orthoBlend > 0.7 && hIdx !== undefined && axisIdx !== hIdx) {
            const pIdx = 3 - axisIdx - hIdx;
            const b0 = axes.bounds[0][pIdx];
            const b1 = axes.bounds[1][pIdx];
            const useHigh = currentView.value === '3' || (currentView.value === '1' && pIdx === 0);
            const adjOffset = [offset[0], offset[1], offset[2]];
            adjOffset[pIdx] = useHigh ? b1 : b0;
            const len = Math.hypot(tickVec[0], tickVec[1], tickVec[2]);
            const adjTick = [0, 0, 0];
            adjTick[pIdx] = (useHigh ? 1 : -1) * len;
            return origDrawAxisTicks(axisIdx, adjOffset, adjTick, color, width);
          }
          return origDrawAxisTicks(axisIdx, offset, tickVec, color, width);
        };
      }
      return origAxesDraw(cameraParams);
    };
  }
  if (axes?._text && !axes._text._planeHooked) {
    const textObj = axes._text;
    const origDrawTicks = textObj.drawTicks.bind(textObj);
    const origDrawLabel = textObj.drawLabel.bind(textObj);
    Object.defineProperty(textObj, '_planeHooked', { value: true });

    const getDistanceRatio = () => {
      const cam = glplot.camera;
      const d = cam?.distance || Math.hypot(
        (cam?.eye?.[0] ?? 1.65) - (cam?.center?.[0] ?? 0),
        (cam?.eye?.[1] ?? 1.65) - (cam?.center?.[1] ?? 0),
        (cam?.eye?.[2] ?? 1.1) - (cam?.center?.[2] ?? 0)
      ) || 1.95;
      return d / 1.95;
    };

    const getPlaneEdge = (axisIdx, hIdx, axesBounds) => {
      const pIdx = 3 - axisIdx - hIdx;
      const b0 = axesBounds[0][pIdx];
      const b1 = axesBounds[1][pIdx];
      const span = (b1 - b0) || 1;
      // Place horizontal axis on bottom edge and vertical axis on left edge for all 3 faces.
      const useHigh = currentView.value === '3' || (currentView.value === '1' && pIdx === 0);
      const edge = useHigh ? b1 : b0;
      const sign = useHigh ? 1 : -1;
      return { pIdx, edge, sign, span };
    };

    textObj.drawTicks = function (axisIdx, scale, angle, offset, color, axisVec, alignDir, alignOpt) {
      const hIdx = planeViews[currentView.value]?.hiddenIdx;
      if (orthoBlend > 0.7 && hIdx !== undefined && axisIdx !== hIdx) {
        const { pIdx, edge, sign, span } = getPlaneEdge(axisIdx, hIdx, axes.bounds);
        const adjOffset = [offset[0], offset[1], offset[2]];
        adjOffset[pIdx] = edge + sign * span * 0.042 * getDistanceRatio();
        return origDrawTicks(axisIdx, scale, angle, adjOffset, color, axisVec, [0, 0, 0], [0, 0.5, 1]);
      }
      return origDrawTicks(axisIdx, scale, angle, offset, color, axisVec, alignDir, alignOpt);
    };

    textObj.drawLabel = function (axisIdx, scale, angle, offset, color, axisVec, alignDir, alignOpt) {
      const hIdx = planeViews[currentView.value]?.hiddenIdx;
      if (orthoBlend > 0.7 && hIdx !== undefined && axisIdx !== hIdx) {
        const { pIdx, edge, sign, span } = getPlaneEdge(axisIdx, hIdx, axes.bounds);
        const adjOffset = [offset[0], offset[1], offset[2]];
        adjOffset[pIdx] = edge + sign * span * 0.115 * getDistanceRatio();
        const dir = [0, 0, 0];
        dir[axisIdx] = 1;
        return origDrawLabel(axisIdx, scale, angle, adjOffset, color, axisVec, dir, [0, 0.5, 1]);
      }
      return origDrawLabel(axisIdx, scale, angle, offset, color, axisVec, alignDir, alignOpt);
    };
  }
}

function getLiveCamera() {
  const sceneObj = chart.value?._fullLayout?.scene?._scene;
  if (sceneObj?.getCamera) {
    const cam = sceneObj.getCamera();
    return {
      eye: { ...cam.eye },
      center: { ...(cam.center || { x: 0, y: 0, z: 0 }) },
      up: { ...cam.up },
      projection: { type: 'perspective' }
    };
  }
  const fallback = chart.value?._fullLayout?.scene?.camera ?? viewCamera(currentView.value);
  return {
    eye: { ...fallback.eye },
    center: { ...(fallback.center || { x: 0, y: 0, z: 0 }) },
    up: { ...fallback.up },
    projection: { type: 'perspective' }
  };
}

function cancelCameraAnimation() {
  if (animFrameId !== null) {
    cancelAnimationFrame(animFrameId);
    animFrameId = null;
  }
}

function applyLiveCamera(cam, blend) {
  orthoBlend = blend;
  const sceneObj = chart.value?._fullLayout?.scene?._scene;
  if (!sceneObj?.camera || !sceneObj?.glplot) return;
  installProjectionHook();
  sceneObj.camera.lookAt(
    [cam.eye.x, cam.eye.y, cam.eye.z],
    [cam.center.x, cam.center.y, cam.center.z],
    [cam.up.x, cam.up.y, cam.up.z]
  );
  sceneObj.glplot.redraw();
}

function setHiddenAxis(hiddenIdx = null) {
  const sceneObj = chart.value?._fullLayout?.scene?._scene;
  if (!sceneObj?.axesOptions) return;
  for (let i = 0; i < 3; i++) {
    const show = i !== hiddenIdx;
    sceneObj.axesOptions.tickEnable[i] = show;
    sceneObj.axesOptions.labelEnable[i] = show;
    sceneObj.axesOptions.gridEnable[i] = show;
  }
}

function setDragMode(view = currentView.value) {
  const isOrbit = view === '4';
  const fullScene = chart.value?._fullLayout?.scene;
  if (fullScene) {
    fullScene.dragmode = isOrbit ? 'orbit' : 'pan';
    if (fullScene._scene?.camera) {
      fullScene._scene.camera.keyBindingMode = isOrbit ? 'rotate' : 'pan';
    }
  }
  if (chart.value?.layout?.scene) {
    chart.value.layout.scene.dragmode = isOrbit ? 'orbit' : 'pan';
  }
}

function syncSceneState(cam, view = currentView.value) {
  if (!chart.value) return;
  const hiddenIdx = planeViews[view]?.hiddenIdx ?? null;
  setHiddenAxis(hiddenIdx);
  setDragMode(view);
  if (chart.value.layout?.scene) {
    chart.value.layout.scene.camera = structuredClone(cam);
  }
  if (chart.value._fullLayout?.scene) {
    chart.value._fullLayout.scene.camera = structuredClone(cam);
  }
  installProjectionHook();
  sceneRedraw();
}

function sceneRedraw() {
  chart.value?._fullLayout?.scene?._scene?.glplot?.redraw();
}

function animateCamera(targetCam, { targetOrtho = orthoBlend, duration = 420, dipOrtho = false, onComplete } = {}) {
  cancelCameraAnimation();
  const startCam = getLiveCamera();
  const startOrtho = orthoBlend;
  const startTime = performance.now();

  const step = (now) => {
    const raw = Math.min(1, (now - startTime) / duration);
    // Smooth easeInOutCubic
    const t = raw < 0.5 ? 4 * raw * raw * raw : 1 - Math.pow(-2 * raw + 2, 3) / 2;
    const frameCam = interpolateCamera(startCam, targetCam, t);
    let frameOrtho = startOrtho + (targetOrtho - startOrtho) * t;
    if (dipOrtho && startOrtho > 0.5 && targetOrtho > 0.5) {
      frameOrtho = 1 - 0.35 * Math.sin(Math.PI * t);
    }
    applyLiveCamera(frameCam, frameOrtho);

    if (raw < 1) {
      animFrameId = requestAnimationFrame(step);
    } else {
      animFrameId = null;
      applyLiveCamera(targetCam, targetOrtho);
      onComplete?.(targetCam);
    }
  };

  animFrameId = requestAnimationFrame(step);
}

async function switchToView(targetView) {
  if (!ready || !chart.value) return;
  clearHover();
  const previousView = currentView.value;
  currentView.value = targetView;
  syncUrlState();
  if (paretoOnly.value && previousView !== targetView) {
    await refreshPlotKeepCamera();
  }
  const targetCam = viewCamera(targetView);
  const fixedModel = models.find(model => model.id === fixedModelId.value && !hiddenIds.value.has(model.id));
  if (fixedModel) {
    const center = pointToScene({ x: fixedModel.intelligence, y: fixedModel.cost, z: fixedModel.timeSeconds / 60 });
    const camera = getLiveCamera();
    const radius = Math.hypot(...vecSub(camera.eye, camera.center));
    const direction = vecSub(targetCam.eye, targetCam.center);
    const length = Math.hypot(...direction);
    targetCam.center = center;
    targetCam.eye = Object.fromEntries(['x', 'y', 'z'].map((key, index) => [
      key, center[key] + direction[index] / length * radius
    ]));
  }
  const targetOrtho = targetView === '4' ? 0 : 1;

  // Show all 3 axes during rotation so the 3D cube frame is visible while turning.
  setHiddenAxis(null);
  setDragMode(targetView);

  animateCamera(targetCam, {
    targetOrtho,
    duration: 420,
    dipOrtho: previousView !== '4' && targetView !== '4' && previousView !== targetView,
    onComplete: (finalCam) => {
      syncSceneState(finalCam, targetView);
      clearHover();
    }
  });
}

async function handleViewKey(event) {
  if (event.ctrlKey || event.metaKey || event.altKey || event.repeat || event.isComposing || searchOpen.value) return;
  if (event.target instanceof Element && event.target.closest('input, textarea, select, [contenteditable]:not([contenteditable="false"])')) return;
  if (!ready || !chart.value) return;
  const k = event.key.toLowerCase();
  if (['1', '2', '3', '4'].includes(k)) {
    event.preventDefault();
    await switchToView(k);
  } else if (k === 'p') {
    event.preventDefault();
    await toggleParetoOnly();
  } else if (k === 'w') {
    event.preventDefault();
    await cycleWeightsFilter();
  }
}

function clearHover() {
  // Clear Plotly's rendered tooltip.
  if (chart.value) {
    Plotly.Fx.unhover(chart.value);
    // Fx.unhover handles Cartesian plots; gl3d owns a separate SVG layer.
    chart.value.querySelectorAll('.hovertext').forEach(label => label.remove());
  }
  hoveredModelId = null;
  hoveredPoint = null;
}

const colors = {
  OpenAI: '#25805c',
  Anthropic: '#c16e47',
  Meta: '#1877d2',
  Google: '#9366ce',
  NVIDIA: '#659626',
  SpaceXAI: '#6d5abe',
  'Institute of Foundation Models': '#405cc5'
};
const escape = value => String(value).replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char]));

function modelRange(key, scale = 1) {
  const visible = getVisibleModels();
  const pool = visible.length ? visible : models.filter(model => !hiddenIds.value.has(model.id));
  const maximum = Math.max(0, ...pool.map(model => model[key] / scale));
  if (!maximum) return [0, 1];
  const roughStep = maximum / 8;
  const magnitude = 10 ** Math.floor(Math.log10(roughStep));
  const step = [1, 2, 5, 10].find(value => value * magnitude >= roughStep) * magnitude;
  return [0, Math.ceil(maximum / step) * step];
}

const axis = (title, range, color, hideZero = false, prefix = '') => {
  const rough = range[1] / 8;
  const magnitude = 10 ** Math.floor(Math.log10(rough));
  const step = [1, 2, 5, 10].find(value => value * magnitude >= rough) * magnitude;
  const ticks = Array.from({ length: Math.round(range[1] / step) + 1 }, (_, index) => index * step);
  return ({
    title: { text: title, font: { size: 13, color } },
    gridcolor: palette().grid,
    zeroline: false,
    linecolor: palette().border,
    showbackground: false,
    tickfont: { size: 11, color },
    color,
    showline: false,
    linewidth: 1,
    showspikes: false,
    tickmode: 'array',
    tickvals: ticks,
    ticktext: ticks.map(value => hideZero && value === 0 ? '' : `${prefix}${value}`),
    autorange: false,
    range
  });
};

function createTraces() {
  const visibleSet = new Set(getVisibleModels().map(m => m.id));
  const traces = providers.map(provider => {
    const group = models.filter(m => m.creator === provider && visibleSet.has(m.id));
    return {
      type: 'scatter3d',
      mode: 'markers',
      name: provider,
      x: group.map(m => m.intelligence),
      y: group.map(m => m.cost),
      z: group.map(m => m.timeSeconds / 60),
      text: group.map(m => escape(m.name)),
      hovertext: group.map(m => `${formatReleaseDate(m.releaseDate)} · ${m.openWeights ? 'Open-weights' : 'Proprietary'}`),
      customdata: group.map(m => m.id),
      marker: {
        size: group.map(m => m.id === fixedModelId.value ? 6.5 : 5),
        color: colors[provider] || (group[0] && group[0].color),
        opacity: 0.9,
        line: { color: palette().bg, width: 0.6 }
      },
      hovertemplate:
        '<b>%{text}</b><br>Provider: ' + escape(provider) +
        '<br>Intelligence Index: %{x:.2f}<br>Cost per Task: $%{y:.4f}<br>Time per Task: %{z:.2f} min<br>Release: %{hovertext}<br><span style="color:#94a3b8;font-size:11px;">Double-click to center · Right-click to hide</span><extra></extra>'
    };
  });
  traces.push({
    type: 'scatter3d',
    mode: 'markers',
    x: [modelRange('intelligence')[1], modelRange('intelligence')[1]],
    y: [0, 0],
    z: [0, 0],
    marker: {
      symbol: ['circle-open', 'circle'],
      size: [4, 1.2],
      color: palette().muted,
      line: { color: palette().muted, width: 1 }
    },
    hoverinfo: 'skip',
    showlegend: false
  });
  return traces;
}

const config = { responsive: true, displayModeBar: false, scrollZoom: false, doubleClick: false };

const getLayout = (resetCamera = false) => ({
  paper_bgcolor: palette().bg,
  plot_bgcolor: palette().bg,
  font: { family: "system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif", color: palette().text },
  margin: { l: 20, r: 20, t: 20, b: 20 },
  showlegend: false,
  uirevision: resetCamera ? Date.now() : (chart.value?.layout?.uirevision ?? 'model-chart-camera'),
  scene: {
    xaxis: axis('X · Intelligence Index', modelRange('intelligence'), palette().ability),
    yaxis: axis('Y · Cost per Task (USD)', modelRange('cost'), palette().cost, true, '$'),
    zaxis: axis('Z · Time per Task (min)', modelRange('timeSeconds', 60), palette().time, true),
    aspectmode: 'cube',
    camera: resetCamera ? viewCamera(currentView.value) : getLiveCamera(),
    dragmode: currentView.value === '4' ? 'orbit' : 'pan'
  },
  hoverlabel: { bgcolor: palette().panel, bordercolor: palette().border, font: { color: palette().text, size: 12 } }
});

async function hideModel(id) {
  if (!id || !ready || !chart.value) return;
  cancelCameraAnimation();
  const savedCamera = getLiveCamera();
  hiddenIds.value = new Set([...hiddenIds.value, id]);
  if (fixedModelId.value === id) fixedModelId.value = null;
  saveStoredHiddenIds(hiddenIds.value);
  syncUrlState();
  clearHover();
  const layout = getLayout(false);
  layout.scene.camera = savedCamera;
  await Plotly.react(chart.value, createTraces(), layout, config).catch(console.error);
  syncSceneState(savedCamera, currentView.value);
  clearHover();
}

function pointToScene(pt) {
  const scene = chart.value?._fullLayout?.scene;
  const xr = modelRange('intelligence');
  const yr = modelRange('cost');
  const zr = modelRange('timeSeconds', 60);
  // Plotly maps each axis into a centered scene cube before applying the camera.
  const toScene = (range, value, aspect = 1) =>
    ((value - range[0]) / (range[1] - range[0]) - 0.5) * aspect;
  return {
    x: toScene(xr, pt.x, scene?.aspectratio?.x),
    y: toScene(yr, pt.y, scene?.aspectratio?.y),
    z: toScene(zr, pt.z, scene?.aspectratio?.z)
  };
}

function centerOnPoint(pt, modelId) {
  if (!pt || !ready || !chart.value) return;
  const center = pointToScene(pt);
  if (!Object.values(center).every(Number.isFinite)) return;
  fixedModelId.value = modelId ?? null;
  syncUrlState();

  const camera = getLiveCamera();
  const previousCenter = camera.center || { x: 0, y: 0, z: 0 };
  const eye = Object.fromEntries(['x', 'y', 'z'].map(key => [
    key, camera.eye[key] + center[key] - previousCenter[key]
  ]));
  const targetCam = { up: { ...camera.up }, projection: { type: 'perspective' }, center, eye };

  animateCamera(targetCam, {
    targetOrtho: currentView.value === '4' ? 0 : 1,
    duration: 360,
    onComplete: (finalCam) => {
      syncSceneState(finalCam, currentView.value);
    }
  });
}

function handleWheel(event) {
  if (!ready || !chart.value || searchOpen.value) return;
  const sceneObj = chart.value._fullLayout?.scene?._scene;
  const glplot = sceneObj?.glplot;
  const canvas = glplot?.canvas || chart.value;
  const rect = canvas.getBoundingClientRect();
  if (rect.width <= 0 || rect.height <= 0) return;

  event.preventDefault();
  cancelCameraAnimation();

  const xNdc = ((event.clientX - rect.left) / rect.width) * 2 - 1;
  const yNdc = 1 - ((event.clientY - rect.top) / rect.height) * 2;
  const delta = event.deltaMode === 1 ? event.deltaY * 33 : event.deltaMode === 2 ? event.deltaY * 300 : event.deltaY;
  const zoomFactor = Math.exp(Math.max(-0.5, Math.min(0.5, delta * 0.0012)));

  const cam = getLiveCamera();
  const v = vecSub(cam.eye, cam.center);
  const d = Math.hypot(...v) || 1.95;
  const dNew = Math.max(0.15, Math.min(12, d * zoomFactor));
  const s = dNew / d;

  const fixedModel = models.find(model => model.id === fixedModelId.value && !hiddenIds.value.has(model.id));
  if (fixedModel) {
    const anchor = pointToScene({ x: fixedModel.intelligence, y: fixedModel.cost, z: fixedModel.timeSeconds / 60 });
    // Scale both camera positions around the model so its screen position stays fixed.
    const scalePosition = position => Object.fromEntries(['x', 'y', 'z'].map(key => [
      key, anchor[key] + (position[key] - anchor[key]) * s
    ]));
    const nextCam = { ...cam, center: scalePosition(cam.center), eye: scalePosition(cam.eye) };
    applyLiveCamera(nextCam, orthoBlend);
    syncSceneState(nextCam);
    return;
  }

  const b = [v[0] / d, v[1] / d, v[2] / d];
  const u = orthoUp([cam.up.x, cam.up.y, cam.up.z], b);
  const r = vecCross(u, b);

  const fovy = glplot?.fovy || Math.PI / 4;
  const halfTan = Math.tan(fovy / 2);
  const aspect = rect.width / rect.height;

  let refDepth = d;
  if (orthoBlend < 0.5 && hoveredPoint) {
    const ptScene = pointToScene(hoveredPoint);
    const toEye = vecSub(cam.eye, ptScene);
    const ptDepth = vecDot(toEye, b);
    if (Number.isFinite(ptDepth) && ptDepth > 0.05) {
      refDepth = Math.max(0.2 * d, Math.min(2.5 * d, ptDepth));
    }
  }

  const xCam = xNdc * refDepth * aspect * halfTan;
  const yCam = yNdc * refDepth * halfTan;
  const move = 1 - s;

  const nextCenter = {
    x: cam.center.x + move * (xCam * r[0] + yCam * u[0]),
    y: cam.center.y + move * (xCam * r[1] + yCam * u[1]),
    z: cam.center.z + move * (xCam * r[2] + yCam * u[2])
  };
  const nextEye = {
    x: nextCenter.x + b[0] * dNew,
    y: nextCenter.y + b[1] * dNew,
    z: nextCenter.z + b[2] * dNew
  };
  const nextCam = {
    center: nextCenter,
    eye: nextEye,
    up: cam.up,
    projection: { type: 'perspective' }
  };

  applyLiveCamera(nextCam, orthoBlend);
  if (chart.value.layout?.scene) chart.value.layout.scene.camera = structuredClone(nextCam);
  if (chart.value._fullLayout?.scene) chart.value._fullLayout.scene.camera = structuredClone(nextCam);
}

async function resetView(event) {
  if (event && event instanceof KeyboardEvent) {
    if (event.key.toLowerCase() !== 'r' || event.ctrlKey || event.metaKey || event.altKey || event.repeat || event.isComposing || searchOpen.value) return;
    if (event.target instanceof Element && event.target.closest('input, textarea, select, [contenteditable]:not([contenteditable="false"])')) return;
  }
  if (!ready || !chart.value) return;

  fixedModelId.value = null;
  syncUrlState();
  clearHover();
  await switchToView(currentView.value);
}

async function resetAll() {
  if (!ready || !chart.value) return;
  fixedModelId.value = null;
  weightsFilter.value = 'all';
  paretoOnly.value = false;
  cancelCameraAnimation();
  const currentCam = getLiveCamera();
  hiddenIds.value = new Set();
  clearStoredHiddenIds();
  syncUrlState();
  clearHover();
  const layout = getLayout(false);
  layout.scene.camera = currentCam;
  await Plotly.react(chart.value, createTraces(), layout, config).catch(console.error);
  installProjectionHook();
  await switchToView(currentView.value);
}

function handleContextMenu(event) {
  event.preventDefault();
  if (hoveredModelId) {
    hideModel(hoveredModelId);
  }
}

function handleDblClick(event) {
  if (event) event.preventDefault();
  if (hoveredPoint) {
    centerOnPoint(hoveredPoint, hoveredModelId);
  }
}

const activeFilterBanner = computed(() => {
  const parts = [];
  if (hiddenCount.value > 0) parts.push(`${hiddenCount.value} hidden`);
  if (weightsFilter.value === 'open') parts.push('Open-weights only');
  if (weightsFilter.value === 'proprietary') parts.push('Proprietary only');
  if (paretoOnly.value) parts.push('Pareto frontier');
  return parts.join(' · ');
});

function buildEmbedCode() {
  const params = new URLSearchParams();
  if (currentView.value !== '4') params.set('view', currentView.value);
  if (weightsFilter.value !== 'all') params.set('weights', weightsFilter.value);
  if (paretoOnly.value) params.set('pareto', '1');
  const fixedModel = models.find(m => m.id === fixedModelId.value && !hiddenIds.value.has(m.id));
  if (fixedModel) params.set('model', fixedModel.slug || fixedModel.id);
  const qs = params.toString();
  const src = `${SITE_ORIGIN}/embed${qs ? `?${qs}` : ''}`;
  return `<iframe src="${src}" width="100%" height="600" style="border:0;" loading="lazy" title="Interactive 3D LLM Benchmark Chart"></iframe>`;
}

async function copyShareText(mode) {
  const text = mode === 'embed' ? buildEmbedCode() : window.location.href;
  try {
    await navigator.clipboard.writeText(text);
    copyFeedback.value = mode === 'embed' ? 'Embed code copied' : 'Share link copied';
  } catch {
    copyFeedback.value = 'Copy failed';
  }
  shareMenuOpen.value = false;
  clearTimeout(copyTimer);
  copyTimer = setTimeout(() => { copyFeedback.value = ''; }, 2400);
}

function scrollToLeaderboard() {
  document.getElementById('leaderboard-content')?.scrollIntoView({ behavior: 'smooth' });
}

async function locateModelBySlug(slug) {
  if (!ready || !slug) return;
  const matched = models.find(m => m.slug === slug || m.id === slug);
  if (matched) await locateModel(matched);
}

defineExpose({ locateModelBySlug });

onMounted(async () => {
  await nextTick();
  themeMedia = window.matchMedia('(prefers-color-scheme: dark)');
  themeMedia.addEventListener('change', handleThemeChange);
  try {
    const [plotlyMod, loadedData] = await Promise.all([
      import('plotly.js-gl3d-dist-min'),
      (async () => {
        try {
          const response = await fetch('/api/data', { signal: AbortSignal.timeout(10000) });
          if (!response.ok) throw new Error(`Data HTTP ${response.status}`);
          const latest = await response.json();
          if (!Array.isArray(latest.models) || latest.models.length < 100) throw new Error('Invalid model data');
          return latest;
        } catch (error) {
          console.warn('Using bundled model snapshot', error);
          const fallbackMod = await import('../../src/data.json');
          return fallbackMod.default || fallbackMod;
        }
      })()
    ]);

    Plotly = plotlyMod.default || plotlyMod;
    data = loadedData;
    searchData.value = data.models;
    updatedAt.value = data.retrievedAt;
    models = data.models.filter(canPlot);
    plottableModelsRef.value = models;
    providers = [...new Set(models.map(m => m.creator))].sort();

    const params = new URLSearchParams(window.location.search);
    const urlView = params.get('view');
    if (urlView && ['1', '2', '3', '4'].includes(urlView)) {
      currentView.value = urlView;
      orthoBlend = urlView === '4' ? 0 : 1;
    }
    const urlWeights = params.get('weights');
    if (urlWeights && ['all', 'open', 'proprietary'].includes(urlWeights)) {
      weightsFilter.value = urlWeights;
    }
    if (params.get('pareto') === '1') {
      paretoOnly.value = true;
    } else if (params.get('pareto') === '0') {
      paretoOnly.value = false;
    }

    await Plotly.newPlot(chart.value, createTraces(), { ...getLayout(true), camera: viewCamera(currentView.value) }, config);
    installProjectionHook();
    ready = true;
    syncSceneState(viewCamera(currentView.value), currentView.value);

    const urlModelKey = params.get('model');
    if (urlModelKey) {
      const matched = models.find(m => m.id === urlModelKey || m.slug === urlModelKey || m.name.toLowerCase() === urlModelKey.toLowerCase());
      if (matched) {
        await locateModel(matched);
      }
    }

    chart.value.on('plotly_hover', (eventData) => {
      if (eventData?.points?.length) {
        const p = eventData.points[0];
        hoveredModelId = p.customdata;
        const model = models.find(model => model.id === p.customdata);
        hoveredPoint = model ? { x: model.intelligence, y: model.cost, z: model.timeSeconds / 60 } : null;
      }
    });

    chart.value.on('plotly_unhover', () => {
      hoveredModelId = null;
      hoveredPoint = null;
    });

    chart.value.on('plotly_click', (eventData) => {
      if (eventData?.points?.length) {
        const p = eventData.points[0];
        hoveredModelId = p.customdata;
        const model = models.find(model => model.id === p.customdata);
        fixedModelId.value = model?.id ?? null;
        hoveredPoint = model ? { x: model.intelligence, y: model.cost, z: model.timeSeconds / 60 } : null;
        syncUrlState();
      }
    });

    chart.value.on('plotly_doubleclick', () => false);

    chart.value.addEventListener('dblclick', handleDblClick);
    chart.value.addEventListener('contextmenu', handleContextMenu);
    chart.value.addEventListener('wheel', handleWheel, { passive: false });
    window.addEventListener('keydown', resetView);
    window.addEventListener('keydown', handleSearchKey);
    window.addEventListener('keydown', handleViewKey);
  } catch (error) {
    failed.value = true;
    console.error(error);
  }
});

function handleThemeChange() {
  applySystemTheme().catch(console.error);
}

onBeforeUnmount(() => {
  cancelCameraAnimation();
  clearTimeout(copyTimer);
  themeMedia?.removeEventListener('change', handleThemeChange);
  ready = false;
  window.removeEventListener('keydown', resetView);
  window.removeEventListener('keydown', handleSearchKey);
  window.removeEventListener('keydown', handleViewKey);
  if (chart.value) {
    chart.value.removeEventListener('dblclick', handleDblClick);
    chart.value.removeEventListener('contextmenu', handleContextMenu);
    chart.value.removeEventListener('wheel', handleWheel);
    Plotly?.purge(chart.value);
  }
});
</script>

<template>
  <div class="chart-stage" role="region" aria-label="AI Model 3D Chart">
    <div v-if="searchOpen" class="search-overlay" @click.self="closeSearch">
      <section class="model-search" :class="{ 'has-chat': chatMessages.length || chatLoading || chatError }" role="dialog" aria-modal="true" aria-label="Model search and AI chat" @keydown.tab="trapSearchFocus" @keydown="handleResultKey">
        <div class="search-input-row">
          <input ref="searchInput" v-model="searchQuery" type="search" aria-label="Search models or ask AI" :placeholder="chatMessages.length ? 'Ask a follow-up or search models...' : 'Search models or ask AI, e.g. compare GPT-6 and Claude'" autocomplete="off" aria-controls="model-search-results" :aria-activedescendant="activeResult >= 0 ? (activeResult === searchResults.length ? 'model-result-ask-ai' : `model-result-${activeResult}`) : undefined" />
          <button v-if="searchQuery.trim()" type="button" class="ask-ai-pill" :disabled="chatLoading" @click="askAi()">Ask AI ↵</button>
        </div>
        <div class="search-help-row">
          <p class="search-help">↑↓ Select · Enter Locate/Ask · Tab Ask AI · Esc Close</p>
          <button v-if="chatMessages.length" type="button" class="clear-chat-btn" @click="clearChat">Clear chat</button>
        </div>
        <div v-if="searchQuery.trim()" ref="searchResultsList" class="search-results" aria-live="polite">
          <p class="search-summary">{{ searchResults.length ? `${searchResults.length} models found` : 'No matching models · Press Enter to ask AI' }}</p>
          <ul id="model-search-results">
            <li v-for="(model, index) in searchResults" :key="model.id">
              <button :id="`model-result-${index}`" type="button" :class="{ 'active-result': activeResult === index }" @focus="activeResult = index" @mouseenter="canPlot(model) && (activeResult = index)" :disabled="!ready || !canPlot(model)" @click="locateModel(model)">
                <strong>{{ model.name }}</strong>
                <small>Release date: {{ formatReleaseDate(model.releaseDate) }} · {{ model.openWeights ? 'Open-weights' : 'Proprietary' }}</small>
                <span class="result-metrics">
                  <span>Intelligence <b>{{ formatMetric(model.intelligence) }}</b></span>
                  <span>Cost <b>{{ formatMetric(model.cost, 4, '$') }}</b></span>
                  <span>Time <b>{{ formatMetric(typeof model.timeSeconds === 'number' ? model.timeSeconds / 60 : null, 2, '', ' min') }}</b></span>
                </span>
                <small>{{ model.creator }} · {{ canPlot(model) ? (hiddenIds.has(model.id) ? 'Show and locate' : 'Locate in chart') : `Missing ${missingMetrics(model)}; cannot locate` }}</small>
              </button>
            </li>
            <li>
              <button id="model-result-ask-ai" type="button" class="ask-ai-item" :class="{ 'active-result': activeResult === searchResults.length }" :disabled="chatLoading" @focus="activeResult = searchResults.length" @mouseenter="activeResult = searchResults.length" @click="askAi()">
                <strong>✨ Ask AI: "{{ searchQuery.trim() }}"</strong>
                <small>Compare models or analyze leaderboard data with Cloudflare Workers AI (Tab or Enter)</small>
              </button>
            </li>
          </ul>
        </div>
        <div v-if="chatMessages.length || chatLoading || chatError" ref="chatThread" class="chat-thread" aria-live="polite">
          <div v-for="(msg, idx) in chatMessages" :key="idx" class="chat-msg" :class="`chat-msg-${msg.role}`">
            <span class="chat-role">{{ msg.role === 'user' ? 'You' : 'Cloudflare AI' }}</span>
            <div class="chat-bubble">
              <template v-if="msg.role === 'assistant'">
                <template v-for="(seg, sIdx) in linkifyModelsInText(msg.content, plottableModelsRef)" :key="sIdx">
                  <button v-if="seg.type === 'model'" type="button" class="chat-model-chip" :title="`Locate ${seg.model.name} in chart`" @click="locateModel(seg.model)">{{ seg.text }}</button>
                  <span v-else>{{ seg.text }}</span>
                </template>
              </template>
              <template v-else>{{ msg.content }}</template>
            </div>
          </div>
          <div v-if="chatLoading && (!chatMessages.length || chatMessages.at(-1).role !== 'assistant' || !chatMessages.at(-1).content)" class="chat-msg chat-msg-assistant">
            <span class="chat-role">Cloudflare AI</span>
            <div class="chat-bubble chat-thinking">Analyzing leaderboard data…</div>
          </div>
          <p v-if="chatError" class="chat-error" role="alert">{{ chatError }}</p>
        </div>
      </section>
    </div>
    <nav class="usage-help" aria-label="Chart controls">
      <button type="button" class="help-btn" title="Search models or ask AI (/)" @click="openSearch()">/ Search</button>
      <span class="help-sep">·</span>
      <span>Double-click Center · Right-click Hide</span>
      <span class="help-sep">·</span>
      <button type="button" class="help-btn" title="Reset camera view (R)" @click="resetView()">R Reset</button>
      <span class="help-sep">·</span>
      <span class="view-group" role="group" aria-label="View projection">
        <button type="button" class="help-btn" :class="{ active: currentView === '1' }" title="Intelligence vs Time (1)" @click="switchToView('1')">1</button>
        <button type="button" class="help-btn" :class="{ active: currentView === '2' }" title="Cost vs Time (2)" @click="switchToView('2')">2</button>
        <button type="button" class="help-btn" :class="{ active: currentView === '3' }" title="Intelligence vs Cost (3)" @click="switchToView('3')">3</button>
        <button type="button" class="help-btn" :class="{ active: currentView === '4' }" title="Free 3D view (4)" @click="switchToView('4')">4 3D</button>
      </span>
      <span class="help-sep">·</span>
      <button type="button" class="help-btn" :class="{ active: paretoOnly }" title="Toggle Pareto-optimal frontier filter (P)" @click="toggleParetoOnly()">P Pareto</button>
      <span class="help-sep">·</span>
      <button type="button" class="help-btn" :class="{ active: weightsFilter !== 'all' }" title="Cycle Open-weights / Proprietary filter (W)" @click="cycleWeightsFilter()">
        W {{ weightsFilter === 'all' ? 'All weights' : (weightsFilter === 'open' ? 'Open-weights' : 'Proprietary') }}
      </button>
      <template v-if="!embedMode">
        <span class="help-sep">·</span>
        <span class="share-wrap">
          <button type="button" class="help-btn" :class="{ active: shareMenuOpen }" title="Copy share link or embed iframe" @click="shareMenuOpen = !shareMenuOpen">
            {{ copyFeedback || 'Share / Embed' }}
          </button>
          <span v-if="shareMenuOpen" class="share-popover" role="menu">
            <button type="button" class="share-option" role="menuitem" @click="copyShareText('link')">Copy Share URL</button>
            <button type="button" class="share-option" role="menuitem" @click="copyShareText('embed')">Copy Embed &lt;iframe&gt;</button>
          </span>
        </span>
        <template v-if="showScrollCta">
          <span class="help-sep">·</span>
          <button type="button" class="help-btn" title="Scroll to benchmark table and FAQ" @click="scrollToLeaderboard()">↓ Data &amp; FAQ</button>
        </template>
      </template>
    </nav>
    <p v-if="!embedMode && updatedAt" class="update-time">Snapshot: <time :datetime="updatedAt">{{ updatedAtLabel }}</time></p>
    <a v-if="embedMode" class="embed-attribution" href="https://ai.mou7s.com/" target="_blank" rel="noopener">Interactive chart by ai.mou7s.com</a>
    <div id="chart" :ref="el => chart = el" aria-label="X: Intelligence Index; Y: Cost per Task (USD); Z: Time per Task (min)" />
    <div v-if="activeFilterBanner" id="reset-tip" @click="resetAll()">
      {{ activeFilterBanner }} · <span class="action">Click to show all and reset view</span>
    </div>
    <p v-if="failed" id="error" role="alert">Chart failed to load. Check that WebGL is enabled and refresh.</p>
  </div>
</template>

<style scoped>
.chart-stage { position: relative; width: 100%; height: 100%; }
.share-wrap { position: relative; display: inline-flex; align-items: center; }
.share-popover { position: absolute; bottom: calc(100% + 6px); left: 0; display: flex; flex-direction: column; min-width: 152px; padding: 4px; border: 1px solid #cbd5e1; border-radius: 8px; background: #fff; box-shadow: 0 8px 24px #0f172a1a; z-index: 15; }
.share-option { border: 0; background: transparent; color: #334155; font: inherit; font-size: 11.5px; text-align: left; padding: 6px 8px; border-radius: 5px; cursor: pointer; white-space: nowrap; }
.share-option:hover { background: #eff6ff; color: #1d4ed8; }
.embed-attribution { position: absolute; right: 16px; bottom: 12px; z-index: 10; font-size: 11px; color: #64748b; text-decoration: none; background: rgba(255, 255, 255, 0.85); padding: 2px 7px; border-radius: 4px; }
.embed-attribution:hover { color: #2563eb; text-decoration: underline; }
.search-overlay { position: fixed; inset: 0; z-index: 20; background: #ffffff66; display: flex; justify-content: center; align-items: flex-start; padding-top: min(14vh, 100px); }
.model-search { width: min(460px, calc(100vw - 36px)); font-size: 13px; padding: 12px; border: 1px solid #e2e8f0; border-radius: 12px; background: #fff; box-shadow: 0 16px 48px #0f172a14; transition: width 0.18s ease; }
.model-search.has-chat { width: min(560px, calc(100vw - 36px)); }
.search-input-row { position: relative; display: flex; align-items: center; }
.search-help-row { display: flex; justify-content: space-between; align-items: center; margin: 8px 2px 0; }
.search-help { margin: 0; font-size: 11px; color: #64748b; }
.clear-chat-btn { border: 0; background: none; padding: 2px 6px; font: inherit; font-size: 11px; color: #2563eb; cursor: pointer; border-radius: 4px; }
.clear-chat-btn:hover { background: #eff6ff; }
.usage-help { position: absolute; left: 18px; bottom: 14px; z-index: 10; margin: 0; max-width: calc(100vw - 36px); display: flex; flex-wrap: wrap; align-items: center; gap: 4px 6px; color: #7b8797; font-size: 11px; line-height: 1.7; }
.help-sep { opacity: 0.65; pointer-events: none; }
.view-group { display: inline-flex; align-items: center; gap: 3px; }
.help-btn { border: 1px solid transparent; background: transparent; color: inherit; font: inherit; padding: 1px 5px; border-radius: 4px; cursor: pointer; transition: all 0.15s ease; }
.help-btn:hover { background: #f1f5f9; color: #334155; border-color: #cbd5e1; }
.help-btn.active { background: #eff6ff; color: #1d4ed8; border-color: #bfdbfe; font-weight: 500; }
.update-time { position: absolute; right: 18px; bottom: 14px; z-index: 10; margin: 0; color: #7b8797; font-size: 11px; line-height: 1.7; pointer-events: none; }
@media (max-width: 1000px) { .usage-help { bottom: 36px; } }
.model-search input { box-sizing: border-box; width: 100%; padding: 10px 84px 10px 12px; background: #fff; border: 1px solid #cbd5e1; border-radius: 8px; color: #334155; font: inherit; box-shadow: 0 2px 8px #0000000a; }
.model-search input:focus { outline: 2px solid #93c5fd; outline-offset: 1px; }
.ask-ai-pill { position: absolute; right: 6px; padding: 5px 10px; border: 1px solid #bfdbfe; border-radius: 6px; background: #eff6ff; color: #1d4ed8; font: inherit; font-size: 11px; font-weight: 500; cursor: pointer; white-space: nowrap; }
.ask-ai-pill:hover:not(:disabled) { background: #dbeafe; }
.ask-ai-pill:disabled { opacity: 0.5; cursor: default; }
.search-results { margin-top: 6px; background: #fff; border: 1px solid #e2e8f0; border-radius: 8px; box-shadow: 0 8px 24px #00000014; max-height: min(320px, 45vh); overflow: auto; }
.search-summary { margin: 0; padding: 10px 12px; color: #64748b; }
.search-results ul { list-style: none; margin: 0; padding: 0; }
.search-results button { display: block; width: 100%; padding: 10px 12px; border: 0; border-top: 1px solid #f1f5f9; background: white; text-align: left; cursor: pointer; color: #334155; font: inherit; }
.search-results button.active-result, .search-results button:hover, .search-results button:focus-visible { background: #eff6ff; }
.search-results button.ask-ai-item strong { color: #1d4ed8; }
.search-results button:disabled { color: #94a3b8; cursor: default; }
.search-results strong, .search-results small { display: block; }
.result-metrics { display: flex; flex-wrap: wrap; gap: 4px 14px; margin-top: 7px; color: #64748b; font-size: 11px; font-variant-numeric: tabular-nums; }
.result-metrics b { font-weight: 500; color: #475569; }
.search-results button:disabled .result-metrics, .search-results button:disabled .result-metrics b { color: #94a3b8; }
.search-results small { margin-top: 4px; font-size: 11px; }
.chat-thread { margin-top: 8px; padding: 10px; border: 1px solid #e2e8f0; border-radius: 8px; background: #f8fafc; max-height: min(380px, 52vh); overflow-y: auto; display: flex; flex-direction: column; gap: 10px; }
.chat-msg { display: flex; flex-direction: column; gap: 3px; }
.chat-msg-user { align-items: flex-end; }
.chat-msg-assistant { align-items: flex-start; }
.chat-role { font-size: 10px; color: #64748b; padding: 0 4px; }
.chat-bubble { max-width: 92%; padding: 8px 11px; border-radius: 8px; line-height: 1.5; white-space: pre-wrap; word-break: break-word; font-size: 12.5px; }
.chat-msg-user .chat-bubble { background: #2563eb; color: #fff; border-bottom-right-radius: 2px; }
.chat-msg-assistant .chat-bubble { background: #fff; color: #1e293b; border: 1px solid #e2e8f0; border-bottom-left-radius: 2px; }
.chat-model-chip { display: inline; border: 1px solid #bfdbfe; background: #eff6ff; color: #1d4ed8; border-radius: 4px; padding: 0 4px; margin: 0 1px; font: inherit; font-size: 12px; font-weight: 500; cursor: pointer; }
.chat-model-chip:hover { background: #dbeafe; }
.chat-thinking { color: #64748b; font-style: italic; }
.chat-error { margin: 2px 0 0; padding: 8px 10px; border-radius: 6px; background: #fef2f2; border: 1px solid #fecaca; color: #b91c1c; font-size: 12px; }

#reset-tip {
  position: absolute;
  top: 16px;
  right: 18px;
  padding: 6px 12px;
  background: rgba(255, 255, 255, 0.9);
  border: 1px solid #e2e8f0;
  border-radius: 6px;
  font-size: 12px;
  color: #64748b;
  box-shadow: 0 1px 3px rgba(0, 0, 0, 0.05);
  cursor: pointer;
  user-select: none;
  backdrop-filter: blur(4px);
  transition: all 0.2s ease;
  z-index: 10;
}
#reset-tip:hover {
  background: #ffffff;
  border-color: #cbd5e1;
  color: #334155;
  box-shadow: 0 2px 6px rgba(0, 0, 0, 0.08);
}
#reset-tip .action {
  color: #2563eb;
  font-weight: 500;
}
@media (prefers-color-scheme: dark) {
  .share-popover { background: #182333; border-color: #40516a; }
  .share-option { color: #dbe5f2; }
  .share-option:hover { background: #24374e; color: #93c5fd; }
  .embed-attribution { background: rgba(16, 23, 34, 0.85); color: #a2b1c6; }
  .embed-attribution:hover { color: #93c5fd; }
  .search-overlay { background: #00000066; }
  .model-search, .search-results, .model-search input, .search-results button, #reset-tip {
    background: #182333; color: #dbe5f2; border-color: #40516a;
  }
  .search-help, .search-summary, .usage-help, .update-time, .result-metrics, .chat-role, .chat-thinking { color: #a2b1c6; }
  .help-btn:hover { background: #24374e; color: #dbe5f2; border-color: #40516a; }
  .help-btn.active { background: #1e3a5f; color: #93c5fd; border-color: #3b82f6; }
  .result-metrics b { color: #dbe5f2; }
  .search-results button.active-result, .search-results button:hover, .search-results button:focus-visible, #reset-tip:hover { background: #24374e; color: #dbe5f2; }
  .search-results button.ask-ai-item strong, .clear-chat-btn { color: #93c5fd; }
  .clear-chat-btn:hover { background: #24374e; }
  .ask-ai-pill, .chat-model-chip { background: #24374e; border-color: #3b82f6; color: #93c5fd; }
  .ask-ai-pill:hover:not(:disabled), .chat-model-chip:hover { background: #1e3a5f; }
  .chat-thread { background: #101722; border-color: #40516a; }
  .chat-msg-assistant .chat-bubble { background: #182333; color: #dbe5f2; border-color: #40516a; }
  .chat-error { background: #3b181e; border-color: #7f1d1d; color: #fca5a5; }
  .search-results button:disabled, .search-results button:disabled .result-metrics, .search-results button:disabled .result-metrics b { color: #8595aa; }
  #reset-tip .action { color: #93c5fd; }
}
</style>
