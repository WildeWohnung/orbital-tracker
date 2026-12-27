// orbit.js — small shared orbital-geometry helpers used by the conjunction
// screener and the ground-station pass prefilter.  Pure.

import { tleMeanMotion, tleEccentricity } from './data.js';

// [perigee, apogee] altitude band in km — SATCAT when present, else derived
// from the TLE's mean motion and eccentricity.
export function altBandOf(sat) {
  const m = sat.meta;
  if (m?.apogee != null && m?.perigee != null) return [m.perigee, m.apogee];
  const ecc = tleEccentricity(sat.l2) || 0;
  const revsPerDay = tleMeanMotion(sat.l2);
  if (!revsPerDay) return [0, Infinity];
  const a = Math.cbrt(398600.4418 / ((revsPerDay * 2 * Math.PI / 86400) ** 2));
  return [a * (1 - ecc) - 6371, a * (1 + ecc) - 6371];
}

// Non-uniform time offsets (ms) spanning [-periodMs/2, +periodMs/2] using a
// hyperbolic-sine concentration around 0 so the track is sub-meter smooth close
// to the satellite while placing the open J2-precession seam on the opposite
// side of Earth.
export function buildOrbitTrackOffsets(periodMs, { segments = 1080, concentration = 4.5 } = {}) {
  if (!Number.isFinite(periodMs) || periodMs <= 0) return [];
  const n = Math.max(4, Math.round(segments / 2) * 2);
  const k = Number.isFinite(concentration) && concentration > 0 ? concentration : 4.5;
  const sMax = Math.sinh(k);
  const half = periodMs / 2;
  const offsets = new Array(n + 1);
  for (let i = 0; i <= n; i++) {
    if (i === n / 2) {
      offsets[i] = 0;
    } else if (i === 0) {
      offsets[i] = -half;
    } else if (i === n) {
      offsets[i] = half;
    } else {
      const x = (2 * i) / n - 1;
      offsets[i] = (Math.sinh(k * x) / sMax) * half;
    }
  }
  return offsets;
}
