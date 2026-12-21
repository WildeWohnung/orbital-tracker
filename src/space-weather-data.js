// space-weather-data.js — Lazy, TTL-cached NOAA SWPC fetcher with automatic
// fallback to the 6-hour static snapshot at data/space-weather.json.
// Zero network requests happen on boot until a caller explicitly asks for data.

import {
  normalizeUtcIso,
  parseSwpcSummary,
  parseGlotecGeoJson,
  parseGlotecCompact,
  parseOvationJson,
  parseOvationCompact,
  parseDrapText,
  parseDrapCompact,
} from './atmosphere-math.js';

const SWPC_BASE = 'https://services.swpc.noaa.gov';
const SNAPSHOT_URL = `${import.meta.env.BASE_URL}data/space-weather.json`;
const FETCH_TIMEOUT_MS = 10_000;

const TTL = {
  summary: 5 * 60_000,
  glotec: 10 * 60_000,
  ovation: 5 * 60_000,
  drap: 5 * 60_000,
};

const cache = {
  summary: null,
  glotec: null,
  ovation: null,
  drap: null,
};

const inFlight = new Map();
let snapshotPromise = null;
let snapshotCache = null;

async function fetchJson(url) {
  const res = await fetch(url, { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

async function fetchText(url) {
  const res = await fetch(url, { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.text();
}

async function loadSnapshot() {
  if (snapshotCache) return snapshotCache;
  if (!snapshotPromise) {
    snapshotPromise = fetchJson(SNAPSHOT_URL)
      .then((j) => { snapshotCache = j; return j; })
      .catch(() => null)
      .finally(() => { snapshotPromise = null; });
  }
  return snapshotPromise;
}

function isFresh(entry, ttlMs) {
  return entry && entry.data && entry.source === 'live' && (Date.now() - entry.fetchedAtMs) < ttlMs;
}

function dedupe(key, fn) {
  if (inFlight.has(key)) return inFlight.get(key);
  const p = fn().finally(() => inFlight.delete(key));
  inFlight.set(key, p);
  return p;
}

/**
 * Fetch live Kp, G-scale, F10.7, solar wind speed & IMF Bz/Bt (or snapshot fallback).
 */
export async function ensureSummary({ force = false } = {}) {
  if (!force && isFresh(cache.summary, TTL.summary)) return cache.summary;
  return dedupe('summary', async () => {
    try {
      const [scales, kp1m, kp3h, f107, wind, mag] = await Promise.all([
        fetchJson(`${SWPC_BASE}/products/noaa-scales.json`).catch(() => null),
        fetchJson(`${SWPC_BASE}/json/planetary_k_index_1m.json`).catch(() => null),
        fetchJson(`${SWPC_BASE}/products/noaa-planetary-k-index.json`).catch(() => null),
        fetchJson(`${SWPC_BASE}/json/f107_cm_flux.json`).catch(() => null),
        fetchJson(`${SWPC_BASE}/products/summary/solar-wind-speed.json`).catch(() => null),
        fetchJson(`${SWPC_BASE}/products/summary/solar-wind-mag-field.json`).catch(() => null),
      ]);
      if (!scales && !kp1m && !kp3h && !f107 && !wind && !mag) {
        throw new Error('all SWPC summary endpoints failed');
      }
      const data = parseSwpcSummary({ scales, kp1m, kp3h, f107, wind, mag });
      const entry = {
        data,
        source: 'live',
        fetchedAtMs: Date.now(),
        timestampIso: normalizeUtcIso(data.kpTime) || normalizeUtcIso(data.f107Time) || new Date().toISOString(),
      };
      cache.summary = entry;
      return entry;
    } catch {
      if (cache.summary?.data) return { ...cache.summary, source: cache.summary.source === 'snapshot' ? 'snapshot' : 'cached' };
      const snap = await loadSnapshot();
      if (snap?.summary) {
        const entry = {
          data: snap.summary,
          source: 'snapshot',
          fetchedAtMs: Date.parse(snap.fetchedAt) || Date.now(),
          timestampIso: normalizeUtcIso(snap.summary.kpTime) || normalizeUtcIso(snap.fetchedAt) || null,
        };
        cache.summary = entry;
        return entry;
      }
      return { data: null, source: 'unavailable', fetchedAtMs: 0, timestampIso: null };
    }
  });
}

async function resolveLiveGlotecTarget() {
  try {
    const idx = await fetchJson(`${SWPC_BASE}/products/glotec/geojson_2d_urt.json`);
    if (Array.isArray(idx) && idx.length) {
      const last = idx[idx.length - 1];
      if (last?.url) return { url: `${SWPC_BASE}${last.url}`, timeTag: last.time_tag || null };
    }
  } catch { /* fallback to directory listing below */ }
  const html = await fetchText(`${SWPC_BASE}/products/glotec/geojson_2d_urt/`);
  const matches = [...html.matchAll(/href="(glotec_icao_(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z\.geojson)"/g)];
  if (!matches.length) throw new Error('no GloTEC geojson found');
  const last = matches[matches.length - 1];
  return {
    url: `${SWPC_BASE}/products/glotec/geojson_2d_urt/${last[1]}`,
    timeTag: `${last[2]}-${last[3]}-${last[4]}T${last[5]}:${last[6]}:${last[7]}Z`,
  };
}

/**
 * Fetch live NOAA SWPC GloTEC 2D TEC grid (or snapshot fallback).
 */
export async function ensureGlotec({ force = false } = {}) {
  if (!force && isFresh(cache.glotec, TTL.glotec)) return cache.glotec;
  return dedupe('glotec', async () => {
    try {
      const target = await resolveLiveGlotecTarget();
      const gj = await fetchJson(target.url);
      const grid = parseGlotecGeoJson(gj, target.timeTag);
      if (!grid) throw new Error('invalid GloTEC payload');
      const entry = {
        data: grid,
        source: 'live',
        fetchedAtMs: Date.now(),
        timestampIso: normalizeUtcIso(grid.timeTag) || new Date().toISOString(),
      };
      cache.glotec = entry;
      return entry;
    } catch {
      if (cache.glotec?.data) return { ...cache.glotec, source: cache.glotec.source === 'snapshot' ? 'snapshot' : 'cached' };
      const snap = await loadSnapshot();
      const grid = parseGlotecCompact(snap?.glotec);
      if (grid) {
        const entry = {
          data: grid,
          source: 'snapshot',
          fetchedAtMs: Date.parse(snap.fetchedAt) || Date.now(),
          timestampIso: normalizeUtcIso(grid.timeTag) || normalizeUtcIso(snap.fetchedAt) || null,
        };
        cache.glotec = entry;
        return entry;
      }
      const unavailable = { data: null, source: 'unavailable', fetchedAtMs: Date.now(), timestampIso: null };
      cache.glotec = unavailable;
      return unavailable;
    }
  });
}

/**
 * Fetch live NOAA SWPC OVATION Aurora probability grid (or snapshot fallback).
 */
export async function ensureOvation({ force = false } = {}) {
  if (!force && isFresh(cache.ovation, TTL.ovation)) return cache.ovation;
  return dedupe('ovation', async () => {
    try {
      const json = await fetchJson(`${SWPC_BASE}/json/ovation_aurora_latest.json`);
      const grid = parseOvationJson(json);
      if (!grid) throw new Error('invalid OVATION payload');
      const entry = {
        data: grid,
        source: 'live',
        fetchedAtMs: Date.now(),
        timestampIso: normalizeUtcIso(grid.obsTime) || normalizeUtcIso(grid.forecastTime) || new Date().toISOString(),
      };
      cache.ovation = entry;
      return entry;
    } catch {
      if (cache.ovation?.data) return { ...cache.ovation, source: cache.ovation.source === 'snapshot' ? 'snapshot' : 'cached' };
      const snap = await loadSnapshot();
      const grid = parseOvationCompact(snap?.ovation);
      if (grid) {
        const entry = {
          data: grid,
          source: 'snapshot',
          fetchedAtMs: Date.parse(snap.fetchedAt) || Date.now(),
          timestampIso: normalizeUtcIso(grid.obsTime) || normalizeUtcIso(snap.fetchedAt) || null,
        };
        cache.ovation = entry;
        return entry;
      }
      return { data: null, source: 'unavailable', fetchedAtMs: 0, timestampIso: null };
    }
  });
}

/**
 * Fetch live NOAA SWPC D-RAP global absorption grid (or snapshot fallback).
 */
export async function ensureDrap({ force = false } = {}) {
  if (!force && isFresh(cache.drap, TTL.drap)) return cache.drap;
  return dedupe('drap', async () => {
    try {
      const text = await fetchText(`${SWPC_BASE}/text/drap_global_frequencies.txt`);
      const grid = parseDrapText(text);
      if (!grid) throw new Error('invalid D-RAP payload');
      const entry = {
        data: grid,
        source: 'live',
        fetchedAtMs: Date.now(),
        timestampIso: normalizeUtcIso(grid.validAt) || new Date().toISOString(),
      };
      cache.drap = entry;
      return entry;
    } catch {
      if (cache.drap?.data) return { ...cache.drap, source: cache.drap.source === 'snapshot' ? 'snapshot' : 'cached' };
      const snap = await loadSnapshot();
      const grid = parseDrapCompact(snap?.drap);
      if (grid) {
        const entry = {
          data: grid,
          source: 'snapshot',
          fetchedAtMs: Date.parse(snap.fetchedAt) || Date.now(),
          timestampIso: normalizeUtcIso(grid.validAt) || normalizeUtcIso(snap.fetchedAt) || null,
        };
        cache.drap = entry;
        return entry;
      }
      return { data: null, source: 'unavailable', fetchedAtMs: 0, timestampIso: null };
    }
  });
}

/** Return already-cached datasets synchronously without triggering any network fetch. */
export function getCachedSpaceWeather() {
  return {
    summary: cache.summary,
    glotec: cache.glotec,
    ovation: cache.ovation,
    drap: cache.drap,
  };
}
