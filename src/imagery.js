// imagery.js — live & recent satellite imagery browser, per-satellite preview
// panel, 3D globe draping (NASA GIBS WMTS, EUMETSAT WMS, STAC scene footprints),
// floating overlay HUD, and high-res lightbox modal.

import {
  UrlTemplateImageryProvider,
  WebMercatorTilingScheme,
  WebMapServiceImageryProvider,
  SingleTileImageryProvider,
  RequestScheduler,
  Math as CesiumMath,
  Rectangle,
  Credit,
  Color,
  Cartesian3,
  Cartographic,
  JulianDate,
} from 'cesium';
import * as satellite from 'satellite.js';
import { esc } from './esc.js';
import { bboxDimensionsKm } from './map-scale-math.js';
import {
  computePaddedFlyBbox,
  geoTargetLonLat,
  shouldFlyToGeoOverlay,
  GEO_OVERLAY_ALT_M,
} from './camera-math.js';
import {
  IMAGERY_CATALOG,
  resolveImagerySpec,
  defaultGeoVariantIndex,
  utcDateString,
  defaultGibsDate,
  formatRelativeAge,
  formatCaptureTime,
  parseEumetsatLayerTimes,
  computeSubSatBbox,
  gibsWmtsUrl,
  gibsWmsPreviewUrl,
  eumetsatWmsPreviewUrl,
  noaaStarFullDiskUrl,
  withCacheBust,
  parseRealEarthTimestamp,
  realEarthTimesUrl,
  realEarthTileUrl,
  realEarthPreviewUrl,
  mpcMosaicTileUrl,
  bboxIntersectsAny,
  computeOverviewCanvasSize,
  projectBboxToCanvasRect,
  unionBboxes,
  filterLatestBurst,
  stacEndpointFor,
  stacGetSearchUrl,
  normalizeStacItem,
} from './imagery-sources.js';

const CACHE_TTL_MS = 10 * 60_000;
const LIVE_TIME_CACHE_TTL_MS = 2 * 60_000;

const HIRES_BLOCKED_PANEL_MSG =
  '⚠ High-res zoom tiles from planetarycomputer.microsoft.com appear blocked (e.g. Firefox Enhanced Tracking Protection or a privacy/ad blocker). Showing overview imagery instead — allow planetarycomputer.microsoft.com or turn off Enhanced Tracking Protection for this site to sharpen resolution when zooming in.';
const HIRES_BLOCKED_HUD_MSG =
  '⚠ Overview only — high-res zoom blocked (check Firefox Tracking Protection / ad blocker)';
const HIRES_BLOCKED_TITLE =
  'Allow planetarycomputer.microsoft.com or disable Enhanced Tracking Protection for this site for full zoom resolution.';

let emptyTileCanvas = null;
function getEmptyTileCanvas() {
  if (!emptyTileCanvas) {
    emptyTileCanvas = document.createElement('canvas');
    emptyTileCanvas.width = 1;
    emptyTileCanvas.height = 1;
  }
  return emptyTileCanvas;
}

export function initImagery({
  viewer,
  getCatalog,
  selectByIndex,
  flyToSat,
  setLegendOpen,
  holdAutoFollow,
  disableAutoFollow,
  camera,
  openModal,
  closeModal,
  toast,
}) {
  const $ = (id) => document.getElementById(id);

  // Planetary Computer supports HTTP/2 multiplexing; raise Cesium's per-host limit from default.
  RequestScheduler.requestsByServer['planetarycomputer.microsoft.com:443'] = 24;

  // 10-minute in-memory caches (never bulk-fetch STAC on boot)
  const stacCache = new Map();
  const mosaicCache = new Map();
  const headAgeCache = new Map();
  const gibsTimeCache = new Map();
  const realEarthTimeCache = new Map();
  const realEarthInflight = new Map();
  let eumetsatTimesCache = null;
  let eumetsatCapInflight = null;

  // Panel selection state
  let panelToken = 0;
  let activeSat = null;
  let activeSatrec = null;
  let activeSpec = null;
  let panelState = {
    dateMode: 'default',     // 'default' | 'today' | 'yesterday'
    previewScope: 'global',  // 'global' | 'nadir'
    variantIdx: 0,
    scenes: [],
    selectedSceneIdx: 0,
    captureIso: null,
    loading: false,
    error: '',
  };

  // Active 3D globe overlay state (intentionally survives deselecting a sat)
  let overlayToken = 0;
  let activeOverlay = null; // { key, spec, label, sublabel, layer, footprintEntity, opacity, dateMode, variantIdx, scene }
  let overlayOpacity = 0.85;
  let cacheBust = 0;

  // Lightbox context
  let modalContext = null;

  // ------------------------------------------------------- helpers ----

  function currentDateStr(spec, mode) {
    if (spec.useDefaultDate) return 'default';
    if (mode === 'today') return utcDateString(Date.now(), 0);
    if (mode === 'yesterday') return utcDateString(Date.now(), -1);
    return defaultGibsDate(Date.now());
  }

  function effectiveDateMode(spec, mode) {
    if (spec.useDefaultDate) return 'default';
    if (mode === 'today' || mode === 'yesterday') return mode;
    return new Date().getUTCHours() < 14 ? 'yesterday' : 'today';
  }

  function currentVariant(spec, idx = 0) {
    if (!spec?.variants?.length) return null;
    return spec.variants[idx] || spec.variants[0];
  }

  function subSatCoords(satrec) {
    if (!satrec) return null;
    try {
      const date = JulianDate.toDate(viewer.clock.currentTime);
      const pv = satellite.propagate(satrec, date);
      if (!pv?.position) return null;
      const gmst = satellite.gstime(date);
      const geo = satellite.eciToGeodetic(pv.position, gmst);
      return {
        lat: satellite.degreesLat(geo.latitude),
        lon: satellite.degreesLong(geo.longitude),
      };
    } catch {
      return null;
    }
  }

  function previewUrlForSpec(spec, state, size = 'panel') {
    const large = size === 'modal';
    if (spec.kind === 'noaa-goes') {
      return withCacheBust(noaaStarFullDiskUrl(spec.noaaCode, large ? 1808 : 678), cacheBust);
    }
    if (spec.kind === 'eumetsat-wms') {
      const v = currentVariant(spec, state.variantIdx);
      const dim = large ? 1200 : 640;
      const timeIso = state.captureIso || eumetsatTimesCache?.map?.[v.layer] || '';
      const url = eumetsatWmsPreviewUrl(v.layer, spec.bbox, dim, dim, timeIso);
      return (!timeIso && cacheBust) ? withCacheBust(url, cacheBust) : url;
    }
    if (spec.kind === 'gibs-geo') {
      const v = currentVariant(spec, state.variantIdx);
      if (v?.realEarthProduct) {
        return withCacheBust(
          realEarthPreviewUrl(
            v.realEarthProduct,
            spec.previewCenter?.[0] ?? 0,
            spec.previewCenter?.[1] ?? 140,
            large ? 3 : 2,
            large ? 1024 : 512,
            large ? 1024 : 512,
          ),
          cacheBust,
        );
      }
      const dim = large ? 1024 : 600;
      return withCacheBust(gibsWmsPreviewUrl(v.layer, 'default', spec.wmsBbox, dim, dim, v.wmsFormat || 'image/png'), cacheBust);
    }
    if (spec.kind === 'gibs-daily') {
      const dateStr = currentDateStr(spec, state.dateMode);
      if (state.previewScope === 'nadir' && activeSatrec) {
        const pos = subSatCoords(activeSatrec);
        if (pos) {
          const bbox = computeSubSatBbox(pos.lat, pos.lon, 35);
          const dim = large ? 1024 : 560;
          return withCacheBust(gibsWmsPreviewUrl(spec.gibsLayer, dateStr, bbox, dim, dim, 'image/jpeg'), cacheBust);
        }
      }
      return withCacheBust(
        gibsWmsPreviewUrl(
          spec.gibsLayer,
          dateStr,
          [-78, -180, 78, 180],
          large ? 1280 : 640,
          large ? 640 : 320,
          'image/jpeg',
        ),
        cacheBust,
      );
    }
    if (spec.kind === 'stac') {
      const scene = state.scenes[state.selectedSceneIdx];
      return scene ? (large ? scene.fullUrl : scene.previewUrl) : '';
    }
    return '';
  }

  function fallbackPreviewUrlForSpec(spec, state, size = 'panel') {
    if (spec?.kind === 'gibs-geo') {
      const v = currentVariant(spec, state.variantIdx);
      if (v?.realEarthProduct && v.layer && spec.wmsBbox) {
        const dim = size === 'modal' ? 1024 : 600;
        return withCacheBust(gibsWmsPreviewUrl(v.layer, 'default', spec.wmsBbox, dim, dim, v.wmsFormat || 'image/png'), cacheBust);
      }
    }
    return '';
  }

  function overlayKeyFor(spec, opts = {}) {
    if (spec.kind === 'stac' && opts.mosaicAll) return `${spec.id}:mosaic:${opts.scenes?.[0]?.datetime || ''}`;
    if (spec.kind === 'stac' && opts.scene) return `${spec.id}:scene:${opts.scene.id}`;
    if (spec.kind === 'stac' && spec.globeOverlay) return `${spec.id}:globe`;
    const vIdx = opts.variantIdx ?? 0;
    return `${spec.id}:v${vIdx}`;
  }

  function isOverlayActive(key) {
    return activeOverlay?.key === key;
  }

  function isSpecGlobed(spec) {
    if (!activeOverlay) return false;
    return activeOverlay.spec.id === spec.id;
  }

  // --------------------------------------------------- network fetches ----

  async function fetchNoaaFreshness(url, force = false) {
    const cached = headAgeCache.get(url);
    if (!force && cached && Date.now() - cached.ts < LIVE_TIME_CACHE_TTL_MS) return cached.lastModifiedMs;
    try {
      const res = await fetch(url, { method: 'HEAD', credentials: 'omit', signal: AbortSignal.timeout(8000) });
      if (!res.ok) return null;
      const lm = res.headers.get('last-modified');
      const ms = lm ? Date.parse(lm) : NaN;
      if (!Number.isFinite(ms)) return null;
      headAgeCache.set(url, { ts: Date.now(), lastModifiedMs: ms });
      return ms;
    } catch {
      return null;
    }
  }

  async function fetchGibsActualTime(layer, matrixSet, ext, dateStr = 'default', force = false) {
    const key = `${layer}:${dateStr}:${matrixSet}`;
    const cached = gibsTimeCache.get(key);
    if (!force && cached && Date.now() - cached.ts < LIVE_TIME_CACHE_TTL_MS) return cached.iso;
    try {
      const base = `https://gibs.earthdata.nasa.gov/wmts/epsg3857/best/${encodeURIComponent(layer)}/default/${encodeURIComponent(dateStr)}/${encodeURIComponent(matrixSet)}/0/0/0.${ext}`;
      const url = force ? withCacheBust(base, Date.now()) : base;
      const res = await fetch(url, { method: 'HEAD', credentials: 'omit', signal: AbortSignal.timeout(8000) });
      if (!res.ok) return null;
      const iso = res.headers.get('layer-time-actual') || '';
      if (!Number.isFinite(Date.parse(iso))) return null;
      gibsTimeCache.set(key, { ts: Date.now(), iso });
      return iso;
    } catch {
      return null;
    }
  }

  async function fetchRealEarthLatestTime(product, force = false) {
    if (!product) return null;
    const cached = realEarthTimeCache.get(product);
    if (!force && cached && Date.now() - cached.ts < LIVE_TIME_CACHE_TTL_MS) return cached.parsed;
    if (!force && realEarthInflight.has(product)) return realEarthInflight.get(product);
    const p = (async () => {
      try {
        const url = withCacheBust(realEarthTimesUrl(product), force ? Date.now() : 0);
        const res = await fetch(url, { credentials: 'omit', signal: AbortSignal.timeout(6000) });
        if (!res.ok) return null;
        const data = await res.json();
        const list = data?.[product];
        if (!Array.isArray(list) || !list.length) return null;
        let parsed = null;
        for (let i = list.length - 1; i >= 0; i--) {
          parsed = parseRealEarthTimestamp(list[i]);
          if (parsed) break;
        }
        if (!parsed) return null;
        realEarthTimeCache.set(product, { ts: Date.now(), parsed });
        return parsed;
      } catch {
        return null;
      } finally {
        realEarthInflight.delete(product);
      }
    })();
    realEarthInflight.set(product, p);
    return p;
  }

  async function fetchEumetsatLayerTime(layer, force = false) {
    if (!force && eumetsatTimesCache && Date.now() - eumetsatTimesCache.ts < LIVE_TIME_CACHE_TTL_MS) {
      return eumetsatTimesCache.map[layer] || null;
    }
    if (!force && eumetsatCapInflight) {
      const map = await eumetsatCapInflight;
      return map?.[layer] || null;
    }
    // Never append &_t= to GetCapabilities: EUMETSAT's edge cache answers in ~280 ms,
    // whereas cache-busted origin hits take >9 s and time out. Use fetch `cache: 'no-cache'`
    // when force-refreshing instead.
    const url = 'https://view.eumetsat.int/geoserver/wms?service=WMS&request=GetCapabilities';
    const capPromise = (async () => {
      try {
        const res = await fetch(url, {
          credentials: 'omit',
          cache: force ? 'no-cache' : 'default',
          signal: AbortSignal.timeout(10_000),
        });
        if (!res.ok) return null;
        const xml = await res.text();
        const map = parseEumetsatLayerTimes(xml);
        eumetsatTimesCache = { ts: Date.now(), map };
        return map;
      } catch {
        return null;
      } finally {
        if (eumetsatCapInflight === capPromise) eumetsatCapInflight = null;
      }
    })();
    eumetsatCapInflight = capPromise;
    const map = await capPromise;
    return map?.[layer] || null;
  }

  async function resolveLiveTimestamp(spec, { variantIdx = 0, dateMode = 'default', force = false } = {}) {
    if (!spec) return null;
    if (spec.kind === 'noaa-goes') {
      const ms = await fetchNoaaFreshness(noaaStarFullDiskUrl(spec.noaaCode, 678), force);
      return ms ? new Date(ms).toISOString() : null;
    }
    if (spec.kind === 'gibs-geo') {
      const v = currentVariant(spec, variantIdx);
      if (!v) return null;
      if (v.realEarthProduct) {
        const reTime = await fetchRealEarthLatestTime(v.realEarthProduct, force);
        if (reTime) return reTime.iso;
      }
      return fetchGibsActualTime(v.layer, v.matrixSet, v.ext, 'default', force);
    }
    if (spec.kind === 'eumetsat-wms') {
      const v = currentVariant(spec, variantIdx);
      return v ? fetchEumetsatLayerTime(v.layer, force) : null;
    }
    if (spec.kind === 'gibs-daily') {
      if (!spec.useDefaultDate) {
        return `${currentDateStr(spec, dateMode)}T00:00:00Z`;
      }
      return fetchGibsActualTime(spec.gibsLayer, spec.matrixSet, spec.ext, 'default', force);
    }
    if (spec.kind === 'stac' && spec.globeOverlay?.type === 'eumetsat-wms') {
      return fetchEumetsatLayerTime(spec.globeOverlay.layer, force);
    }
    return null;
  }

  async function postStacSearch(endpoint, body) {
    const res = await fetch(endpoint, {
      method: 'POST',
      credentials: 'omit',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(12_000),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    return Array.isArray(data?.features) ? data.features : [];
  }

  async function getStacSearch(endpoint, params) {
    const url = stacGetSearchUrl(endpoint, params);
    const res = await fetch(url, {
      credentials: 'omit',
      signal: AbortSignal.timeout(12_000),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    return Array.isArray(data?.features) ? data.features : [];
  }

  async function queryEarthSearchSentinel2(spec) {
    const esEndpoint = stacEndpointFor('earthsearch-s2');
    const platform = String(spec.platform || '').toLowerCase();
    const headFeatures = await getStacSearch(esEndpoint, {
      collections: [spec.collection],
      limit: 1,
      sortby: '-properties.datetime',
      query: { platform: { eq: platform } },
    });
    const latestDt = headFeatures[0]?.properties?.datetime;
    if (!latestDt) return [];
    const ms = Date.parse(latestDt);
    const datetimeWindow = Number.isFinite(ms)
      ? `${new Date(ms - 10 * 60_000).toISOString()}/${new Date(ms + 60_000).toISOString()}`
      : latestDt;
    const allFeatures = await getStacSearch(esEndpoint, {
      collections: [spec.collection],
      limit: 100,
      datetime: datetimeWindow,
      query: { platform: { eq: platform } },
    });
    const items = allFeatures.map((f) => normalizeStacItem(f, 'earthsearch-s2')).filter(Boolean);
    items.sort((a, b) => (b.centerLat - a.centerLat) || (a.centerLon - b.centerLon));
    return items;
  }

  async function queryStac(spec, withCloudFilter = true) {
    const endpoint = stacEndpointFor(spec.stacProvider);
    if (!endpoint) throw new Error('Unknown STAC provider');

    if (spec.fetchAllLatestTimestamp && spec.stacProvider === 'mpc-s2') {
      try {
        const headFeatures = await getStacSearch(endpoint, {
          collections: [spec.collection],
          limit: 1,
          sortby: '-properties.datetime',
          query: { platform: { eq: spec.platform } },
          fields: '-assets,-links,-stac_extensions,+id,+properties.datetime',
        });
        const latestDt = headFeatures[0]?.properties?.datetime;
        if (!latestDt) return [];

        const allFeatures = await getStacSearch(endpoint, {
          collections: [spec.collection],
          limit: 200,
          datetime: latestDt,
          query: { platform: { eq: spec.platform } },
          fields: '-assets,-links,-stac_extensions,+id,+bbox,+properties.datetime,+properties.platform,+properties.eo:cloud_cover,+properties.s2:mgrs_tile,+properties.s2:nodata_pixel_percentage',
        });
        const items = allFeatures.map((f) => normalizeStacItem(f, spec.stacProvider)).filter(Boolean);
        items.sort((a, b) => (b.centerLat - a.centerLat) || (a.centerLon - b.centerLon));
        return items;
      } catch (mpcErr) {
        try {
          const fallbackItems = await queryEarthSearchSentinel2(spec);
          if (fallbackItems.length) return fallbackItems;
        } catch { /* fall through to primary error */ }
        throw mpcErr;
      }
    }

    if (spec.stacProvider === 'mpc-landsat') {
      const query = { platform: { eq: spec.platform } };
      if (withCloudFilter && Number.isFinite(spec.maxCloud)) {
        query['eo:cloud_cover'] = { lte: spec.maxCloud };
      }
      const features = await getStacSearch(endpoint, {
        collections: [spec.collection],
        limit: 12,
        sortby: '-properties.datetime',
        query,
        fields: '-assets,-links,-stac_extensions,+id,+bbox,+properties.datetime,+properties.platform,+properties.eo:cloud_cover',
      });
      return features.map((f) => normalizeStacItem(f, spec.stacProvider)).filter(Boolean);
    }

    const body = {
      collections: [spec.collection],
      limit: spec.fetchLatestBurst ? 25 : 12,
      sortby: [{ field: 'properties.datetime', direction: 'desc' }],
    };

    if (spec.stacProvider === 'cdse-s1' || spec.stacProvider === 'cdse-s3') {
      body.filter = { op: '=', args: [{ property: 'platform' }, spec.platform] };
      body['filter-lang'] = 'cql2-json';
    } else {
      const query = { platform: { eq: spec.platform } };
      if (withCloudFilter && Number.isFinite(spec.maxCloud)) {
        query['eo:cloud_cover'] = { lte: spec.maxCloud };
      }
      body.query = query;
    }

    const features = await postStacSearch(endpoint, body);
    const items = features.map((f) => normalizeStacItem(f, spec.stacProvider)).filter(Boolean);
    return spec.fetchLatestBurst ? filterLatestBurst(items, 10 * 60_000) : items;
  }

  async function registerMpcMosaic(spec, datetime, force = false) {
    const key = `${spec.collection}:${spec.platform}:${datetime}`;
    const cached = mosaicCache.get(key);
    if (!force && cached && Date.now() - cached.ts < CACHE_TTL_MS) return cached.searchId;

    const res = await fetch('https://planetarycomputer.microsoft.com/api/data/v1/mosaic/register', {
      method: 'POST',
      credentials: 'omit',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        collections: [spec.collection],
        datetime,
        query: { platform: { eq: spec.platform } },
      }),
      signal: AbortSignal.timeout(12_000),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    const searchId = data?.searchid;
    if (!searchId) throw new Error('Missing mosaic searchid');
    mosaicCache.set(key, { ts: Date.now(), searchId });
    return searchId;
  }

  async function fetchRecentScenes(spec, force = false) {
    const key = `${spec.id}:${spec.platform}`;
    const cached = stacCache.get(key);
    if (!force && cached && Date.now() - cached.ts < CACHE_TTL_MS) {
      return cached.items;
    }

    const useCloud = !spec.fetchAllLatestTimestamp && Number.isFinite(spec.maxCloud);
    let items = await queryStac(spec, useCloud);
    if (useCloud && items.length === 0) {
      items = await queryStac(spec, false);
    }
    stacCache.set(key, { ts: Date.now(), items });
    return items;
  }

  // ------------------------------------------------- 3D globe overlays ----

  function removeFootprintEntities(entities) {
    if (!Array.isArray(entities)) return;
    for (const ent of entities) {
      try { viewer.entities.remove(ent); } catch { /* ignore */ }
    }
  }

  function syncPanelOverlayButtons() {
    const box = $('info-imagery');
    if (!box || !activeSpec) return false;
    const btns = box.querySelectorAll('[data-overlay-key]');
    if (!btns.length) return false;
    for (const btn of btns) {
      const active = isOverlayActive(btn.dataset.overlayKey);
      btn.classList.toggle('active', active);
      btn.textContent = active ? btn.dataset.removeLabel : btn.dataset.drapeLabel;
    }
    return true;
  }

  function clearGlobeOverlay() {
    overlayToken++;
    if (activeOverlay?.removeErrorListener) {
      try { activeOverlay.removeErrorListener(); } catch { /* ignore */ }
    }
    if (activeOverlay?.layer) {
      try { viewer.imageryLayers.remove(activeOverlay.layer, true); } catch { /* ignore */ }
    }
    if (activeOverlay?.overviewLayer) {
      try { viewer.imageryLayers.remove(activeOverlay.overviewLayer, true); } catch { /* ignore */ }
    }
    removeFootprintEntities(activeOverlay?.footprintEntities);
    activeOverlay = null;
    updateHud();
    syncBrowserActiveButtons();
    if (activeSpec && !syncPanelOverlayButtons()) renderPanel();
  }

  /**
   * Wrap a Planetary Computer TiTiler mosaic provider so z < mosaicMinZoom and empty
   * corners outside the actual STAC scene footprints return an instant 1x1 transparent
   * canvas without hitting the network.
   */
  function createPrunedMosaicProvider(searchId, spec, scenes, rect) {
    const provider = new UrlTemplateImageryProvider({
      url: mpcMosaicTileUrl(searchId, spec.collection),
      tilingScheme: new WebMercatorTilingScheme(),
      rectangle: rect,
      maximumLevel: spec.tileMaxLevel || 15,
      credit: new Credit(spec.attribution),
    });
    const sceneBboxes = scenes
      .map((s) => s?.bbox)
      .filter((b) => Array.isArray(b) && b.length >= 4);
    const minZoom = spec.mosaicMinZoom ?? 9;
    const origRequestImage = provider.requestImage.bind(provider);

    provider.requestImage = (x, y, level, request) => {
      if (level < minZoom) {
        return Promise.resolve(getEmptyTileCanvas());
      }
      if (sceneBboxes.length) {
        const tileRect = provider.tilingScheme.tileXYToRectangle(x, y, level);
        const tileDeg = [
          CesiumMath.toDegrees(tileRect.west),
          CesiumMath.toDegrees(tileRect.south),
          CesiumMath.toDegrees(tileRect.east),
          CesiumMath.toDegrees(tileRect.north),
        ];
        if (!bboxIntersectsAny(tileDeg, sceneBboxes)) {
          return Promise.resolve(getEmptyTileCanvas());
        }
      }
      const p = origRequestImage(x, y, level, request);
      if (!p) return p;
      return p.then(
        (img) => img ?? getEmptyTileCanvas(),
        (err) => {
          if (err?.statusCode === 204) return getEmptyTileCanvas();
          throw err;
        },
      );
    };
    return provider;
  }

  /**
   * Stitch each scene's lightweight preview.webp (cached by sidebar gallery) into a
   * single offscreen canvas aligned to unionBbox so the full swath appears at low zoom
   * while z >= 9 streams crisp 10 m/px tiles on top.
   */
  async function buildSwathOverviewProvider(scenes, unionBbox, credit, bust, isStale) {
    const { width, height } = computeOverviewCanvasSize(unionBbox, 1536, 256);
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;

    let drawnCount = 0;
    let nextIdx = 0;
    const concurrency = Math.min(16, scenes.length);

    const loadSceneThumb = (url) => new Promise((resolve) => {
      const img = new Image();
      img.crossOrigin = 'anonymous';
      img.onload = () => resolve(img);
      img.onerror = () => resolve(null);
      img.src = url;
    });

    async function worker() {
      while (nextIdx < scenes.length && !isStale()) {
        const sc = scenes[nextIdx++];
        if (!sc?.bbox) continue;
        const srcUrl = withCacheBust(sc.thumbUrl || sc.previewUrl, bust);
        if (!srcUrl) continue;
        const img = await loadSceneThumb(srcUrl);
        if (isStale() || !img || img.naturalWidth === 0) continue;
        const r = projectBboxToCanvasRect(sc.bbox, unionBbox, width, height);
        ctx.drawImage(img, r.x, r.y, r.width, r.height);
        drawnCount++;
      }
    }

    await Promise.all(Array.from({ length: concurrency }, worker));
    if (isStale() || drawnCount === 0) return null;

    let dataUrl = canvas.toDataURL('image/webp', 0.9);
    if (!dataUrl.startsWith('data:image/webp')) {
      dataUrl = canvas.toDataURL('image/png');
    }
    return SingleTileImageryProvider.fromUrl(dataUrl, {
      rectangle: Rectangle.fromDegrees(...unionBbox),
      credit,
    });
  }

  function buildFootprintEntity(bbox, { width = 2.5, alpha = 0.95, hex = '#5EC8E5' } = {}) {
    const [west, south, east, north] = bbox;
    const h = 1500;
    return viewer.entities.add({
      polyline: {
        positions: Cartesian3.fromDegreesArrayHeights([
          west, south, h,
          east, south, h,
          east, north, h,
          west, north, h,
          west, south, h,
        ]),
        width,
        material: Color.fromCssColorString(hex).withAlpha(alpha),
      },
    });
  }

  function buildSwathFootprintEntities(scenes, highlightId = '') {
    const out = [];
    for (const sc of scenes) {
      if (!sc?.bbox) continue;
      const isHi = highlightId && sc.id === highlightId;
      out.push(buildFootprintEntity(sc.bbox, isHi
        ? { width: 2.5, alpha: 0.95, hex: '#FFB454' }
        : { width: 1.2, alpha: 0.5, hex: '#5EC8E5' }));
    }
    return out;
  }

  async function applyGlobeOverlay(spec, opts = {}) {
    const myToken = ++overlayToken;
    const key = overlayKeyFor(spec, opts);
    const variantIdx = opts.variantIdx ?? 0;
    const dateMode = opts.dateMode || effectiveDateMode(spec, 'default');
    const scene = opts.scene || null;
    const mosaicAll = !!opts.mosaicAll;
    const scenes = Array.isArray(opts.scenes) ? opts.scenes : null;
    const shouldFly = opts.fly !== false;
    const wasTracking = !!viewer.trackedEntity;

    let provider = null;
    let label = spec.label;
    let sublabel = spec.cadence;
    let footprintEntities = [];
    let overviewPromise = null;
    let mosaicBbox = null;
    let hiResBlocked = false;
    let removeErrorListener = null;
    let overlayActualIso = null;
    let usedGibsFallback = false;

    const bust = opts.cacheBust ?? 0;

    try {
      if (spec.kind === 'noaa-goes') {
        const reTime = spec.realEarthProduct
          ? await fetchRealEarthLatestTime(spec.realEarthProduct, !!bust)
          : null;
        if (myToken !== overlayToken) return;
        if (reTime) {
          const url = withCacheBust(realEarthTileUrl(spec.realEarthProduct, reTime), bust);
          provider = new UrlTemplateImageryProvider({
            url,
            tilingScheme: new WebMercatorTilingScheme(),
            ...(spec.globeRect ? { rectangle: Rectangle.fromDegrees(...spec.globeRect) } : {}),
            maximumLevel: spec.maxLevel || 7,
            credit: new Credit('NOAA NESDIS / SSEC RealEarth'),
          });
          overlayActualIso = reTime.iso;
          sublabel = `${spec.sensorShort} · ${formatCaptureTime(reTime.iso)}`;
        } else {
          const url = withCacheBust(gibsWmtsUrl(spec.gibsLayer, 'default', spec.matrixSet, spec.ext), bust);
          provider = new UrlTemplateImageryProvider({
            url,
            tilingScheme: new WebMercatorTilingScheme(),
            ...(spec.globeRect ? { rectangle: Rectangle.fromDegrees(...spec.globeRect) } : {}),
            maximumLevel: spec.maxLevel,
            credit: new Credit(spec.attribution),
          });
          usedGibsFallback = true;
          sublabel = `${spec.sensorShort} · NASA GIBS`;
        }
      } else if (spec.kind === 'gibs-geo') {
        const v = currentVariant(spec, variantIdx);
        const reTime = v?.realEarthProduct
          ? await fetchRealEarthLatestTime(v.realEarthProduct, !!bust)
          : null;
        if (myToken !== overlayToken) return;
        if (reTime) {
          const url = withCacheBust(realEarthTileUrl(v.realEarthProduct, reTime), bust);
          provider = new UrlTemplateImageryProvider({
            url,
            tilingScheme: new WebMercatorTilingScheme(),
            ...(spec.globeRect ? { rectangle: Rectangle.fromDegrees(...spec.globeRect) } : {}),
            maximumLevel: v.realEarthMaxLevel || v.maxLevel || 7,
            credit: new Credit('JMA / SSEC RealEarth'),
          });
          overlayActualIso = reTime.iso;
          sublabel = `${v.label} · ${formatCaptureTime(reTime.iso)}`;
        } else {
          const url = withCacheBust(gibsWmtsUrl(v.layer, 'default', v.matrixSet, v.ext), bust);
          provider = new UrlTemplateImageryProvider({
            url,
            tilingScheme: new WebMercatorTilingScheme(),
            ...(spec.globeRect ? { rectangle: Rectangle.fromDegrees(...spec.globeRect) } : {}),
            maximumLevel: v.maxLevel,
            credit: new Credit(spec.attribution),
          });
          usedGibsFallback = true;
          sublabel = `${v.label} · Live`;
        }
      } else if (spec.kind === 'gibs-daily') {
        const dateStr = currentDateStr(spec, dateMode);
        const url = withCacheBust(gibsWmtsUrl(spec.gibsLayer, dateStr, spec.matrixSet, spec.ext), bust);
        provider = new UrlTemplateImageryProvider({
          url,
          tilingScheme: new WebMercatorTilingScheme(),
          maximumLevel: spec.maxLevel,
          credit: new Credit(spec.attribution),
        });
        sublabel = dateStr === 'default' ? 'Latest Mosaic' : `Mosaic · ${dateStr}`;
      } else if (spec.kind === 'eumetsat-wms') {
        const v = currentVariant(spec, variantIdx);
        const eumTime = await fetchEumetsatLayerTime(v.layer, !!bust);
        if (myToken !== overlayToken) return;
        provider = new WebMapServiceImageryProvider({
          url: 'https://view.eumetsat.int/geoserver/wms',
          layers: v.layer,
          tilingScheme: new WebMercatorTilingScheme(),
          maximumLevel: spec.maxLevel || 7,
          enablePickFeatures: false,
          ...(spec.globeRect ? { rectangle: Rectangle.fromDegrees(...spec.globeRect) } : {}),
          parameters: {
            transparent: 'true',
            format: 'image/png',
            ...(eumTime ? { time: eumTime } : (bust ? { _t: String(bust) } : {})),
          },
          credit: new Credit(spec.attribution),
        });
        if (eumTime) {
          overlayActualIso = eumTime;
          sublabel = `${v.label} · ${formatCaptureTime(eumTime)}`;
        } else {
          sublabel = `${v.label} · Live`;
        }
      } else if (spec.kind === 'stac' && mosaicAll && scenes?.length) {
        const latestDt = scenes[0]?.datetime;
        const bbox = unionBboxes(scenes);
        if (!latestDt || !bbox) return;
        mosaicBbox = bbox;
        const rect = Rectangle.fromDegrees(...bbox);

        // Clean up prior overlay and begin flyTo + footprint rendering immediately
        // without waiting for mosaic registration or tile overview stitching.
        if (activeOverlay?.removeErrorListener) {
          try { activeOverlay.removeErrorListener(); } catch { /* ignore */ }
        }
        if (activeOverlay?.layer) {
          try { viewer.imageryLayers.remove(activeOverlay.layer, true); } catch { /* ignore */ }
        }
        if (activeOverlay?.overviewLayer) {
          try { viewer.imageryLayers.remove(activeOverlay.overviewLayer, true); } catch { /* ignore */ }
        }
        removeFootprintEntities(activeOverlay?.footprintEntities);
        if (activeOverlay) activeOverlay = null;

        footprintEntities = buildSwathFootprintEntities(scenes);
        if (shouldFly) {
          disableAutoFollow?.();
          const flyBox = computePaddedFlyBbox(
            scenes.map((s) => s?.bbox),
            { padFraction: 0.18, minPadDeg: 0.5 },
          );
          if (flyBox) {
            if (camera) camera.flyToRectangle(flyBox, { duration: 1.4, holdMs: 5000 });
            else {
              holdAutoFollow?.(5000);
              viewer.camera.flyTo({
                destination: Rectangle.fromDegrees(flyBox.west, flyBox.south, flyBox.east, flyBox.north),
                duration: 1.4,
              });
            }
          } else if (wasTracking) {
            camera?.stopTracking({ levelHorizon: true });
          }
        } else if (wasTracking) {
          camera?.stopTracking({ levelHorizon: false });
        }

        overviewPromise = buildSwathOverviewProvider(
          scenes,
          bbox,
          new Credit(spec.attribution),
          bust,
          () => myToken !== overlayToken,
        ).catch(() => null);

        let searchId = null;
        if (scenes.some((s) => s.tileUrl)) {
          try {
            searchId = await registerMpcMosaic(spec, latestDt, !!bust);
          } catch {
            searchId = null;
          }
          if (myToken !== overlayToken) return;
        }
        if (searchId) {
          provider = createPrunedMosaicProvider(searchId, spec, scenes, rect);
          label = spec.label;
          sublabel = `${scenes.length} tiles · 10 m/px · ${formatCaptureTime(latestDt)}`;
        } else {
          provider = await overviewPromise;
          overviewPromise = null;
          if (myToken !== overlayToken) return;
          if (!provider) {
            removeFootprintEntities(footprintEntities);
            toast?.(`Couldn’t load ${spec.label} swath imagery`, 4000);
            return;
          }
          hiResBlocked = true;
          label = spec.label;
          sublabel = `${scenes.length} tiles · Overview · ${formatCaptureTime(latestDt)}`;
          toast?.('High-res zoom tiles from planetarycomputer.microsoft.com are unavailable — showing overview imagery (check Firefox Tracking Protection or ad blocker).', 6000);
        }
      } else if (spec.kind === 'stac' && scene) {
        const [west, south, east, north] = scene.bbox;
        const rect = Rectangle.fromDegrees(west, south, east, north);
        if (scene.tileUrl) {
          provider = new UrlTemplateImageryProvider({
            url: scene.tileUrl,
            tilingScheme: new WebMercatorTilingScheme(),
            rectangle: rect,
            maximumLevel: spec.tileMaxLevel || 15,
            credit: new Credit(spec.attribution),
          });
        } else {
          provider = await SingleTileImageryProvider.fromUrl(scene.previewUrl, {
            rectangle: rect,
            credit: new Credit(spec.attribution),
          });
        }
        if (myToken !== overlayToken) return;
        label = `${spec.label}`;
        const dtStr = scene.datetime ? scene.datetime.slice(0, 16).replace('T', ' ') + 'Z' : '';
        const resTag = scene.tileUrl ? (spec.stacProvider === 'mpc-s2' ? '10 m/px' : '30 m/px') : 'Scene';
        sublabel = dtStr ? `${resTag} · ${dtStr}` : resTag;
      } else if (spec.kind === 'stac' && spec.globeOverlay?.type === 'eumetsat-wms') {
        const olciTime = await fetchEumetsatLayerTime(spec.globeOverlay.layer, !!bust);
        if (myToken !== overlayToken) return;
        provider = new WebMapServiceImageryProvider({
          url: 'https://view.eumetsat.int/geoserver/wms',
          layers: spec.globeOverlay.layer,
          tilingScheme: new WebMercatorTilingScheme(),
          maximumLevel: 7,
          enablePickFeatures: false,
          parameters: {
            transparent: 'true',
            format: 'image/png',
            ...(olciTime ? { time: olciTime } : (bust ? { _t: String(bust) } : {})),
          },
          credit: new Credit(spec.globeOverlay.attribution),
        });
        label = spec.globeOverlay.label || spec.label;
        if (olciTime) {
          overlayActualIso = olciTime;
          sublabel = `Daily OLCI · ${formatCaptureTime(olciTime)}`;
        } else {
          sublabel = 'Daily Global OLCI';
        }
      } else {
        return;
      }

      if (myToken !== overlayToken) return;

      const isMpcTiledProvider =
        (spec.stacProvider === 'mpc-s2' || spec.stacProvider === 'mpc-landsat')
        && provider instanceof UrlTemplateImageryProvider;

      const nextLayer = viewer.imageryLayers.addImageryProvider(provider);
      nextLayer.alpha = overlayOpacity;

      if (isMpcTiledProvider && provider.errorEvent?.addEventListener) {
        let tileErrCount = 0;
        removeErrorListener = provider.errorEvent.addEventListener((err) => {
          if (myToken !== overlayToken || hiResBlocked) return;
          const status = err?.error?.statusCode;
          tileErrCount++;
          if (!status || tileErrCount >= 2) {
            hiResBlocked = true;
            if (activeOverlay && activeOverlay.layer === nextLayer) {
              activeOverlay.hiResBlocked = true;
              updateHud();
              if (activeSpec?.id === spec.id) renderPanel();
            }
            toast?.('High-res zoom tiles from planetarycomputer.microsoft.com appear blocked (check Firefox Tracking Protection or ad blocker).', 6000);
          }
        });
      }

      if (activeOverlay?.removeErrorListener) {
        try { activeOverlay.removeErrorListener(); } catch { /* ignore */ }
      }
      if (activeOverlay?.layer) {
        try { viewer.imageryLayers.remove(activeOverlay.layer, true); } catch { /* ignore */ }
      }
      if (activeOverlay?.overviewLayer) {
        try { viewer.imageryLayers.remove(activeOverlay.overviewLayer, true); } catch { /* ignore */ }
      }
      if (!mosaicBbox) {
        removeFootprintEntities(activeOverlay?.footprintEntities);
      }

      if (spec.kind === 'stac' && scene && !mosaicAll) {
        footprintEntities = [buildFootprintEntity(scene.bbox)];
        if (shouldFly) {
          disableAutoFollow?.();
          const flyBox = computePaddedFlyBbox([scene.bbox], {
            padFraction: scene.tileUrl ? 0.45 : 1.4,
            minPadDeg: scene.tileUrl ? 0.4 : 2.0,
          });
          if (flyBox) {
            if (camera) camera.flyToRectangle(flyBox, { duration: 1.4, holdMs: 5000 });
            else {
              holdAutoFollow?.(5000);
              viewer.camera.flyTo({
                destination: Rectangle.fromDegrees(flyBox.west, flyBox.south, flyBox.east, flyBox.north),
                duration: 1.4,
              });
            }
          }
        } else if (wasTracking) {
          camera?.stopTracking({ levelHorizon: false });
        }
      } else if (spec.kind !== 'stac' || spec.globeOverlay) {
        if (shouldFly) {
          const geoTarget = geoTargetLonLat(spec);
          if (geoTarget) {
            const carto = Cartographic.fromCartesian(viewer.camera.positionWC);
            const camLonDeg = carto ? CesiumMath.toDegrees(carto.longitude) : NaN;
            const camAltM = carto ? carto.height : NaN;
            if (wasTracking || shouldFlyToGeoOverlay(camLonDeg, camAltM, geoTarget.lon)) {
              disableAutoFollow?.();
              const dest = Cartesian3.fromDegrees(geoTarget.lon, geoTarget.lat, GEO_OVERLAY_ALT_M);
              if (camera) camera.flyTo({ destination: dest, duration: 1.4, holdMs: 4000 });
              else {
                holdAutoFollow?.(4000);
                viewer.camera.flyTo({ destination: dest, duration: 1.4 });
              }
            }
          } else if (wasTracking) {
            disableAutoFollow?.();
            camera?.stopTracking({ levelHorizon: true });
          }
        }
      }

      activeOverlay = {
        key,
        spec,
        label,
        sublabel,
        layer: nextLayer,
        overviewLayer: null,
        removeErrorListener,
        hiResBlocked,
        footprintEntities,
        opacity: overlayOpacity,
        dateMode,
        variantIdx,
        scene,
        mosaicAll,
        scenes,
      };
      updateHud();
      syncBrowserActiveButtons();
      if (activeSpec) {
        const needsFullRender = spec.kind === 'stac' && hiResBlocked;
        if (needsFullRender || !syncPanelOverlayButtons()) renderPanel();
      }

      if (overviewPromise) {
        overviewPromise.then((ovProvider) => {
          if (myToken !== overlayToken || !activeOverlay || activeOverlay.layer !== nextLayer || !ovProvider) {
            return;
          }
          const idx = viewer.imageryLayers.indexOf(nextLayer);
          const ovLayer = idx >= 0
            ? viewer.imageryLayers.addImageryProvider(ovProvider, idx)
            : viewer.imageryLayers.addImageryProvider(ovProvider);
          ovLayer.alpha = overlayOpacity;
          activeOverlay.overviewLayer = ovLayer;
        });
      }

      if (!overlayActualIso && !(spec.kind === 'stac' && (scene || mosaicAll))) {
        const tsPromise = spec.kind === 'noaa-goes' && usedGibsFallback
          ? fetchGibsActualTime(spec.gibsLayer, spec.matrixSet, spec.ext, 'default', !!bust)
          : resolveLiveTimestamp(spec, { variantIdx, dateMode, force: !!bust });
        tsPromise.then((iso) => {
          if (myToken !== overlayToken || !activeOverlay || !iso) return;
          const formatted = spec.kind === 'gibs-daily'
            ? formatCaptureTime(iso, { dateOnly: true })
            : formatCaptureTime(iso);
          if (!formatted) return;
          const prefix = spec.kind === 'gibs-daily'
            ? 'Mosaic'
            : (spec.kind === 'stac' ? 'Daily OLCI' : (currentVariant(spec, variantIdx)?.label || spec.sensorShort));
          activeOverlay.sublabel = `${prefix} · ${formatted}`;
          updateHud();
        });
      }
    } catch (err) {
      if (myToken === overlayToken) {
        console.warn('imagery overlay failed', err);
        toast?.(`Couldn’t drape ${spec.label} imagery on globe`, 4000);
      }
    }
  }

  function toggleOverlay(spec, opts = {}) {
    const key = overlayKeyFor(spec, opts);
    if (isOverlayActive(key)) {
      clearGlobeOverlay();
    } else {
      applyGlobeOverlay(spec, opts);
    }
  }

  function refreshPanel() {
    if (!activeSpec) return;
    cacheBust = Date.now();
    headAgeCache.clear();
    gibsTimeCache.clear();
    realEarthTimeCache.clear();
    mosaicCache.clear();
    eumetsatTimesCache = null;
    panelState.captureIso = null;
    if (activeSpec.kind === 'stac') {
      stacCache.delete(`${activeSpec.id}:${activeSpec.platform}`);
      loadStacForPanel(true);
    } else {
      renderPanel();
    }
    if (activeOverlay && activeOverlay.spec.id === activeSpec.id && !activeOverlay.scene && !activeOverlay.mosaicAll) {
      applyGlobeOverlay(activeOverlay.spec, {
        dateMode: activeOverlay.dateMode,
        variantIdx: activeOverlay.variantIdx,
        cacheBust,
        fly: false,
      });
    }
  }

  function refreshOverlay() {
    if (!activeOverlay) return;
    cacheBust = Date.now();
    headAgeCache.clear();
    gibsTimeCache.clear();
    realEarthTimeCache.clear();
    mosaicCache.clear();
    eumetsatTimesCache = null;
    applyGlobeOverlay(activeOverlay.spec, {
      dateMode: activeOverlay.dateMode,
      variantIdx: activeOverlay.variantIdx,
      scene: activeOverlay.scene,
      mosaicAll: activeOverlay.mosaicAll,
      scenes: activeOverlay.scenes,
      cacheBust,
      fly: false,
    });
    if (activeSpec && activeSpec.id === activeOverlay.spec.id) {
      panelState.captureIso = null;
      if (activeSpec.kind === 'stac') loadStacForPanel(true);
      else renderPanel();
    }
  }

  // ---------------------------------------------------------- HUD bar ----

  function updateHud() {
    const hud = $('imagery-hud');
    if (!hud) return;
    if (!activeOverlay) {
      hud.hidden = true;
      hud.innerHTML = '';
      return;
    }

    hud.hidden = false;
    hud.innerHTML = '';

    const info = document.createElement('div');
    info.className = 'im-hud-info';
    const title = document.createElement('span');
    title.className = 'im-hud-title';
    title.textContent = `📷 ${activeOverlay.label}`;
    const sub = document.createElement('span');
    sub.className = 'im-hud-sub';
    sub.textContent = activeOverlay.sublabel;
    info.append(title, sub);
    if (activeOverlay.hiResBlocked) {
      const warn = document.createElement('span');
      warn.className = 'im-hud-warn';
      warn.setAttribute('role', 'status');
      warn.title = HIRES_BLOCKED_TITLE;
      warn.textContent = HIRES_BLOCKED_HUD_MSG;
      info.appendChild(warn);
    }
    hud.appendChild(info);

    if (activeOverlay.spec.supportsDateToggle) {
      const dates = document.createElement('div');
      dates.className = 'im-hud-dates';
      for (const m of ['today', 'yesterday']) {
        const b = document.createElement('button');
        b.type = 'button';
        b.className = `im-pill${activeOverlay.dateMode === m ? ' active' : ''}`;
        b.textContent = m === 'today' ? 'Today' : 'Yesterday';
        b.addEventListener('click', () => {
          panelState.dateMode = m;
          panelState.captureIso = null;
          if (activeSpec?.id === activeOverlay.spec.id) renderPanel();
          applyGlobeOverlay(activeOverlay.spec, { dateMode: m, variantIdx: activeOverlay.variantIdx, fly: false });
        });
        dates.appendChild(b);
      }
      hud.appendChild(dates);
    }

    const opWrap = document.createElement('label');
    opWrap.className = 'im-hud-opacity';
    opWrap.title = 'Overlay opacity';
    const opLabel = document.createElement('span');
    opLabel.textContent = 'Opacity';
    const slider = document.createElement('input');
    slider.type = 'range';
    slider.min = '0.3';
    slider.max = '1';
    slider.step = '0.05';
    slider.value = String(overlayOpacity);
    slider.setAttribute('aria-label', 'Satellite imagery overlay opacity');
    slider.addEventListener('input', () => {
      overlayOpacity = Number(slider.value) || 0.85;
      if (activeOverlay?.layer) activeOverlay.layer.alpha = overlayOpacity;
      if (activeOverlay?.overviewLayer) activeOverlay.overviewLayer.alpha = overlayOpacity;
      if (activeOverlay) activeOverlay.opacity = overlayOpacity;
    });
    opWrap.append(opLabel, slider);
    hud.appendChild(opWrap);

    const refreshBtn = document.createElement('button');
    refreshBtn.type = 'button';
    refreshBtn.className = 'im-hud-refresh';
    refreshBtn.title = 'Refresh active imagery layer';
    refreshBtn.setAttribute('aria-label', 'Refresh active imagery layer');
    refreshBtn.textContent = '↻';
    refreshBtn.addEventListener('click', refreshOverlay);
    hud.appendChild(refreshBtn);

    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'im-hud-close';
    closeBtn.setAttribute('aria-label', 'Remove satellite imagery overlay');
    closeBtn.textContent = '✕';
    closeBtn.addEventListener('click', clearGlobeOverlay);
    hud.appendChild(closeBtn);
  }

  // ------------------------------------------------------- lightbox modal ----

  function openLightbox() {
    const modal = $('imagery-modal');
    if (!modal || !activeSpec) return;

    const url = previewUrlForSpec(activeSpec, panelState, 'modal');
    if (!url) return;

    modalContext = {
      spec: activeSpec,
      dateMode: panelState.dateMode,
      variantIdx: panelState.variantIdx,
      scene: panelState.scenes[panelState.selectedSceneIdx] || null,
    };

    const titleEl = $('imagery-modal-title');
    const imgEl = $('imagery-modal-img');
    const metaEl = $('imagery-modal-meta');
    const creditEl = $('imagery-modal-credit');
    const linkEl = $('imagery-modal-open');
    const drapeBtn = $('imagery-modal-drape');

    titleEl.textContent = `${activeSpec.label} · ${activeSpec.sensorShort}`;
    imgEl.src = url;
    imgEl.alt = `Most recent satellite picture from ${activeSpec.label}`;

    if (activeSpec.kind === 'stac' && modalContext.scene) {
      const s = modalContext.scene;
      const dims = bboxDimensionsKm(s.bbox);
      const parts = [
        s.datetime ? `Captured: ${formatCaptureTime(s.datetime)}` : '',
        formatRelativeAge(s.datetime),
        s.cloudCover != null ? `${Math.round(s.cloudCover)}% cloud` : '',
        dims ? `~${dims.widthKm} × ${dims.heightKm} km` : '',
        `${s.centerLat}°, ${s.centerLon}°`,
        activeSpec.nativeResLabel || '',
      ].filter(Boolean);
      metaEl.textContent = parts.join(' · ');
    } else if (activeSpec.kind === 'gibs-daily') {
      const dateStr = currentDateStr(activeSpec, panelState.dateMode);
      const resolvedDate = panelState.captureIso
        ? formatCaptureTime(panelState.captureIso, { dateOnly: true })
        : (dateStr === 'default' ? 'Latest global mosaic' : dateStr);
      metaEl.textContent = `Mosaic date: ${resolvedDate} · ${panelState.previewScope === 'nadir' ? 'Sub-satellite region' : 'Global view'}`;
    } else {
      const v = currentVariant(activeSpec, panelState.variantIdx);
      const cap = panelState.captureIso ? `Captured: ${formatCaptureTime(panelState.captureIso)}` : '';
      metaEl.textContent = [v ? v.label : '', cap, activeSpec.description].filter(Boolean).join(' · ');
    }

    creditEl.textContent = `Source: ${activeSpec.attribution}`;
    linkEl.href = url;

    const key = overlayKeyFor(activeSpec, modalContext);
    const canDrape = activeSpec.kind !== 'stac' || !!modalContext.scene || !!activeSpec.globeOverlay;
    drapeBtn.hidden = !canDrape;
    drapeBtn.textContent = isOverlayActive(key)
      ? 'Remove from 3D Globe'
      : (activeSpec.kind === 'stac' && modalContext.scene ? 'Fly & drape on globe' : 'Drape on 3D Globe');
    drapeBtn.classList.toggle('active', isOverlayActive(key));

    openModal?.(modal, $('imagery-modal-close'));
  }

  $('imagery-modal-close')?.addEventListener('click', () => {
    const modal = $('imagery-modal');
    if (modal) closeModal?.(modal);
  });
  $('imagery-modal')?.addEventListener('click', (e) => {
    const modal = $('imagery-modal');
    if (e.target === modal) closeModal?.(modal);
  });
  $('imagery-modal-drape')?.addEventListener('click', () => {
    if (!modalContext) return;
    const modal = $('imagery-modal');
    const key = overlayKeyFor(modalContext.spec, modalContext);
    const already = isOverlayActive(key);
    toggleOverlay(modalContext.spec, modalContext);
    if (!already && modal) closeModal?.(modal);
  });

  // ------------------------------------------------ per-satellite panel ----

  function clearPanel() {
    panelToken++;
    activeSat = null;
    activeSatrec = null;
    activeSpec = null;
    const box = $('info-imagery');
    if (box) {
      box.hidden = true;
      box.innerHTML = '';
    }
  }

  function renderPreviewBlock(container, spec, url, altText, onRetry, { deferSrc = false, fallbackUrl = '' } = {}) {
    const wrap = document.createElement('div');
    wrap.className = 'imagery-preview-wrap';

    const status = document.createElement('div');
    status.className = 'imagery-preview-status';
    status.textContent = 'Loading latest image…';
    wrap.appendChild(status);

    const img = document.createElement('img');
    img.id = 'imagery-preview-img';
    img.className = 'imagery-preview';
    img.crossOrigin = 'anonymous';
    img.alt = altText;
    img.loading = 'eager';
    let triedFallback = false;
    img.addEventListener('load', () => {
      status.hidden = true;
      img.classList.add('loaded');
    });
    img.addEventListener('error', () => {
      if (!triedFallback && fallbackUrl && img.src !== fallbackUrl) {
        triedFallback = true;
        img.src = fallbackUrl;
        return;
      }
      status.hidden = false;
      status.innerHTML = '';
      const msg = document.createElement('span');
      msg.textContent = 'Preview unavailable right now.';
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'imagery-retry-btn';
      btn.textContent = 'Retry';
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        onRetry?.();
      });
      status.append(msg, btn);
    });
    img.addEventListener('click', () => {
      if (img.naturalWidth > 0) openLightbox();
    });
    if (!deferSrc && url) {
      img.dataset.srcSet = '1';
      img.src = url;
    }
    wrap.appendChild(img);

    const hint = document.createElement('span');
    hint.className = 'imagery-zoom-hint';
    hint.textContent = '⤢';
    hint.setAttribute('aria-hidden', 'true');
    wrap.appendChild(hint);

    container.appendChild(wrap);
  }

  function renderPanel() {
    const box = $('info-imagery');
    if (!box || !activeSpec) return;

    box.hidden = false;
    box.innerHTML = '';

    const spec = activeSpec;
    const header = document.createElement('div');
    header.className = 'imagery-head';

    const title = document.createElement('span');
    title.textContent = `Latest Imagery · ${spec.sensorShort}`;

    const headRight = document.createElement('div');
    headRight.className = 'imagery-head-right';

    const pill = document.createElement('span');
    pill.id = 'imagery-fresh-pill';
    pill.className = 'imagery-pill';
    pill.textContent = spec.cadence;

    const refreshBtn = document.createElement('button');
    refreshBtn.type = 'button';
    refreshBtn.className = 'imagery-refresh-btn';
    refreshBtn.title = 'Fetch latest imagery now';
    refreshBtn.setAttribute('aria-label', 'Refresh latest imagery');
    refreshBtn.textContent = '↻';
    refreshBtn.addEventListener('click', refreshPanel);

    headRight.append(pill, refreshBtn);
    header.append(title, headRight);
    box.appendChild(header);

    // Variant pills (Himawari Visible/IR, Meteosat GeoColor/TrueColor)
    if (spec.variants?.length > 1) {
      const row = document.createElement('div');
      row.className = 'imagery-pills';
      spec.variants.forEach((v, idx) => {
        const b = document.createElement('button');
        b.type = 'button';
        b.className = `im-pill${panelState.variantIdx === idx ? ' active' : ''}`;
        b.textContent = v.label;
        b.addEventListener('click', () => {
          panelState.variantIdx = idx;
          panelState.captureIso = null;
          renderPanel();
          if (isSpecGlobed(spec)) {
            applyGlobeOverlay(spec, { variantIdx: idx, dateMode: panelState.dateMode, fly: false });
          }
        });
        row.appendChild(b);
      });
      box.appendChild(row);
    }

    // Daily mosaic date & preview scope pills
    if (spec.kind === 'gibs-daily') {
      const controls = document.createElement('div');
      controls.className = 'imagery-pills';

      if (spec.supportsDateToggle) {
        const effMode = effectiveDateMode(spec, panelState.dateMode);
        for (const m of ['today', 'yesterday']) {
          const b = document.createElement('button');
          b.type = 'button';
          b.className = `im-pill${effMode === m ? ' active' : ''}`;
          b.textContent = m === 'today' ? 'Today' : 'Yesterday';
          b.addEventListener('click', () => {
            panelState.dateMode = m;
            panelState.captureIso = null;
            renderPanel();
            if (isSpecGlobed(spec)) {
              applyGlobeOverlay(spec, { dateMode: m, fly: false });
            }
          });
          controls.appendChild(b);
        }
      }

      for (const sc of ['global', 'nadir']) {
        const b = document.createElement('button');
        b.type = 'button';
        b.className = `im-pill${panelState.previewScope === sc ? ' active' : ''}`;
        b.textContent = sc === 'global' ? 'Global' : 'Under sat';
        b.addEventListener('click', () => {
          panelState.previewScope = sc;
          renderPanel();
        });
        controls.appendChild(b);
      }
      box.appendChild(controls);

      const dStr = currentDateStr(spec, panelState.dateMode);
      pill.textContent = dStr === 'default' ? 'Latest' : dStr;
    }

    // Mode-specific preview & actions
    if (spec.kind === 'stac') {
      if (panelState.loading) {
        const loading = document.createElement('div');
        loading.className = 'imagery-note';
        loading.textContent = 'Fetching latest scene captures…';
        box.appendChild(loading);
      } else if (panelState.error) {
        const errBox = document.createElement('div');
        errBox.className = 'imagery-error';
        errBox.textContent = `Could not reach ${spec.attribution} (${panelState.error}). `;
        const retry = document.createElement('button');
        retry.type = 'button';
        retry.className = 'imagery-retry-btn';
        retry.textContent = 'Retry';
        retry.addEventListener('click', () => loadStacForPanel(true));
        errBox.appendChild(retry);
        box.appendChild(errBox);
        if ((spec.stacProvider === 'mpc-s2' || spec.stacProvider === 'mpc-landsat')
          && /networkerror|failed to fetch|load failed/i.test(panelState.error)) {
          const hint = document.createElement('div');
          hint.className = 'imagery-warn';
          hint.setAttribute('role', 'status');
          hint.textContent = '⚠ Requests to planetarycomputer.microsoft.com appear blocked by your browser (e.g. Firefox Enhanced Tracking Protection or an ad/privacy blocker). Allow planetarycomputer.microsoft.com or disable Enhanced Tracking Protection for this site.';
          box.appendChild(hint);
        }
      } else if (!panelState.scenes.length) {
        const empty = document.createElement('div');
        empty.className = 'imagery-note';
        empty.textContent = 'No recent scene previews returned right now.';
        box.appendChild(empty);
      } else {
        const scene = panelState.scenes[panelState.selectedSceneIdx] || panelState.scenes[0];
        const age = formatRelativeAge(scene.datetime);
        if (age) pill.textContent = age;

        renderPreviewBlock(
          box,
          spec,
          scene.previewUrl,
          `Recent capture from ${spec.label}`,
          () => loadStacForPanel(true),
        );

        const meta = document.createElement('div');
        meta.className = 'imagery-scene-meta';
        const tileTag = scene.tileCode ? `T${scene.tileCode} · ` : '';
        const dt = scene.datetime ? `Captured: ${formatCaptureTime(scene.datetime)}` : 'Recent';
        const cloud = scene.cloudCover != null ? ` · ${Math.round(scene.cloudCover)}% cloud` : '';
        const dims = bboxDimensionsKm(scene.bbox);
        const dimStr = dims ? ` · ~${dims.widthKm} × ${dims.heightKm} km` : '';
        meta.textContent = `${tileTag}${dt}${cloud}${dimStr} · ${scene.centerLat}°, ${scene.centerLon}°`;
        box.appendChild(meta);

        if (panelState.scenes.length > 1) {
          const countEl = document.createElement('div');
          countEl.className = 'imagery-tile-count';
          const countWord = spec.fetchAllLatestTimestamp ? 'tiles' : (spec.fetchLatestBurst ? 'granules' : 'scenes');
          const timeNote = spec.fetchAllLatestTimestamp && scene.datetime
            ? ` from ${formatCaptureTime(scene.datetime)}`
            : '';
          countEl.textContent = `${panelState.scenes.length} ${countWord}${timeNote} · ${panelState.selectedSceneIdx + 1}/${panelState.scenes.length}`;
          box.appendChild(countEl);

          const strip = document.createElement('div');
          strip.className = 'imagery-thumbs';
          panelState.scenes.forEach((sc, idx) => {
            const btn = document.createElement('button');
            btn.type = 'button';
            btn.className = `imagery-thumb-btn${idx === panelState.selectedSceneIdx ? ' active' : ''}`;
            const labelParts = [
              sc.tileCode ? `Tile ${sc.tileCode}` : `Scene ${idx + 1}`,
              sc.datetime ? formatCaptureTime(sc.datetime) : '',
              sc.cloudCover != null ? `${Math.round(sc.cloudCover)}% cloud` : '',
            ].filter(Boolean);
            btn.title = labelParts.join(' · ');
            const im = document.createElement('img');
            im.crossOrigin = 'anonymous';
            im.src = sc.thumbUrl || sc.previewUrl;
            im.alt = sc.tileCode ? `Tile ${sc.tileCode}` : `Scene ${idx + 1}`;
            im.loading = 'lazy';
            btn.appendChild(im);
            if (sc.tileCode) {
              const tag = document.createElement('span');
              tag.className = 'im-thumb-tag';
              tag.textContent = sc.tileCode;
              btn.appendChild(tag);
            }
            btn.addEventListener('click', () => {
              panelState.selectedSceneIdx = idx;
              renderPanel();
            });
            strip.appendChild(btn);
          });
          box.appendChild(strip);
        }

        const actions = document.createElement('div');
        actions.className = 'imagery-actions';

        const hasMosaic = Boolean(spec.supportsMosaic && panelState.scenes.length > 1);
        if (hasMosaic) {
          const mosaicOpts = { mosaicAll: true, scenes: panelState.scenes };
          const mosaicKey = overlayKeyFor(spec, mosaicOpts);
          const mosaicBtn = document.createElement('button');
          mosaicBtn.type = 'button';
          mosaicBtn.className = `payload-btn imagery-drape-btn${isOverlayActive(mosaicKey) ? ' active' : ''}`;
          mosaicBtn.dataset.overlayKey = mosaicKey;
          mosaicBtn.dataset.drapeLabel = `Fly & drape all ${panelState.scenes.length} tiles`;
          mosaicBtn.dataset.removeLabel = 'Remove mosaic from Globe';
          mosaicBtn.textContent = isOverlayActive(mosaicKey)
            ? mosaicBtn.dataset.removeLabel
            : mosaicBtn.dataset.drapeLabel;
          mosaicBtn.addEventListener('click', () => toggleOverlay(spec, mosaicOpts));
          actions.appendChild(mosaicBtn);
        } else {
          const sceneKey = overlayKeyFor(spec, { scene });
          const drapeBtn = document.createElement('button');
          drapeBtn.type = 'button';
          drapeBtn.className = `payload-btn imagery-drape-btn${isOverlayActive(sceneKey) ? ' active' : ''}`;
          drapeBtn.dataset.overlayKey = sceneKey;
          drapeBtn.dataset.drapeLabel = 'Fly & drape on globe';
          drapeBtn.dataset.removeLabel = 'Remove from Globe';
          drapeBtn.textContent = isOverlayActive(sceneKey) ? drapeBtn.dataset.removeLabel : drapeBtn.dataset.drapeLabel;
          drapeBtn.addEventListener('click', () => toggleOverlay(spec, { scene }));
          actions.appendChild(drapeBtn);
        }

        const fullBtn = document.createElement('button');
        fullBtn.type = 'button';
        fullBtn.className = 'imagery-full-btn';
        fullBtn.textContent = 'Full ⤢';
        fullBtn.title = 'Open full-resolution preview';
        fullBtn.addEventListener('click', openLightbox);

        actions.appendChild(fullBtn);
        box.appendChild(actions);

        if (hasMosaic) {
          const sceneKey = overlayKeyFor(spec, { scene });
          const tileLabel = scene.tileCode ? `T${scene.tileCode}` : `#${panelState.selectedSceneIdx + 1}`;
          const singleBtn = document.createElement('button');
          singleBtn.type = 'button';
          singleBtn.className = `payload-btn imagery-secondary-btn${isOverlayActive(sceneKey) ? ' active' : ''}`;
          singleBtn.dataset.overlayKey = sceneKey;
          singleBtn.dataset.drapeLabel = `Fly & drape this tile (${tileLabel})`;
          singleBtn.dataset.removeLabel = `Remove tile ${tileLabel} from Globe`;
          singleBtn.textContent = isOverlayActive(sceneKey)
            ? singleBtn.dataset.removeLabel
            : singleBtn.dataset.drapeLabel;
          singleBtn.addEventListener('click', () => toggleOverlay(spec, { scene }));
          box.appendChild(singleBtn);
        }

        const isHiResBlocked = (spec.supportsMosaic && !scene.tileUrl)
          || (activeOverlay?.spec.id === spec.id && activeOverlay?.hiResBlocked);
        if (isHiResBlocked) {
          const warn = document.createElement('div');
          warn.className = 'imagery-warn';
          warn.setAttribute('role', 'status');
          warn.textContent = HIRES_BLOCKED_PANEL_MSG;
          box.appendChild(warn);
        }
      }

      if (spec.globeOverlay) {
        const gKey = `${spec.id}:globe`;
        const olciBtn = document.createElement('button');
        olciBtn.type = 'button';
        olciBtn.className = `payload-btn imagery-secondary-btn${isOverlayActive(gKey) ? ' active' : ''}`;
        olciBtn.dataset.overlayKey = gKey;
        olciBtn.dataset.drapeLabel = 'Drape Daily OLCI Globe';
        olciBtn.dataset.removeLabel = 'Remove Daily OLCI Globe';
        olciBtn.textContent = isOverlayActive(gKey) ? olciBtn.dataset.removeLabel : olciBtn.dataset.drapeLabel;
        olciBtn.addEventListener('click', () => toggleOverlay(spec, {}));
        box.appendChild(olciBtn);
      }
    } else {
      const activeVar = currentVariant(spec, panelState.variantIdx);
      const hasCachedEumTime = spec.kind === 'eumetsat-wms'
        && Boolean(panelState.captureIso || eumetsatTimesCache?.map?.[activeVar?.layer]);
      const deferEumSrc = spec.kind === 'eumetsat-wms' && !hasCachedEumTime;
      const url = previewUrlForSpec(spec, panelState, 'panel');
      const fallbackUrl = fallbackPreviewUrlForSpec(spec, panelState, 'panel');
      renderPreviewBlock(
        box,
        spec,
        url,
        `Most recent picture from ${spec.label}`,
        () => renderPanel(),
        { deferSrc: deferEumSrc, fallbackUrl },
      );

      const captureMeta = document.createElement('div');
      captureMeta.id = 'imagery-capture-meta';
      captureMeta.className = 'imagery-scene-meta';
      box.appendChild(captureMeta);

      if (spec.kind === 'gibs-daily' && !spec.useDefaultDate) {
        const dStr = currentDateStr(spec, panelState.dateMode);
        panelState.captureIso = `${dStr}T00:00:00Z`;
        captureMeta.textContent = `Mosaic date: ${dStr} · daily global composite`;
      } else {
        if (panelState.captureIso) {
          if (spec.kind === 'gibs-daily') {
            const dOnly = formatCaptureTime(panelState.captureIso, { dateOnly: true });
            captureMeta.textContent = `Mosaic date: ${dOnly} · latest archive`;
            pill.textContent = dOnly;
          } else {
            captureMeta.textContent = `Captured: ${formatCaptureTime(panelState.captureIso)}`;
            const rel = formatRelativeAge(panelState.captureIso);
            if (rel) pill.textContent = spec.kind === 'noaa-goes' ? `Live · ${rel}` : rel;
          }
        } else {
          captureMeta.textContent = spec.kind === 'gibs-daily'
            ? 'Fetching capture date…'
            : 'Checking capture time…';
        }

        const tokenSnapshot = panelToken;
        resolveLiveTimestamp(spec, {
          variantIdx: panelState.variantIdx,
          dateMode: panelState.dateMode,
          force: !!cacheBust,
        }).then((iso) => {
          if (tokenSnapshot !== panelToken) return;
          const metaEl = $('imagery-capture-meta');
          const p = $('imagery-fresh-pill');
          if (!iso) {
            if (spec.kind === 'eumetsat-wms') {
              const imgEl = $('imagery-preview-img');
              if (imgEl && !imgEl.dataset.srcSet) {
                imgEl.dataset.srcSet = '1';
                imgEl.src = previewUrlForSpec(spec, panelState, 'panel');
              }
            }
            if (metaEl && !panelState.captureIso) {
              metaEl.textContent = 'Latest feed (exact capture time unavailable)';
            }
            return;
          }
          panelState.captureIso = iso;
          if (spec.kind === 'eumetsat-wms') {
            const imgEl = $('imagery-preview-img');
            const nextUrl = previewUrlForSpec(spec, panelState, 'panel');
            if (imgEl && !imgEl.dataset.srcSet) {
              imgEl.dataset.srcSet = '1';
              imgEl.src = nextUrl;
            } else if (imgEl && imgEl.src !== nextUrl) {
              imgEl.src = nextUrl;
            }
          }
          if (spec.kind === 'gibs-daily') {
            const dOnly = formatCaptureTime(iso, { dateOnly: true });
            if (metaEl) metaEl.textContent = `Mosaic date: ${dOnly} · latest archive`;
            if (p && dOnly) p.textContent = dOnly;
          } else {
            if (metaEl) metaEl.textContent = `Captured: ${formatCaptureTime(iso)}`;
            const rel = formatRelativeAge(iso);
            if (p && rel) p.textContent = spec.kind === 'noaa-goes' ? `Live · ${rel}` : rel;
          }
        });
      }

      const actions = document.createElement('div');
      actions.className = 'imagery-actions';

      const opts = {
        dateMode: effectiveDateMode(spec, panelState.dateMode),
        variantIdx: panelState.variantIdx,
      };
      const key = overlayKeyFor(spec, opts);
      const drapeBtn = document.createElement('button');
      drapeBtn.type = 'button';
      drapeBtn.className = `payload-btn imagery-drape-btn${isOverlayActive(key) ? ' active' : ''}`;
      drapeBtn.dataset.overlayKey = key;
      drapeBtn.dataset.drapeLabel = 'Drape on 3D Globe';
      drapeBtn.dataset.removeLabel = 'Remove from 3D Globe';
      drapeBtn.textContent = isOverlayActive(key) ? drapeBtn.dataset.removeLabel : drapeBtn.dataset.drapeLabel;
      drapeBtn.addEventListener('click', () => toggleOverlay(spec, opts));

      const fullBtn = document.createElement('button');
      fullBtn.type = 'button';
      fullBtn.className = 'imagery-full-btn';
      fullBtn.textContent = 'Full ⤢';
      fullBtn.title = 'Open full-resolution view';
      fullBtn.addEventListener('click', openLightbox);

      actions.append(drapeBtn, fullBtn);
      box.appendChild(actions);
    }

    const credit = document.createElement('div');
    credit.className = 'imagery-credit';
    const activeStacScene = spec.kind === 'stac'
      ? (panelState.scenes[panelState.selectedSceneIdx] || panelState.scenes[0] || null)
      : null;
    const isFallbackOverview = Boolean(spec.supportsMosaic && activeStacScene && !activeStacScene.tileUrl);
    if (isFallbackOverview) {
      credit.textContent = `Overview fallback via ${activeStacScene.sourceLabel}. ${spec.description}`;
    } else {
      const resHint = spec.nativeResLabel ? `${spec.nativeResLabel.charAt(0).toUpperCase()}${spec.nativeResLabel.slice(1)}. ` : '';
      credit.textContent = `${resHint}${spec.description} Source: ${spec.attribution}.`;
    }
    box.appendChild(credit);
  }

  async function loadStacForPanel(force = false) {
    if (!activeSpec || activeSpec.kind !== 'stac') return;
    const myToken = panelToken;
    panelState.loading = true;
    panelState.error = '';
    renderPanel();
    try {
      const items = await fetchRecentScenes(activeSpec, force);
      if (myToken !== panelToken) return;
      panelState.loading = false;
      panelState.scenes = items;
      let bestIdx = 0;
      let bestCloud = Infinity;
      items.forEach((sc, idx) => {
        if (sc.cloudCover != null && sc.cloudCover < bestCloud) {
          bestCloud = sc.cloudCover;
          bestIdx = idx;
        }
      });
      panelState.selectedSceneIdx = bestIdx;
      renderPanel();
      if (activeSpec.supportsMosaic && items.length > 1 && items[0]?.datetime && items[0]?.tileUrl) {
        registerMpcMosaic(activeSpec, items[0].datetime, force).catch(() => {});
      }
    } catch (err) {
      if (myToken !== panelToken) return;
      panelState.loading = false;
      panelState.error = err?.message || 'network error';
      renderPanel();
    }
  }

  function show(sat, satrec) {
    clearPanel();
    const spec = resolveImagerySpec(sat);
    if (!spec) return;

    activeSat = sat;
    activeSatrec = satrec;
    activeSpec = spec;
    panelState = {
      dateMode: effectiveDateMode(spec, 'default'),
      previewScope: 'global',
      variantIdx: activeOverlay?.spec.id === spec.id
        ? (activeOverlay.variantIdx ?? 0)
        : defaultGeoVariantIndex(spec),
      scenes: [],
      selectedSceneIdx: 0,
      captureIso: null,
      loading: false,
      error: '',
    };

    if (spec.kind === 'stac') {
      loadStacForPanel(false);
    } else {
      renderPanel();
    }
  }

  // ----------------------------------------- left panel imagery browser ----

  const browserGlobeButtons = new Map();

  function syncBrowserActiveButtons() {
    for (const [specId, btn] of browserGlobeButtons) {
      const active = activeOverlay?.spec.id === specId;
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-pressed', String(active));
    }
  }

  function findCatalogMatch(spec, catalog) {
    for (const n of spec.norads) {
      const idx = catalog.findIndex((s) => Number(s.norad) === Number(n) && s.kind !== 'RB' && s.kind !== 'DEB');
      if (idx >= 0) return idx;
    }
    const re = new RegExp(spec.pattern, 'i');
    return catalog.findIndex((s) => s.kind !== 'RB' && s.kind !== 'DEB' && re.test(String(s.name || '')));
  }

  function refreshList() {
    const listEl = $('imagery-list');
    const countEl = $('imagery-count');
    if (!listEl) return;

    const catalog = getCatalog?.() || [];
    listEl.innerHTML = '';
    browserGlobeButtons.clear();

    const groups = [
      { title: 'Live Weather · ~10 min', items: IMAGERY_CATALOG.geo },
      { title: 'Daily Global · MODIS / VIIRS', items: IMAGERY_CATALOG.daily },
      { title: 'High-Res Scenes · Sentinel / Landsat', items: IMAGERY_CATALOG.scenes },
    ];

    let availableCount = 0;
    for (const grp of groups) {
      const matched = grp.items
        .map((spec) => ({ spec, idx: findCatalogMatch(spec, catalog) }))
        .filter((x) => x.idx >= 0);

      if (!matched.length) continue;
      availableCount += matched.length;

      const subhead = document.createElement('div');
      subhead.className = 'imagery-subhead';
      subhead.textContent = grp.title;
      listEl.appendChild(subhead);

      for (const { spec, idx } of matched) {
        const sat = catalog[idx];
        const row = document.createElement('div');
        row.className = 'imagery-browser-row';

        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'sub-item-btn imagery-sat-btn';
        btn.innerHTML = `<span class="im-row-name">${esc(spec.label)}</span><span class="im-row-tag">${esc(spec.cadence)}</span>`;
        btn.title = `Select ${sat.name} (NORAD ${sat.norad}) and view latest imagery`;
        btn.addEventListener('click', () => {
          selectByIndex?.(idx);
          flyToSat?.(idx);
          if (window.matchMedia?.('(max-width: 760px)').matches) {
            setLegendOpen?.(false);
          }
        });
        row.appendChild(btn);

        if (spec.kind !== 'stac' || spec.globeOverlay) {
          const globeBtn = document.createElement('button');
          globeBtn.type = 'button';
          globeBtn.className = 'im-globe-btn';
          globeBtn.textContent = '🌍';
          globeBtn.title = `Toggle ${spec.label} imagery on 3D globe`;
          globeBtn.setAttribute('aria-label', `Toggle ${spec.label} imagery on 3D globe`);
          const isOn = activeOverlay?.spec.id === spec.id;
          globeBtn.classList.toggle('active', isOn);
          globeBtn.setAttribute('aria-pressed', String(isOn));
          globeBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            if (activeOverlay?.spec.id === spec.id) {
              clearGlobeOverlay();
            } else {
              applyGlobeOverlay(spec, {
                dateMode: effectiveDateMode(spec, 'default'),
                variantIdx: defaultGeoVariantIndex(spec),
              });
            }
          });
          browserGlobeButtons.set(spec.id, globeBtn);
          row.appendChild(globeBtn);
        }

        listEl.appendChild(row);
      }
    }

    if (countEl) countEl.textContent = availableCount ? String(availableCount) : '—';
  }

  function onCatalogSwap() {
    refreshList();
  }

  refreshList();

  return {
    show,
    clearPanel,
    onCatalogSwap,
    clearGlobeOverlay,
    toggleOverlay,
    refreshPanel,
    refreshOverlay,
    get activeOverlay() { return activeOverlay; },
    get activeSpec() { return activeSpec; },
  };
}
