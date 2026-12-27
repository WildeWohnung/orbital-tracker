// Pure CDSE Sentinel Hub Process API helpers for Cloudflare Pages Functions.
// Supports Sentinel-2 L2A (s2), Sentinel-1 GRD (s1), and Sentinel-3 OLCI (s3).
// Zero Workers-only globals in pure exports so Vitest can test this directly.

export const CDSE_TOKEN_URL =
  'https://identity.dataspace.copernicus.eu/auth/realms/CDSE/protocol/openid-connect/token';
export const CDSE_PROCESS_URL = 'https://sh.dataspace.copernicus.eu/api/v1/process';
export const CDSE_TILE_SIZE = 512;
export const CDSE_MIN_ZOOM = 6;
export const CDSE_MAX_ZOOM = 14;

export const CDSE_COLLECTIONS = {
  s2: { type: 'sentinel-2-l2a', minZoom: 6, maxZoom: 14 },
  s1: { type: 'sentinel-1-grd', minZoom: 6, maxZoom: 13 },
  s3: { type: 'sentinel-3-olci', minZoom: 6, maxZoom: 9 },
};

const WORLD_HALF_M = 20037508.342789244;
const MAX_INTERVAL_MS = 30 * 60_000;
const PREVIEW_HOST_RE = /^https:\/\/([a-z0-9-]+\.)?orbital-live\.pages\.dev$/i;
const LOCAL_HOST_RE = /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i;

const S1_MODES = new Set(['IW', 'EW', 'SM']);
const S1_POLS = new Set(['DV', 'DH', 'SV', 'SH']);
const S1_RES = new Set(['HIGH', 'MEDIUM']);

export const CDSE_TRUECOLOR_EVALSCRIPT = `//VERSION=3
function setup() {
  return {
    input: [{ bands: ["B04", "B03", "B02", "dataMask"] }],
    output: { bands: 4, sampleType: "AUTO" }
  };
}
function evaluatePixel(s) {
  if (s.dataMask === 0) return [0, 0, 0, 0];
  return [
    Math.min(1, s.B04 * 2.5),
    Math.min(1, s.B03 * 2.5),
    Math.min(1, s.B02 * 2.5),
    1
  ];
}`;

export const CDSE_OLCI_EVALSCRIPT = `//VERSION=3
function setup() {
  return {
    input: [{ bands: ["B08", "B06", "B04", "dataMask"] }],
    output: { bands: 4, sampleType: "AUTO" }
  };
}
function evaluatePixel(s) {
  if (s.dataMask === 0) return [0, 0, 0, 0];
  return [
    Math.min(1, Math.sqrt(Math.max(0, 0.9 * s.B08 - 0.055))),
    Math.min(1, Math.sqrt(Math.max(0, 0.9 * s.B06 - 0.055))),
    Math.min(1, Math.sqrt(Math.max(0, 0.9 * s.B04 - 0.055))),
    1
  ];
}`;

/**
 * Build a Sentinel-1 GRD RGBA evalscript for dual- or single-polarization data.
 */
export function buildS1Evalscript(pol = 'DV') {
  if (pol === 'DH') {
    return `//VERSION=3
function setup() {
  return {
    input: [{ bands: ["HH", "HV", "dataMask"] }],
    output: { bands: 4, sampleType: "AUTO" }
  };
}
function evaluatePixel(s) {
  if (s.dataMask === 0) return [0, 0, 0, 0];
  var vCo = Math.min(1, Math.sqrt(Math.max(0, s.HH)) * 1.6);
  var vCr = Math.min(1, Math.sqrt(Math.max(0, s.HV)) * 3.0);
  return [vCo, Math.min(1, vCo * 0.65 + vCr * 0.55), Math.min(1, vCo * 0.8 + vCr * 0.35), 1];
}`;
  }
  if (pol === 'SV' || pol === 'SH') {
    const band = pol === 'SH' ? 'HH' : 'VV';
    return `//VERSION=3
function setup() {
  return {
    input: [{ bands: ["${band}", "dataMask"] }],
    output: { bands: 4, sampleType: "AUTO" }
  };
}
function evaluatePixel(s) {
  if (s.dataMask === 0) return [0, 0, 0, 0];
  var v = Math.min(1, Math.sqrt(Math.max(0, s.${band})) * 1.6);
  return [v, v, v, 1];
}`;
  }
  return `//VERSION=3
function setup() {
  return {
    input: [{ bands: ["VV", "VH", "dataMask"] }],
    output: { bands: 4, sampleType: "AUTO" }
  };
}
function evaluatePixel(s) {
  if (s.dataMask === 0) return [0, 0, 0, 0];
  var vCo = Math.min(1, Math.sqrt(Math.max(0, s.VV)) * 1.6);
  var vCr = Math.min(1, Math.sqrt(Math.max(0, s.VH)) * 3.0);
  return [vCo, Math.min(1, vCo * 0.65 + vCr * 0.55), Math.min(1, vCo * 0.8 + vCr * 0.35), 1];
}`;
}

/**
 * Validate optional Sentinel-1 acquisition parameters (`mode`, `pol`, `res`).
 */
export function normalizeS1Options({ mode, pol, res } = {}) {
  const m = String(mode || '').trim().toUpperCase();
  const p = String(pol || '').trim().toUpperCase();
  const r = String(res || '').trim().toUpperCase();
  return {
    pol: S1_POLS.has(p) ? p : 'DV',
    ...(S1_MODES.has(m) ? { mode: m } : {}),
    ...(S1_RES.has(r) ? { res: r } : {}),
  };
}

function parseStrictInt(value) {
  if (typeof value === 'number') {
    return Number.isInteger(value) ? value : null;
  }
  const s = String(value ?? '').trim();
  if (!/^\d+$/.test(s)) return null;
  const n = Number(s);
  return Number.isSafeInteger(n) ? n : null;
}

/**
 * Convert an XYZ WebMercator tile coordinate (z, x, y) into an EPSG:3857 meter
 * bounding box `[minX, minY, maxX, maxY]`, or return null if out of range.
 */
export function tileToMercatorBbox(zRaw, xRaw, yRaw, { minZoom = CDSE_MIN_ZOOM, maxZoom = CDSE_MAX_ZOOM } = {}) {
  const z = parseStrictInt(zRaw);
  const x = parseStrictInt(xRaw);
  const y = parseStrictInt(yRaw);
  if (z === null || x === null || y === null) return null;
  if (z < minZoom || z > maxZoom) return null;
  const maxTiles = 1 << z;
  if (x < 0 || x >= maxTiles || y < 0 || y >= maxTiles) return null;

  const span = (2 * WORLD_HALF_M) / maxTiles;
  const minX = -WORLD_HALF_M + x * span;
  const maxX = minX + span;
  const maxY = WORLD_HALF_M - y * span;
  const minY = maxY - span;
  return [minX, minY, maxX, maxY];
}

/**
 * Parse and validate either a single ISO timestamp (padded by `±padSeconds`)
 * or an ISO interval `"fromIso/toIso"` (capped at 30 minutes, padded by `±60 s`).
 */
export function parseTimeRangeFromIso(dtIso, padSeconds = 120) {
  if (typeof dtIso !== 'string') return null;
  const trimmed = dtIso.trim();
  if (!trimmed || trimmed.length > 90) return null;

  const minMs = Date.UTC(2014, 0, 1); // Sentinel-1A launch year
  const maxMs = Date.now() + 6 * 3_600_000;

  if (trimmed.includes('/')) {
    const parts = trimmed.split('/');
    if (parts.length !== 2) return null;
    const fromMs = Date.parse(parts[0]);
    const toMs = Date.parse(parts[1]);
    if (!Number.isFinite(fromMs) || !Number.isFinite(toMs)) return null;
    if (fromMs < minMs || toMs > maxMs || toMs < fromMs) return null;
    if (toMs - fromMs > MAX_INTERVAL_MS) return null;
    const fromSnap = Math.floor(fromMs / 60_000) * 60_000;
    const toSnap = Math.ceil(toMs / 60_000) * 60_000;
    const beforePadMs = 60_000;
    const afterPadMs = 300_000;
    return {
      from: new Date(fromSnap - beforePadMs).toISOString(),
      to: new Date(toSnap + afterPadMs).toISOString(),
      normalizedIso: `${new Date(fromSnap).toISOString()}/${new Date(toSnap).toISOString()}`,
    };
  }

  const ms = Date.parse(trimmed);
  if (!Number.isFinite(ms)) return null;
  if (ms < minMs || ms > maxMs) return null;

  // Quantize to whole-minute UTC buckets so arbitrary sub-minute timestamps
  // cannot explode cache-key cardinality on Cloudflare Edge.
  const snappedMs = Math.floor(ms / 60_000) * 60_000;
  // STAC items in a Sentinel-2 datatake share the datatake start timestamp,
  // while Sentinel Hub indexes each granule by its actual sensing time
  // (up to ~12–15 minutes later at the far end of a long swath).
  const beforeMs = Math.max(0, Number(padSeconds) || 0) * 1000;
  const afterMs = Math.max(beforeMs, 1200 * 1000);
  return {
    from: new Date(snappedMs - beforeMs).toISOString(),
    to: new Date(snappedMs + afterMs).toISOString(),
    normalizedIso: new Date(snappedMs).toISOString(),
  };
}

/**
 * Build the Sentinel Hub Process API JSON request payload for a 512x512 RGBA PNG
 * tile in EPSG:3857 across Sentinel-2 (`s2`), Sentinel-1 (`s1`), or Sentinel-3 (`s3`).
 */
export function buildCdseProcessPayload({
  col = 's2',
  bbox,
  width = CDSE_TILE_SIZE,
  height = CDSE_TILE_SIZE,
  timeRange,
  crs = 'http://www.opengis.net/def/crs/EPSG/0/3857',
  mode,
  pol,
  res,
}) {
  const key = CDSE_COLLECTIONS[col] ? col : 's2';
  const cfg = CDSE_COLLECTIONS[key];

  let dataEntry;
  let evalscript;
  if (key === 's1') {
    const s1 = normalizeS1Options({ mode, pol, res });
    const dataFilter = {
      timeRange: { from: timeRange.from, to: timeRange.to },
      mosaickingOrder: 'mostRecent',
      polarization: s1.pol,
      ...(s1.mode ? { acquisitionMode: s1.mode } : {}),
      ...(s1.res ? { resolution: s1.res } : {}),
    };
    dataEntry = {
      type: cfg.type,
      dataFilter,
      processing: { orthorectify: false },
    };
    evalscript = buildS1Evalscript(s1.pol);
  } else if (key === 's3') {
    dataEntry = {
      type: cfg.type,
      dataFilter: {
        timeRange: { from: timeRange.from, to: timeRange.to },
        mosaickingOrder: 'mostRecent',
      },
    };
    evalscript = CDSE_OLCI_EVALSCRIPT;
  } else {
    dataEntry = {
      type: cfg.type,
      dataFilter: {
        timeRange: { from: timeRange.from, to: timeRange.to },
        mosaickingOrder: 'mostRecent',
      },
    };
    evalscript = CDSE_TRUECOLOR_EVALSCRIPT;
  }

  return {
    input: {
      bounds: {
        bbox,
        properties: { crs },
      },
      data: [dataEntry],
    },
    output: {
      width,
      height,
      responses: [
        {
          identifier: 'default',
          format: { type: 'image/png' },
        },
      ],
    },
    evalscript,
  };
}

function originOf(urlStr) {
  if (!urlStr) return '';
  try {
    return new URL(urlStr).origin;
  } catch {
    return '';
  }
}

function isOriginAllowed(origin, reqOrigin, env) {
  if (!origin) return false;
  if (reqOrigin && origin === reqOrigin) return true;
  if (PREVIEW_HOST_RE.test(origin)) return true;
  if (LOCAL_HOST_RE.test(origin)) return true;
  const extra = String(env?.CDSE_ALLOWED_ORIGINS || '')
    .split(',')
    .map((s) => s.trim().replace(/\/+$/, ''))
    .filter(Boolean);
  return extra.includes(origin);
}

/**
 * Return the allowed CORS Origin header value for a request, or '' if disallowed.
 */
export function getAllowedCorsOrigin(request, env = {}) {
  const reqOrigin = originOf(request.url);
  const originHeader = originOf(request.headers.get('Origin'));
  if (originHeader && isOriginAllowed(originHeader, reqOrigin, env)) {
    return originHeader;
  }
  return '';
}

/**
 * Guard the CDSE tile proxy against cross-site hotlinking.
 */
export function isAllowedRequestOrigin(request, env = {}) {
  const reqOrigin = originOf(request.url);
  const originHeader = originOf(request.headers.get('Origin'));
  if (originHeader) {
    return isOriginAllowed(originHeader, reqOrigin, env);
  }
  const refererOrigin = originOf(request.headers.get('Referer'));
  if (refererOrigin) {
    return isOriginAllowed(refererOrigin, reqOrigin, env);
  }
  const fetchSite = String(request.headers.get('Sec-Fetch-Site') || '').toLowerCase();
  if (fetchSite === 'same-origin') return true;
  return false;
}

// Isolate-level OAuth token cache and in-flight deduplication to avoid hitting
// CDSE Identity concurrently on every tile request.
let cachedToken = null; // { accessToken: string, expiresAtMs: number }
let inflightTokenPromise = null;

export async function getCdseAccessToken(env, { forceRefresh = false } = {}) {
  const now = Date.now();
  if (!forceRefresh && cachedToken && now < cachedToken.expiresAtMs - 60_000) {
    return cachedToken.accessToken;
  }
  if (!forceRefresh && inflightTokenPromise) {
    return inflightTokenPromise;
  }

  const clientId = String(env?.CDSE_CLIENT_ID || '').trim();
  const clientSecret = String(env?.CDSE_CLIENT_SECRET || '').trim();
  if (!clientId || !clientSecret) {
    throw new Error('CDSE credentials not configured');
  }

  const p = (async () => {
    const body = new URLSearchParams({
      grant_type: 'client_credentials',
      client_id: clientId,
      client_secret: clientSecret,
    });

    const res = await fetch(CDSE_TOKEN_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: body.toString(),
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) {
      throw new Error(`CDSE OAuth failed: HTTP ${res.status}`);
    }
    const data = await res.json();
    if (!data?.access_token) {
      throw new Error('CDSE OAuth response missing access_token');
    }
    const expiresInSec = Number.isFinite(Number(data.expires_in)) ? Number(data.expires_in) : 600;
    cachedToken = {
      accessToken: data.access_token,
      expiresAtMs: Date.now() + expiresInSec * 1000,
    };
    return cachedToken.accessToken;
  })();

  inflightTokenPromise = p;
  try {
    return await p;
  } finally {
    if (inflightTokenPromise === p) {
      inflightTokenPromise = null;
    }
  }
}

/**
 * Create a bounded in-memory sliding-window rate limiter keyed by client IP
 * plus a global per-isolate cap to protect upstream CDSE Processing Units.
 */
export function createCdseRateLimiter({
  perIpLimit = 120,
  globalLimit = 400,
  windowMs = 60_000,
  maxKeys = 2000,
} = {}) {
  const buckets = new Map(); // key -> number[] (timestamps)
  let globalTimes = [];

  const pruneList = (arr, cutoff) => {
    let i = 0;
    while (i < arr.length && arr[i] <= cutoff) i++;
    if (i > 0) arr.splice(0, i);
    return arr;
  };

  return function check(clientKey, nowMs = Date.now()) {
    const key = String(clientKey || 'unknown');
    const cutoff = nowMs - windowMs;

    pruneList(globalTimes, cutoff);
    if (globalTimes.length >= globalLimit) {
      const retryAfterSec = Math.max(1, Math.ceil((globalTimes[0] + windowMs - nowMs) / 1000));
      return { allowed: false, retryAfterSec, reason: 'global' };
    }

    if (buckets.size > maxKeys) {
      for (const [k, arr] of buckets) {
        pruneList(arr, cutoff);
        if (!arr.length) buckets.delete(k);
      }
      while (buckets.size > maxKeys) {
        const oldestKey = buckets.keys().next().value;
        if (oldestKey === undefined) break;
        buckets.delete(oldestKey);
      }
    }

    let arr = buckets.get(key);
    if (!arr) {
      arr = [];
      buckets.set(key, arr);
    } else {
      pruneList(arr, cutoff);
    }
    if (arr.length >= perIpLimit) {
      const retryAfterSec = Math.max(1, Math.ceil((arr[0] + windowMs - nowMs) / 1000));
      return { allowed: false, retryAfterSec, reason: 'ip' };
    }

    arr.push(nowMs);
    globalTimes.push(nowMs);
    return { allowed: true, retryAfterSec: 0, reason: 'ok' };
  };
}

const defaultRateLimiter = createCdseRateLimiter();

export function checkCdseRateLimit(clientKey, nowMs = Date.now()) {
  return defaultRateLimiter(clientKey, nowMs);
}
