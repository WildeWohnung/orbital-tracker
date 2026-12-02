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
  STORAGE_KEY,
  getEarthModel,
  normalizeEarthPrefs,
  effectiveOverlayState,
  effectiveLighting,
} from './earth-model-config.js';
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
  const lightingToggle = $('toggle-earth-lighting');

  const prefs = normalizeEarthPrefs(initialPrefs);
  let baseLayer = initialBaseLayer;
  let overlayLayer = null;
  let switchToken = 0;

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
    if (lightingToggle) lightingToggle.checked = effectiveLighting(model, prefs);
  }

  function applySceneAppearance(model) {
    viewer.scene.globe.baseColor = Color.fromCssColorString(model.baseColor);
    viewer.scene.globe.enableLighting = effectiveLighting(model, prefs);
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
    if (token !== switchToken) return;
    const nextOv = new ImageryLayer(provider);
    const baseIdx = baseLayer ? viewer.imageryLayers.indexOf(baseLayer) : -1;
    viewer.imageryLayers.add(nextOv, baseIdx >= 0 ? baseIdx + 1 : 0);
    overlayLayer = nextOv;
  }

  async function setModel(id) {
    const model = getEarthModel(id);
    prefs.id = model.id;
    saveEarthPrefs(prefs);
    syncUi();
    applySceneAppearance(model);
    track('use/earth-model');

    const token = ++switchToken;
    removeOverlayLayer();

    const provider = await createArcGisProvider(model.url, model);
    if (token !== switchToken) return;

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

    await mountOverlay(model, token);
  }

  async function setOverlay(on) {
    const model = getEarthModel(prefs.id);
    if (!model.overlay) return;
    prefs[model.overlay.prefKey] = Boolean(on);
    saveEarthPrefs(prefs);
    syncUi();

    const token = ++switchToken;
    await mountOverlay(model, token);
  }

  function setLighting(on) {
    const model = getEarthModel(prefs.id);
    const key = model.lightingGroup === 'satellite' ? 'satLighting' : 'mapLighting';
    prefs[key] = Boolean(on);
    saveEarthPrefs(prefs);
    syncUi();
    viewer.scene.globe.enableLighting = Boolean(on);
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

  lightingToggle?.addEventListener('change', () => {
    setLighting(lightingToggle.checked);
  });

  const initialModel = getEarthModel(prefs.id);
  syncUi();
  applySceneAppearance(initialModel);
  const initOv = effectiveOverlayState(initialModel, prefs);
  if (initOv.supported && initOv.checked) {
    void mountOverlay(initialModel, ++switchToken);
  }

  return {
    setModel,
    setOverlay,
    setLighting,
    getState: () => ({
      id: prefs.id,
      lighting: viewer.scene.globe.enableLighting,
      overlayActive: !!overlayLayer,
      models: EARTH_MODELS.map((m) => m.id),
    }),
  };
}
