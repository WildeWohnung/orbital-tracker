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
  resolveResolutionLabel,
  utcDateString,
  defaultGibsDate,
  gibsDailyDateOptions,
  resolveProbedGibsDailyOptions,
  resolveEumetsatDailyTime,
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
  cdseS2TileUrl,
  cdseTileUrl,
  groupScenesBySarPol,
  splitGlobeRect,
  splitUnwrappedBbox,
  scenePruneBboxes,
  selectBestCdseS2Datatake,
  stacPlatformVariants,
  mosaicDatetimeParam,
  isGlobalImageryOverlay,
  computeHiResSwitchAltM,
  bboxIntersectsAny,
  computeOverviewCanvasSize,
  projectBboxToCanvasRect,
  clusterScenesForDrape,
  alignOlciBurstPatches,
  evalCoonsPatch,
  unionBboxes,
  filterLatestBurst,
  pickDefaultSceneIndex,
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

let tileProbeCanvas = null;
let tileProbeCtx = null;
function tileHasVisiblePixels(img) {
  try {
    const w = img?.naturalWidth || img?.width || 0;
    const h = img?.naturalHeight || img?.height || 0;
    if (!w || !h) return false;
    if (!tileProbeCanvas) {
      tileProbeCanvas = document.createElement('canvas');
      tileProbeCanvas.width = 32;
      tileProbeCanvas.height = 32;
      tileProbeCtx = tileProbeCanvas.getContext('2d', { willReadFrequently: true });
    }
    if (!tileProbeCtx) return true;
    tileProbeCtx.clearRect(0, 0, 32, 32);
    tileProbeCtx.drawImage(img, 0, 0, 32, 32);
    const data = tileProbeCtx.getImageData(0, 0, 32, 32).data;
    for (let i = 3; i < data.length; i += 4) {
      if (data[i] > 4) return true;
    }
    return false;
  } catch {
    return true;
  }
}

export function initImagery({
  viewer,
  earthModel,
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
  onOverlayApplied,
}) {
  const $ = (id) => document.getElementById(id);

  // Planetary Computer and same-origin CDSE proxy support HTTP/2 multiplexing;
  // raise Cesium's per-host limit from the default 6 so tiles refine quickly.
  RequestScheduler.requestsByServer['planetarycomputer.microsoft.com:443'] = 24;
  if (typeof window !== 'undefined' && window.location?.hostname) {
    const port = window.location.port || (window.location.protocol === 'https:' ? '443' : '80');
    RequestScheduler.requestsByServer[`${window.location.hostname}:${port}`] = 24;
  }

  // 10-minute in-memory caches (never bulk-fetch STAC on boot)
  const stacCache = new Map();
  const mosaicCache = new Map();
  const headAgeCache = new Map();
  const gibsTimeCache = new Map();
  let cdseStatusPromise = null;
  let cdseStatusOk = false;
  let cdseStatusFailedAtMs = 0;
  let cdseCollections = new Set();
  let cdseDisabledUntilMs = 0;
  const GIBS_DAILY_CACHE_TTL_MS = 15 * 60_000;
  const gibsDailyCache = new Map();
  const gibsDailyInflight = new Map();
  const realEarthTimeCache = new Map();
  const realEarthInflight = new Map();
  let eumetsatTimesCache = null;
  let eumetsatCapInflight = null;

  // Panel selection state
  let panelToken = 0;
  let liveTimeToken = 0;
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
  let overlayOpacity = 1;
  let cacheBust = 0;

  // Lightbox context
  let modalContext = null;
  let lastNadirCoords = null;
  let lastNadirCheckMs = 0;

  // ------------------------------------------------------- helpers ----

  function getGibsDailyOptions(spec, nowMs = Date.now()) {
    const cached = spec?.id ? gibsDailyCache.get(spec.id) : null;
    if (cached?.resolved?.options?.length) return cached.resolved;
    return spec?.useDefaultDate ? null : gibsDailyDateOptions(nowMs);
  }

  function effectiveDateMode(spec, mode) {
    if (spec.useDefaultDate && !gibsDailyCache.get(spec.id)?.resolved) return 'default';
    if (mode === 'today') return 'partial';
    if (mode === 'yesterday') return 'complete';
    if (mode === 'partial' || mode === 'complete' || mode === 'prev') return mode;
    return 'complete';
  }

  function currentDateOption(spec, mode, nowMs = Date.now()) {
    const daily = getGibsDailyOptions(spec, nowMs);
    if (!daily?.options?.length) return null;
    const eff = effectiveDateMode(spec, mode);
    return daily.options.find((o) => o.mode === eff) || daily.options.find((o) => o.complete) || daily.options[0] || null;
  }

  function currentDateStr(spec, mode) {
    const opt = currentDateOption(spec, mode);
    if (opt?.dateStr) return opt.dateStr;
    if (spec.useDefaultDate) return 'default';
    return defaultGibsDate(Date.now());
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

  function fallbackEumetsatBust(bust) {
    return bust || Math.floor(Date.now() / 600_000);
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
      return !timeIso ? withCacheBust(url, fallbackEumetsatBust(cacheBust)) : url;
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
          if (!large) lastNadirCoords = { lat: pos.lat, lon: pos.lon };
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

  async function discoverGibsDailyOptions(spec, force = false) {
    if (!spec || spec.kind !== 'gibs-daily') return null;
    const cached = gibsDailyCache.get(spec.id);
    if (!force && cached && Date.now() - cached.ts < GIBS_DAILY_CACHE_TTL_MS) return cached.resolved;
    if (!force && gibsDailyInflight.has(spec.id)) return gibsDailyInflight.get(spec.id);

    const p = (async () => {
      try {
        const headUrl = `https://gibs.earthdata.nasa.gov/wmts/epsg3857/best/${encodeURIComponent(spec.gibsLayer)}/default/default/${encodeURIComponent(spec.matrixSet)}/0/0/0.${spec.ext}`;
        let latestMs = Date.now();
        try {
          const hr = await fetch(headUrl, {
            method: 'HEAD',
            credentials: 'omit',
            cache: force ? 'no-cache' : 'default',
            signal: AbortSignal.timeout(7000),
          });
          const iso = hr.ok ? hr.headers.get('layer-time-actual') : null;
          const parsed = iso ? Date.parse(iso) : NaN;
          if (Number.isFinite(parsed)) latestMs = parsed;
        } catch { /* fall back to today UTC */ }

        const candidateDates = [0, -1, -2, -3, -4].map((off) => utcDateString(latestMs, off));
        const probed = await Promise.all(candidateDates.map(async (dateStr) => {
          try {
            const url = `https://gibs.earthdata.nasa.gov/wmts/epsg3857/best/${encodeURIComponent(spec.gibsLayer)}/default/${encodeURIComponent(dateStr)}/${encodeURIComponent(spec.matrixSet)}/0/0/0.${spec.ext}`;
            const res = await fetch(url, {
              credentials: 'omit',
              cache: force ? 'no-cache' : 'default',
              signal: AbortSignal.timeout(8000),
            });
            if (!res.ok) return { dateStr, ok: false, bytes: 0 };
            const buf = await res.arrayBuffer();
            return { dateStr, ok: true, bytes: buf.byteLength };
          } catch {
            return { dateStr, ok: false, bytes: 0 };
          }
        }));
        const resolved = resolveProbedGibsDailyOptions(probed, Date.now());
        if (resolved) {
          gibsDailyCache.set(spec.id, { ts: Date.now(), resolved });
          return resolved;
        }
        return null;
      } finally {
        gibsDailyInflight.delete(spec.id);
      }
    })();

    gibsDailyInflight.set(spec.id, p);
    return p;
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

  async function isCdseReady(col = 's2') {
    if (Date.now() < cdseDisabledUntilMs) return false;
    if (!cdseStatusPromise && (!cdseStatusFailedAtMs || Date.now() - cdseStatusFailedAtMs >= 30_000)) {
      const base = String(import.meta.env.BASE_URL || '/');
      const statusUrl = `${base.endsWith('/') ? base : `${base}/`}api/cdse/status`;
      const p = fetch(statusUrl, {
        credentials: 'omit',
        signal: AbortSignal.timeout(3000),
      })
        .then((r) => (r.ok ? r.json() : null))
        .then((data) => {
          if (!data || typeof data.configured !== 'boolean') {
            cdseStatusOk = false;
            cdseStatusFailedAtMs = Date.now();
            if (cdseStatusPromise === p) cdseStatusPromise = null;
            return false;
          }
          cdseStatusOk = Boolean(data.configured);
          cdseStatusFailedAtMs = 0;
          cdseCollections = new Set(Array.isArray(data.collections) ? data.collections : ['s2']);
          return cdseStatusOk;
        })
        .catch(() => {
          cdseStatusOk = false;
          cdseStatusFailedAtMs = Date.now();
          if (cdseStatusPromise === p) cdseStatusPromise = null;
          return false;
        });
      cdseStatusPromise = p;
    }
    if (!cdseStatusPromise) return false;
    const ok = await cdseStatusPromise;
    return ok && cdseCollections.has(col);
  }

  function disableCdseTemporarily(spec, reason = 'quota', { reloadPanel = true } = {}) {
    cdseDisabledUntilMs = Date.now() + 15 * 60_000;
    for (const k of [...stacCache.keys()]) {
      if (k.startsWith('sentinel-2')) stacCache.delete(k);
    }
    const fallbackTarget = spec?.stacProvider === 'mpc-s2' ? 'Planetary Computer' : 'quicklook imagery';
    const msg = reason === 'quota'
      ? `Copernicus quota reached — switching to ${fallbackTarget}.`
      : `Copernicus tiles unavailable — switching to ${fallbackTarget}.`;
    toast?.(msg, 5000);
    if (reloadPanel && spec && activeSpec?.id === spec.id) {
      loadStacForPanel(true);
    }
  }

  async function queryCdseSentinel2(spec) {
    const endpoint = stacEndpointFor('cdse-s2');
    const headFeatures = await postStacSearch(endpoint, {
      collections: [spec.collection],
      limit: 60,
      sortby: [{ field: 'properties.datetime', direction: 'desc' }],
      filter: { op: '=', args: [{ property: 'platform' }, spec.platform] },
      'filter-lang': 'cql2-json',
    });
    let chosen = selectBestCdseS2Datatake(headFeatures);
    const dt = chosen[0]?.properties?.datetime;
    if (!dt) return [];

    // Fetch full datatake when the initial 60-item window may have truncated it.
    if (headFeatures.length >= 60 || chosen.length >= 15) {
      const ms = Date.parse(dt);
      if (Number.isFinite(ms)) {
        const dtWindow = `${new Date(ms - 1000).toISOString()}/${new Date(ms + 1000).toISOString()}`;
        try {
          const full = await postStacSearch(endpoint, {
            collections: [spec.collection],
            limit: 200,
            datetime: dtWindow,
            filter: { op: '=', args: [{ property: 'platform' }, spec.platform] },
            'filter-lang': 'cql2-json',
          });
          if (full.length > chosen.length) chosen = full;
        } catch { /* keep chosen datatake slice */ }
      }
    }

    const baseUrl = String(import.meta.env.BASE_URL || '/');
    const items = chosen
      .map((f) => normalizeStacItem(f, 'cdse-s2', { baseUrl }))
      .filter(Boolean);
    items.sort((a, b) => (b.centerLat - a.centerLat) || (a.centerLon - b.centerLon));
    return items;
  }

  async function queryStac(spec, withCloudFilter = true) {
    const endpoint = stacEndpointFor(spec.stacProvider);
    if (!endpoint) throw new Error('Unknown STAC provider');

    if (spec.fetchAllLatestTimestamp && spec.stacProvider === 'mpc-s2') {
      if (await isCdseReady('s2')) {
        try {
          const cdseItems = await queryCdseSentinel2(spec);
          if (cdseItems.length) return cdseItems;
        } catch { /* silently fall back to Planetary Computer */ }
      }
      try {
        const platformVariants = stacPlatformVariants(spec.platform);
        const headFields = '-assets,-links,-stac_extensions,+id,+properties.datetime,+properties.platform';
        let headFeatures = await getStacSearch(endpoint, {
          collections: [spec.collection],
          limit: 1,
          sortby: '-properties.datetime',
          query: {
            platform: { in: platformVariants },
            's2:nodata_pixel_percentage': { lt: 50 },
          },
          fields: headFields,
        });
        if (!headFeatures.length) {
          headFeatures = await getStacSearch(endpoint, {
            collections: [spec.collection],
            limit: 1,
            sortby: '-properties.datetime',
            query: { platform: { in: platformVariants } },
            fields: headFields,
          });
        }
        const latestDt = headFeatures[0]?.properties?.datetime;
        if (!latestDt) return [];
        const resolvedPlatform = headFeatures[0]?.properties?.platform || spec.platform;

        const allFeatures = await getStacSearch(endpoint, {
          collections: [spec.collection],
          limit: 200,
          datetime: latestDt,
          query: { platform: { eq: resolvedPlatform } },
          fields: '-assets,-links,-stac_extensions,+id,+bbox,+geometry,+properties.datetime,+properties.platform,+properties.eo:cloud_cover,+properties.s2:mgrs_tile,+properties.s2:nodata_pixel_percentage',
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
        fields: '-assets,-links,-stac_extensions,+id,+bbox,+geometry,+properties.datetime,+properties.platform,+properties.eo:cloud_cover',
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
    const burst = spec.fetchLatestBurst ? filterLatestBurst(items, 15 * 60_000) : items;
    if (spec.stacProvider === 'cdse-s3') alignOlciBurstPatches(burst);
    return burst;
  }

  async function registerMpcMosaic(spec, scenes, force = false) {
    const datetime = mosaicDatetimeParam(scenes);
    if (!datetime) throw new Error('Missing mosaic datetime');
    const platform = scenes?.[0]?.platform || spec.platform;
    const query = { platform: { eq: platform } };
    const useCloudFilter = !spec.fetchAllLatestTimestamp
      && Number.isFinite(spec.maxCloud)
      && scenes.every((s) => !Number.isFinite(s?.cloudCover) || s.cloudCover <= spec.maxCloud);
    if (useCloudFilter) {
      query['eo:cloud_cover'] = { lte: spec.maxCloud };
    }
    const key = `${spec.collection}:${platform}:${datetime}:${query['eo:cloud_cover']?.lte ?? 'all'}`;
    const cached = mosaicCache.get(key);
    if (!force && cached && Date.now() - cached.ts < CACHE_TTL_MS) return cached.searchId;

    const res = await fetch('https://planetarycomputer.microsoft.com/api/data/v1/mosaic/register', {
      method: 'POST',
      credentials: 'omit',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        collections: [spec.collection],
        datetime,
        query,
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

  function removeOverlayLayers(overlay) {
    if (!overlay) return;
    if (overlay.removeErrorListener) {
      try { overlay.removeErrorListener(); } catch { /* ignore */ }
    }
    if (overlay.layer) {
      try { viewer.imageryLayers.remove(overlay.layer, true); } catch { /* ignore */ }
    }
    if (overlay.overviewLayer) {
      try { viewer.imageryLayers.remove(overlay.overviewLayer, true); } catch { /* ignore */ }
    }
    for (const ov of overlay.overviewLayers || []) {
      try { viewer.imageryLayers.remove(ov, true); } catch { /* ignore */ }
    }
    for (const extra of overlay.extraLayers || []) {
      try { viewer.imageryLayers.remove(extra, true); } catch { /* ignore */ }
    }
  }

  function finalizeClearedOverlay() {
    activeOverlay = null;
    earthModel?.setImageryActive?.(false, { global: false });
    updateHud();
    syncBrowserActiveButtons();
    if (activeSpec && !syncPanelOverlayButtons()) renderPanel();
  }

  function clearGlobeOverlay() {
    overlayToken++;
    removeOverlayLayers(activeOverlay);
    removeFootprintEntities(activeOverlay?.footprintEntities);
    finalizeClearedOverlay();
  }

  /**
   * Wrap a same-origin CDSE Sentinel Hub Process API tile provider so tiles
   * below z=6 or outside the actual STAC scene footprints return an instant
   * 1x1 transparent canvas without consuming monthly Processing Units.
   */
  function syncOverviewVisibility() {
    const ov = activeOverlay;
    if (!ov || !ov.overviewLayers?.length || ov.minZoom == null) return;
    if (ov.hiResBlocked || ov.hiResHasBlanks) {
      if (ov.overviewHidden) {
        for (const l of ov.overviewLayers) l.show = true;
        ov.overviewHidden = false;
        viewer.scene.requestRender();
      }
      return;
    }
    const carto = Cartographic.fromCartesian(viewer.camera.positionWC);
    const camAlt = carto ? carto.height : Number.POSITIVE_INFINITY;
    const camLatDeg = carto ? Math.abs(CesiumMath.toDegrees(carto.latitude)) : (ov.centerLat ?? 0);
    const switchAltM = computeHiResSwitchAltM(ov.minZoom, camLatDeg, {
      sse: viewer.scene.globe.maximumScreenSpaceError || 2,
      screenHeightPx: viewer.scene.drawingBufferHeight || viewer.scene.canvas?.clientHeight || 900,
      fovyRad: viewer.camera.frustum?.fovy || Math.PI / 3,
    });
    if (!ov.overviewHidden && ov.hiResLoaded && camAlt < switchAltM && viewer.scene.globe.tilesLoaded) {
      for (const l of ov.overviewLayers) l.show = false;
      ov.overviewHidden = true;
      viewer.scene.requestRender();
    } else if (ov.overviewHidden && camAlt >= switchAltM * 1.15) {
      for (const l of ov.overviewLayers) l.show = true;
      ov.overviewHidden = false;
      viewer.scene.requestRender();
    }
  }

  function createPrunedCdseTileProvider(tileUrl, spec, scenes, rect, {
    minZoom: minZoomOpt,
    maxLevel: maxLevelOpt,
    onQuotaError,
    onHiResTileLoaded,
    onBlankTile,
  } = {}) {
    const minZoom = minZoomOpt ?? scenes[0]?.minZoom ?? 6;
    const maxLevel = maxLevelOpt ?? Math.min(scenes[0]?.maxLevel ?? 13, 13);
    // Keep tileWidth/tileHeight at 256 while the proxy returns crisp 512x512 PNGs
    // so Cesium treats them as @2x HiDPI tiles and steps up to z>=6 twice as early.
    const provider = new UrlTemplateImageryProvider({
      url: tileUrl,
      tilingScheme: new WebMercatorTilingScheme(),
      rectangle: rect,
      tileWidth: 256,
      tileHeight: 256,
      maximumLevel: maxLevel,
      credit: new Credit('ESA Copernicus Data Space'),
    });
    const sceneBboxes = scenes.flatMap((s) => scenePruneBboxes(s));
    const origRequestImage = provider.requestImage.bind(provider);
    let fallbackTriggered = false;
    let hiResNotified = false;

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
        (img) => {
          if (img) {
            if (tileHasVisiblePixels(img)) {
              if (!hiResNotified) {
                hiResNotified = true;
                onHiResTileLoaded?.();
              }
            } else {
              onBlankTile?.();
            }
          }
          return img ?? getEmptyTileCanvas();
        },
        (err) => {
          const status = err?.statusCode;
          if (status === 204 || status === 404) return getEmptyTileCanvas();
          if ((status === 429 || status === 502 || status === 503 || status === 403) && !fallbackTriggered) {
            fallbackTriggered = true;
            onQuotaError?.(status);
            return getEmptyTileCanvas();
          }
          throw err;
        },
      );
    };
    return provider;
  }

  /**
   * Wrap a Planetary Computer TiTiler mosaic provider so z < mosaicMinZoom and empty
   * corners outside the actual STAC scene footprints return an instant 1x1 transparent
   * canvas without hitting the network.
   */
  function createPrunedMosaicProvider(searchId, spec, scenes, rect, { onHiResTileLoaded } = {}) {
    const provider = new UrlTemplateImageryProvider({
      url: mpcMosaicTileUrl(searchId, spec.collection),
      tilingScheme: new WebMercatorTilingScheme(),
      rectangle: rect,
      maximumLevel: spec.tileMaxLevel || 15,
      credit: new Credit(spec.attribution),
    });
    const sceneBboxes = scenes.flatMap((s) => scenePruneBboxes(s));
    const minZoom = spec.mosaicMinZoom ?? 9;
    const origRequestImage = provider.requestImage.bind(provider);
    let hiResNotified = false;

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
        (img) => {
          if (img && !hiResNotified && tileHasVisiblePixels(img)) {
            hiResNotified = true;
            onHiResTileLoaded?.();
          }
          return img ?? getEmptyTileCanvas();
        },
        (err) => {
          if (err?.statusCode === 204 || err?.statusCode === 404) return getEmptyTileCanvas();
          throw err;
        },
      );
    };
    return provider;
  }

  function createPrunedSingleMpcProvider(tileUrl, spec, scene, rect, { onHiResTileLoaded } = {}) {
    const provider = new UrlTemplateImageryProvider({
      url: tileUrl,
      tilingScheme: new WebMercatorTilingScheme(),
      rectangle: rect,
      maximumLevel: spec.tileMaxLevel || 15,
      credit: new Credit(spec.attribution),
    });
    const minZoom = spec.mosaicMinZoom ?? 8;
    const origRequestImage = provider.requestImage.bind(provider);
    let hiResNotified = false;

    provider.requestImage = (x, y, level, request) => {
      if (level < minZoom) {
        return Promise.resolve(getEmptyTileCanvas());
      }
      const p = origRequestImage(x, y, level, request);
      if (!p) return p;
      return p.then(
        (img) => {
          if (img && !hiResNotified && tileHasVisiblePixels(img)) {
            hiResNotified = true;
            onHiResTileLoaded?.();
          }
          return img ?? getEmptyTileCanvas();
        },
        (err) => {
          if (err?.statusCode === 204 || err?.statusCode === 404) return getEmptyTileCanvas();
          throw err;
        },
      );
    };
    return provider;
  }

  /**
   * Detect exact bounding box `[uMin, uMax, vMin, vMax]` of non-black pixels on
   * a quicklook image without clamping or rejecting thin swath-edge slivers.
   */
  function detectNonBlackImageBounds(img, threshold = 16) {
    const sw = img.naturalWidth || img.width;
    const sh = img.naturalHeight || img.height;
    if (!sw || !sh) return null;
    try {
      const probeW = Math.min(128, sw);
      const probeH = Math.min(128, sh);
      const pCanvas = document.createElement('canvas');
      pCanvas.width = probeW;
      pCanvas.height = probeH;
      const pCtx = pCanvas.getContext('2d', { willReadFrequently: true });
      if (!pCtx) return null;
      pCtx.drawImage(img, 0, 0, probeW, probeH);
      const data = pCtx.getImageData(0, 0, probeW, probeH).data;
      let minX = probeW;
      let maxX = -1;
      let minY = probeH;
      let maxY = -1;
      for (let y = 0; y < probeH; y++) {
        const rowOff = y * probeW * 4;
        for (let x = 0; x < probeW; x++) {
          const i = rowOff + x * 4;
          if (Math.max(data[i], data[i + 1], data[i + 2]) > threshold) {
            if (x < minX) minX = x;
            if (x > maxX) maxX = x;
            if (y < minY) minY = y;
            if (y > maxY) maxY = y;
          }
        }
      }
      if (maxX < minX || maxY < minY) return null;
      return {
        uMin: minX / probeW,
        uMax: (maxX + 1) / probeW,
        vMin: minY / probeH,
        vMax: (maxY + 1) / probeH,
      };
    } catch {
      return null;
    }
  }

  /**
   * Detect non-padding image UV bounds `[uMin, uMax, vMin, vMax]` on a quicklook
   * (e.g. Sentinel-3 OLCI dark camera side borders ~RGB(2,14,14) and polar-night rows).
   * Bounds are NOT stretched to [0,1] — they simply restrict which source pixels draw
   * so adjacent granules never paint dark borders over each other.
   */
  function detectValidImageUVBounds(img, threshold = 19) {
    const sw = img.naturalWidth || img.width;
    const sh = img.naturalHeight || img.height;
    if (!sw || !sh) return null;
    try {
      const probeW = Math.min(128, sw);
      const probeH = Math.min(128, sh);
      const pCanvas = document.createElement('canvas');
      pCanvas.width = probeW;
      pCanvas.height = probeH;
      const pCtx = pCanvas.getContext('2d', { willReadFrequently: true });
      if (!pCtx) return null;
      pCtx.drawImage(img, 0, 0, probeW, probeH);
      const data = pCtx.getImageData(0, 0, probeW, probeH).data;

      const colMeanMax = (x) => {
        let sum = 0;
        for (let y = 0; y < probeH; y++) {
          const i = (y * probeW + x) * 4;
          sum += Math.max(data[i], data[i + 1], data[i + 2]);
        }
        return sum / probeH;
      };
      const rowMeanMax = (y) => {
        let sum = 0;
        for (let x = 0; x < probeW; x++) {
          const i = (y * probeW + x) * 4;
          sum += Math.max(data[i], data[i + 1], data[i + 2]);
        }
        return sum / probeW;
      };

      let left = 0;
      while (left < probeW - 1 && colMeanMax(left) <= threshold) left++;
      let right = probeW - 1;
      while (right > left && colMeanMax(right) <= threshold) right--;
      let top = 0;
      while (top < probeH - 1 && rowMeanMax(top) <= threshold) top++;
      let bottom = probeH - 1;
      while (bottom > top && rowMeanMax(bottom) <= threshold) bottom--;

      if (right - left < probeW * 0.1 || bottom - top < probeH * 0.1) return null;
      // Add a slight 1-probe-px inset only on trimmed edges to skip JPEG ringing.
      const padX = left > 0 ? 1 / probeW : 0;
      const padXR = right < probeW - 1 ? 1 / probeW : 0;
      const padY = top > 0 ? 1 / probeH : 0;
      const padYB = bottom < probeH - 1 ? 1 / probeH : 0;
      const uMin = Math.min(0.45, Math.max(0, left / probeW + padX));
      const uMax = Math.max(0.55, Math.min(1, (right + 1) / probeW - padXR));
      const vMin = Math.min(0.45, Math.max(0, top / probeH + padY));
      const vMax = Math.max(0.55, Math.min(1, (bottom + 1) / probeH - padYB));
      if (uMax <= uMin || vMax <= vMin) return null;
      return { uMin, uMax, vMin, vMax };
    } catch {
      return null;
    }
  }

  function drawWarpedTriangle(ctx, img, sx0, sy0, sx1, sy1, sx2, sy2, dx0, dy0, dx1, dy1, dx2, dy2) {
    const denom = (sx0 - sx2) * (sy1 - sy2) - (sx1 - sx2) * (sy0 - sy2);
    if (Math.abs(denom) < 1e-9) return;
    const a = ((dx0 - dx2) * (sy1 - sy2) - (dx1 - dx2) * (sy0 - sy2)) / denom;
    const c = ((dx1 - dx2) * (sx0 - sx2) - (dx0 - dx2) * (sx1 - sx2)) / denom;
    const e = dx2 - a * sx2 - c * sy2;
    const b = ((dy0 - dy2) * (sy1 - sy2) - (dy1 - dy2) * (sy0 - sy2)) / denom;
    const d = ((dy1 - dy2) * (sx0 - sx2) - (dy0 - dy2) * (sx1 - sx2)) / denom;
    const f = dy2 - b * sx2 - d * sy2;

    const cx = (dx0 + dx1 + dx2) / 3;
    const cy = (dy0 + dy1 + dy2) / 3;
    const pad = (x, y) => {
      const vx = x - cx;
      const vy = y - cy;
      const len = Math.hypot(vx, vy);
      return len > 1e-6 ? [x + (vx / len) * 0.6, y + (vy / len) * 0.6] : [x, y];
    };
    const [px0, py0] = pad(dx0, dy0);
    const [px1, py1] = pad(dx1, dy1);
    const [px2, py2] = pad(dx2, dy2);

    ctx.save();
    ctx.beginPath();
    ctx.moveTo(px0, py0);
    ctx.lineTo(px1, py1);
    ctx.lineTo(px2, py2);
    ctx.closePath();
    ctx.clip();
    ctx.setTransform(a, b, c, d, e, f);
    ctx.drawImage(img, 0, 0);
    ctx.restore();
  }

  /**
   * Warp an image onto a curved Coons patch within `unionBbox`, optionally
   * restricting source pixels to `uvBounds` without stretching coordinates.
   */
  function drawPatchWarpedImage(ctx, img, patch, unionBbox, canvasW, canvasH, subdiv = 12, uvBounds = null) {
    const [uw, us, ue, un] = unionBbox;
    const spanLon = Math.max(1e-9, ue - uw);
    const spanLat = Math.max(1e-9, un - us);
    const toPx = ([lon, lat]) => [
      ((lon - uw) / spanLon) * canvasW,
      ((un - lat) / spanLat) * canvasH,
    ];
    const sw = img.naturalWidth || img.width;
    const sh = img.naturalHeight || img.height;
    if (!sw || !sh) return;

    const uMin = uvBounds?.uMin ?? 0;
    const uMax = uvBounds?.uMax ?? 1;
    const vMin = uvBounds?.vMin ?? 0;
    const vMax = uvBounds?.vMax ?? 1;
    const uSpan = uMax - uMin;
    const vSpan = vMax - vMin;
    if (uSpan <= 0 || vSpan <= 0) return;

    for (let j = 0; j < subdiv; j++) {
      const v0 = vMin + (j / subdiv) * vSpan;
      const v1 = vMin + ((j + 1) / subdiv) * vSpan;
      const sy0 = v0 * sh;
      const sy1 = v1 * sh;
      for (let i = 0; i < subdiv; i++) {
        const u0 = uMin + (i / subdiv) * uSpan;
        const u1 = uMin + ((i + 1) / subdiv) * uSpan;
        const sx0 = u0 * sw;
        const sx1 = u1 * sw;
        const p00 = toPx(evalCoonsPatch(patch, u0, v0));
        const p10 = toPx(evalCoonsPatch(patch, u1, v0));
        const p11 = toPx(evalCoonsPatch(patch, u1, v1));
        const p01 = toPx(evalCoonsPatch(patch, u0, v1));
        drawWarpedTriangle(ctx, img, sx0, sy0, sx1, sy0, sx1, sy1, p00[0], p00[1], p10[0], p10[1], p11[0], p11[1]);
        drawWarpedTriangle(ctx, img, sx0, sy0, sx1, sy1, sx0, sy1, p00[0], p00[1], p11[0], p11[1], p01[0], p01[1]);
      }
    }
  }

  /**
   * Warp an image onto a 4-corner geographic quadrilateral `{ tl, tr, br, bl }`
   * within `unionBbox` using piecewise affine triangle mapping over an `8×8` grid.
   * Each destination triangle is padded by 0.6 px from its centroid to prevent
   * sub-pixel seams between triangles while keeping texture coordinates exact.
   */
  function drawQuadWarpedImage(ctx, img, quad, unionBbox, canvasW, canvasH, subdiv = 8) {
    const [uw, us, ue, un] = unionBbox;
    const spanLon = Math.max(1e-9, ue - uw);
    const spanLat = Math.max(1e-9, un - us);
    const toPx = ([lon, lat]) => [
      ((lon - uw) / spanLon) * canvasW,
      ((un - lat) / spanLat) * canvasH,
    ];
    const [tl, tr, br, bl] = [quad.tl, quad.tr, quad.br, quad.bl].map(toPx);
    const bilerp = (u, v) => {
      const w00 = (1 - u) * (1 - v);
      const w10 = u * (1 - v);
      const w11 = u * v;
      const w01 = (1 - u) * v;
      return [
        w00 * tl[0] + w10 * tr[0] + w11 * br[0] + w01 * bl[0],
        w00 * tl[1] + w10 * tr[1] + w11 * br[1] + w01 * bl[1],
      ];
    };
    const sw = img.naturalWidth || img.width;
    const sh = img.naturalHeight || img.height;
    if (!sw || !sh) return;

    for (let j = 0; j < subdiv; j++) {
      const v0 = j / subdiv;
      const v1 = (j + 1) / subdiv;
      const sy0 = v0 * sh;
      const sy1 = v1 * sh;
      for (let i = 0; i < subdiv; i++) {
        const u0 = i / subdiv;
        const u1 = (i + 1) / subdiv;
        const sx0 = u0 * sw;
        const sx1 = u1 * sw;
        const p00 = bilerp(u0, v0);
        const p10 = bilerp(u1, v0);
        const p11 = bilerp(u1, v1);
        const p01 = bilerp(u0, v1);
        drawWarpedTriangle(ctx, img, sx0, sy0, sx1, sy0, sx1, sy1, p00[0], p00[1], p10[0], p10[1], p11[0], p11[1]);
        drawWarpedTriangle(ctx, img, sx0, sy0, sx1, sy1, sx0, sy1, p00[0], p00[1], p11[0], p11[1], p01[0], p01[1]);
      }
    }
  }

  async function canvasToSingleTileProvider(canvas, rectangle, credit) {
    if (typeof canvas.toBlob === 'function' && typeof URL?.createObjectURL === 'function') {
      const toBlobType = (type, quality) => new Promise((resolve) => {
        try {
          canvas.toBlob((blob) => resolve(blob), type, quality);
        } catch {
          resolve(null);
        }
      });
      let blob = await toBlobType('image/webp', 0.9);
      if (!blob || blob.type !== 'image/webp') {
        blob = await toBlobType('image/png');
      }
      if (blob) {
        const blobUrl = URL.createObjectURL(blob);
        try {
          return await SingleTileImageryProvider.fromUrl(blobUrl, { rectangle, credit });
        } finally {
          URL.revokeObjectURL(blobUrl);
        }
      }
    }
    const dataUrl = canvas.toDataURL('image/png');
    return SingleTileImageryProvider.fromUrl(dataUrl, { rectangle, credit });
  }

  /**
   * Stitch each scene's lightweight preview (cached by sidebar gallery) into an
   * offscreen canvas aligned to `unionBbox` — warping SAR quads and curved OLCI
   * Coons patches, or drawing rectangular optical thumbnails. Returns 1 or 2
   * `SingleTileImageryProvider`s (split along ±180° if `unionBbox` wraps).
   */
  async function buildSwathOverviewProviders(scenes, unionBbox, credit, bust, isStale, maxDim = 1536) {
    const { width, height } = computeOverviewCanvasSize(unionBbox, maxDim, 256);
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    if (!ctx) return [];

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
        if (!sc?.bbox && !sc?.unwrappedBbox) continue;
        const srcUrl = withCacheBust(sc.overviewUrl || sc.thumbUrl || sc.previewUrl, bust);
        if (!srcUrl) continue;
        const img = await loadSceneThumb(srcUrl);
        if (isStale() || !img || img.naturalWidth === 0) continue;
        if (sc.swathPatch) {
          const uvBounds = detectValidImageUVBounds(img);
          const isCurved = sc.swathPatch.topEdge.length > 2
            || sc.swathPatch.bottomEdge.length > 2
            || sc.swathPatch.leftEdge.length > 2
            || sc.swathPatch.rightEdge.length > 2;
          drawPatchWarpedImage(ctx, img, sc.swathPatch, unionBbox, width, height, isCurved ? 10 : 6, uvBounds);
        } else if (sc.sarQuad) {
          drawQuadWarpedImage(ctx, img, sc.sarQuad, unionBbox, width, height, 8);
        } else if (sc.providerKey === 'cdse-s2') {
          const bounds = detectNonBlackImageBounds(img, 16);
          if (!bounds) continue;
          const nw = img.naturalWidth || img.width;
          const nh = img.naturalHeight || img.height;
          const sx = bounds.uMin * nw;
          const sy = bounds.vMin * nh;
          const sw = Math.max(1, (bounds.uMax - bounds.uMin) * nw);
          const sh = Math.max(1, (bounds.vMax - bounds.vMin) * nh);
          const r = projectBboxToCanvasRect(sc.bbox, unionBbox, width, height);
          if (Array.isArray(sc.footprint) && sc.footprint.length >= 3) {
            const [uw, us, ue, un] = unionBbox;
            const spanLon = Math.max(1e-9, ue - uw);
            const spanLat = Math.max(1e-9, un - us);
            ctx.save();
            ctx.beginPath();
            sc.footprint.forEach(([lon, lat], idx) => {
              const px = ((lon - uw) / spanLon) * width;
              const py = ((un - lat) / spanLat) * height;
              if (idx === 0) ctx.moveTo(px, py);
              else ctx.lineTo(px, py);
            });
            ctx.closePath();
            ctx.clip();
            ctx.drawImage(img, sx, sy, sw, sh, r.x, r.y, r.width, r.height);
            ctx.restore();
          } else {
            ctx.drawImage(img, sx, sy, sw, sh, r.x, r.y, r.width, r.height);
          }
        } else {
          const r = projectBboxToCanvasRect(sc.bbox, unionBbox, width, height);
          ctx.drawImage(img, r.x, r.y, r.width, r.height);
        }
        drawnCount++;
        // Yield between granules so camera flyTo animations stay responsive.
        await new Promise((r) => setTimeout(r, 0));
      }
    }

    await Promise.all(Array.from({ length: concurrency }, worker));
    if (isStale() || drawnCount === 0) return [];

    const [uw, us, ue, un] = unionBbox;
    const makeSplitProvider = async (sx, sw, rectDeg) => {
      if (sw < 2) return null;
      const sub = document.createElement('canvas');
      sub.width = sw;
      sub.height = height;
      const sCtx = sub.getContext('2d');
      if (!sCtx) return null;
      sCtx.drawImage(canvas, sx, 0, sw, height, 0, 0, sw, height);
      return canvasToSingleTileProvider(sub, Rectangle.fromDegrees(...rectDeg), credit);
    };

    if (uw < -180 && ue > -180) {
      const splitX = Math.round(((-180 - uw) / (ue - uw)) * width);
      const parts = await Promise.all([
        makeSplitProvider(0, splitX, [Math.max(-180, uw + 360), us, 180, un]),
        makeSplitProvider(splitX, width - splitX, [-180, us, Math.min(180, ue), un]),
      ]);
      return parts.filter(Boolean);
    }
    if (uw < 180 && ue > 180) {
      const splitX = Math.round(((180 - uw) / (ue - uw)) * width);
      const parts = await Promise.all([
        makeSplitProvider(0, splitX, [Math.max(-180, uw), us, 180, un]),
        makeSplitProvider(splitX, width - splitX, [-180, us, Math.min(180, ue - 360), un]),
      ]);
      return parts.filter(Boolean);
    }

    const clamped = [Math.max(-180, uw), us, Math.min(180, ue), un];
    if (clamped[0] >= clamped[2]) return [];
    const single = await canvasToSingleTileProvider(canvas, Rectangle.fromDegrees(...clamped), credit);
    return single ? [single] : [];
  }

  async function buildSwathOverviewProvider(scenes, unionBbox, credit, bust, isStale, maxDim = 1536) {
    const list = await buildSwathOverviewProviders(scenes, unionBbox, credit, bust, isStale, maxDim);
    return list[0] || null;
  }

  function buildFootprintEntities(sceneOrBbox, { width = 2.5, alpha = 0.95, hex = '#5EC8E5', height = 1500 } = {}) {
    const h = height;
    const parts = Array.isArray(sceneOrBbox?.footprintParts) && sceneOrBbox.footprintParts.length
      ? sceneOrBbox.footprintParts
      : null;
    const rings = parts
      || (Array.isArray(sceneOrBbox?.footprint) && sceneOrBbox.footprint.length >= 3
        ? [sceneOrBbox.footprint]
        : null);
    const addRing = (ring) => {
      if (!Array.isArray(ring) || ring.length < 3) return null;
      const coords = [];
      for (const [lon, lat] of ring) coords.push(lon, lat, h);
      coords.push(ring[0][0], ring[0][1], h);
      const entity = viewer.entities.add({
        polyline: {
          positions: Cartesian3.fromDegreesArrayHeights(coords),
          width,
          material: Color.fromCssColorString(hex).withAlpha(alpha),
        },
      });
      entity._sceneId = sceneOrBbox?.id || '';
      return entity;
    };
    if (rings) {
      return rings.map(addRing).filter(Boolean);
    }
    const bbox = Array.isArray(sceneOrBbox) ? sceneOrBbox : sceneOrBbox?.bbox;
    if (!Array.isArray(bbox) || bbox.length < 4) return [];
    const [west, south, east, north] = bbox;
    const coords = [
      west, south, h,
      east, south, h,
      east, north, h,
      west, north, h,
      west, south, h,
    ];
    const entity = viewer.entities.add({
      polyline: {
        positions: Cartesian3.fromDegreesArrayHeights(coords),
        width,
        material: Color.fromCssColorString(hex).withAlpha(alpha),
      },
    });
    entity._sceneId = sceneOrBbox?.id || '';
    return [entity];
  }

  function buildSwathFootprintEntities(scenes, highlightId = '') {
    const out = [];
    let highlightedScene = null;
    for (const sc of scenes) {
      if (!sc?.bbox && !sc?.footprint && !sc?.footprintParts?.length) continue;
      if (highlightId && sc.id === highlightId) {
        highlightedScene = sc;
        continue;
      }
      out.push(...buildFootprintEntities(sc, { width: 1.2, alpha: 0.5, hex: '#5EC8E5', height: 1500 }));
    }
    if (highlightedScene) {
      out.push(...buildFootprintEntities(highlightedScene, { width: 3.2, alpha: 1.0, hex: '#FFB454', height: 2500 }));
    }
    return out;
  }

  function syncActiveMosaicHighlight(sceneId) {
    if (!activeOverlay?.mosaicAll || !activeSpec || activeOverlay.spec.id !== activeSpec.id) return;
    if (!Array.isArray(activeOverlay.scenes) || !activeOverlay.scenes.length) return;
    removeFootprintEntities(activeOverlay.footprintEntities);
    activeOverlay.footprintEntities = buildSwathFootprintEntities(activeOverlay.scenes, sceneId || '');
    activeOverlay.focusSceneId = sceneId || '';
    viewer.scene.requestRender();
  }

  function buildGeoProviders(url, maxLevel, credit, globeRect) {
    const rects = globeRect ? splitGlobeRect(globeRect) : [];
    if (!rects.length) {
      return [new UrlTemplateImageryProvider({
        url,
        tilingScheme: new WebMercatorTilingScheme(),
        maximumLevel: maxLevel,
        credit,
      })];
    }
    return rects.map((r) => new UrlTemplateImageryProvider({
      url,
      tilingScheme: new WebMercatorTilingScheme(),
      rectangle: Rectangle.fromDegrees(...r),
      maximumLevel: maxLevel,
      credit,
    }));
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
    let extraProviders = [];
    let label = spec.label;
    let sublabel = spec.cadence;
    let footprintEntities = [];
    let overviewPromise = null;
    let extraOverviewPromises = [];
    let mosaicBbox = null;
    let flyTarget = null;
    let hiResBlocked = false;
    let removeErrorListener = null;
    let overlayActualIso = null;
    let usedGibsFallback = false;
    let overlayMinZoom = null;
    let overlayCenterLat = 0;
    let scenePreCleared = false;
    let indexingSublabel = '';
    const markHiResLoaded = () => {
      if (myToken !== overlayToken || !activeOverlay) return;
      activeOverlay.hiResLoaded = true;
      if (activeOverlay.baseSublabel && activeOverlay.sublabel !== activeOverlay.baseSublabel) {
        activeOverlay.sublabel = activeOverlay.baseSublabel;
        updateHud();
      }
      syncOverviewVisibility();
    };
    const markBlankTile = () => {
      if (myToken !== overlayToken || !activeOverlay) return;
      activeOverlay.hiResHasBlanks = true;
      if (activeOverlay.overviewHidden) {
        for (const l of activeOverlay.overviewLayers || []) l.show = true;
        activeOverlay.overviewHidden = false;
        viewer.scene.requestRender();
      }
      if (!activeOverlay.hiResLoaded && activeOverlay.indexingSublabel && activeOverlay.sublabel !== activeOverlay.indexingSublabel) {
        activeOverlay.sublabel = activeOverlay.indexingSublabel;
        updateHud();
      }
    };

    const bust = opts.cacheBust ?? 0;

    try {
      if (spec.kind === 'noaa-goes') {
        const reTime = spec.realEarthProduct
          ? await fetchRealEarthLatestTime(spec.realEarthProduct, !!bust)
          : null;
        if (myToken !== overlayToken) return;
        const goRes = resolveResolutionLabel(spec);
        if (reTime) {
          const url = withCacheBust(realEarthTileUrl(spec.realEarthProduct, reTime), bust);
          const list = buildGeoProviders(url, spec.maxLevel || 7, new Credit('NOAA NESDIS / SSEC RealEarth'), spec.globeRect);
          provider = list[0];
          extraProviders = list.slice(1);
          overlayActualIso = reTime.iso;
          sublabel = [spec.sensorShort, goRes, formatCaptureTime(reTime.iso)].filter(Boolean).join(' · ');
        } else {
          const url = withCacheBust(gibsWmtsUrl(spec.gibsLayer, 'default', spec.matrixSet, spec.ext), bust);
          const list = buildGeoProviders(url, spec.maxLevel, new Credit(spec.attribution), spec.globeRect);
          provider = list[0];
          extraProviders = list.slice(1);
          usedGibsFallback = true;
          sublabel = [spec.sensorShort, goRes, 'NASA GIBS'].filter(Boolean).join(' · ');
        }
      } else if (spec.kind === 'gibs-geo') {
        const v = currentVariant(spec, variantIdx);
        const geoRes = resolveResolutionLabel(spec, { variantIdx });
        const reTime = v?.realEarthProduct
          ? await fetchRealEarthLatestTime(v.realEarthProduct, !!bust)
          : null;
        if (myToken !== overlayToken) return;
        if (reTime) {
          const url = withCacheBust(realEarthTileUrl(v.realEarthProduct, reTime), bust);
          const list = buildGeoProviders(url, v.realEarthMaxLevel || v.maxLevel || 7, new Credit('JMA / SSEC RealEarth'), spec.globeRect);
          provider = list[0];
          extraProviders = list.slice(1);
          overlayActualIso = reTime.iso;
          sublabel = [v.label, geoRes, formatCaptureTime(reTime.iso)].filter(Boolean).join(' · ');
        } else {
          const url = withCacheBust(gibsWmtsUrl(v.layer, 'default', v.matrixSet, v.ext), bust);
          const list = buildGeoProviders(url, v.maxLevel, new Credit(spec.attribution), spec.globeRect);
          provider = list[0];
          extraProviders = list.slice(1);
          usedGibsFallback = true;
          sublabel = [v.label, geoRes, 'Live'].filter(Boolean).join(' · ');
        }
      } else if (spec.kind === 'gibs-daily') {
        await discoverGibsDailyOptions(spec, !!bust);
        if (myToken !== overlayToken) return;
        const opt = currentDateOption(spec, dateMode);
        const dateStr = opt?.dateStr || currentDateStr(spec, dateMode);
        const dailyRes = resolveResolutionLabel(spec);
        const url = withCacheBust(gibsWmtsUrl(spec.gibsLayer, dateStr, spec.matrixSet, spec.ext), bust);
        provider = new UrlTemplateImageryProvider({
          url,
          tilingScheme: new WebMercatorTilingScheme(),
          maximumLevel: spec.maxLevel,
          credit: new Credit(spec.attribution),
        });
        if (dateStr === 'default') {
          sublabel = ['Latest Mosaic', dailyRes].filter(Boolean).join(' · ');
        } else {
          overlayActualIso = `${dateStr}T00:00:00Z`;
          sublabel = opt && !opt.complete
            ? ['Mosaic', dailyRes, `${dateStr} (~${opt.coveragePct}%)`].filter(Boolean).join(' · ')
            : ['Mosaic', dailyRes, dateStr].filter(Boolean).join(' · ');
        }
      } else if (spec.kind === 'eumetsat-wms') {
        const v = currentVariant(spec, variantIdx);
        const eumRes = resolveResolutionLabel(spec, { variantIdx });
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
            ...(eumTime ? { time: eumTime } : { _t: String(fallbackEumetsatBust(bust)) }),
          },
          credit: new Credit(spec.attribution),
        });
        if (eumTime) {
          overlayActualIso = eumTime;
          sublabel = [v.label, eumRes, formatCaptureTime(eumTime)].filter(Boolean).join(' · ');
        } else {
          sublabel = [v.label, eumRes, 'Live'].filter(Boolean).join(' · ');
        }
      } else if (spec.kind === 'stac' && mosaicAll && scenes?.length && spec.supportsSwathDrape) {
        const latestDt = scenes[0]?.datetime;
        const clusterOpts = spec.stacProvider === 'cdse-s3' ? { maxSpanLon: 150, maxGroundSpanLon: 40 } : undefined;
        const clusters = clusterScenesForDrape(scenes, clusterOpts);
        const fallbackBox = unionBboxes(scenes);
        const usableClusters = clusters.length
          ? clusters
          : (fallbackBox ? [{ scenes, bbox: fallbackBox }] : []);
        if (!usableClusters.length) return;
        mosaicBbox = usableClusters[0].bbox;

        removeOverlayLayers(activeOverlay);
        removeFootprintEntities(activeOverlay?.footprintEntities);
        if (activeOverlay) activeOverlay = null;

        footprintEntities = buildSwathFootprintEntities(scenes, opts.focusSceneId || '');
        const targetCluster = (opts.focusSceneId && usableClusters.find((c) => c.scenes.some((s) => s.id === opts.focusSceneId)))
          || usableClusters[0];
        const flyBoxes = targetCluster.scenes
          .map((s) => s?.bbox)
          .filter((b) => Array.isArray(b) && b.length >= 4 && b[2] - b[0] <= 120);
        const clusterFlyBox = computePaddedFlyBbox(
          flyBoxes.length ? flyBoxes : targetCluster.scenes.map((s) => s?.unwrappedBbox).filter(Boolean).map(([w, s, e, n]) => [Math.max(-180, w), s, Math.min(180, e), n]),
          { padFraction: 0.18, minPadDeg: 0.5 },
        );
        if (clusterFlyBox) flyTarget = { type: 'rect', bbox: clusterFlyBox };
        if (shouldFly) {
          disableAutoFollow?.();
          if (clusterFlyBox) {
            if (camera) camera.flyToRectangle(clusterFlyBox, { duration: 1.4, holdMs: 5000 });
            else {
              holdAutoFollow?.(5000);
              viewer.camera.flyTo({
                destination: Rectangle.fromDegrees(clusterFlyBox.west, clusterFlyBox.south, clusterFlyBox.east, clusterFlyBox.north),
                duration: 1.4,
              });
            }
          } else if (wasTracking) {
            camera?.stopTracking({ levelHorizon: true });
          }
        } else if (wasTracking) {
          camera?.stopTracking({ levelHorizon: false });
        }

        const builtLists = await Promise.all(
          usableClusters.map((c) => buildSwathOverviewProviders(
            c.scenes,
            c.bbox,
            new Credit(spec.attribution),
            bust,
            () => myToken !== overlayToken,
            2048,
          ).catch(() => [])),
        );
        const built = builtLists.flat().filter(Boolean);
        if (myToken !== overlayToken) return;
        if (!built.length) {
          removeFootprintEntities(footprintEntities);
          finalizeClearedOverlay();
          toast?.(`Couldn’t drape ${spec.label} swath imagery`, 4000);
          return;
        }
        const cdseCol = spec.stacProvider === 'cdse-s1' ? 's1' : (spec.stacProvider === 'cdse-s3' ? 's3' : '');
        const useCdseSwath = Boolean(cdseCol && (await isCdseReady(cdseCol)));
        if (myToken !== overlayToken) return;
        const base = String(import.meta.env.BASE_URL || '/');
        const onQuotaError = (status) => {
          if (myToken !== overlayToken) return;
          disableCdseTemporarily(spec, status === 429 ? 'quota' : 'unavailable', { reloadPanel: false });
          applyGlobeOverlay(spec, { mosaicAll: true, scenes, focusSceneId: opts.focusSceneId, fly: false });
        };
        if (useCdseSwath && cdseCol === 's1') {
          const polGroups = groupScenesBySarPol(scenes);
          if (polGroups.length) {
            const allBbox = unionBboxes(scenes) || usableClusters[0].bbox;
            overlayMinZoom = 6;
            overlayCenterLat = (allBbox[1] + allBbox[3]) / 2;
            const groupProviders = polGroups.map((g) => {
              // Intentionally omit mode/res so mixed EW/IW and HIGH/MEDIUM bursts render seamlessly.
              const url = cdseTileUrl({ col: 's1', dt: g.dt, pol: g.pol }, base);
              return createPrunedCdseTileProvider(url, spec, g.scenes, Rectangle.fromDegrees(...g.bbox), {
                minZoom: 6,
                maxLevel: 12,
                onHiResTileLoaded: markHiResLoaded,
                onBlankTile: markBlankTile,
                onQuotaError,
              });
            });
            provider = groupProviders[0];
            extraProviders = groupProviders.slice(1);
            overviewPromise = Promise.resolve(built);
            label = spec.label;
            const resScene = scenes.find((s) => s.sarRes === 'HIGH') || scenes[0];
            const cdseRes = resolveResolutionLabel(spec, { scene: resScene, cdseActive: true });
            sublabel = [`${scenes.length} tiles`, cdseRes, latestDt ? formatCaptureTime(latestDt) : '', 'CDSE']
              .filter(Boolean)
              .join(' · ');
            indexingSublabel = sublabel.replace(/· CDSE$/, '· quicklook (CDSE indexing)');
          } else {
            provider = built[0];
            extraProviders = built.slice(1);
            label = spec.label;
            const swathRes = resolveResolutionLabel(spec, { scene: scenes[0] });
            sublabel = [`${scenes.length} tiles`, swathRes || 'Mosaic', latestDt ? formatCaptureTime(latestDt) : '']
              .filter(Boolean)
              .join(' · ');
          }
        } else if (useCdseSwath && cdseCol === 's3') {
          const swathDt = mosaicDatetimeParam(scenes);
          if (swathDt) {
            const clusterBbox = usableClusters[0].bbox;
            const splitRects = (usableClusters.length === 1 && (clusterBbox[0] < -180 || clusterBbox[2] > 180))
              ? splitUnwrappedBbox(clusterBbox)
              : [unionBboxes(scenes) || clusterBbox];
            const allBbox = splitRects[0];
            const url = cdseTileUrl({ col: 's3', dt: swathDt }, base);
            overlayMinZoom = 6;
            overlayCenterLat = (allBbox[1] + allBbox[3]) / 2;
            const s3Providers = splitRects.map((r) => createPrunedCdseTileProvider(url, spec, scenes, Rectangle.fromDegrees(...r), {
              minZoom: 6,
              maxLevel: 9,
              onHiResTileLoaded: markHiResLoaded,
              onBlankTile: markBlankTile,
              onQuotaError,
            }));
            provider = s3Providers[0];
            extraProviders = s3Providers.slice(1);
            overviewPromise = Promise.resolve(built);
            label = spec.label;
            const cdseRes = resolveResolutionLabel(spec, { scene: scenes[0], cdseActive: true });
            sublabel = [`${scenes.length} tiles`, cdseRes, latestDt ? formatCaptureTime(latestDt) : '', 'CDSE']
              .filter(Boolean)
              .join(' · ');
            indexingSublabel = sublabel.replace(/· CDSE$/, '· quicklook (CDSE indexing)');
          } else {
            provider = built[0];
            extraProviders = built.slice(1);
            label = spec.label;
            const swathRes = resolveResolutionLabel(spec, { scene: scenes[0] });
            sublabel = [`${scenes.length} tiles`, swathRes || 'Mosaic', latestDt ? formatCaptureTime(latestDt) : '']
              .filter(Boolean)
              .join(' · ');
          }
        } else {
          provider = built[0];
          extraProviders = built.slice(1);
          label = spec.label;
          const swathRes = resolveResolutionLabel(spec, { scene: scenes[0] });
          sublabel = [`${scenes.length} tiles`, swathRes || 'Mosaic', latestDt ? formatCaptureTime(latestDt) : '']
            .filter(Boolean)
            .join(' · ');
        }
      } else if (spec.kind === 'stac' && mosaicAll && scenes?.length) {
        const latestDt = scenes[0]?.datetime;
        const bbox = unionBboxes(scenes);
        if (!latestDt || !bbox) return;
        mosaicBbox = bbox;
        const rect = Rectangle.fromDegrees(...bbox);
        const clusters = clusterScenesForDrape(scenes);
        const usableClusters = clusters.length ? clusters : [{ scenes, bbox }];
        const targetCluster = (opts.focusSceneId && usableClusters.find((c) => c.scenes.some((s) => s.id === opts.focusSceneId)))
          || usableClusters[0];

        // Clean up prior overlay and begin flyTo + footprint rendering immediately
        // without waiting for mosaic registration or tile overview stitching.
        removeOverlayLayers(activeOverlay);
        removeFootprintEntities(activeOverlay?.footprintEntities);
        if (activeOverlay) activeOverlay = null;

        footprintEntities = buildSwathFootprintEntities(scenes, opts.focusSceneId || '');
        const mosaicFlyBox = computePaddedFlyBbox(
          targetCluster.scenes.map((s) => s?.bbox),
          { padFraction: 0.18, minPadDeg: 0.5 },
        );
        if (mosaicFlyBox) flyTarget = { type: 'rect', bbox: mosaicFlyBox };
        if (shouldFly) {
          disableAutoFollow?.();
          if (mosaicFlyBox) {
            if (camera) camera.flyToRectangle(mosaicFlyBox, { duration: 1.4, holdMs: 5000 });
            else {
              holdAutoFollow?.(5000);
              viewer.camera.flyTo({
                destination: Rectangle.fromDegrees(mosaicFlyBox.west, mosaicFlyBox.south, mosaicFlyBox.east, mosaicFlyBox.north),
                duration: 1.4,
              });
            }
          } else if (wasTracking) {
            camera?.stopTracking({ levelHorizon: true });
          }
        } else if (wasTracking) {
          camera?.stopTracking({ levelHorizon: false });
        }

        const isCdseS2 = scenes[0]?.providerKey === 'cdse-s2';
        let cdseFallbackHandler = null;
        if (isCdseS2) {
          overviewPromise = Promise.all(
            usableClusters.map((c) => buildSwathOverviewProviders(
              c.scenes,
              c.bbox,
              new Credit('ESA Copernicus Data Space'),
              bust,
              () => myToken !== overlayToken,
              2048,
            ).catch(() => [])),
          ).then((lists) => lists.flat().filter(Boolean));
          const cdseTileUrl = scenes[0].tileUrl || cdseS2TileUrl(latestDt, String(import.meta.env.BASE_URL || '/'));
          cdseFallbackHandler = (status) => {
            if (myToken !== overlayToken) return;
            disableCdseTemporarily(spec, status === 429 ? 'quota' : 'unavailable');
            fetchRecentScenes(spec, true)
              .then((mpcScenes) => {
                if (myToken !== overlayToken || !mpcScenes?.length) return;
                applyGlobeOverlay(spec, { mosaicAll: true, scenes: mpcScenes, focusSceneId: opts.focusSceneId, fly: false });
              })
              .catch(() => {});
          };
          overlayMinZoom = scenes[0]?.minZoom ?? 6;
          overlayCenterLat = (bbox[1] + bbox[3]) / 2;
          provider = createPrunedCdseTileProvider(cdseTileUrl, spec, scenes, rect, {
            onHiResTileLoaded: markHiResLoaded,
            onBlankTile: markBlankTile,
            onQuotaError: cdseFallbackHandler,
          });
          label = spec.label;
          sublabel = `${scenes.length} tiles · 10 m/px · ${formatCaptureTime(latestDt)} · CDSE`;
          indexingSublabel = sublabel.replace(/· CDSE$/, '· quicklook (CDSE indexing)');
        } else {
          const otherClusters = usableClusters.filter((c) => c !== targetCluster);
          const buildCluster = (c) => buildSwathOverviewProviders(
            c.scenes,
            c.bbox,
            new Credit(spec.attribution),
            bust,
            () => myToken !== overlayToken,
          ).catch(() => []);
          const targetOverviewPromise = buildCluster(targetCluster);
          const otherOverviewPromises = otherClusters.map((c) => buildCluster(c));
          overviewPromise = Promise.all([targetOverviewPromise, ...otherOverviewPromises])
            .then((lists) => lists.flat().filter(Boolean));

          let searchId = null;
          if (scenes.some((s) => s.tileUrl)) {
            try {
              searchId = await registerMpcMosaic(spec, scenes, !!bust);
            } catch {
              searchId = null;
            }
            if (myToken !== overlayToken) return;
          }
          if (searchId) {
            overlayMinZoom = spec.mosaicMinZoom ?? 9;
            overlayCenterLat = (bbox[1] + bbox[3]) / 2;
            provider = createPrunedMosaicProvider(searchId, spec, scenes, rect, {
              onHiResTileLoaded: markHiResLoaded,
            });
            label = spec.label;
            const mosaicRes = resolveResolutionLabel(spec, { scene: scenes[0] }) || spec.resolution || '10 m/px';
            sublabel = `${scenes.length} tiles · ${mosaicRes} · ${formatCaptureTime(latestDt)}`;
          } else {
            let builtOverview = await targetOverviewPromise;
            let pendingOthers = otherOverviewPromises;
            if (myToken !== overlayToken) return;
            if (!builtOverview.length && otherOverviewPromises.length) {
              const allRest = (await Promise.all(otherOverviewPromises)).flat().filter(Boolean);
              if (myToken !== overlayToken) return;
              builtOverview = allRest;
              pendingOthers = [];
            }
            overviewPromise = null;
            if (!builtOverview.length) {
              removeFootprintEntities(footprintEntities);
              finalizeClearedOverlay();
              toast?.(`Couldn’t load ${spec.label} swath imagery`, 4000);
              return;
            }
            provider = builtOverview[0];
            extraProviders = builtOverview.slice(1);
            if (pendingOthers.length) {
              extraOverviewPromises = pendingOthers;
            }
            hiResBlocked = true;
            label = spec.label;
            const ovRes = resolveResolutionLabel(spec, { scene: scenes[0], hiResBlocked: true });
            sublabel = [`${scenes.length} tiles`, ovRes, formatCaptureTime(latestDt)].filter(Boolean).join(' · ');
            toast?.('High-res zoom tiles from planetarycomputer.microsoft.com are unavailable — showing overview imagery (check Firefox Tracking Protection or ad blocker).', 6000);
          }
        }
      } else if (spec.kind === 'stac' && scene) {
        const [west, south, east, north] = scene.bbox;
        const rect = Rectangle.fromDegrees(west, south, east, north);
        if (scene.providerKey === 'cdse-s2' && scene.tileUrl) {
          overviewPromise = buildSwathOverviewProviders(
            [scene],
            scene.bbox,
            new Credit('ESA Copernicus Data Space'),
            bust,
            () => myToken !== overlayToken,
            512,
          ).catch(() => []);
          overlayMinZoom = scene.minZoom ?? 6;
          overlayCenterLat = (south + north) / 2;
          provider = createPrunedCdseTileProvider(scene.tileUrl, spec, [scene], rect, {
            onHiResTileLoaded: markHiResLoaded,
            onBlankTile: markBlankTile,
            onQuotaError: (status) => {
              if (myToken !== overlayToken) return;
              disableCdseTemporarily(spec, status === 429 ? 'quota' : 'unavailable');
              fetchRecentScenes(spec, true)
                .then((mpcScenes) => {
                  if (myToken !== overlayToken || !mpcScenes?.length) return;
                  const match = mpcScenes.find((s) => s.tileCode && s.tileCode === scene.tileCode) || mpcScenes[0];
                  applyGlobeOverlay(spec, { scene: match, fly: false });
                })
                .catch(() => {});
            },
          });
          const dtStr = scene.datetime ? scene.datetime.slice(0, 16).replace('T', ' ') + 'Z' : '';
          label = `${spec.label}`;
          sublabel = ['10 m/px', dtStr, 'CDSE'].filter(Boolean).join(' · ');
          indexingSublabel = sublabel.replace(/· CDSE$/, '· quicklook (CDSE indexing)');
        } else if (scene.tileUrl) {
          overviewPromise = buildSwathOverviewProviders(
            [scene],
            scene.bbox,
            new Credit(spec.attribution),
            bust,
            () => myToken !== overlayToken,
            512,
          ).catch(() => []);
          overlayMinZoom = spec.mosaicMinZoom ?? 8;
          overlayCenterLat = (south + north) / 2;
          provider = createPrunedSingleMpcProvider(scene.tileUrl, spec, scene, rect, {
            onHiResTileLoaded: markHiResLoaded,
          });
        } else if (scene.sarQuad || scene.swathPatch) {
          const cdseCol = spec.stacProvider === 'cdse-s1' ? 's1' : (spec.stacProvider === 'cdse-s3' ? 's3' : '');
          const useCdseScene = Boolean(cdseCol && scene.datetime && (await isCdseReady(cdseCol)));
          if (myToken !== overlayToken) return;

          // Clear prior overlay and begin camera flight immediately before downloading/warping quicklook.
          removeOverlayLayers(activeOverlay);
          removeFootprintEntities(activeOverlay?.footprintEntities);
          if (activeOverlay) activeOverlay = null;
          scenePreCleared = true;

          footprintEntities = buildFootprintEntities(scene);
          const sceneFlyBox = computePaddedFlyBbox(scenePruneBboxes(scene), {
            padFraction: 1.4,
            minPadDeg: 2.0,
          });
          if (sceneFlyBox) flyTarget = { type: 'rect', bbox: sceneFlyBox };
          if (shouldFly) {
            disableAutoFollow?.();
            if (sceneFlyBox) {
              if (camera) camera.flyToRectangle(sceneFlyBox, { duration: 1.4, holdMs: 5000 });
              else {
                holdAutoFollow?.(5000);
                viewer.camera.flyTo({
                  destination: Rectangle.fromDegrees(sceneFlyBox.west, sceneFlyBox.south, sceneFlyBox.east, sceneFlyBox.north),
                  duration: 1.4,
                });
              }
            }
          } else if (wasTracking) {
            camera?.stopTracking({ levelHorizon: false });
          }

          if (useCdseScene) {
            const url = cdseCol === 's1'
              ? cdseTileUrl({ col: 's1', dt: scene.datetime, pol: scene.sarPol }, String(import.meta.env.BASE_URL || '/'))
              : cdseTileUrl({ col: 's3', dt: scene.datetime }, String(import.meta.env.BASE_URL || '/'));
            const minZoom = 6;
            const maxLevel = cdseCol === 's3' ? 9 : 12;
            const sceneRects = scenePruneBboxes(scene);
            overlayMinZoom = minZoom;
            overlayCenterLat = (south + north) / 2;
            const cdseProviders = sceneRects.map((r) => createPrunedCdseTileProvider(url, spec, [scene], Rectangle.fromDegrees(...r), {
              minZoom,
              maxLevel,
              onHiResTileLoaded: markHiResLoaded,
              onBlankTile: markBlankTile,
              onQuotaError: (status) => {
                if (myToken !== overlayToken) return;
                disableCdseTemporarily(spec, status === 429 ? 'quota' : 'unavailable', { reloadPanel: false });
                applyGlobeOverlay(spec, { scene, fly: false });
              },
            }));
            provider = cdseProviders[0];
            extraProviders = cdseProviders.slice(1);
            overviewPromise = buildSwathOverviewProviders(
              [scene],
              scene.unwrappedBbox || scene.bbox,
              new Credit(spec.attribution),
              bust,
              () => myToken !== overlayToken,
              1024,
            ).catch(() => []);
            label = `${spec.label}`;
            const dtStr = scene.datetime ? scene.datetime.slice(0, 16).replace('T', ' ') + 'Z' : '';
            const cdseRes = resolveResolutionLabel(spec, { scene, cdseActive: true });
            sublabel = [cdseRes, dtStr, 'CDSE'].filter(Boolean).join(' · ');
            indexingSublabel = sublabel.replace(/· CDSE$/, '· quicklook (CDSE indexing)');
          } else {
            const built = await buildSwathOverviewProviders(
              [scene],
              scene.unwrappedBbox || scene.bbox,
              new Credit(spec.attribution),
              bust,
              () => myToken !== overlayToken,
              1024,
            ).catch(() => []);
            if (myToken !== overlayToken) return;
            if (built.length) {
              provider = built[0];
              extraProviders = built.slice(1);
            } else {
              try {
                provider = await SingleTileImageryProvider.fromUrl(scene.previewUrl, {
                  rectangle: rect,
                  credit: new Credit(spec.attribution),
                });
              } catch {
                removeFootprintEntities(footprintEntities);
                finalizeClearedOverlay();
                toast?.(`Couldn’t drape ${spec.label} imagery on globe`, 4000);
                return;
              }
            }
          }
        } else {
          provider = await SingleTileImageryProvider.fromUrl(scene.previewUrl, {
            rectangle: rect,
            credit: new Credit(spec.attribution),
          });
        }
        if (myToken !== overlayToken) return;
        if (!sublabel || sublabel === spec.cadence) {
          label = `${spec.label}`;
          const dtStr = scene.datetime ? scene.datetime.slice(0, 16).replace('T', ' ') + 'Z' : '';
          const resTag = resolveResolutionLabel(spec, { scene, hiResBlocked });
          sublabel = [resTag || 'Scene', dtStr].filter(Boolean).join(' · ');
        }
      } else if (spec.kind === 'stac' && spec.globeOverlay?.type === 'eumetsat-wms') {
        const olciLatestIso = await fetchEumetsatLayerTime(spec.globeOverlay.layer, !!bust);
        if (myToken !== overlayToken) return;
        const olciResolved = spec.globeOverlay.supportsDateToggle
          ? resolveEumetsatDailyTime(dateMode, olciLatestIso, Date.now())
          : null;
        const wmsTime = olciResolved ? olciResolved.timeParam : olciLatestIso;
        provider = new WebMapServiceImageryProvider({
          url: 'https://view.eumetsat.int/geoserver/wms',
          layers: spec.globeOverlay.layer,
          tilingScheme: new WebMercatorTilingScheme(),
          maximumLevel: 7,
          enablePickFeatures: false,
          parameters: {
            transparent: 'true',
            format: 'image/png',
            ...(wmsTime ? { time: wmsTime } : { _t: String(fallbackEumetsatBust(bust)) }),
          },
          credit: new Credit(spec.globeOverlay.attribution),
        });
        label = spec.globeOverlay.label || spec.label;
        const olciRes = resolveResolutionLabel(spec, { isGlobeOverlay: true });
        if (olciResolved) {
          overlayActualIso = olciResolved.timeParam === olciLatestIso
            ? olciLatestIso
            : `${olciResolved.dateStr}T00:00:00Z`;
          sublabel = ['Mosaic', olciRes, olciResolved.displayTime].filter(Boolean).join(' · ');
        } else if (olciLatestIso) {
          overlayActualIso = olciLatestIso;
          sublabel = ['Mosaic', olciRes, formatCaptureTime(olciLatestIso)].filter(Boolean).join(' · ');
        } else {
          sublabel = ['Mosaic', olciRes].filter(Boolean).join(' · ');
        }
      } else {
        return;
      }

      if (myToken !== overlayToken) return;

      const isMpcTiledProvider =
        (spec.stacProvider === 'mpc-s2' || spec.stacProvider === 'mpc-landsat')
        && provider instanceof UrlTemplateImageryProvider
        && !(scenes?.[0]?.providerKey === 'cdse-s2')
        && !(scene?.providerKey === 'cdse-s2');

      const nextLayer = viewer.imageryLayers.addImageryProvider(provider);
      nextLayer.alpha = overlayOpacity;
      if (spec.kind === 'gibs-daily') {
        // NASA GIBS TrueColor daily mosaics are JPEG (no alpha channel) and fill
        // un-imaged / polar-night areas with solid black (0..3/255). Key out near-black
        // no-data pixels in the WebGL shader so the underlying Earth map stays visible
        // while preserving real dark ocean (>= 16/255).
        nextLayer.colorToAlpha = Color.BLACK;
        nextLayer.colorToAlphaThreshold = 0.025;
      }
      const extraLayers = extraProviders.map((ep) => {
        const l = viewer.imageryLayers.addImageryProvider(ep);
        l.alpha = overlayOpacity;
        return l;
      });

      if (isMpcTiledProvider && provider.errorEvent?.addEventListener) {
        let tileErrCount = 0;
        removeErrorListener = provider.errorEvent.addEventListener((err) => {
          if (myToken !== overlayToken || hiResBlocked) return;
          const status = err?.error?.statusCode;
          if (status === 204 || status === 404) return;
          tileErrCount++;
          if (!status || tileErrCount >= 2) {
            hiResBlocked = true;
            if (activeOverlay && activeOverlay.layer === nextLayer) {
              activeOverlay.hiResBlocked = true;
              syncOverviewVisibility();
              updateHud();
              if (activeSpec?.id === spec.id) renderPanel();
            }
            toast?.('High-res zoom tiles from planetarycomputer.microsoft.com appear blocked (check Firefox Tracking Protection or ad blocker).', 6000);
          }
        });
      }

      removeOverlayLayers(activeOverlay);
      if (!mosaicBbox && !scenePreCleared) {
        removeFootprintEntities(activeOverlay?.footprintEntities);
      }

      if (spec.kind === 'stac' && scene && !mosaicAll && !scenePreCleared) {
        footprintEntities = buildFootprintEntities(scene);
        const sceneFlyBox = computePaddedFlyBbox(scenePruneBboxes(scene), {
          padFraction: scene.tileUrl ? 0.45 : 1.4,
          minPadDeg: scene.tileUrl ? 0.4 : 2.0,
        });
        if (sceneFlyBox) flyTarget = { type: 'rect', bbox: sceneFlyBox };
        if (shouldFly) {
          disableAutoFollow?.();
          if (sceneFlyBox) {
            if (camera) camera.flyToRectangle(sceneFlyBox, { duration: 1.4, holdMs: 5000 });
            else {
              holdAutoFollow?.(5000);
              viewer.camera.flyTo({
                destination: Rectangle.fromDegrees(sceneFlyBox.west, sceneFlyBox.south, sceneFlyBox.east, sceneFlyBox.north),
                duration: 1.4,
              });
            }
          }
        } else if (wasTracking) {
          camera?.stopTracking({ levelHorizon: false });
        }
      } else if (spec.kind !== 'stac' || (spec.globeOverlay && !scene && !mosaicAll)) {
        const geoTarget = geoTargetLonLat(spec);
        if (geoTarget) flyTarget = { type: 'point', lon: geoTarget.lon, lat: geoTarget.lat, alt: GEO_OVERLAY_ALT_M };
        if (shouldFly) {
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
        overviewLayers: [],
        extraLayers,
        removeErrorListener,
        hiResBlocked,
        footprintEntities,
        flyTarget,
        opacity: overlayOpacity,
        dateMode,
        variantIdx,
        scene,
        mosaicAll,
        scenes,
        focusSceneId: opts.focusSceneId || '',
        satNorad: activeSpec?.id === spec.id ? (activeSat?.norad ?? null) : null,
        minZoom: overlayMinZoom,
        centerLat: overlayCenterLat,
        hiResLoaded: false,
        hiResHasBlanks: false,
        overviewHidden: false,
        baseSublabel: sublabel,
        indexingSublabel,
      };
      earthModel?.setImageryActive?.(true, { global: isGlobalImageryOverlay(spec, { scene, mosaicAll }) });
      updateHud();
      if (shouldFly) onOverlayApplied?.();
      syncBrowserActiveButtons();
      if (activeSpec) {
        const needsFullRender = spec.kind === 'stac' && hiResBlocked;
        if (needsFullRender || !syncPanelOverlayButtons()) renderPanel();
      }

      if (extraOverviewPromises.length) {
        for (const op of extraOverviewPromises) {
          op.then((more) => {
            if (myToken !== overlayToken || !activeOverlay || activeOverlay.layer !== nextLayer || !more?.length) {
              return;
            }
            for (const mp of more) {
              const ml = viewer.imageryLayers.addImageryProvider(mp);
              ml.alpha = overlayOpacity;
              activeOverlay.extraLayers.push(ml);
            }
            viewer.scene.requestRender();
          }).catch(() => {});
        }
      }

      if (overviewPromise) {
        overviewPromise.then((ovProviders) => {
          const list = Array.isArray(ovProviders) ? ovProviders.filter(Boolean) : (ovProviders ? [ovProviders] : []);
          if (myToken !== overlayToken || !activeOverlay || activeOverlay.layer !== nextLayer || !list.length) {
            return;
          }
          const layers = [];
          for (const ovProvider of list) {
            const idx = viewer.imageryLayers.indexOf(nextLayer);
            const ovLayer = idx >= 0
              ? viewer.imageryLayers.addImageryProvider(ovProvider, idx)
              : viewer.imageryLayers.addImageryProvider(ovProvider);
            ovLayer.alpha = overlayOpacity;
            layers.push(ovLayer);
          }
          activeOverlay.overviewLayer = layers[0] || null;
          activeOverlay.overviewLayers = layers;
          syncOverviewVisibility();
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
          const prefix = spec.kind === 'gibs-daily' || spec.kind === 'stac'
            ? 'Mosaic'
            : (currentVariant(spec, variantIdx)?.label || spec.sensorShort);
          const tsRes = resolveResolutionLabel(spec, {
            variantIdx,
            isGlobeOverlay: spec.kind === 'stac' && !!spec.globeOverlay,
          });
          activeOverlay.sublabel = [prefix, tsRes, formatted].filter(Boolean).join(' · ');
          updateHud();
        });
      }
    } catch (err) {
      if (myToken === overlayToken) {
        console.warn('imagery overlay failed', err);
        if (!activeOverlay) {
          removeFootprintEntities(footprintEntities);
          finalizeClearedOverlay();
        }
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
    gibsDailyCache.delete(activeSpec.id);
    realEarthTimeCache.clear();
    mosaicCache.clear();
    eumetsatTimesCache = null;
    if (!cdseStatusOk) {
      cdseStatusPromise = null;
      cdseStatusFailedAtMs = 0;
    }
    panelState.captureIso = null;
    if (activeSpec.kind === 'stac') {
      stacCache.delete(`${activeSpec.id}:${activeSpec.platform}`);
      loadStacForPanel(true);
    } else if (activeSpec.kind === 'gibs-daily') {
      loadGibsDailyForPanel(true);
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

  async function refreshOverlay() {
    if (!activeOverlay) return;
    const ov = activeOverlay;
    cacheBust = Date.now();
    headAgeCache.clear();
    gibsTimeCache.clear();
    gibsDailyCache.clear();
    realEarthTimeCache.clear();
    mosaicCache.clear();
    eumetsatTimesCache = null;
    if (!cdseStatusOk) {
      cdseStatusPromise = null;
      cdseStatusFailedAtMs = 0;
    }
    if (ov.spec.kind === 'stac' && (ov.mosaicAll || ov.scene)) {
      const cacheKey = `${ov.spec.id}:${ov.spec.platform}`;
      stacCache.delete(cacheKey);
      let freshScenes = ov.scenes;
      let freshScene = ov.scene;
      try {
        const fetched = await fetchRecentScenes(ov.spec, true);
        if (fetched?.length) {
          freshScenes = fetched;
          if (ov.scene && !ov.mosaicAll) {
            freshScene = fetched.find((s) => s.id === ov.scene.id)
              || (ov.scene.tileCode ? fetched.find((s) => s.tileCode === ov.scene.tileCode) : null)
              || fetched[0];
          }
          if (activeSpec?.id === ov.spec.id) {
            panelState.scenes = fetched;
            panelState.loading = false;
            panelState.error = '';
            if (freshScene && !ov.mosaicAll) {
              const idx = fetched.findIndex((s) => s.id === freshScene.id);
              panelState.selectedSceneIdx = idx >= 0 ? idx : 0;
            }
            renderPanel();
          }
        }
      } catch (err) {
        toast?.(`Couldn’t refresh ${ov.spec.label} scenes (${err?.message || 'network error'})`, 4000);
        return;
      }
      if (activeOverlay !== ov) return;
      applyGlobeOverlay(ov.spec, {
        dateMode: ov.dateMode,
        variantIdx: ov.variantIdx,
        scene: ov.mosaicAll ? null : freshScene,
        mosaicAll: ov.mosaicAll,
        scenes: ov.mosaicAll ? freshScenes : null,
        focusSceneId: ov.focusSceneId || '',
        cacheBust,
        fly: false,
      });
      return;
    }
    applyGlobeOverlay(ov.spec, {
      dateMode: ov.dateMode,
      variantIdx: ov.variantIdx,
      scene: ov.scene,
      mosaicAll: ov.mosaicAll,
      scenes: ov.scenes,
      cacheBust,
      fly: false,
    });
    if (activeSpec && activeSpec.id === ov.spec.id) {
      panelState.captureIso = null;
      if (activeSpec.kind === 'stac') loadStacForPanel(true);
      else if (activeSpec.kind === 'gibs-daily') loadGibsDailyForPanel(true);
      else renderPanel();
    }
  }

  // ---------------------------------------------------------- HUD bar ----

  function flyToActiveOverlay() {
    const t = activeOverlay?.flyTarget;
    if (!t) return;
    disableAutoFollow?.();
    if (t.type === 'rect' && t.bbox) {
      if (camera) camera.flyToRectangle(t.bbox, { duration: 1.2, holdMs: 5000 });
      else {
        holdAutoFollow?.(5000);
        viewer.camera.flyTo({
          destination: Rectangle.fromDegrees(t.bbox.west, t.bbox.south, t.bbox.east, t.bbox.north),
          duration: 1.2,
        });
      }
    } else if (t.type === 'point') {
      const dest = Cartesian3.fromDegrees(t.lon, t.lat, t.alt);
      if (camera) camera.flyTo({ destination: dest, duration: 1.2, holdMs: 4000 });
      else {
        holdAutoFollow?.(4000);
        viewer.camera.flyTo({ destination: dest, duration: 1.2 });
      }
    }
  }

  function syncHudMetrics() {
    const hud = $('imagery-hud');
    const open = Boolean(activeOverlay && hud && !hud.hidden);
    document.body.classList.toggle('imagery-hud-open', open);
    const h = open ? Math.ceil(hud.getBoundingClientRect().height) : 0;
    document.documentElement.style.setProperty('--imagery-hud-h', `${h}px`);
  }

  const hudElForResize = $('imagery-hud');
  if (hudElForResize && typeof ResizeObserver !== 'undefined') {
    new ResizeObserver(() => syncHudMetrics()).observe(hudElForResize);
  }

  function updateHud() {
    const hud = $('imagery-hud');
    if (!hud) return;
    if (!activeOverlay) {
      hud.hidden = true;
      hud.innerHTML = '';
      syncHudMetrics();
      return;
    }

    hud.hidden = false;
    hud.innerHTML = '';

    const info = document.createElement('div');
    info.className = 'im-hud-info';
    const title = document.createElement('button');
    title.type = 'button';
    title.className = 'im-hud-title im-hud-title-btn';
    title.textContent = `📷 ${activeOverlay.label}`;
    title.title = `Open ${activeOverlay.label} details`;
    title.addEventListener('click', () => {
      const catalog = getCatalog?.() || [];
      let idx = -1;
      if (activeOverlay.satNorad != null) {
        idx = catalog.findIndex((s) => Number(s.norad) === Number(activeOverlay.satNorad));
      }
      if (idx < 0) idx = findCatalogMatch(activeOverlay.spec, catalog);
      if (idx >= 0) {
        selectByIndex?.(idx);
        const panel = $('infopanel');
        if (panel) {
          panel.hidden = false;
          panel.classList.remove('collapsed');
          const collapseBtn = panel.querySelector('.detail-collapse');
          if (collapseBtn) {
            collapseBtn.textContent = '▾';
            collapseBtn.setAttribute('aria-expanded', 'true');
            collapseBtn.setAttribute('aria-label', 'Collapse panel');
            collapseBtn.title = 'Collapse panel';
          }
        }
      }
    });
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

    const showHudDates = Boolean(
      activeOverlay.spec.supportsDateToggle
      || (!activeOverlay.scene && !activeOverlay.mosaicAll && activeOverlay.spec.globeOverlay?.supportsDateToggle),
    );
    if (showHudDates) {
      const dates = document.createElement('div');
      dates.className = 'im-hud-dates';
      const effMode = effectiveDateMode(activeOverlay.spec, activeOverlay.dateMode);
      const hudDateOpts = activeOverlay.spec.kind === 'gibs-daily'
        ? (getGibsDailyOptions(activeOverlay.spec, Date.now())?.options || gibsDailyDateOptions(Date.now()).options)
        : gibsDailyDateOptions(Date.now()).options;
      for (const opt of hudDateOpts) {
        const isActive = effMode === opt.mode;
        const b = document.createElement('button');
        b.type = 'button';
        b.className = `im-pill${isActive ? ' active' : ''}`;
        b.setAttribute('aria-pressed', String(isActive));
        b.textContent = opt.label;
        b.title = opt.title;
        b.addEventListener('click', () => {
          panelState.dateMode = opt.mode;
          panelState.captureIso = null;
          if (activeSpec?.id === activeOverlay.spec.id) renderPanel();
          applyGlobeOverlay(activeOverlay.spec, { dateMode: opt.mode, variantIdx: activeOverlay.variantIdx, fly: false });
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
      overlayOpacity = Number(slider.value) || 1;
      if (activeOverlay?.layer) activeOverlay.layer.alpha = overlayOpacity;
      if (activeOverlay?.overviewLayer) activeOverlay.overviewLayer.alpha = overlayOpacity;
      for (const ov of activeOverlay?.overviewLayers || []) ov.alpha = overlayOpacity;
      for (const extra of activeOverlay?.extraLayers || []) extra.alpha = overlayOpacity;
      if (activeOverlay) activeOverlay.opacity = overlayOpacity;
    });
    opWrap.append(opLabel, slider);
    hud.appendChild(opWrap);

    if (earthModel) {
      const bordersBtn = document.createElement('button');
      bordersBtn.type = 'button';
      const on = Boolean(earthModel.getState().bordersAboveImagery);
      bordersBtn.className = `im-pill im-hud-borders${on ? ' active' : ''}`;
      bordersBtn.id = 'imagery-hud-borders';
      bordersBtn.setAttribute('aria-pressed', String(on));
      bordersBtn.title = 'Show country borders and place labels on top of draped satellite imagery';
      bordersBtn.textContent = 'Borders';
      bordersBtn.addEventListener('click', () => {
        const next = !earthModel.getState().bordersAboveImagery;
        void earthModel.setBordersAboveImagery(next);
      });
      hud.appendChild(bordersBtn);
    }

    if (activeOverlay.flyTarget) {
      const focusBtn = document.createElement('button');
      focusBtn.type = 'button';
      focusBtn.className = 'im-hud-focus';
      focusBtn.id = 'imagery-hud-focus';
      focusBtn.title = 'Fly back to draped imagery tiles';
      focusBtn.setAttribute('aria-label', 'Fly back to draped imagery tiles');
      focusBtn.textContent = '⌖';
      focusBtn.addEventListener('click', flyToActiveOverlay);
      hud.appendChild(focusBtn);
    }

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
    syncHudMetrics();
    if (typeof requestAnimationFrame !== 'undefined') requestAnimationFrame(syncHudMetrics);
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
    const fallbackUrl = fallbackPreviewUrlForSpec(activeSpec, panelState, 'modal');
    imgEl.onerror = null;
    imgEl.removeAttribute('src');
    if (fallbackUrl) {
      let triedFallback = false;
      imgEl.onerror = () => {
        if (triedFallback) return;
        triedFallback = true;
        imgEl.src = fallbackUrl;
        if (linkEl) linkEl.href = fallbackUrl;
      };
    }
    imgEl.src = url;
    imgEl.alt = `Most recent satellite picture from ${activeSpec.label}`;
    imgEl.classList.toggle('imagery-flip-y', !!modalContext.scene?.flipPreviewY);
    imgEl.classList.toggle('imagery-flip-x', !!modalContext.scene?.flipPreviewX);

    if (activeSpec.kind === 'stac' && modalContext.scene) {
      const s = modalContext.scene;
      const dims = bboxDimensionsKm(s.unwrappedBbox || s.bbox);
      const previewNatW = $('imagery-preview-img')?.naturalWidth || 0;
      const modalRes = resolveResolutionLabel(activeSpec, {
        scene: s,
        hiResBlocked: activeOverlay?.spec.id === activeSpec.id && !!activeOverlay?.hiResBlocked,
        widthKm: dims?.widthKm || 0,
        naturalWidth: previewNatW,
      });
      const parts = [
        s.datetime ? `Captured: ${formatCaptureTime(s.datetime)}` : '',
        formatRelativeAge(s.datetime),
        s.cloudCover != null ? `${Math.round(s.cloudCover)}% cloud` : '',
        dims ? `~${dims.widthKm} × ${dims.heightKm} km` : '',
        `${s.centerLat}°, ${s.centerLon}°`,
        modalRes,
      ].filter(Boolean);
      metaEl.textContent = parts.join(' · ');
    } else if (activeSpec.kind === 'gibs-daily') {
      const opt = currentDateOption(activeSpec, panelState.dateMode);
      const dateStr = opt?.dateStr || currentDateStr(activeSpec, panelState.dateMode);
      const resolvedDate = panelState.captureIso
        ? formatCaptureTime(panelState.captureIso, { dateOnly: true })
        : (dateStr === 'default' ? 'Latest global mosaic' : dateStr);
      const dailyRes = resolveResolutionLabel(activeSpec);
      const statusLabel = opt
        ? (opt.complete ? (opt.delayed ? 'latest available' : 'complete') : `in progress (~${opt.coveragePct}%)`)
        : '';
      metaEl.textContent = [
        dateStr === 'default' ? `Mosaic date: ${resolvedDate}` : `Mosaic date: ${resolvedDate} UTC`,
        statusLabel,
        panelState.previewScope === 'nadir' ? 'Sub-satellite region' : 'Global view',
        dailyRes,
      ].filter(Boolean).join(' · ');
    } else {
      const v = currentVariant(activeSpec, panelState.variantIdx);
      const cap = panelState.captureIso ? `Captured: ${formatCaptureTime(panelState.captureIso)}` : '';
      const geoRes = resolveResolutionLabel(activeSpec, { variantIdx: panelState.variantIdx });
      metaEl.textContent = [v ? v.label : '', geoRes, cap, activeSpec.description].filter(Boolean).join(' · ');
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
    liveTimeToken++;
    activeSat = null;
    activeSatrec = null;
    activeSpec = null;
    lastNadirCoords = null;
    const box = $('info-imagery');
    if (box) {
      box.hidden = true;
      box.innerHTML = '';
    }
  }

  function renderPreviewBlock(container, spec, url, altText, onRetry, { deferSrc = false, fallbackUrl = '', flipY = false, flipX = false, onLoad = null } = {}) {
    const wrap = document.createElement('div');
    wrap.className = 'imagery-preview-wrap';

    const status = document.createElement('div');
    status.className = 'imagery-preview-status';
    status.setAttribute('role', 'status');
    status.setAttribute('aria-live', 'polite');
    status.textContent = 'Loading latest image…';
    wrap.appendChild(status);

    const img = document.createElement('img');
    img.id = 'imagery-preview-img';
    img.className = `imagery-preview${flipY ? ' imagery-flip-y' : ''}${flipX ? ' imagery-flip-x' : ''}`;
    img.crossOrigin = 'anonymous';
    img.alt = altText;
    img.loading = 'eager';
    let triedFallback = false;
    img.addEventListener('load', () => {
      status.hidden = true;
      img.classList.add('loaded');
      onLoad?.(img);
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

    liveTimeToken++;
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
        const isActive = panelState.variantIdx === idx;
        const b = document.createElement('button');
        b.type = 'button';
        b.className = `im-pill${isActive ? ' active' : ''}`;
        b.setAttribute('aria-pressed', String(isActive));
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

      if (spec.supportsDateToggle && !panelState.loading) {
        const effMode = effectiveDateMode(spec, panelState.dateMode);
        const dailyOpts = getGibsDailyOptions(spec, Date.now());
        for (const opt of (dailyOpts?.options || gibsDailyDateOptions(Date.now()).options)) {
          const isActive = effMode === opt.mode;
          const b = document.createElement('button');
          b.type = 'button';
          b.className = `im-pill${isActive ? ' active' : ''}`;
          b.setAttribute('aria-pressed', String(isActive));
          b.textContent = opt.label;
          b.title = opt.title;
          b.addEventListener('click', () => {
            panelState.dateMode = opt.mode;
            panelState.captureIso = null;
            renderPanel();
            if (isSpecGlobed(spec)) {
              applyGlobeOverlay(spec, { dateMode: opt.mode, fly: false });
            }
          });
          controls.appendChild(b);
        }
      }

      for (const sc of ['global', 'nadir']) {
        const isActive = panelState.previewScope === sc;
        const b = document.createElement('button');
        b.type = 'button';
        b.className = `im-pill${isActive ? ' active' : ''}`;
        b.setAttribute('aria-pressed', String(isActive));
        b.textContent = sc === 'global' ? 'Global' : 'Under sat';
        b.addEventListener('click', () => {
          panelState.previewScope = sc;
          lastNadirCoords = null;
          renderPanel();
        });
        controls.appendChild(b);
      }
      box.appendChild(controls);

      if (panelState.loading) {
        pill.textContent = 'Checking…';
      } else {
        const activeDateOpt = currentDateOption(spec, panelState.dateMode);
        if (activeDateOpt) {
          pill.textContent = activeDateOpt.complete
            ? activeDateOpt.dateStr
            : `${activeDateOpt.dateStr} · ~${activeDateOpt.coveragePct}%`;
        } else {
          const dStr = currentDateStr(spec, panelState.dateMode);
          pill.textContent = dStr === 'default' ? 'Latest' : dStr;
        }
      }
    }

    // Mode-specific preview & actions
    if (spec.kind === 'stac') {
      if (panelState.loading) {
        const loading = document.createElement('div');
        loading.className = 'imagery-note';
        loading.setAttribute('role', 'status');
        loading.setAttribute('aria-live', 'polite');
        loading.textContent = 'Fetching latest scene captures…';
        box.appendChild(loading);
      } else if (panelState.error) {
        const errBox = document.createElement('div');
        errBox.className = 'imagery-error';
        errBox.setAttribute('role', 'alert');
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
        empty.setAttribute('role', 'status');
        empty.setAttribute('aria-live', 'polite');
        empty.textContent = 'No recent scene previews returned right now.';
        box.appendChild(empty);
      } else {
        const scene = panelState.scenes[panelState.selectedSceneIdx] || panelState.scenes[0];
        const age = formatRelativeAge(scene.datetime);
        if (age) pill.textContent = age;

        const dims = bboxDimensionsKm(scene.unwrappedBbox || scene.bbox);
        const dimStr = dims ? ` · ~${dims.widthKm} × ${dims.heightKm} km` : '';
        const isSceneHiResBlocked = activeOverlay?.spec.id === spec.id && !!activeOverlay?.hiResBlocked;
        const meta = document.createElement('div');
        meta.className = 'imagery-scene-meta';
        const tileTag = scene.tileCode ? `T${scene.tileCode} · ` : '';
        const orbitLabel = scene.orbitState
          ? `${scene.orbitState.charAt(0).toUpperCase()}${scene.orbitState.slice(1)}${scene.sarMode ? ` ${scene.sarMode}` : ''} · `
          : '';
        const dt = scene.datetime ? `Captured: ${formatCaptureTime(scene.datetime)}` : 'Recent';
        const cloud = scene.cloudCover != null ? ` · ${Math.round(scene.cloudCover)}% cloud` : '';
        const initialRes = resolveResolutionLabel(spec, {
          scene,
          hiResBlocked: isSceneHiResBlocked,
          widthKm: dims?.widthKm || 0,
        });
        const formatStacMeta = (resText) => `${tileTag}${orbitLabel}${dt}${cloud}${dimStr} · ${scene.centerLat}°, ${scene.centerLon}°${resText ? ` · ${resText}` : ''}`;

        renderPreviewBlock(
          box,
          spec,
          scene.previewUrl,
          `Recent capture from ${spec.label}`,
          () => loadStacForPanel(true),
          {
            flipY: !!scene.flipPreviewY,
            flipX: !!scene.flipPreviewX,
            onLoad: (loadedImg) => {
              if (!scene.tileUrl && dims?.widthKm && loadedImg.naturalWidth > 0) {
                const refinedRes = resolveResolutionLabel(spec, {
                  scene,
                  hiResBlocked: isSceneHiResBlocked,
                  widthKm: dims.widthKm,
                  naturalWidth: loadedImg.naturalWidth,
                });
                meta.textContent = formatStacMeta(refinedRes);
              }
            },
          },
        );

        meta.textContent = formatStacMeta(initialRes);
        box.appendChild(meta);

        if (panelState.scenes.length > 1) {
          const countEl = document.createElement('div');
          countEl.className = 'imagery-tile-count';
          const countWord = (spec.supportsMosaic || spec.supportsSwathDrape) ? 'tiles' : 'scenes';
          const thumbNoun = (spec.supportsMosaic || spec.supportsSwathDrape) ? 'Tile' : 'Scene';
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
            const isSelected = idx === panelState.selectedSceneIdx;
            btn.className = `imagery-thumb-btn${isSelected ? ' active' : ''}`;
            if (isSelected) btn.setAttribute('aria-current', 'true');
            const labelParts = [
              sc.tileCode ? `Tile ${sc.tileCode}` : `${thumbNoun} ${idx + 1}`,
              sc.orbitState ? sc.orbitState : '',
              sc.datetime ? formatCaptureTime(sc.datetime) : '',
              sc.cloudCover != null ? `${Math.round(sc.cloudCover)}% cloud` : '',
            ].filter(Boolean);
            const desc = labelParts.join(' · ');
            btn.title = desc;
            btn.setAttribute('aria-label', desc);
            const im = document.createElement('img');
            im.crossOrigin = 'anonymous';
            im.classList.toggle('imagery-flip-y', !!sc.flipPreviewY);
            im.classList.toggle('imagery-flip-x', !!sc.flipPreviewX);
            im.src = sc.thumbUrl || sc.previewUrl;
            im.alt = sc.tileCode ? `Tile ${sc.tileCode}` : `${thumbNoun} ${idx + 1}`;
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
              syncActiveMosaicHighlight(sc.id);
              renderPanel();
            });
            strip.appendChild(btn);
          });
          box.appendChild(strip);
        }

        const actions = document.createElement('div');
        actions.className = 'imagery-actions';

        const hasSwathMosaic = Boolean((spec.supportsMosaic || spec.supportsSwathDrape) && panelState.scenes.length > 1);
        const unitPlural = 'tiles';
        const unitSingular = 'tile';
        if (hasSwathMosaic) {
          const mosaicOpts = { mosaicAll: true, scenes: panelState.scenes, focusSceneId: scene.id };
          const mosaicKey = overlayKeyFor(spec, mosaicOpts);
          const mosaicBtn = document.createElement('button');
          mosaicBtn.type = 'button';
          mosaicBtn.className = `payload-btn imagery-drape-btn${isOverlayActive(mosaicKey) ? ' active' : ''}`;
          mosaicBtn.dataset.overlayKey = mosaicKey;
          mosaicBtn.dataset.drapeLabel = `Fly & drape all ${panelState.scenes.length} ${unitPlural}`;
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

        if (hasSwathMosaic) {
          const sceneKey = overlayKeyFor(spec, { scene });
          const itemLabel = scene.tileCode ? `T${scene.tileCode}` : `#${panelState.selectedSceneIdx + 1}`;
          const singleBtn = document.createElement('button');
          singleBtn.type = 'button';
          singleBtn.className = `payload-btn imagery-secondary-btn${isOverlayActive(sceneKey) ? ' active' : ''}`;
          singleBtn.dataset.overlayKey = sceneKey;
          singleBtn.dataset.drapeLabel = `Fly & drape this ${unitSingular} (${itemLabel})`;
          singleBtn.dataset.removeLabel = `Remove ${unitSingular} ${itemLabel} from Globe`;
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
        if (spec.globeOverlay.supportsDateToggle) {
          const wrap = document.createElement('div');
          wrap.className = 'imagery-globe-controls';
          const pills = document.createElement('div');
          pills.className = 'imagery-pills';
          const effMode = effectiveDateMode(spec, panelState.dateMode);
          for (const opt of gibsDailyDateOptions(Date.now()).options) {
            const isActive = effMode === opt.mode;
            const b = document.createElement('button');
            b.type = 'button';
            b.className = `im-pill${isActive ? ' active' : ''}`;
            b.setAttribute('aria-pressed', String(isActive));
            b.textContent = opt.label;
            b.title = opt.title;
            b.addEventListener('click', () => {
              panelState.dateMode = opt.mode;
              renderPanel();
              if (isOverlayActive(gKey)) {
                applyGlobeOverlay(spec, { dateMode: opt.mode, fly: false });
              }
            });
            pills.appendChild(b);
          }
          olciBtn.addEventListener('click', () => toggleOverlay(spec, {
            dateMode: effectiveDateMode(spec, panelState.dateMode),
          }));
          wrap.append(pills, olciBtn);
          box.appendChild(wrap);
        } else {
          olciBtn.addEventListener('click', () => toggleOverlay(spec, {}));
          box.appendChild(olciBtn);
        }
      }
    } else if (spec.kind === 'gibs-daily' && panelState.loading) {
      const loading = document.createElement('div');
      loading.className = 'imagery-note';
      loading.textContent = 'Checking latest available mosaic…';
      box.appendChild(loading);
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

      const panelRes = resolveResolutionLabel(spec, { variantIdx: panelState.variantIdx });
      const resSuffix = panelRes ? ` · ${panelRes}` : '';

      const dailyOpt = spec.kind === 'gibs-daily' ? currentDateOption(spec, panelState.dateMode) : null;
      if (spec.kind === 'gibs-daily' && (dailyOpt || !spec.useDefaultDate)) {
        const dStr = dailyOpt?.dateStr || currentDateStr(spec, panelState.dateMode);
        panelState.captureIso = `${dStr}T00:00:00Z`;
        if (spec.useDefaultDate) {
          captureMeta.textContent = `Mosaic date: ${dStr} UTC · latest archive${resSuffix}`;
          pill.textContent = dStr;
        } else if (dailyOpt && !dailyOpt.complete) {
          captureMeta.textContent = `Mosaic date: ${dStr} UTC · in progress (~${dailyOpt.coveragePct}%, finishes ~04:00 UTC)${resSuffix}`;
        } else if (dailyOpt?.delayed) {
          captureMeta.textContent = `Mosaic date: ${dStr} UTC · latest available (newer day not yet on NASA GIBS)${resSuffix}`;
        } else {
          captureMeta.textContent = `Mosaic date: ${dStr} UTC · complete global mosaic${resSuffix}`;
        }
      } else {
        if (panelState.captureIso) {
          if (spec.kind === 'gibs-daily') {
            const dOnly = formatCaptureTime(panelState.captureIso, { dateOnly: true });
            captureMeta.textContent = `Mosaic date: ${dOnly} · latest archive${resSuffix}`;
            pill.textContent = dOnly;
          } else {
            captureMeta.textContent = `Captured: ${formatCaptureTime(panelState.captureIso)}${resSuffix}`;
            const rel = formatRelativeAge(panelState.captureIso);
            if (rel) pill.textContent = spec.kind === 'noaa-goes' ? `Live · ${rel}` : rel;
          }
        } else {
          captureMeta.textContent = (spec.kind === 'gibs-daily'
            ? 'Fetching capture date…'
            : 'Checking capture time…') + resSuffix;
        }

        const tokenSnapshot = panelToken;
        const liveTokenSnapshot = liveTimeToken;
        resolveLiveTimestamp(spec, {
          variantIdx: panelState.variantIdx,
          dateMode: panelState.dateMode,
          force: !!cacheBust,
        }).then((iso) => {
          if (tokenSnapshot !== panelToken || liveTokenSnapshot !== liveTimeToken) return;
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
              metaEl.textContent = `Latest feed (exact capture time unavailable)${resSuffix}`;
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
            if (metaEl) metaEl.textContent = `Mosaic date: ${dOnly} · latest archive${resSuffix}`;
            if (p && dOnly) p.textContent = dOnly;
          } else {
            if (metaEl) metaEl.textContent = `Captured: ${formatCaptureTime(iso)}${resSuffix}`;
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
    } else if (activeStacScene?.providerKey === 'cdse-s2') {
      const resHint = spec.nativeResLabel ? `${spec.nativeResLabel.charAt(0).toUpperCase()}${spec.nativeResLabel.slice(1)}. ` : '';
      credit.textContent = `${resHint}${spec.description} Source: ESA Copernicus Data Space.`;
    } else if (
      (spec.stacProvider === 'cdse-s1' || spec.stacProvider === 'cdse-s3')
      && cdseStatusOk
      && Date.now() >= cdseDisabledUntilMs
      && cdseCollections.has(spec.stacProvider === 'cdse-s1' ? 's1' : 's3')
    ) {
      const resHint = spec.stacProvider === 'cdse-s1'
        ? '~10–40 m/px SAR zoomable on globe. '
        : '300 m/px OLCI zoomable on globe. ';
      credit.textContent = `${resHint}${spec.description} Source: ${spec.attribution}.`;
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
      const focusedId = activeOverlay?.mosaicAll && activeOverlay.spec.id === activeSpec.id
        ? activeOverlay.focusSceneId
        : '';
      panelState.selectedSceneIdx = pickDefaultSceneIndex(items, focusedId);
      renderPanel();
      if (activeSpec.supportsMosaic && items.length > 1 && items[0]?.datetime && items[0]?.tileUrl && items[0]?.providerKey !== 'cdse-s2') {
        registerMpcMosaic(activeSpec, items, force).catch(() => {});
      }
    } catch (err) {
      if (myToken !== panelToken) return;
      panelState.loading = false;
      panelState.error = err?.message || 'network error';
      renderPanel();
    }
  }

  async function loadGibsDailyForPanel(force = false) {
    if (!activeSpec || activeSpec.kind !== 'gibs-daily') return;
    const spec = activeSpec;
    const myToken = panelToken;
    const cached = gibsDailyCache.get(spec.id);
    if (!force && cached && Date.now() - cached.ts < GIBS_DAILY_CACHE_TTL_MS) {
      if (cached.resolved?.options?.length
        && !cached.resolved.options.some((o) => o.mode === panelState.dateMode)) {
        panelState.dateMode = cached.resolved.defaultMode || 'complete';
      }
      renderPanel();
      return;
    }
    panelState.loading = true;
    renderPanel();
    const resolved = await discoverGibsDailyOptions(spec, force);
    if (myToken !== panelToken) return;
    panelState.loading = false;
    if (resolved?.options?.length
      && !resolved.options.some((o) => o.mode === panelState.dateMode)) {
      panelState.dateMode = resolved.defaultMode || 'complete';
    }
    renderPanel();
  }

  function show(sat, satrec) {
    clearPanel();
    const spec = resolveImagerySpec(sat);
    if (!spec) return;

    activeSat = sat;
    activeSatrec = satrec;
    activeSpec = spec;
    lastNadirCoords = null;
    panelState = {
      dateMode: activeOverlay?.spec.id === spec.id && !activeOverlay.scene && !activeOverlay.mosaicAll && activeOverlay.dateMode
        ? effectiveDateMode(spec, activeOverlay.dateMode)
        : effectiveDateMode(spec, 'default'),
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
    } else if (spec.kind === 'gibs-daily') {
      loadGibsDailyForPanel(false);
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
          if (window.matchMedia?.('(max-width: 760px), (max-height: 500px) and (pointer: coarse)').matches) {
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

  earthModel?.onBordersAboveImageryChange?.((on) => {
    const bordersBtn = $('imagery-hud-borders');
    if (!bordersBtn) return;
    bordersBtn.classList.toggle('active', Boolean(on));
    bordersBtn.setAttribute('aria-pressed', String(Boolean(on)));
  });

  viewer.camera?.changed?.addEventListener?.(() => syncOverviewVisibility());
  viewer.scene?.globe?.tileLoadProgressEvent?.addEventListener?.((queued) => {
    if (queued === 0) syncOverviewVisibility();
  });
  viewer.clock?.onTick?.addEventListener?.(() => {
    if (activeSpec?.kind !== 'gibs-daily' || panelState.previewScope !== 'nadir' || !activeSatrec || panelState.loading) {
      return;
    }
    const nowMs = Date.now();
    if (nowMs - lastNadirCheckMs < 1500) return;
    lastNadirCheckMs = nowMs;
    const pos = subSatCoords(activeSatrec);
    if (!pos) return;
    if (lastNadirCoords) {
      const dLat = Math.abs(pos.lat - lastNadirCoords.lat);
      const rawDLon = Math.abs(pos.lon - lastNadirCoords.lon);
      const dLon = Math.min(rawDLon, 360 - rawDLon);
      if (Math.max(dLat, dLon) < 5) return;
    }
    const imgEl = $('imagery-preview-img');
    if (!imgEl) return;
    const nextUrl = previewUrlForSpec(activeSpec, panelState, 'panel');
    if (nextUrl && imgEl.src !== nextUrl) {
      imgEl.src = nextUrl;
    }
  });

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
