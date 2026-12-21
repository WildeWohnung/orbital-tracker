// ground-stations-math.js — pure geometry and contact-matching helpers for
// curated ground stations (no Cesium or DOM dependencies).

import { DEG2RAD, RAD2DEG, RE_KM, stationFrameKm } from './astro.js';

/** Check whether an azimuth (degrees 0..360) falls inside [minAz, maxAz], handling 0/360 wrap-around. */
export function inAzSector(azDeg, minAz = 0, maxAz = 360) {
  const span = ((maxAz - minAz) % 360 + 360) % 360;
  if (span === 0 && Math.abs(maxAz - minAz) >= 360) return true;
  if (minAz === 0 && maxAz === 360) return true;
  const a = ((azDeg % 360) + 360) % 360;
  const lo = ((minAz % 360) + 360) % 360;
  const hi = ((maxAz % 360) + 360) % 360;
  if (lo <= hi) return a >= lo && a <= hi;
  return a >= lo || a <= hi;
}

/** Check whether a satellite matches a station's curated mission/constellation filter. */
export function stationMatchesSat(station, sat) {
  const m = station?.match;
  if (!m) return sat.kind === 'SAT';
  if (sat.kind && sat.kind !== 'SAT') return false;
  const upper = String(sat.name ?? '').toUpperCase();
  if (Array.isArray(m.names) && m.names.some((tok) => upper.includes(tok.toUpperCase()))) return true;
  const owner = sat.meta?.owner;
  if (Array.isArray(m.owners) && owner && m.owners.includes(owner)) return true;
  return false;
}

/**
 * Compute currently visible satellite contacts for a station from the live ECF
 * position buffer (`lastBuf` in meters). Returns contacts sorted by elevation
 * descending, capped at `maxLinks`.
 */
export function findStationContacts(station, catalog, lastBuf, { mode = 'relevant', maxLinks = 40 } = {}) {
  if (!station || !catalog?.length || !lastBuf) return [];
  const f = stationFrameKm(station.lat * DEG2RAD, station.lon * DEG2RAD, station.altM || 0);
  const ox = f.pos[0] * 1000, oy = f.pos[1] * 1000, oz = f.pos[2] * 1000;
  const ex = f.east[0], ey = f.east[1], ez = f.east[2];
  const nx = f.north[0], ny = f.north[1], nz = f.north[2];
  const ux = f.up[0], uy = f.up[1], uz = f.up[2];

  const minEl = station.minEl ?? 5;
  const maxEl = station.maxEl ?? 90;
  const minAz = station.minAz ?? 0;
  const maxAz = station.maxAz ?? 360;
  const maxRngM = (station.maxRngKm ?? 45000) * 1000;
  const strictRelevant = mode === 'relevant';

  const hits = [];
  for (let i = 0, n = catalog.length; i < n; i++) {
    const sat = catalog[i];
    if (sat.kind === 'DEB' && strictRelevant) continue;
    if (strictRelevant && !stationMatchesSat(station, sat)) continue;

    const px = lastBuf[i * 3], py = lastBuf[i * 3 + 1], pz = lastBuf[i * 3 + 2];
    if (!Number.isFinite(px)) continue;
    const dx = px - ox, dy = py - oy, dz = pz - oz;
    const rngM = Math.hypot(dx, dy, dz);
    if (rngM === 0 || rngM > maxRngM) continue;

    const u = (dx * ux + dy * uy + dz * uz) / rngM;
    const el = Math.asin(Math.max(-1, Math.min(1, u))) * RAD2DEG;
    if (el < minEl || el > maxEl) continue;

    const e = dx * ex + dy * ey + dz * ez;
    const nn = dx * nx + dy * ny + dz * nz;
    let az = Math.atan2(e, nn) * RAD2DEG;
    if (az < 0) az += 360;
    if (!inAzSector(az, minAz, maxAz)) continue;

    hits.push({ index: i, sat, el, az, rangeKm: rngM / 1000 });
  }

  hits.sort((a, b) => b.el - a.el);
  return hits.slice(0, maxLinks);
}

/**
 * Compute Earth-surface [lonDeg, latDeg] points for a station's horizon circle
 * or azimuth wedge at a reference orbital altitude (default ~800 km for LEO or
 * constrained by maxRngKm).
 */
export function buildHorizonPolygon(station, refAltKm = 800, steps = 64) {
  const minElDeg = station.minEl ?? 5;
  const minElRad = minElDeg * DEG2RAD;
  const rSat = RE_KM + Math.max(150, refAltKm);
  // Central angle from horizon mask
  const ratio = (RE_KM / rSat) * Math.cos(minElRad);
  let lambda = Math.abs(ratio) <= 1 ? Math.acos(ratio) - minElRad : Math.PI / 2;

  // Also cap by maxRngKm using law of cosines / slant range if tighter
  const maxRng = station.maxRngKm ?? 45000;
  if (maxRng < 2 * RE_KM) {
    const cosLambda = (RE_KM * RE_KM + rSat * rSat - maxRng * maxRng) / (2 * RE_KM * rSat);
    if (cosLambda >= -1 && cosLambda <= 1) {
      lambda = Math.min(lambda, Math.acos(cosLambda));
    }
  }
  lambda = Math.max(0.02, Math.min(Math.PI * 0.48, lambda));

  const lat1 = station.lat * DEG2RAD;
  const lon1 = station.lon * DEG2RAD;
  const sinLat1 = Math.sin(lat1), cosLat1 = Math.cos(lat1);
  const sinL = Math.sin(lambda), cosL = Math.cos(lambda);

  const minAz = station.minAz ?? 0;
  const maxAz = station.maxAz ?? 360;
  const fullCircle = minAz === 0 && maxAz === 360;
  const span = fullCircle ? 360 : (((maxAz - minAz) % 360 + 360) % 360 || 360);

  const pts = [];
  if (!fullCircle) pts.push([station.lon, station.lat]);

  const count = Math.max(12, Math.round((span / 360) * steps));
  for (let k = 0; k <= count; k++) {
    const az = (minAz + (span * k) / count) * DEG2RAD;
    const lat2 = Math.asin(Math.max(-1, Math.min(1, sinLat1 * cosL + cosLat1 * sinL * Math.cos(az))));
    const lon2 = lon1 + Math.atan2(Math.sin(az) * sinL * cosLat1, cosL - sinLat1 * Math.sin(lat2));
    pts.push([((lon2 * RAD2DEG + 540) % 360) - 180, lat2 * RAD2DEG]);
  }
  if (!fullCircle) pts.push([station.lon, station.lat]);
  return pts;
}
