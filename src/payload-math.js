// payload-math.js — pure orbital sensor geometry: Earth-central half-angle
// from live SGP4 altitude + swath width / FOV / minimum elevation, ground
// footprint polygons (circular cone vs. track-aligned frustum), and future
// ground-swath corridor polygons along the orbit track.

import * as satellite from 'satellite.js';
import { DEG2RAD, RAD2DEG, RE_KM } from './astro.js';

/**
 * Compute the Earth-central half-angle (radians) of a nadir-pointing sensor
 * footprint from live satellite altitude (km) and sensor specs.
 * Clamped safely to the Earth horizon: lambdaMax = acos(RE / (RE + altKm)).
 */
export function swathHalfAngleRad({ altKm, swathKm, fovDeg, minElevDeg } = {}) {
  const h = Math.max(80, Number(altKm) || 500);
  const rSat = RE_KM + h;
  const maxHorizon = Math.acos(Math.min(1, RE_KM / rSat));

  let lambda = null;
  if (Number.isFinite(swathKm) && swathKm > 0) {
    lambda = (swathKm / 2) / RE_KM;
  } else if (Number.isFinite(minElevDeg) && minElevDeg >= 0 && minElevDeg < 90) {
    const elRad = minElevDeg * DEG2RAD;
    const ratio = (RE_KM / rSat) * Math.cos(elRad);
    lambda = Math.abs(ratio) <= 1 ? Math.acos(ratio) - elRad : maxHorizon;
  } else if (Number.isFinite(fovDeg) && fovDeg > 0) {
    const eta = Math.min(89, fovDeg / 2) * DEG2RAD; // nadir half-angle
    const sinEta = Math.sin(eta);
    const arg = (rSat / RE_KM) * sinEta;
    if (arg >= 1) {
      lambda = maxHorizon; // beam covers beyond Earth limb (e.g. GEO full disk / GNSS)
    } else {
      lambda = Math.asin(arg) - eta;
    }
  }

  if (lambda == null || !Number.isFinite(lambda)) lambda = maxHorizon * 0.25;
  return Math.max(0.001, Math.min(maxHorizon * 0.995, lambda));
}

function norm3(v) {
  const m = Math.hypot(v[0], v[1], v[2]) || 1;
  return [v[0] / m, v[1] / m, v[2] / m];
}

function cross3(a, b) {
  return [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
  ];
}

/** Convert an ECF unit-sphere vector into [lonDeg, latDeg]. */
function vecToLonLat(u) {
  const lat = Math.asin(Math.max(-1, Math.min(1, u[2]))) * RAD2DEG;
  const lon = Math.atan2(u[1], u[0]) * RAD2DEG;
  return [lon, lat];
}

/** Rotate unit vector u around unit axis k by angle theta (Rodrigues' formula). */
function rotateAroundAxis(u, k, theta) {
  const c = Math.cos(theta), s = Math.sin(theta);
  const dot = u[0] * k[0] + u[1] * k[1] + u[2] * k[2];
  const kxu = cross3(k, u);
  return [
    u[0] * c + kxu[0] * s + k[0] * dot * (1 - c),
    u[1] * c + kxu[1] * s + k[1] * dot * (1 - c),
    u[2] * c + kxu[2] * s + k[2] * dot * (1 - c),
  ];
}

/**
 * Compute Earth-surface [lonDeg, latDeg] footprint ring from live ECF position (m)
 * and velocity (km/s or m/s).
 */
export function computeFootprintPoints({
  posEcfM,
  velEcfKmS,
  halfAngleRad,
  geometry = 'cone',
  alongTrackKm = 180,
  steps = 48,
}) {
  if (!posEcfM) return [];
  const p = Array.isArray(posEcfM) ? posEcfM : [posEcfM.x, posEcfM.y, posEcfM.z];
  const rHat = norm3(p);

  // Build local horizontal basis: forward (along velocity projected perpendicular to rHat) and right (cross-track)
  let fwdRaw = velEcfKmS
    ? (Array.isArray(velEcfKmS) ? velEcfKmS : [velEcfKmS.x, velEcfKmS.y, velEcfKmS.z])
    : [0, 0, 1];
  const dotR = fwdRaw[0] * rHat[0] + fwdRaw[1] * rHat[1] + fwdRaw[2] * rHat[2];
  fwdRaw = [fwdRaw[0] - dotR * rHat[0], fwdRaw[1] - dotR * rHat[1], fwdRaw[2] - dotR * rHat[2]];
  if (Math.hypot(fwdRaw[0], fwdRaw[1], fwdRaw[2]) < 1e-6) {
    fwdRaw = Math.abs(rHat[2]) < 0.9 ? cross3([0, 0, 1], rHat) : cross3([1, 0, 0], rHat);
  }
  const fHat = norm3(fwdRaw);
  const rightHat = norm3(cross3(fHat, rHat));

  if (geometry === 'frustum') {
    const halfCross = halfAngleRad;
    const halfAlong = Math.min(halfCross * 0.8, Math.max(0.004, ((alongTrackKm || 160) / 2) / RE_KM));
    const corners = [
      [+halfAlong, -halfCross],
      [+halfAlong, +halfCross],
      [-halfAlong, +halfCross],
      [-halfAlong, -halfCross],
    ];
    const ring = [];
    const edgeSteps = 6;
    for (let c = 0; c < 4; c++) {
      const [a0, x0] = corners[c];
      const [a1, x1] = corners[(c + 1) % 4];
      for (let s = 0; s < edgeSteps; s++) {
        const t = s / edgeSteps;
        const a = a0 + (a1 - a0) * t;
        const x = x0 + (x1 - x0) * t;
        // First rotate along-track, then cross-track
        const u1 = rotateAroundAxis(rHat, rightHat, a);
        const u2 = rotateAroundAxis(u1, fHat, x);
        ring.push(vecToLonLat(norm3(u2)));
      }
    }
    return ring;
  }

  // Circular cone footprint
  const ring = [];
  const cosL = Math.cos(halfAngleRad), sinL = Math.sin(halfAngleRad);
  for (let k = 0; k < steps; k++) {
    const phi = (k / steps) * 2 * Math.PI;
    const cf = Math.cos(phi), sf = Math.sin(phi);
    const u = [
      rHat[0] * cosL + (fHat[0] * cf + rightHat[0] * sf) * sinL,
      rHat[1] * cosL + (fHat[1] * cf + rightHat[1] * sf) * sinL,
      rHat[2] * cosL + (fHat[2] * cf + rightHat[2] * sf) * sinL,
    ];
    ring.push(vecToLonLat(norm3(u)));
  }
  return ring;
}

/**
 * Compute a closed [lonDeg, latDeg] ground-swath corridor polygon ahead of the
 * satellite by propagating its SGP4 orbit over `durationMin` minutes.
 */
export function computeGroundSwathCorridor(satrec, startDate, halfAngleRad, {
  durationMin = 24,
  steps = 40,
} = {}) {
  if (!satrec || !(halfAngleRad > 0)) return [];
  // Skip corridor for near-geostationary satellites (they stay over one longitude)
  const periodMin = (2 * Math.PI) / satrec.no;
  if (periodMin > 1100) return [];

  const leftEdge = [];
  const rightEdge = [];
  const startMs = startDate instanceof Date ? startDate.getTime() : Number(startDate);

  for (let k = 0; k <= steps; k++) {
    const t = new Date(startMs + (k / steps) * durationMin * 60_000);
    const pv = satellite.propagate(satrec, t);
    if (!pv?.position || !pv?.velocity) continue;
    const gmst = satellite.gstime(t);
    const pEcf = satellite.eciToEcf(pv.position, gmst);
    const vEcf = satellite.eciToEcf(pv.velocity, gmst);
    const rHat = norm3([pEcf.x, pEcf.y, pEcf.z]);
    const dotR = vEcf.x * rHat[0] + vEcf.y * rHat[1] + vEcf.z * rHat[2];
    const fHat = norm3([vEcf.x - dotR * rHat[0], vEcf.y - dotR * rHat[1], vEcf.z - dotR * rHat[2]]);

    const uLeft = rotateAroundAxis(rHat, fHat, -halfAngleRad);
    const uRight = rotateAroundAxis(rHat, fHat, +halfAngleRad);
    leftEdge.push(vecToLonLat(norm3(uLeft)));
    rightEdge.push(vecToLonLat(norm3(uRight)));
  }

  if (leftEdge.length < 2) return [];
  return [...leftEdge, ...rightEdge.reverse()];
}

function splitAtAntimeridian(pts) {
  const chunks = [];
  let cur = [];
  for (const pt of pts) {
    if (cur.length && Math.abs(pt[0] - cur[cur.length - 1][0]) > 90) {
      if (cur.length >= 2) chunks.push(cur);
      cur = [pt];
    } else {
      cur.push(pt);
    }
  }
  if (cur.length >= 2) chunks.push(cur);
  return chunks;
}

/**
 * Compute the ground swath over the entire past orbit (now - periodMin -> now),
 * split into non-overlapping segment polygons safe across the antimeridian and
 * poles, plus continuous left/right edge polylines.
 */
export function computePastOrbitSwathSegments(satrec, nowDate, halfAngleRad, {
  steps = 120,
  segmentSteps = 8,
} = {}) {
  if (!satrec || !(halfAngleRad > 0)) return { segments: [], leftLines: [], rightLines: [] };
  const periodMin = (2 * Math.PI) / satrec.no;
  if (!Number.isFinite(periodMin) || periodMin > 1100) {
    return { segments: [], leftLines: [], rightLines: [] };
  }

  const spanMin = Math.min(periodMin, 750);
  const nowMs = nowDate instanceof Date ? nowDate.getTime() : Number(nowDate);
  const startMs = nowMs - spanMin * 60_000;

  const samples = [];
  for (let k = 0; k <= steps; k++) {
    const t = new Date(startMs + (k / steps) * spanMin * 60_000);
    const pv = satellite.propagate(satrec, t);
    if (!pv?.position || !pv?.velocity) {
      samples.push(null);
      continue;
    }
    const gmst = satellite.gstime(t);
    const pEcf = satellite.eciToEcf(pv.position, gmst);
    const vEcf = satellite.eciToEcf(pv.velocity, gmst);
    const rHat = norm3([pEcf.x, pEcf.y, pEcf.z]);
    const dotR = vEcf.x * rHat[0] + vEcf.y * rHat[1] + vEcf.z * rHat[2];
    const fHat = norm3([vEcf.x - dotR * rHat[0], vEcf.y - dotR * rHat[1], vEcf.z - dotR * rHat[2]]);

    const left = vecToLonLat(norm3(rotateAroundAxis(rHat, fHat, -halfAngleRad)));
    const right = vecToLonLat(norm3(rotateAroundAxis(rHat, fHat, +halfAngleRad)));
    if (Math.abs(left[1]) > 88.2 || Math.abs(right[1]) > 88.2 || Math.abs(left[0] - right[0]) > 150) {
      samples.push(null);
      continue;
    }
    samples.push({ left, right, progress: k / steps });
  }

  const segments = [];
  let curLeft = [];
  let curRight = [];
  let curProgress = 0;

  const flushSegment = () => {
    if (curLeft.length >= 2) {
      segments.push({
        ring: [...curLeft, ...curRight.slice().reverse()],
        progress: curProgress,
      });
    }
    curLeft = [];
    curRight = [];
  };

  for (let k = 0; k < samples.length; k++) {
    const s = samples[k];
    if (!s) {
      flushSegment();
      continue;
    }
    if (curLeft.length > 0) {
      const prevL = curLeft[curLeft.length - 1];
      const prevR = curRight[curRight.length - 1];
      if (Math.abs(s.left[0] - prevL[0]) > 90 || Math.abs(s.right[0] - prevR[0]) > 90) {
        flushSegment();
      }
    }
    curLeft.push(s.left);
    curRight.push(s.right);
    curProgress = s.progress;
    if (curLeft.length - 1 >= segmentSteps) {
      flushSegment();
      // Start next segment seamlessly from this shared boundary sample
      curLeft.push(s.left);
      curRight.push(s.right);
      curProgress = s.progress;
    }
  }
  flushSegment();

  const validLeft = [];
  const validRight = [];
  for (const s of samples) {
    if (s) {
      validLeft.push(s.left);
      validRight.push(s.right);
    }
  }

  return {
    segments,
    leftLines: splitAtAntimeridian(validLeft),
    rightLines: splitAtAntimeridian(validRight),
  };
}
