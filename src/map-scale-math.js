// map-scale-math.js — pure math helpers for the Google-Maps-style dynamic
// geodesic map scale bar and scene footprint dimensions. Zero DOM/Cesium deps.

const FT_TO_M = 0.3048;
const MI_TO_M = 1609.344;

const METRIC_STEPS_M = [
  10, 20, 50, 100, 200, 500,
  1000, 2000, 5000, 10000, 20000, 50000,
  100000, 200000, 500000, 1000000, 2000000, 5000000,
];

const IMPERIAL_STEPS_M = [
  ...[50, 100, 200, 500, 1000, 2000].map((ft) => ft * FT_TO_M),
  ...[0.5, 1, 2, 5, 10, 20, 50, 100, 200, 500, 1000, 2000].map((mi) => mi * MI_TO_M),
];

/**
 * Format a metric distance in meters as a concise metric or imperial label.
 */
export function formatScaleLabel(meters, unit = 'metric') {
  if (!Number.isFinite(meters) || meters <= 0) return '';
  if (unit === 'imperial') {
    const ft = meters / FT_TO_M;
    if (ft < 2640) return `${Math.round(ft).toLocaleString('en-US')} ft`;
    const mi = meters / MI_TO_M;
    if (Math.abs(mi - 0.5) < 0.05) return '0.5 mi';
    return `${Math.round(mi).toLocaleString('en-US')} mi`;
  }
  if (meters < 1000) return `${Math.round(meters)} m`;
  return `${(meters / 1000).toLocaleString('en-US')} km`;
}

/**
 * Pick the largest human-friendly scale step whose pixel width fits within
 * `maxBarPx`, returning `{ meters, widthPx, label }` or `null` if invalid/too small.
 */
export function pickNiceScale(metersPerPixel, { unit = 'metric', maxBarPx = 130, minBarPx = 44 } = {}) {
  if (!Number.isFinite(metersPerPixel) || metersPerPixel <= 0) return null;
  const steps = unit === 'imperial' ? IMPERIAL_STEPS_M : METRIC_STEPS_M;

  let chosen = null;
  for (const step of steps) {
    const w = step / metersPerPixel;
    if (w <= maxBarPx) chosen = { meters: step, widthPx: w };
  }
  if (!chosen || chosen.widthPx < Math.min(24, minBarPx)) return null;

  return {
    meters: chosen.meters,
    widthPx: Math.round(chosen.widthPx),
    label: formatScaleLabel(chosen.meters, unit),
  };
}

/**
 * Approximate physical width × height (in km) of a [west, south, east, north]
 * EPSG:4326 bounding box.
 */
export function bboxDimensionsKm(bbox) {
  if (!Array.isArray(bbox) || bbox.length < 4) return null;
  const [west, south, east, north] = bbox.slice(0, 4).map(Number);
  if (![west, south, east, north].every(Number.isFinite)) return null;
  if (west >= east || south >= north) return null;

  const latMid = (south + north) / 2;
  const cosLat = Math.max(0.05, Math.cos((latMid * Math.PI) / 180));
  const heightKm = Math.max(1, Math.round(Math.abs(north - south) * 111.32));
  const widthKm = Math.max(1, Math.round(Math.abs(east - west) * 111.32 * cosLat));
  return { widthKm, heightKm };
}
