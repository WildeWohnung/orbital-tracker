// launch-azimuth.js — pure spherical trigonometry for estimating an orbital
// launch azimuth corridor from pad latitude + target orbital inclination, and
// building a great-circle ascent arc on the 3D globe.

import { DEG2RAD, RAD2DEG, RE_KM } from './astro.js';

const normAz = (deg) => ((deg % 360) + 360) % 360;

function azInPreferredRange(azDeg, range) {
  if (!Array.isArray(range) || range.length !== 2) return true;
  const [lo, hi] = range;
  const a = normAz(azDeg);
  const loN = normAz(lo), hiN = normAz(hi);
  if (loN <= hiN) return a >= loN && a <= hiN;
  return a >= loN || a <= hiN;
}

function angularDistToRange(azDeg, range) {
  if (!Array.isArray(range) || range.length !== 2) return 0;
  if (azInPreferredRange(azDeg, range)) return 0;
  const a = normAz(azDeg);
  const dLo = Math.abs(a - normAz(range[0]));
  const dHi = Math.abs(a - normAz(range[1]));
  return Math.min(dLo, 360 - dLo, dHi, 360 - dHi);
}

/**
 * Estimate inertial launch azimuth from launch-pad latitude and target orbit
 * inclination: sin(Az) = cos(i) / cos(lat).
 * Returns { azimuthDeg, azAscending, azDescending, clamped }.
 */
export function computeLaunchAzimuth(latDeg, inclinationDeg = 51.6, preferredAzRange = null) {
  const latRad = Math.max(-89.5, Math.min(89.5, Number(latDeg) || 0)) * DEG2RAD;
  const rawInc = (inclinationDeg === null || inclinationDeg === undefined || inclinationDeg === '')
    ? NaN
    : Number(inclinationDeg);
  const incDeg = Math.max(0, Math.min(180, Number.isFinite(rawInc) ? rawInc : 51.6));
  const cosLat = Math.cos(latRad);
  const cosInc = Math.cos(incDeg * DEG2RAD);
  const rawSin = cosInc / cosLat;
  const clamped = Math.abs(rawSin) > 1;
  const sinAz = Math.max(-1, Math.min(1, rawSin));

  const alpha = Math.asin(sinAz) * RAD2DEG; // [-90, 90]: prograde >0 -> east, retrograde <0 -> west
  const azAscending = normAz(alpha);        // northward / ascending node
  const azDescending = normAz(180 - alpha); // southward / descending node

  let azimuthDeg;
  if (preferredAzRange) {
    const d1 = angularDistToRange(azAscending, preferredAzRange);
    const d2 = angularDistToRange(azDescending, preferredAzRange);
    azimuthDeg = d1 <= d2 ? azAscending : azDescending;
  } else if (incDeg > 90) {
    // Sun-synchronous / retrograde launches normally head south-southwest/southeast over water
    azimuthDeg = azDescending;
  } else {
    azimuthDeg = latDeg >= 0 ? azAscending : azDescending;
  }

  return {
    azimuthDeg: Math.round(azimuthDeg * 10) / 10,
    azAscending: Math.round(azAscending * 10) / 10,
    azDescending: Math.round(azDescending * 10) / 10,
    clamped,
  };
}

/**
 * Build a great-circle ascent arc [lonDeg, latDeg, altM] from a launch pad along `azimuthDeg`.
 */
export function buildLaunchCorridorArc(latDeg, lonDeg, azimuthDeg, {
  distanceKm = 2200,
  maxAltKm = 220,
  steps = 48,
} = {}) {
  const lat1 = latDeg * DEG2RAD;
  const lon1 = lonDeg * DEG2RAD;
  const az = normAz(azimuthDeg) * DEG2RAD;
  const sinLat1 = Math.sin(lat1), cosLat1 = Math.cos(lat1);
  const sinAz = Math.sin(az), cosAz = Math.cos(az);

  const pts = [];
  for (let k = 0; k <= steps; k++) {
    const f = k / steps;
    const d = (distanceKm * f) / RE_KM;
    const sinD = Math.sin(d), cosD = Math.cos(d);
    const lat2 = Math.asin(Math.max(-1, Math.min(1, sinLat1 * cosD + cosLat1 * sinD * cosAz)));
    const lon2 = lon1 + Math.atan2(sinAz * sinD * cosLat1, cosD - sinLat1 * Math.sin(lat2));
    // Smooth ascent curve: rises gently off the pad and levels out around maxAltKm
    const altM = maxAltKm * 1000 * Math.pow(f, 0.72);
    pts.push([((lon2 * RAD2DEG + 540) % 360) - 180, lat2 * RAD2DEG, altM]);
  }
  return pts;
}
