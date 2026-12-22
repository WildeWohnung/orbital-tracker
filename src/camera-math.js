// camera-math.js — pure math & framing helpers for the Earth-viewer camera
// controller. Zero DOM or Cesium dependencies so it is unit-tested directly.

export const MIN_ZOOM_GROUND_M = 80;
export const MIN_ZOOM_FOLLOW_M = 20;
export const EARTH_MAX_ZOOM_M = 220_000_000;
export const EARTH_OVERVIEW_ALT_M = 18_000_000;
export const GEO_OVERLAY_ALT_M = 22_000_000;

// Meters in local ENU frame: ~393 m standoff, slight downward look, Earth horizon level.
export const SAT_FOLLOW_DEFAULT_OFFSET = [-180, -320, 140];

// Distance where the 3D satellite model hands off to the 7 px highlight dot.
export const MODEL_SWAP_M = 40_000;
export const MODEL_PX_REF_M = Math.hypot(...SAT_FOLLOW_DEFAULT_OFFSET);
export const MODEL_PX_REF = 72;
export const MODEL_PX_MIN = 8;
export const MODEL_PX_MAX = 220;
const MODEL_PX_EXPONENT = Math.log(MODEL_PX_REF / MODEL_PX_MIN) / Math.log(MODEL_SWAP_M / MODEL_PX_REF_M);

/**
 * Continuous power-law minimum pixel size for a 3D satellite model so every
 * zoom gesture visibly scales the spacecraft from close-up (20 m) down to the
 * 7 px highlight dot handoff at MODEL_SWAP_M (40 km), with no frozen plateau.
 */
export function computeModelMinPixelSize(camDistM) {
  if (!Number.isFinite(camDistM) || camDistM <= 0) return MODEL_PX_REF;
  if (camDistM >= MODEL_SWAP_M) return MODEL_PX_MIN;
  const px = MODEL_PX_REF * Math.pow(MODEL_PX_REF_M / camDistM, MODEL_PX_EXPONENT);
  return Math.max(MODEL_PX_MIN, Math.min(MODEL_PX_MAX, px));
}

/**
 * Compute comfortable standoff distance (meters) outside a satellite's orbital radius.
 */
export function computeSatStandoffRange(radiusM) {
  if (!Number.isFinite(radiusM) || radiusM <= 0) return 2_000_000;
  return Math.min(25_000_000, Math.max(radiusM * 0.22, 2_000_000));
}

/**
 * Predict simulation timestamp (epoch ms) at flight arrival so flying to a moving
 * satellite lands ahead of its motion even under time-warp.
 */
export function predictFlightArrivalMs(nowMs, durationSec, clockMultiplier = 1, shouldAnimate = true) {
  if (!Number.isFinite(nowMs)) return Date.now();
  if (!shouldAnimate || !Number.isFinite(durationSec) || durationSec <= 0) return nowMs;
  const mult = Number.isFinite(clockMultiplier) ? clockMultiplier : 1;
  return nowMs + durationSec * 1000 * mult;
}

function normLonDeg(lon) {
  let x = ((((lon + 180) % 360) + 360) % 360) - 180;
  if (x === -180 && lon > 0) x = 180;
  return x;
}

/**
 * Compute an Earth-centric overview camera target directly over the current
 * hemisphere while avoiding polar gimbal lock.
 */
export function computeEarthReturnCoords(lonDeg, latDeg, altM = EARTH_OVERVIEW_ALT_M) {
  const safeAlt = Number.isFinite(altM) && altM > 0 ? altM : EARTH_OVERVIEW_ALT_M;
  if (!Number.isFinite(lonDeg) || !Number.isFinite(latDeg)) {
    return { lon: 0, lat: 0, altM: safeAlt };
  }
  return {
    lon: normLonDeg(lonDeg),
    lat: Math.max(-75, Math.min(75, latDeg)),
    altM: safeAlt,
  };
}

/**
 * Compute an antimeridian-safe padded [west, south, east, north] bounding box
 * from an array of [w, s, e, n] bboxes. Returns { west, south, east, north, crossesAntimeridian }
 * or null if no valid bboxes are present.
 */
export function computePaddedFlyBbox(bboxes, { padFraction = 0.18, minPadDeg = 0.5, maxLat = 85 } = {}) {
  if (!Array.isArray(bboxes) || !bboxes.length) return null;

  const valid = [];
  for (const b of bboxes) {
    if (!Array.isArray(b) || b.length < 4) continue;
    const [w, s, e, n] = b.slice(0, 4).map(Number);
    if (![w, s, e, n].every(Number.isFinite) || w >= e || s >= n) continue;
    valid.push([w, s, e, n]);
  }
  if (!valid.length) return null;

  let minS = Infinity;
  let maxN = -Infinity;
  let minW = Infinity;
  let maxE = -Infinity;
  let minW360 = Infinity;
  let maxE360 = -Infinity;

  for (const [w, s, e, n] of valid) {
    const cs = Math.max(-maxLat, s);
    const cn = Math.min(maxLat, n);
    if (cs < minS) minS = cs;
    if (cn > maxN) maxN = cn;

    if (w < minW) minW = w;
    if (e > maxE) maxE = e;

    const shift = (w + e) / 2 < 0 ? 360 : 0;
    const w360 = w + shift;
    const e360 = e + shift;
    if (w360 < minW360) minW360 = w360;
    if (e360 > maxE360) maxE360 = e360;
  }

  const latPad = Math.max(minPadDeg, (maxN - minS) * padFraction);
  const south = Math.max(-maxLat, minS - latPad);
  const north = Math.min(maxLat, maxN + latPad);

  const spanStd = maxE - minW;
  const span360 = maxE360 - minW360;

  if (span360 < spanStd && span360 < 350) {
    const padLon = Math.max(minPadDeg, span360 * padFraction);
    const w360 = minW360 - padLon;
    const e360 = maxE360 + padLon;
    if (e360 - w360 >= 350) {
      return { west: -180, south, east: 180, north, crossesAntimeridian: false };
    }
    const west = w360 > 180 && w360 <= 360 ? w360 - 360 : normLonDeg(w360);
    const east = e360 > 180 ? e360 - 360 : normLonDeg(e360);
    return {
      west,
      south,
      east,
      north,
      crossesAntimeridian: west > east,
    };
  }

  const padLon = Math.max(minPadDeg, spanStd * padFraction);
  return {
    west: Math.max(-180, minW - padLon),
    south,
    east: Math.min(180, maxE + padLon),
    north,
    crossesAntimeridian: false,
  };
}

/**
 * Resolve the sub-satellite center { lon, lat } for a GEO imagery spec, or null
 * for non-GEO / global specs.
 */
export function geoTargetLonLat(spec) {
  if (!spec) return null;
  const isGeo = spec.group === 'geo'
    || spec.kind === 'noaa-goes'
    || spec.kind === 'gibs-geo'
    || spec.kind === 'eumetsat-wms';
  if (!isGeo) return null;

  if (Number.isFinite(spec.subSatLon)) {
    return { lon: spec.subSatLon, lat: 0 };
  }

  if (Array.isArray(spec.globeRect) && spec.globeRect.length >= 4) {
    const [w, s, e, n] = spec.globeRect.map(Number);
    if (![w, s, e, n].every(Number.isFinite)) return null;
    let lon;
    if (w > e) {
      const rawMid = (w + (e + 360)) / 2;
      lon = rawMid > 180 ? rawMid - 360 : rawMid;
    } else {
      lon = (w + e) / 2;
    }
    return { lon, lat: (s + n) / 2 };
  }

  // EUMETSAT WMS bbox order is [south, west, north, east]
  if (Array.isArray(spec.bbox) && spec.bbox.length >= 4) {
    const [s, w, n, e] = spec.bbox.map(Number);
    if (![s, w, n, e].every(Number.isFinite)) return null;
    return { lon: (w + e) / 2, lat: (s + n) / 2 };
  }

  return null;
}

/**
 * Shortest angular distance in degrees [0, 180] between two longitudes.
 */
export function angularLonDiffDeg(lonA, lonB) {
  return Math.abs((((lonA - lonB) % 360) + 540) % 360 - 180);
}

/**
 * Decide whether draping a GEO imagery overlay should fly the camera to face
 * that satellite's hemisphere.
 */
export function shouldFlyToGeoOverlay(camLonDeg, camAltM, targetLonDeg) {
  if (!Number.isFinite(camLonDeg) || !Number.isFinite(camAltM) || !Number.isFinite(targetLonDeg)) {
    return true;
  }
  if (angularLonDiffDeg(camLonDeg, targetLonDeg) > 45) return true;
  if (camAltM < 8_000_000 || camAltM > 45_000_000) return true;
  return false;
}
