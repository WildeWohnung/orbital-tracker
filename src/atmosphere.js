// atmosphere.js — Hybrid 3D + draped Earth-to-Space atmospheric, ionospheric,
// geomagnetic, and GNSS propagation visualization + contextual readouts.
// Zero network requests happen on boot until #sec-atmosphere is opened or a
// layer/readout is enabled.

import {
  Cartesian3,
  Color,
  Credit,
  CullFace,
  Ellipsoid,
  EllipsoidGeometry,
  GeometryInstance,
  Material,
  MaterialAppearance,
  PolylineCollection,
  Primitive,
  UrlTemplateImageryProvider,
  VertexFormat,
  WebMercatorTilingScheme,
  JulianDate,
} from 'cesium';
import {
  STORAGE_KEY,
  HEATMAP_LAYERS,
  VECTOR_OVERLAYS,
  GNSS_BANDS,
  getHeatmapConfig,
  selectCompleteGibsDates,
  formatEoDateButtonLabel,
  normalizeAtmoPrefs,
  prefsToSave,
} from './atmosphere-config.js';
import {
  normalizeUtcIso,
  kpToGScale,
  sampleRegularGrid,
  ionoGroupDelayMeters,
  thermosphereModel,
  computeGnssBudget,
} from './atmosphere-math.js';
import {
  wmmField,
  computeDipEquator,
  computeMagneticGrid,
  generateFieldLineSet,
} from './geomag.js';
import {
  ensureSummary,
  ensureGlotec,
  ensureOvation,
  ensureDrap,
  getCachedSpaceWeather,
} from './space-weather-data.js';
import { gibsWmtsUrl, utcDateString, formatRelativeAge, formatCaptureTime } from './imagery-sources.js';
import { esc } from './esc.js';

const SHELL_W = 360;
const SHELL_H = 180;
const REFRESH_MS = 5 * 60_000;
const WARP_THRESHOLD_MS = 2 * 3600_000;

function loadPrefs() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    return normalizeAtmoPrefs(raw ? JSON.parse(raw) : null);
  } catch {
    return normalizeAtmoPrefs(null);
  }
}

function savePrefs(state) {
  try {
    localStorage.setItem(STORAGE_KEY, prefsToSave(state));
  } catch { /* private mode / quota */ }
}

function lerpColor(stops, t) {
  const c = Math.max(0, Math.min(1, t));
  for (let i = 0; i < stops.length - 1; i++) {
    const [t0, r0, g0, b0, a0] = stops[i];
    const [t1, r1, g1, b1, a1] = stops[i + 1];
    if (c <= t1 || i === stops.length - 2) {
      const f = t1 > t0 ? (c - t0) / (t1 - t0) : 0;
      return [
        Math.round(r0 + (r1 - r0) * f),
        Math.round(g0 + (g1 - g0) * f),
        Math.round(b0 + (b1 - b0) * f),
        Math.round(a0 + (a1 - a0) * f),
      ];
    }
  }
  return [0, 0, 0, 0];
}

// Cesium EllipsoidGeometry maps u=0..1 to lon 0..360 deg (0->+180->-180->0),
// and v=1..0 (top-to-bottom of canvas) to lat +90..-90 deg.
function lonLatAtPixel(px, py, w = SHELL_W, h = SHELL_H) {
  const lonRaw = ((px + 0.5) / w) * 360;
  const lonDeg = lonRaw > 180 ? lonRaw - 360 : lonRaw;
  const latDeg = 90 - ((py + 0.5) / h) * 180;
  return { lonDeg, latDeg };
}

const TEC_STOPS = [
  [0.00, 11, 44, 92, 70],
  [0.25, 13, 122, 156, 155],
  [0.50, 38, 196, 133, 195],
  [0.75, 245, 198, 59, 225],
  [1.00, 240, 71, 54, 245],
];

const DRAP_STOPS = [
  [0.00, 24, 52, 82, 0],
  [0.06, 44, 162, 95, 130],
  [0.30, 242, 201, 76, 195],
  [0.65, 235, 87, 87, 230],
  [1.00, 214, 51, 132, 245],
];

const MAG_STOPS = [
  [0.00, 217, 56, 112, 225],
  [0.25, 142, 59, 155, 195],
  [0.52, 55, 101, 179, 155],
  [0.78, 35, 166, 166, 165],
  [1.00, 168, 230, 207, 195],
];

const AURORA_STOPS = [
  [0.00, 0, 0, 0, 0],
  [0.05, 18, 180, 110, 0],
  [0.18, 45, 255, 155, 155],
  [0.55, 140, 255, 105, 220],
  [0.82, 255, 95, 155, 245],
  [1.00, 255, 210, 245, 255],
];

function paintShellCanvas(kind, data) {
  const canvas = document.createElement('canvas');
  canvas.width = SHELL_W;
  canvas.height = SHELL_H;
  const ctx = canvas.getContext('2d');
  const img = ctx.createImageData(SHELL_W, SHELL_H);
  const out = img.data;

  if (kind === 'tec' && data) {
    for (let py = 0; py < SHELL_H; py++) {
      for (let px = 0; px < SHELL_W; px++) {
        const { lonDeg, latDeg } = lonLatAtPixel(px, py);
        const v = sampleRegularGrid(data, data.tec, latDeg, lonDeg);
        const idx = (py * SHELL_W + px) * 4;
        if (!Number.isFinite(v)) { out[idx + 3] = 0; continue; }
        const t = Math.min(1, Math.max(0, v / 100));
        const [r, g, b, a] = lerpColor(TEC_STOPS, t);
        out[idx] = r; out[idx + 1] = g; out[idx + 2] = b; out[idx + 3] = a;
      }
    }
  } else if (kind === 'drap' && data) {
    for (let py = 0; py < SHELL_H; py++) {
      for (let px = 0; px < SHELL_W; px++) {
        const { lonDeg, latDeg } = lonLatAtPixel(px, py);
        const mhz = sampleRegularGrid(data, data.freq, latDeg, lonDeg);
        const idx = (py * SHELL_W + px) * 4;
        if (!Number.isFinite(mhz) || mhz < 0.35) { out[idx + 3] = 0; continue; }
        const t = Math.min(1, mhz / 32);
        const [r, g, b, a] = lerpColor(DRAP_STOPS, t);
        out[idx] = r; out[idx + 1] = g; out[idx + 2] = b; out[idx + 3] = a;
      }
    }
  } else if (kind === 'magnetic' && data) {
    // data is computeMagneticGrid(500, date, 5, 5)
    const magGrid = {
      cols: data.cols, rows: data.rows,
      lonMin: -180 + 0.5 * data.dLon, lonStep: data.dLon,
      latMin: 90, latStep: -data.dLat,
    };
    const saaThresh = data.saaThresholdNt;
    const fValues = new Float32Array(SHELL_W * SHELL_H);
    for (let py = 0; py < SHELL_H; py++) {
      for (let px = 0; px < SHELL_W; px++) {
        const { lonDeg, latDeg } = lonLatAtPixel(px, py);
        const f = sampleRegularGrid(magGrid, data.fGrid, latDeg, lonDeg);
        fValues[py * SHELL_W + px] = f;
        const idx = (py * SHELL_W + px) * 4;
        const t = (f - 17000) / (56000 - 17000);
        const [r, g, b, a] = lerpColor(MAG_STOPS, t);
        out[idx] = r; out[idx + 1] = g; out[idx + 2] = b; out[idx + 3] = a;
      }
    }
    // Crisp magenta SAA contour where F crosses saaThresholdNt within |lat| < 55
    for (let py = 1; py < SHELL_H - 1; py++) {
      const { latDeg } = lonLatAtPixel(0, py);
      if (Math.abs(latDeg) >= 55) continue;
      for (let px = 0; px < SHELL_W; px++) {
        const cur = fValues[py * SHELL_W + px];
        if (cur >= saaThresh) continue;
        const n1 = fValues[py * SHELL_W + ((px + 1) % SHELL_W)];
        const n2 = fValues[py * SHELL_W + ((px - 1 + SHELL_W) % SHELL_W)];
        const n3 = fValues[(py + 1) * SHELL_W + px];
        const n4 = fValues[(py - 1) * SHELL_W + px];
        if (n1 >= saaThresh || n2 >= saaThresh || n3 >= saaThresh || n4 >= saaThresh) {
          const idx = (py * SHELL_W + px) * 4;
          out[idx] = 255; out[idx + 1] = 110; out[idx + 2] = 199; out[idx + 3] = 255;
        }
      }
    }
  } else if (kind === 'aurora' && data) {
    for (let py = 0; py < SHELL_H; py++) {
      for (let px = 0; px < SHELL_W; px++) {
        const { lonDeg, latDeg } = lonLatAtPixel(px, py);
        const p = sampleRegularGrid(data, data.prob, latDeg, lonDeg);
        const idx = (py * SHELL_W + px) * 4;
        if (!Number.isFinite(p) || p < 5) { out[idx + 3] = 0; continue; }
        const [r, g, b, a] = lerpColor(AURORA_STOPS, Math.min(1, p / 95));
        out[idx] = r; out[idx + 1] = g; out[idx + 2] = b; out[idx + 3] = a;
      }
    }
  }

  ctx.putImageData(img, 0, 0);
  return canvas;
}

function createEllipsoidShellPrimitive(canvas, altKm, alpha) {
  const altM = altKm * 1000;
  const radii = new Cartesian3(
    Ellipsoid.WGS84.radii.x + altM,
    Ellipsoid.WGS84.radii.y + altM,
    Ellipsoid.WGS84.radii.z + altM,
  );
  const geometry = new EllipsoidGeometry({
    radii,
    stackPartitions: 64,
    slicePartitions: 128,
    vertexFormat: VertexFormat.POSITION_AND_ST,
  });
  const material = Material.fromType('Image', {
    image: canvas,
    color: new Color(1, 1, 1, alpha),
  });
  return new Primitive({
    geometryInstances: new GeometryInstance({ geometry }),
    appearance: new MaterialAppearance({
      material,
      flat: true,
      translucent: true,
      renderState: {
        depthMask: false,
        cull: { enabled: true, face: CullFace.BACK },
      },
    }),
    asynchronous: false,
    allowPicking: false,
  });
}

export function initAtmosphere({
  viewer,
  earthModel,
  getCatalog,
  getLastBuf,
  getSelected,
  isEarthActive,
  onReadoutsChange,
}) {
  const $ = (id) => document.getElementById(id);
  const state = loadPrefs();

  let summaryLoaded = false;
  let heatmapPrim = null;
  let heatmapPrimKind = null;
  let auroraPrim = null;
  let eoImageryLayer = null;
  let heatmapToken = 0;
  let auroraToken = 0;
  let magGridCache = null;
  const gibsDatesCache = new Map(); // layerId -> { ts, dates: string[] }
  const gibsDatesInFlight = new Map();
  const eoSelectedDates = new Map(); // layerId -> 'YYYY-MM-DD'
  const layerStatus = { heatmap: null, aurora: null, fieldLines: null };

  // Pooled 3D polyline collections (never call removeAll() with custom materials on ticks)
  const fieldLinesCol = viewer.scene.primitives.add(new PolylineCollection());
  let fieldLinesBuiltYear = null;
  const dipEquatorCol = viewer.scene.primitives.add(new PolylineCollection());
  let dipEquatorBuiltYear = null;

  // Contextual readout throttle & active ground location tracking
  let lastSatReadoutMs = 0;
  let lastSatNorad = null;
  const activeGnssTargets = new Map(); // containerId -> { el, latDeg, lonDeg, altM, lastSig }

  function removeHeatmapVisuals() {
    if (heatmapPrim) {
      try { viewer.scene.primitives.remove(heatmapPrim); } catch { /* ignore */ }
      heatmapPrim = null;
      heatmapPrimKind = null;
    }
    if (eoImageryLayer) {
      try { viewer.imageryLayers.remove(eoImageryLayer, true); } catch { /* ignore */ }
      eoImageryLayer = null;
      earthModel?.setImageryActive?.(false, { global: false, source: 'atmosphere' });
    }
    setDipEquatorVisible(false);
  }

  function removeAuroraVisual() {
    if (auroraPrim) {
      try { viewer.scene.primitives.remove(auroraPrim); } catch { /* ignore */ }
      auroraPrim = null;
    }
  }

  function setDipEquatorVisible(show, date = getClockDate()) {
    if (!show) {
      for (let i = 0; i < dipEquatorCol.length; i++) dipEquatorCol.get(i).show = false;
      return;
    }
    const yr = date.getUTCFullYear() + date.getUTCMonth() / 12;
    if (!dipEquatorCol.length || Math.abs(yr - (dipEquatorBuiltYear ?? -999)) > 0.25) {
      const pts = computeDipEquator(date, 5);
      const positions = pts.map(([lon, lat]) => Cartesian3.fromDegrees(lon, lat, 508_000));
      if (!dipEquatorCol.length) {
        dipEquatorCol.add({
          positions,
          width: 1.8,
          material: Material.fromType('Color', { color: Color.WHITE.withAlpha(Math.min(1, 0.95 * state.opacity)) }),
          show: true,
        });
      } else {
        dipEquatorCol.get(0).positions = positions;
        dipEquatorCol.get(0).material.uniforms.color = Color.WHITE.withAlpha(Math.min(1, 0.95 * state.opacity));
        dipEquatorCol.get(0).show = true;
      }
      dipEquatorBuiltYear = yr;
    } else {
      dipEquatorCol.get(0).material.uniforms.color = Color.WHITE.withAlpha(Math.min(1, 0.95 * state.opacity));
      dipEquatorCol.get(0).show = true;
    }
  }

  function syncFieldLines(show, date = getClockDate()) {
    if (!show) {
      for (let i = 0; i < fieldLinesCol.length; i++) fieldLinesCol.get(i).show = false;
      return;
    }
    const yr = date.getUTCFullYear() + date.getUTCMonth() / 12;
    if (!fieldLinesCol.length || Math.abs(yr - (fieldLinesBuiltYear ?? -999)) > 0.5) {
      const lines = generateFieldLineSet(date);
      while (fieldLinesCol.length < lines.length) {
        fieldLinesCol.add({
          positions: [],
          width: 1.25,
          material: Material.fromType('Color', { color: Color.CYAN.withAlpha(0.5) }),
          show: false,
        });
      }
      for (let i = 0; i < fieldLinesCol.length; i++) {
        const pl = fieldLinesCol.get(i);
        if (i < lines.length) {
          const line = lines[i];
          const colCss = line.lShell < 2.0 ? '#5be0c8' : line.lShell < 3.4 ? '#5ec8e5' : '#b88cff';
          pl.positions = line.pointsKm.map(([x, y, z]) => new Cartesian3(x * 1000, y * 1000, z * 1000));
          pl.material.uniforms.color = Color.fromCssColorString(colCss).withAlpha(0.8 * state.opacity);
          pl.show = true;
        } else {
          pl.show = false;
        }
      }
      fieldLinesBuiltYear = yr;
    } else {
      const alpha = 0.8 * state.opacity;
      for (let i = 0; i < fieldLinesCol.length; i++) {
        const pl = fieldLinesCol.get(i);
        const col = pl.material?.uniforms?.color;
        if (col) pl.material.uniforms.color = col.withAlpha(alpha);
        pl.show = pl.positions.length > 0;
      }
    }
  }

  function getClockDate() {
    try { return JulianDate.toDate(viewer.clock.currentTime); } catch { return new Date(); }
  }

  function updateWarpNotice() {
    const el = $('atmo-warp-note');
    if (!el) return;
    const usesSwpc = state.aurora || state.readouts || ['tec', 'drap'].includes(state.heatmap);
    const warped = Math.abs(getClockDate().getTime() - Date.now()) > WARP_THRESHOLD_MS;
    el.hidden = !(usesSwpc && warped);
  }

  function syncOpacityVisuals() {
    if (heatmapPrim?.appearance?.material?.uniforms?.color) {
      heatmapPrim.appearance.material.uniforms.color = new Color(1, 1, 1, state.opacity);
    }
    if (auroraPrim?.appearance?.material?.uniforms?.color) {
      auroraPrim.appearance.material.uniforms.color = new Color(1, 1, 1, Math.min(1, state.opacity + 0.15));
    }
    if (eoImageryLayer) {
      eoImageryLayer.alpha = state.opacity;
    }
    const dipAlpha = Math.min(1, 0.95 * state.opacity);
    for (let i = 0; i < dipEquatorCol.length; i++) {
      const col = dipEquatorCol.get(i).material?.uniforms?.color;
      if (col) dipEquatorCol.get(i).material.uniforms.color = col.withAlpha(dipAlpha);
    }
    const fieldAlpha = 0.8 * state.opacity;
    for (let i = 0; i < fieldLinesCol.length; i++) {
      const col = fieldLinesCol.get(i).material?.uniforms?.color;
      if (col) fieldLinesCol.get(i).material.uniforms.color = col.withAlpha(fieldAlpha);
    }
    viewer.scene.requestRender();
  }

  function renderSummaryStrip(entry) {
    const badge = $('atmo-status-badge');
    const strip = $('atmo-sw-strip');
    const meta = $('atmo-sw-meta');
    if (!strip) return;
    const d = entry?.data;
    if (!d) {
      if (badge) badge.textContent = entry?.source === 'unavailable' ? 'offline' : '—';
      if (meta) meta.textContent = 'Space weather unavailable right now';
      return;
    }
    const g = kpToGScale(d.kp ?? 0);
    if (badge) {
      badge.textContent = d.kp != null ? `Kp ${d.kp.toFixed(1)} · ${d.gLabel}` : d.gLabel;
      badge.style.color = g.color;
    }
    const kpTxt = d.kp != null ? d.kp.toFixed(2) : '—';
    const f107Txt = d.f107 != null ? `${Math.round(d.f107)}` : '—';
    const windTxt = d.windSpeed != null ? `${Math.round(d.windSpeed)}` : '—';
    const bzTxt = d.bz != null ? `${d.bz >= 0 ? '+' : ''}${d.bz.toFixed(1)}` : '—';

    strip.innerHTML =
      `<div class="atmo-chip"><span class="atmo-chip-k">Kp · Storm</span><span class="atmo-chip-v" style="color:${g.color}">${kpTxt} · ${esc(d.gLabel)}</span></div>` +
      `<div class="atmo-chip"><span class="atmo-chip-k">Solar F10.7</span><span class="atmo-chip-v">${f107Txt} sfu</span></div>` +
      `<div class="atmo-chip"><span class="atmo-chip-k">Solar Wind</span><span class="atmo-chip-v">${windTxt} km/s</span></div>` +
      `<div class="atmo-chip"><span class="atmo-chip-k">IMF Bz</span><span class="atmo-chip-v">${bzTxt} nT</span></div>`;

    if (meta) {
      const iso = normalizeUtcIso(entry.timestampIso);
      const age = iso ? formatRelativeAge(iso) : '';
      const stamp = iso ? formatCaptureTime(iso) : '';
      const src = entry.source === 'snapshot' ? '6h fallback snapshot' : entry.source === 'live' ? 'NOAA SWPC live' : 'cached';
      meta.textContent = [src, age, stamp ? `(${stamp})` : ''].filter(Boolean).join(' · ');
    }
  }

  function renderHeatmapLegend() {
    const box = $('atmo-legend');
    if (!box) return;
    const cfg = getHeatmapConfig(state.heatmap);
    if (!cfg || cfg.id === 'none' || !cfg.legend) {
      box.hidden = true;
      return;
    }
    box.hidden = false;
    const ticksHtml = cfg.legend.ticks.map((t) => `<span>${esc(t)}</span>`).join('');
    box.innerHTML =
      `<div class="atmo-leg-bar" style="background:${cfg.legend.gradient}"></div>` +
      `<div class="atmo-leg-ticks">${ticksHtml}</div>` +
      `<div class="atmo-leg-note">${esc(cfg.legend.note)}</div>`;
  }

  function renderActiveLayerMeta() {
    const box = $('atmo-active-meta');
    if (!box) return;
    const lines = [];
    if (layerStatus.heatmap) lines.push(layerStatus.heatmap);
    if (layerStatus.aurora) lines.push(layerStatus.aurora);
    if (layerStatus.fieldLines) lines.push(layerStatus.fieldLines);
    if (!lines.length) {
      box.hidden = true;
      box.innerHTML = '';
      return;
    }
    box.hidden = false;
    box.innerHTML = lines.map((l) =>
      `<div class="atmo-meta-line"><strong>${esc(l.label)}:</strong> ${esc(l.text)}</div>`,
    ).join('');
  }

  function syncEoDateRow(dates = null, selectedDate = null) {
    const row = $('atmo-eo-date-row');
    const toggle = $('atmo-eo-date-toggle');
    if (!row || !toggle) return;
    const cfg = getHeatmapConfig(state.heatmap);
    if (cfg.kind !== 'gibs') {
      row.hidden = true;
      toggle.innerHTML = '';
      return;
    }
    row.hidden = false;
    if (!dates) {
      toggle.innerHTML = '<span class="atmo-date-checking">checking…</span>';
      return;
    }
    const nowMs = Date.now();
    toggle.innerHTML = dates.map((d) => {
      const active = d === selectedDate;
      const lbl = formatEoDateButtonLabel(d, nowMs);
      return `<button type="button" class="atmo-date-btn${active ? ' active' : ''}" data-eo-date="${esc(d)}" aria-pressed="${active}" title="${esc(d)} (full-globe mosaic)">${esc(lbl)}</button>`;
    }).join('');
  }

  async function discoverCompleteGibsDates(cfg) {
    const cached = gibsDatesCache.get(cfg.id);
    if (cached && Date.now() - cached.ts < 15 * 60_000) return cached.dates;
    if (gibsDatesInFlight.has(cfg.id)) return gibsDatesInFlight.get(cfg.id);

    const p = (async () => {
      try {
        const headUrl = `https://gibs.earthdata.nasa.gov/wmts/epsg3857/best/${encodeURIComponent(cfg.gibsLayer)}/default/default/${encodeURIComponent(cfg.matrixSet)}/0/0/0.${cfg.ext}`;
        let latestMs = Date.now() - 86_400_000;
        try {
          const hr = await fetch(headUrl, { method: 'HEAD', credentials: 'omit', signal: AbortSignal.timeout(7000) });
          const iso = hr.ok ? hr.headers.get('layer-time-actual') : null;
          const parsed = iso ? Date.parse(iso) : NaN;
          if (Number.isFinite(parsed)) latestMs = parsed;
        } catch { /* fall back to yesterday UTC */ }

        const candidateDates = [0, -1, -2, -3].map((off) => utcDateString(latestMs, off));
        const probed = await Promise.all(candidateDates.map(async (dateStr) => {
          try {
            const url = `https://gibs.earthdata.nasa.gov/wmts/epsg3857/best/${encodeURIComponent(cfg.gibsLayer)}/default/${encodeURIComponent(dateStr)}/${encodeURIComponent(cfg.matrixSet)}/0/0/0.${cfg.ext}`;
            const res = await fetch(url, { credentials: 'omit', signal: AbortSignal.timeout(8000) });
            if (!res.ok) return { dateStr, ok: false, bytes: 0 };
            const buf = await res.arrayBuffer();
            return { dateStr, ok: true, bytes: buf.byteLength };
          } catch {
            return { dateStr, ok: false, bytes: 0 };
          }
        }));
        const complete = selectCompleteGibsDates(probed);
        const dates = complete.length
          ? complete
          : [utcDateString(Date.now(), -1), utcDateString(Date.now(), -2)];
        gibsDatesCache.set(cfg.id, { ts: Date.now(), dates });
        return dates;
      } finally {
        gibsDatesInFlight.delete(cfg.id);
      }
    })();

    gibsDatesInFlight.set(cfg.id, p);
    return p;
  }

  async function applyHeatmap(id) {
    const cfg = getHeatmapConfig(id);
    state.heatmap = cfg.id;
    syncHeatmapRadios();
    renderHeatmapLegend();
    updateWarpNotice();

    const token = ++heatmapToken;
    removeHeatmapVisuals();

    if (cfg.kind === 'none') {
      syncEoDateRow(null);
      layerStatus.heatmap = null;
      renderActiveLayerMeta();
      viewer.scene.requestRender();
      return;
    }

    if (!summaryLoaded) refreshSummary();

    if (cfg.kind === 'gibs') {
      const cachedDates = gibsDatesCache.get(cfg.id)?.dates || null;
      if (!cachedDates) {
        syncEoDateRow(null);
        layerStatus.heatmap = { label: cfg.label, text: 'checking available full-globe dates…' };
        renderActiveLayerMeta();
      }
      const dates = cachedDates || await discoverCompleteGibsDates(cfg);
      if (token !== heatmapToken || state.heatmap !== cfg.id) return;

      const prevSel = eoSelectedDates.get(cfg.id);
      const selectedDate = dates.includes(prevSel) ? prevSel : dates[0];
      eoSelectedDates.set(cfg.id, selectedDate);
      syncEoDateRow(dates, selectedDate);

      const provider = new UrlTemplateImageryProvider({
        url: gibsWmtsUrl(cfg.gibsLayer, selectedDate, cfg.matrixSet, cfg.ext),
        tilingScheme: new WebMercatorTilingScheme(),
        maximumLevel: cfg.maxLevel || 6,
        credit: new Credit(cfg.credit),
      });
      if (token !== heatmapToken) return;
      eoImageryLayer = viewer.imageryLayers.addImageryProvider(provider);
      eoImageryLayer.alpha = state.opacity;
      earthModel?.setImageryActive?.(true, { global: false, source: 'atmosphere' });

      const btnLabel = formatEoDateButtonLabel(selectedDate);
      const tag = btnLabel === 'Today' || btnLabel === 'Yesterday' ? `${btnLabel} · full globe` : 'full globe';
      layerStatus.heatmap = {
        label: cfg.label,
        text: `NASA GIBS · ${selectedDate} (${tag})`,
      };
      renderActiveLayerMeta();
      viewer.scene.requestRender();
      return;
    }

    syncEoDateRow(null);

    if (cfg.id === 'magnetic') {
      const date = getClockDate();
      magGridCache = computeMagneticGrid(cfg.altKm, date, 5, 5);
      const canvas = paintShellCanvas('magnetic', magGridCache);
      if (token !== heatmapToken) return;
      heatmapPrim = viewer.scene.primitives.add(createEllipsoidShellPrimitive(canvas, cfg.altKm, state.opacity));
      heatmapPrimKind = 'magnetic';
      setDipEquatorVisible(true, date);
      layerStatus.heatmap = {
        label: cfg.label,
        text: `WMM2025 (2025–2030) · ${formatCaptureTime(date, { dateOnly: true })} UTC`,
      };
      renderActiveLayerMeta();
      viewer.scene.requestRender();
      return;
    }

    layerStatus.heatmap = { label: cfg.label, text: 'loading…' };
    renderActiveLayerMeta();
    const entry = cfg.id === 'tec' ? await ensureGlotec() : await ensureDrap();
    if (token !== heatmapToken || state.heatmap !== cfg.id) return;
    if (!entry?.data) {
      layerStatus.heatmap = { label: cfg.label, text: 'unavailable' };
      renderActiveLayerMeta();
      return;
    }
    const canvas = paintShellCanvas(cfg.id, entry.data);
    heatmapPrim = viewer.scene.primitives.add(createEllipsoidShellPrimitive(canvas, cfg.altKm, state.opacity));
    heatmapPrimKind = cfg.id;
    const iso = normalizeUtcIso(entry.timestampIso);
    const age = iso ? formatRelativeAge(iso) : '';
    const stamp = iso ? formatCaptureTime(iso) : '';
    const src = entry.source === 'snapshot' ? 'snapshot fallback' : 'NOAA SWPC live';
    let detail = `${src}${age ? ` · ${age}` : ''}${stamp ? ` (${stamp})` : ''}`;
    if (cfg.id === 'drap') {
      detail += entry.data.maxMhz < 0.35
        ? ` — 0.0 MHz max (${entry.data.xrayMsg || 'Normal X-ray Background'}, no active blackout)`
        : ` — peak ${entry.data.maxMhz.toFixed(1)} MHz`;
    }
    layerStatus.heatmap = {
      label: cfg.label,
      text: detail,
    };
    renderActiveLayerMeta();
    viewer.scene.requestRender();
  }

  async function applyAurora(on) {
    state.aurora = Boolean(on);
    const cb = $('toggle-atmo-aurora');
    if (cb) cb.checked = state.aurora;
    updateWarpNotice();

    const token = ++auroraToken;
    removeAuroraVisual();
    if (!state.aurora) {
      layerStatus.aurora = null;
      renderActiveLayerMeta();
      viewer.scene.requestRender();
      return;
    }

    layerStatus.aurora = { label: 'Aurora (OVATION)', text: 'loading…' };
    renderActiveLayerMeta();
    if (!summaryLoaded) refreshSummary();
    const entry = await ensureOvation();
    if (token !== auroraToken || !state.aurora) return;
    if (!entry?.data) {
      layerStatus.aurora = { label: 'Aurora (OVATION)', text: 'unavailable' };
      renderActiveLayerMeta();
      return;
    }
    const canvas = paintShellCanvas('aurora', entry.data);
    auroraPrim = viewer.scene.primitives.add(
      createEllipsoidShellPrimitive(canvas, 110, Math.min(1, state.opacity + 0.15)),
    );
    const src = entry.source === 'snapshot' ? 'snapshot fallback' : 'NOAA SWPC live';
    const obsIso = normalizeUtcIso(entry.data.obsTime) || normalizeUtcIso(entry.timestampIso);
    const obsStamp = obsIso ? formatCaptureTime(obsIso) : '';
    const obsAge = obsIso ? formatRelativeAge(obsIso) : '';
    const fcstIso = normalizeUtcIso(entry.data.forecastTime);
    const fcstTime = fcstIso ? formatCaptureTime(fcstIso).slice(11) : '';
    layerStatus.aurora = {
      label: 'Aurora (OVATION)',
      text: `${src}${obsStamp ? ` · ${obsStamp}` : ''}${obsAge ? ` (${obsAge})` : ''}${fcstTime ? ` · fcst ${fcstTime}` : ''}`,
    };
    renderActiveLayerMeta();
    viewer.scene.requestRender();
  }

  function applyFieldLines(on) {
    state.fieldLines = Boolean(on);
    const cb = $('toggle-atmo-fieldlines');
    if (cb) cb.checked = state.fieldLines;
    const date = getClockDate();
    syncFieldLines(state.fieldLines, date);
    layerStatus.fieldLines = state.fieldLines
      ? { label: '3D Field Lines', text: `WMM2025 (2025–2030) · ${formatCaptureTime(date, { dateOnly: true })} UTC` }
      : null;
    renderActiveLayerMeta();
    viewer.scene.requestRender();
  }

  async function refreshSummary() {
    summaryLoaded = true;
    const entry = await ensureSummary();
    renderSummaryStrip(entry);
    return entry;
  }

  async function setReadoutsEnabled(on) {
    state.readouts = Boolean(on);
    savePrefs(state);
    const cb = $('toggle-atmo-readouts');
    if (cb) cb.checked = state.readouts;
    lastSatReadoutMs = 0;
    for (const target of activeGnssTargets.values()) target.lastSig = '';
    updateWarpNotice();

    if (state.readouts) {
      // Prime live SWPC summary & GloTEC grid lazily for accurate readouts
      await Promise.all([refreshSummary(), ensureGlotec()]);
      for (const target of activeGnssTargets.values()) {
        target.lastSig = '';
        renderGnssBudgetInto(target.el, target);
      }
      onReadoutsChange?.(true);
    } else {
      clearSelectedSatReadout();
      for (const target of activeGnssTargets.values()) {
        if (target.el) target.el.hidden = true;
      }
      onReadoutsChange?.(false);
    }
  }

  function syncHeatmapRadios() {
    const root = $('atmo-heatmap-list');
    if (!root) return;
    for (const btn of root.querySelectorAll('.atmo-radio-row')) {
      const on = btn.dataset.atmoLayer === state.heatmap;
      btn.classList.toggle('active', on);
      const inp = btn.querySelector('input');
      if (inp) inp.checked = on;
    }
  }

  function getInfoSpec(infoId) {
    if (VECTOR_OVERLAYS[infoId]) return VECTOR_OVERLAYS[infoId];
    return HEATMAP_LAYERS.find((l) => l.id === infoId) || null;
  }

  function showTooltip(btn) {
    const tip = $('atmo-tooltip');
    const spec = getInfoSpec(btn?.dataset?.atmoInfo);
    if (!tip || !spec?.info) return;
    tip.innerHTML =
      `<div class="atmo-tt-title">${esc(spec.label)}</div>` +
      `<div>${esc(spec.info.what)}</div>` +
      `<div class="atmo-tt-row"><strong>Source</strong>${esc(spec.info.source)}</div>` +
      `<div class="atmo-tt-row"><strong>Why it matters</strong>${esc(spec.info.relevance)}</div>` +
      `<div class="atmo-tt-row"><strong>Updates</strong>${esc(spec.info.cadence)}</div>`;
    tip.hidden = false;

    const rect = btn.getBoundingClientRect();
    const tw = tip.offsetWidth || 260;
    const th = tip.offsetHeight || 160;
    const left = Math.min(window.innerWidth - tw - 10, Math.max(10, rect.right + 8));
    const top = Math.min(window.innerHeight - th - 10, Math.max(10, rect.top - 12));
    tip.style.left = `${left}px`;
    tip.style.top = `${top}px`;
  }

  function hideTooltip() {
    const tip = $('atmo-tooltip');
    if (tip) tip.hidden = true;
  }

  function dismissTooltip() {
    const tip = $('atmo-tooltip');
    if (!tip || tip.hidden) return false;
    tip.hidden = true;
    return true;
  }

  function setEoDate(dateStr) {
    const cfg = getHeatmapConfig(state.heatmap);
    if (cfg.kind !== 'gibs' || !/^\d{4}-\d{2}-\d{2}$/.test(String(dateStr))) return;
    eoSelectedDates.set(cfg.id, dateStr);
    applyHeatmap(cfg.id);
  }

  function buildPanelUi() {
    const list = $('atmo-heatmap-list');
    if (list) {
      const renderGroup = (title, items) => {
        const head = title ? `<div class="legend-title legend-title-sub">${esc(title)}</div>` : '';
        const rows = items.map((l) => {
          const infoBtn = l.info
            ? `<button type="button" class="atmo-info-btn" data-atmo-info="${esc(l.id)}" aria-label="About ${esc(l.label)}">i</button>`
            : '';
          return `
            <div class="atmo-row-wrap">
              <label class="legend-row atmo-radio-row${state.heatmap === l.id ? ' active' : ''}" data-atmo-layer="${esc(l.id)}">
                <input type="radio" name="atmo-heatmap" value="${esc(l.id)}" ${state.heatmap === l.id ? 'checked' : ''} />
                <span class="atmo-radio-copy">
                  <span class="atmo-radio-name">${esc(l.label)}</span>
                  ${l.id !== 'none' ? `<span class="atmo-radio-sub">${esc(l.subtitle)}</span>` : ''}
                </span>
              </label>
              ${infoBtn}
            </div>
          `;
        }).join('');
        return head + rows;
      };
      const noneItems = HEATMAP_LAYERS.filter((l) => l.group === 'none');
      const spaceItems = HEATMAP_LAYERS.filter((l) => l.group === 'space');
      const eoItems = HEATMAP_LAYERS.filter((l) => l.group === 'eo');
      list.innerHTML =
        renderGroup('', noneItems) +
        renderGroup('Space & Ionosphere', spaceItems) +
        renderGroup('Troposphere & EO', eoItems);

      list.addEventListener('change', (e) => {
        const inp = e.target;
        if (inp?.name === 'atmo-heatmap') applyHeatmap(inp.value);
      });
    }

    const sec = $('sec-atmosphere');
    if (sec) {
      sec.addEventListener('mouseover', (e) => {
        const btn = e.target.closest('[data-atmo-info]');
        if (btn) showTooltip(btn);
      });
      sec.addEventListener('mouseout', (e) => {
        if (e.target.closest('[data-atmo-info]')) hideTooltip();
      });
      sec.addEventListener('focusin', (e) => {
        const btn = e.target.closest('[data-atmo-info]');
        if (btn) showTooltip(btn);
      });
      sec.addEventListener('focusout', (e) => {
        if (e.target.closest('[data-atmo-info]')) hideTooltip();
      });
      sec.addEventListener('click', (e) => {
        const btn = e.target.closest('[data-atmo-info]');
        if (btn) {
          e.preventDefault();
          e.stopPropagation();
          showTooltip(btn);
        }
      });
    }
    document.addEventListener('click', (e) => {
      if (!e.target.closest('[data-atmo-info]')) hideTooltip();
    });

    $('atmo-eo-date-row')?.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-eo-date]');
      if (btn) setEoDate(btn.dataset.eoDate);
    });

    $('toggle-atmo-aurora')?.addEventListener('change', (e) => applyAurora(e.target.checked));
    $('toggle-atmo-fieldlines')?.addEventListener('change', (e) => applyFieldLines(e.target.checked));

    const slider = $('atmo-opacity');
    const opVal = $('atmo-opacity-val');
    if (slider) {
      slider.value = String(Math.round(state.opacity * 100));
      if (opVal) opVal.textContent = `${slider.value}%`;
      slider.addEventListener('input', () => {
        state.opacity = Math.max(0.2, Math.min(1.0, Number(slider.value) / 100));
        if (opVal) opVal.textContent = `${slider.value}%`;
        syncOpacityVisuals();
        savePrefs(state);
      });
    }

    const readoutsCb = $('toggle-atmo-readouts');
    if (readoutsCb) {
      readoutsCb.checked = state.readouts;
      readoutsCb.addEventListener('change', () => setReadoutsEnabled(readoutsCb.checked));
    }

    // Lazy-load live summary when the section is expanded (or already open after HMR/restore)
    const secAtmo = $('sec-atmosphere');
    secAtmo?.addEventListener('toggle', (e) => {
      if (e.target.open && !summaryLoaded) refreshSummary();
    });
    if (secAtmo?.open && !summaryLoaded) refreshSummary();

    if (state.readouts) {
      // Wait for idle/next microtask if user opted into readouts on prior visit
      queueMicrotask(() => {
        refreshSummary();
        ensureGlotec();
      });
    }
  }

  // ---- Selected Satellite Environment Readout (#info-atmo) ----

  function clearSelectedSatReadout() {
    lastSatNorad = null;
    lastSatReadoutMs = 0;
    const el = $('info-atmo');
    if (el) {
      el.hidden = true;
      el.innerHTML = '';
    }
  }

  function updateSelectedSatReadout(sat, geo, date = new Date()) {
    const el = $('info-atmo');
    if (!el || !state.readouts || !sat || !geo) return;
    const now = performance.now();
    if (lastSatNorad === sat.norad && now - lastSatReadoutMs < 900) return;
    lastSatNorad = sat.norad;
    lastSatReadoutMs = now;

    const latDeg = (geo.latitude * 180) / Math.PI;
    const lonDeg = (geo.longitude * 180) / Math.PI;
    const altKm = geo.height;
    const b = wmmField(latDeg, lonDeg, altKm, date);

    const cached = getCachedSpaceWeather();
    const sw = cached.summary?.data;
    const glotec = cached.glotec?.data;

    const subTec = glotec ? sampleRegularGrid(glotec, glotec.tec, latDeg, lonDeg) : NaN;
    const l1Delay = Number.isFinite(subTec) ? ionoGroupDelayMeters(subTec, 90, 'L1').zenithDelayM : null;

    const thermo = thermosphereModel({
      altKm,
      f107: sw?.f107 ?? 140,
      kp: sw?.kp ?? 2,
      lonDeg,
      date,
    });

    const saaBadge = b.saa
      ? `<span class="saa-alert-pill" title="Inside South Atlantic Anomaly — elevated trapped-proton flux">⚠ Inside SAA</span>`
      : `<span class="atmo-ok-pill">Normal B-field</span>`;

    const dragHtml = thermo.inThermosphere
      ? `<div><dt>Thermosphere</dt><dd>${thermo.densityKgM3.toExponential(2)} kg/m³ · ${esc(thermo.dragLevel)}</dd></div>`
        + `<div><dt>Exospheric T / drag</dt><dd>${thermo.exosphericTempK} K · ~${thermo.decayMetersPerDay.toFixed(1)} m/d</dd></div>`
      : `<div><dt>Thermosphere</dt><dd>Above thermosphere (&gt;1,200 km)</dd></div>`;

    const tecHtml = Number.isFinite(subTec)
      ? `<div><dt>Sub-sat TEC</dt><dd>${subTec.toFixed(1)} TECU (${l1Delay.toFixed(1)} m L1 zenith)</dd></div>`
      : cached.glotec?.source === 'unavailable'
        ? `<div><dt>Sub-sat TEC</dt><dd>unavailable</dd></div>`
        : glotec
          ? `<div><dt>Sub-sat TEC</dt><dd>—</dd></div>`
          : `<div><dt>Sub-sat TEC</dt><dd>loading GloTEC…</dd></div>`;

    el.hidden = false;
    el.innerHTML =
      `<div class="atmo-box-head"><span>Space Environment</span>${saaBadge}</div>` +
      `<dl class="readout atmo-readout">` +
        `<div><dt>WMM2025 |B|</dt><dd>${Math.round(b.f).toLocaleString()} nT (I ${b.inclination.toFixed(1)}°)</dd></div>` +
        `<div><dt>L-shell</dt><dd>${b.lShell.toFixed(2)} Rₑ</dd></div>` +
        dragHtml +
        tecHtml +
      `</dl>`;
  }

  // ---- Ground Station / Observer GNSS Signal Budget ----

  function setGnssBand(band) {
    if (!GNSS_BANDS.includes(band)) return;
    state.gnssBand = band;
    savePrefs(state);
    if (state.readouts) {
      for (const target of activeGnssTargets.values()) {
        target.lastSig = '';
        renderGnssBudgetInto(target.el, target);
      }
    }
  }

  function attachBandHandler(containerEl) {
    if (!containerEl || containerEl.dataset.gnssWired) return;
    containerEl.dataset.gnssWired = '1';
    containerEl.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-gnss-band]');
      if (btn) setGnssBand(btn.dataset.gnssBand);
    });
  }

  function clearGnssBudget(containerEl) {
    if (containerEl?.id) activeGnssTargets.delete(containerEl.id);
    if (containerEl) {
      containerEl.hidden = true;
      containerEl.innerHTML = '';
    }
  }

  function renderGnssBudgetInto(containerEl, loc) {
    if (!containerEl || !containerEl.id) return;
    if (!loc) {
      clearGnssBudget(containerEl);
      return;
    }
    const existing = activeGnssTargets.get(containerEl.id);
    const entry = {
      el: containerEl,
      latDeg: loc.latDeg,
      lonDeg: loc.lonDeg,
      altM: loc.altM || 0,
      lastSig: existing?.lastSig || '',
    };
    activeGnssTargets.set(containerEl.id, entry);

    if (!state.readouts) {
      containerEl.hidden = true;
      return;
    }
    attachBandHandler(containerEl);

    const catalog = getCatalog();
    const lastBuf = getLastBuf();
    if (!catalog.length || !lastBuf) {
      containerEl.hidden = false;
      containerEl.innerHTML = `<div class="atmo-box-head"><span>GNSS Signal Budget</span></div><div class="pass-status">Waiting for orbital buffer…</div>`;
      return;
    }

    const glotec = getCachedSpaceWeather().glotec?.data || null;
    const budget = computeGnssBudget({
      latDeg: entry.latDeg,
      lonDeg: entry.lonDeg,
      altM: entry.altM,
      catalog,
      lastBuf,
      glotecGrid: glotec,
      band: state.gnssBand,
      minElDeg: 10,
    });
    if (!budget) return;

    // Avoid DOM thrash while keyboard user interacts with a band button
    const sig = `${containerEl.id}:${entry.latDeg.toFixed(2)},${entry.lonDeg.toFixed(2)}:${budget.band}:${budget.total}:${budget.pdop?.toFixed(2)}:${budget.zenithTec.toFixed(1)}:${budget.hasLiveTec}`;
    if (sig === entry.lastSig && !containerEl.hidden) return;
    entry.lastSig = sig;

    const bandBtns = GNSS_BANDS.map((b) =>
      `<button type="button" class="gnss-band-btn${b === state.gnssBand ? ' active' : ''}" data-gnss-band="${b}">${b === 'DUAL' ? 'Dual' : b}</button>`,
    ).join('');

    const dopTxt = budget.pdop != null
      ? `PDOP ${budget.pdop.toFixed(2)} · HDOP ${budget.hdop.toFixed(2)}`
      : 'PDOP — (<4 sats)';
    const dopQuality = budget.pdop == null ? '' : budget.pdop <= 2.2 ? 'good' : budget.pdop <= 4.0 ? 'fair' : 'poor';
    const countsTxt = `GPS ${budget.counts.GPS} · GAL ${budget.counts.Galileo} · GLO ${budget.counts.GLONASS} · BDS ${budget.counts.BeiDou}`;
    const tecNote = budget.hasLiveTec ? `${budget.zenithTec.toFixed(1)} TECU live` : `${budget.zenithTec.toFixed(0)} TECU est.`;
    const errTxt = budget.est3dErrM != null
      ? `±${budget.estHorizErrM.toFixed(1)} m horiz · ±${budget.est3dErrM.toFixed(1)} m 3D (1σ)`
      : 'Need ≥4 GNSS satellites';

    containerEl.hidden = false;
    containerEl.innerHTML =
      `<div class="atmo-box-head"><span>GNSS Signal Budget</span><span class="gnss-dop-badge ${dopQuality}">${esc(dopTxt)}</span></div>` +
      `<div class="gnss-band-row" role="group" aria-label="GNSS frequency band">${bandBtns}</div>` +
      `<dl class="readout atmo-readout">` +
        `<div><dt>In view (≥10°)</dt><dd>${budget.total} sats (${countsTxt})</dd></div>` +
        `<div><dt>Iono (${state.gnssBand === 'DUAL' ? 'Dual' : state.gnssBand})</dt><dd>${budget.ionoZenithM.toFixed(2)} m zen · ${budget.meanIonoSlantM.toFixed(2)} m slant (${tecNote})</dd></div>` +
        `<div><dt>Troposphere</dt><dd>${budget.tropoZenithM.toFixed(2)} m zen · ${budget.meanTropoSlantM.toFixed(2)} m slant</dd></div>` +
        `<div><dt>Est. position 1σ</dt><dd>${errTxt}</dd></div>` +
      `</dl>`;
  }

  function onPositionsTick() {
    if (!state.readouts || !activeGnssTargets.size) return;
    for (const target of activeGnssTargets.values()) {
      renderGnssBudgetInto(target.el, target);
    }
    updateWarpNotice();
  }

  // Periodic live refresh only when Earth view is active and live SWPC data is in use
  setInterval(() => {
    if (!isEarthActive()) return;
    if (state.heatmap === 'tec' || state.heatmap === 'drap') applyHeatmap(state.heatmap);
    if (state.aurora) applyAurora(true);
    if (state.readouts || $('sec-atmosphere')?.open) {
      refreshSummary();
      if (state.readouts) ensureGlotec();
    }
    updateWarpNotice();
  }, REFRESH_MS);

  buildPanelUi();

  return {
    isReadoutsEnabled: () => state.readouts,
    getGnssBand: () => state.gnssBand,
    setGnssBand,
    setHeatmap: applyHeatmap,
    setAurora: applyAurora,
    setFieldLines: applyFieldLines,
    setEoDate,
    setReadoutsEnabled,
    updateSelectedSatReadout,
    clearSelectedSatReadout,
    renderGnssBudgetInto,
    clearGnssBudget,
    dismissTooltip,
    onPositionsTick,
    getState: () => ({ ...state, summaryLoaded }),
  };
}
