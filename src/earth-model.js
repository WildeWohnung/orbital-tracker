// earth-model.js — Cesium basemap switcher, border/label overlay, and lighting control.

import {
  ImageryLayer,
  ArcGisMapServerImageryProvider,
  UrlTemplateImageryProvider,
  DiscardMissingTileImagePolicy,
  Cartesian2,
  Credit,
  Color,
} from 'cesium';
import {
  EARTH_MODELS,
  BORDERS_OVERLAY,
  STORAGE_KEY,
  getEarthModel,
  normalizeEarthPrefs,
  effectiveOverlayState,
  effectiveLighting,
  shouldShowTopBorders,
  useBrowserRecommendedResolutionFor,
  effectivePixelRatio,
  formatPixelRatio,
} from './earth-model-config.js';
import { initEarthGaiaSky } from './earth-sky.js';
import { track } from './analytics.js';
import { esc } from './esc.js';

function createFallbackProvider(url, { maxLevel, credit, missingTileCheck }) {
  const opts = {
    url: `${url}/tile/{z}/{y}/{x}`,
    maximumLevel: maxLevel,
    credit: new Credit(credit),
  };
  if (missingTileCheck) {
    opts.tileDiscardPolicy = new DiscardMissingTileImagePolicy({
      missingImageUrl: `${url}/tile/19/0/0`,
      pixelsToCheck: [
        new Cartesian2(0, 0),
        new Cartesian2(200, 20),
        new Cartesian2(20, 200),
        new Cartesian2(80, 110),
        new Cartesian2(160, 130),
      ],
      disableCheckIfAllPixelsAreTransparent: true,
    });
  }
  return new UrlTemplateImageryProvider(opts);
}

function createArcGisProvider(url, opts) {
  return ArcGisMapServerImageryProvider.fromUrl(url, {
    enablePickFeatures: false,
  }).catch(() => createFallbackProvider(url, opts));
}

function loadEarthPrefs() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    return normalizeEarthPrefs(raw ? JSON.parse(raw) : null);
  } catch {
    return normalizeEarthPrefs(null);
  }
}

function saveEarthPrefs(prefs) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(prefs));
  } catch {
    /* ignore storage errors */
  }
}

/** Create the initial Cesium base layer from persisted Earth model preferences. */
export function createInitialEarthLayer() {
  const prefs = loadEarthPrefs();
  const model = getEarthModel(prefs.id);
  const baseLayer = ImageryLayer.fromProviderAsync(createArcGisProvider(model.url, model));
  return { prefs, model, baseLayer };
}

/** Initialize the Earth Model control panel section and layer switching logic. */
export function initEarthModel({ viewer, initialBaseLayer, initialPrefs }) {
  const $ = (id) => document.getElementById(id);
  const styleList = $('earth-style-list');
  const activeLabel = $('earth-active-label');
  const labelsRow = $('earth-labels-row');
  const labelsToggle = $('toggle-earth-labels');
  const labelsText = $('earth-labels-text');
  const bordersAboveToggle = $('toggle-earth-borders-above');
  const lightingToggle = $('toggle-earth-lighting');
  const gaiaSkyToggle = $('toggle-earth-gaia-sky');
  const gaiaStarsRow = $('earth-gaia-stars-row');
  const gaiaStarsToggle = $('toggle-earth-gaia-stars');
  const hiDpiToggle = $('toggle-earth-hidpi');
  const hiDpiRatioEl = $('earth-hidpi-ratio');

  const prefs = normalizeEarthPrefs(initialPrefs);
  const gaiaSky = initEarthGaiaSky(viewer);
  let baseLayer = initialBaseLayer;
  let overlayLayer = null;
  let baseSwitchToken = 0;
  let overlaySwitchToken = 0;
  let imageryActive = false;
  let topBordersLayer = null;
  let topBordersToken = 0;
  let batterySaver = false;
  const topBordersListeners = new Set();

  viewer.imageryLayers.layerAdded.addEventListener((layer) => {
    if (topBordersLayer && layer !== topBordersLayer && viewer.imageryLayers.contains(topBordersLayer)) {
      viewer.imageryLayers.raiseToTop(topBordersLayer);
    }
  });

  if (styleList) {
    styleList.innerHTML = EARTH_MODELS.map((m) => `
      <button type="button" class="earth-style-btn" data-earth-id="${esc(m.id)}" aria-pressed="false">
        <span class="earth-swatch" style="background:${m.swatch}" aria-hidden="true"></span>
        <span class="earth-style-copy">
          <span class="earth-style-name">${esc(m.name)}</span>
          <span class="earth-style-sub">${esc(m.subtitle)}</span>
        </span>
      </button>
    `).join('');
  }

  function syncHiDpiRatio() {
    if (!hiDpiRatioEl) return;
    if (batterySaver) {
      hiDpiRatioEl.textContent = '0.85× eco';
      return;
    }
    const dpr = typeof window !== 'undefined' ? window.devicePixelRatio : 1;
    hiDpiRatioEl.textContent = formatPixelRatio(effectivePixelRatio(prefs.nativeResolution, dpr));
  }

  function applyViewerResolution() {
    const useBrowserRec = batterySaver ? true : useBrowserRecommendedResolutionFor(prefs.nativeResolution);
    if (viewer.useBrowserRecommendedResolution !== useBrowserRec) {
      viewer.useBrowserRecommendedResolution = useBrowserRec;
      viewer.resize();
      viewer.scene.requestRender();
    }
  }

  function syncUi() {
    const model = getEarthModel(prefs.id);
    if (styleList) {
      for (const btn of styleList.querySelectorAll('.earth-style-btn')) {
        const active = btn.dataset.earthId === model.id;
        btn.classList.toggle('active', active);
        btn.setAttribute('aria-pressed', String(active));
      }
    }
    if (activeLabel) activeLabel.textContent = model.name;

    const ov = effectiveOverlayState(model, prefs);
    if (labelsToggle) {
      labelsToggle.checked = ov.checked;
      labelsToggle.disabled = !ov.supported;
    }
    if (labelsText) labelsText.textContent = ov.label;
    if (labelsRow) labelsRow.classList.toggle('disabled', !ov.supported);
    if (bordersAboveToggle) bordersAboveToggle.checked = Boolean(prefs.bordersAboveImagery);
    if (lightingToggle) lightingToggle.checked = effectiveLighting(model, prefs);
    if (gaiaSkyToggle) gaiaSkyToggle.checked = Boolean(prefs.gaiaSky);
    if (gaiaStarsToggle) {
      gaiaStarsToggle.checked = Boolean(prefs.gaiaStars);
      gaiaStarsToggle.disabled = !prefs.gaiaSky;
    }
    if (gaiaStarsRow) gaiaStarsRow.classList.toggle('disabled', !prefs.gaiaSky);
    if (hiDpiToggle) {
      hiDpiToggle.checked = Boolean(prefs.nativeResolution);
      hiDpiToggle.disabled = batterySaver;
    }
    syncHiDpiRatio();
  }

  function applySceneAppearance(model) {
    viewer.scene.globe.baseColor = Color.fromCssColorString(model.baseColor);
    viewer.scene.globe.enableLighting = effectiveLighting(model, prefs);
    viewer.scene.requestRender();
  }

  function syncBaseOverlayVisibility() {
    if (overlayLayer) overlayLayer.show = !topBordersLayer;
  }

  function removeOverlayLayer() {
    if (!overlayLayer) return;
    try {
      viewer.imageryLayers.remove(overlayLayer, true);
    } catch {
      /* ignore if already removed */
    }
    overlayLayer = null;
  }

  async function mountOverlay(model, token) {
    removeOverlayLayer();
    const ov = effectiveOverlayState(model, prefs);
    if (!ov.supported || !ov.checked) return;
    const provider = await createArcGisProvider(model.overlay.url, model.overlay);
    if (token !== overlaySwitchToken) return;
    const nextOv = new ImageryLayer(provider);
    const baseIdx = baseLayer ? viewer.imageryLayers.indexOf(baseLayer) : -1;
    viewer.imageryLayers.add(nextOv, baseIdx >= 0 ? baseIdx + 1 : 0);
    overlayLayer = nextOv;
    syncBaseOverlayVisibility();
    viewer.scene.requestRender();
  }

  function removeTopBordersLayer() {
    if (!topBordersLayer) return;
    try {
      viewer.imageryLayers.remove(topBordersLayer, true);
    } catch {
      /* ignore if already removed */
    }
    topBordersLayer = null;
    syncBaseOverlayVisibility();
  }

  async function syncTopBorders() {
    if (!shouldShowTopBorders(prefs, imageryActive)) {
      topBordersToken++;
      removeTopBordersLayer();
      return;
    }
    if (topBordersLayer && viewer.imageryLayers.contains(topBordersLayer)) {
      viewer.imageryLayers.raiseToTop(topBordersLayer);
      syncBaseOverlayVisibility();
      return;
    }
    const token = ++topBordersToken;
    const provider = await createArcGisProvider(BORDERS_OVERLAY.url, BORDERS_OVERLAY);
    if (token !== topBordersToken) return;
    if (!shouldShowTopBorders(prefs, imageryActive)) return;
    removeTopBordersLayer();
    const nextTop = new ImageryLayer(provider);
    viewer.imageryLayers.add(nextTop);
    viewer.imageryLayers.raiseToTop(nextTop);
    topBordersLayer = nextTop;
    syncBaseOverlayVisibility();
    viewer.scene.requestRender();
  }

  async function setModel(id) {
    const model = getEarthModel(id);
    prefs.id = model.id;
    saveEarthPrefs(prefs);
    syncUi();
    applySceneAppearance(model);
    track('use/earth-model');

    const baseToken = ++baseSwitchToken;
    overlaySwitchToken++;
    removeOverlayLayer();

    const provider = await createArcGisProvider(model.url, model);
    if (baseToken !== baseSwitchToken) return;

    const prevBase = baseLayer;
    const nextBase = new ImageryLayer(provider);
    viewer.imageryLayers.add(nextBase, 0);
    if (prevBase && prevBase !== nextBase) {
      try {
        viewer.imageryLayers.remove(prevBase, true);
      } catch {
        /* ignore if already removed */
      }
    }
    baseLayer = nextBase;

    await mountOverlay(model, ++overlaySwitchToken);
    viewer.scene.requestRender();
  }

  async function setOverlay(on) {
    const model = getEarthModel(prefs.id);
    if (!model.overlay) return;
    prefs[model.overlay.prefKey] = Boolean(on);
    saveEarthPrefs(prefs);
    syncUi();

    const token = ++overlaySwitchToken;
    await mountOverlay(model, token);
    viewer.scene.requestRender();
  }

  function setLighting(on) {
    const model = getEarthModel(prefs.id);
    const key = model.lightingGroup === 'satellite' ? 'satLighting' : 'mapLighting';
    prefs[key] = Boolean(on);
    saveEarthPrefs(prefs);
    syncUi();
    viewer.scene.globe.enableLighting = Boolean(on);
    viewer.scene.requestRender();
  }

  async function setBordersAboveImagery(on) {
    prefs.bordersAboveImagery = Boolean(on);
    saveEarthPrefs(prefs);
    syncUi();
    for (const fn of topBordersListeners) fn(prefs.bordersAboveImagery);
    track('use/earth-borders-above-imagery');
    await syncTopBorders();
    viewer.scene.requestRender();
  }

  async function setImageryActive(active) {
    imageryActive = Boolean(active);
    await syncTopBorders();
  }

  function setGaiaSky(on) {
    prefs.gaiaSky = Boolean(on);
    saveEarthPrefs(prefs);
    syncUi();
    gaiaSky.setEnabled(prefs.gaiaSky);
    track('use/earth-gaia-sky');
  }

  function setGaiaStars(on) {
    prefs.gaiaStars = Boolean(on);
    saveEarthPrefs(prefs);
    syncUi();
    gaiaSky.setStarsEnabled(prefs.gaiaStars);
    track('use/earth-gaia-stars');
  }

  function setNativeResolution(on) {
    prefs.nativeResolution = Boolean(on);
    saveEarthPrefs(prefs);
    applyViewerResolution();
    syncUi();
    viewer.scene.requestRender();
    track('use/earth-native-resolution');
  }

  function setBatterySaver(on) {
    batterySaver = Boolean(on);
    applyViewerResolution();
    syncUi();
    viewer.scene.requestRender();
  }

  function onBordersAboveImageryChange(fn) {
    topBordersListeners.add(fn);
    return () => topBordersListeners.delete(fn);
  }

  styleList?.addEventListener('click', (e) => {
    const btn = e.target.closest('.earth-style-btn');
    if (!btn) return;
    const id = btn.dataset.earthId;
    if (id && id !== prefs.id) void setModel(id);
  });

  labelsToggle?.addEventListener('change', () => {
    void setOverlay(labelsToggle.checked);
  });

  bordersAboveToggle?.addEventListener('change', () => {
    void setBordersAboveImagery(bordersAboveToggle.checked);
  });

  lightingToggle?.addEventListener('change', () => {
    setLighting(lightingToggle.checked);
  });

  gaiaSkyToggle?.addEventListener('change', () => {
    setGaiaSky(gaiaSkyToggle.checked);
  });

  gaiaStarsToggle?.addEventListener('change', () => {
    setGaiaStars(gaiaStarsToggle.checked);
  });

  hiDpiToggle?.addEventListener('change', () => {
    setNativeResolution(hiDpiToggle.checked);
  });

  window.addEventListener('resize', syncHiDpiRatio);

  const initialModel = getEarthModel(prefs.id);
  syncUi();
  applySceneAppearance(initialModel);
  applyViewerResolution();
  gaiaSky.setStarsEnabled(prefs.gaiaStars);
  if (prefs.gaiaSky) gaiaSky.setEnabled(true);
  const initOv = effectiveOverlayState(initialModel, prefs);
  if (initOv.supported && initOv.checked) {
    void mountOverlay(initialModel, ++overlaySwitchToken);
  }

  return {
    setModel,
    setOverlay,
    setLighting,
    setBordersAboveImagery,
    setGaiaSky,
    setGaiaStars,
    setNativeResolution,
    setBatterySaver,
    setImageryActive,
    onBordersAboveImageryChange,
    getState: () => ({
      id: prefs.id,
      lighting: viewer.scene.globe.enableLighting,
      overlayActive: !!overlayLayer,
      bordersAboveImagery: Boolean(prefs.bordersAboveImagery),
      topBordersActive: !!topBordersLayer,
      gaiaSky: gaiaSky.getState(),
      nativeResolution: Boolean(prefs.nativeResolution),
      useBrowserRecommendedResolution: Boolean(viewer.useBrowserRecommendedResolution),
      models: EARTH_MODELS.map((m) => m.id),
    }),
  };
}
