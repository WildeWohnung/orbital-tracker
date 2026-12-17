// geomag.js — Pure client-side World Magnetic Model 2025 (WMM2025) solver,
// dip-equator finder, South Atlantic Anomaly (SAA) detector, and 3D RK4 field-line tracer.
// Zero DOM or Cesium dependencies so it runs cleanly in Vitest and Web Workers.

import { WMM_EPOCH, WMM_VALID_UNTIL, WMM_MAX_DEGREE, WMM_COEFFS } from './wmm2025-coeffs.js';

const DEG2RAD = Math.PI / 180;
const RAD2DEG = 180 / Math.PI;
const WGS84_A_KM = 6378.137;
const WGS84_E2 = 0.0066943799901413165;
const WMM_REF_KM = 6371.2;
const SAA_NORM_THRESHOLD_NT = 28000;

// Pre-index coefficients into flat (N+1)x(N+1) tables for allocation-free evaluation.
const SIZE = WMM_MAX_DEGREE + 1;
const G0 = Array.from({ length: SIZE }, () => new Float64Array(SIZE));
const H0 = Array.from({ length: SIZE }, () => new Float64Array(SIZE));
const DG = Array.from({ length: SIZE }, () => new Float64Array(SIZE));
const DH = Array.from({ length: SIZE }, () => new Float64Array(SIZE));
for (const [n, m, g, h, dg, dh] of WMM_COEFFS) {
  G0[n][m] = g;
  H0[n][m] = h;
  DG[n][m] = dg;
  DH[n][m] = dh;
}

// Reusable scratch matrices for spherical harmonic synthesis (single-threaded JS).
const P = Array.from({ length: SIZE }, () => new Float64Array(SIZE));
const DP = Array.from({ length: SIZE }, () => new Float64Array(SIZE));
const COS_ML = new Float64Array(SIZE);
const SIN_ML = new Float64Array(SIZE);
const POW_A_R = new Float64Array(SIZE + 2);

/** Convert a Date (or epoch ms) into fractional Gregorian decimal year. */
export function decimalYear(date = new Date()) {
  const d = date instanceof Date ? date : new Date(date);
  const t = d.getTime();
  if (!Number.isFinite(t)) return WMM_EPOCH;
  const year = d.getUTCFullYear();
  const start = Date.UTC(year, 0, 1, 0, 0, 0);
  const end = Date.UTC(year + 1, 0, 1, 0, 0, 0);
  return year + (t - start) / (end - start);
}

/**
 * Evaluate spherical-harmonic magnetic field at spherical geocentric coordinates
 * (rKm, sinPhi, cosPhi, lonRad) for a clamped decimal year.
 * Returns geocentric North/East/Down { xp, yp, zp } in nT.
 */
function evalGeocentric(rKm, sinPhi, cosPhi, lonRad, decYear) {
  const clampedYear = Math.max(WMM_EPOCH, Math.min(WMM_VALID_UNTIL, decYear));
  const dt = clampedYear - WMM_EPOCH;

  P[0][0] = 1.0;
  DP[0][0] = 0.0;
  for (let n = 1; n <= WMM_MAX_DEGREE; n++) {
    for (let m = 0; m <= n; m++) {
      if (n === m) {
        if (n === 1) {
          P[1][1] = cosPhi;
          DP[1][1] = -sinPhi;
        } else {
          const k = Math.sqrt((2 * n - 1) / (2 * n));
          P[n][n] = k * cosPhi * P[n - 1][n - 1];
          DP[n][n] = k * (cosPhi * DP[n - 1][n - 1] - sinPhi * P[n - 1][n - 1]);
        }
      } else {
        const invDen = 1 / Math.sqrt(n * n - m * m);
        const pPrev2 = n - 2 >= m ? P[n - 2][m] : 0;
        const dpPrev2 = n - 2 >= m ? DP[n - 2][m] : 0;
        const sub = Math.sqrt((n - 1) * (n - 1) - m * m);
        P[n][m] = ((2 * n - 1) * sinPhi * P[n - 1][m] - sub * pPrev2) * invDen;
        DP[n][m] = ((2 * n - 1) * (cosPhi * P[n - 1][m] + sinPhi * DP[n - 1][m]) - sub * dpPrev2) * invDen;
      }
    }
  }

  COS_ML[0] = 1.0;
  SIN_ML[0] = 0.0;
  const c1 = Math.cos(lonRad);
  const s1 = Math.sin(lonRad);
  for (let m = 1; m <= WMM_MAX_DEGREE; m++) {
    COS_ML[m] = COS_ML[m - 1] * c1 - SIN_ML[m - 1] * s1;
    SIN_ML[m] = SIN_ML[m - 1] * c1 + COS_ML[m - 1] * s1;
  }

  const ratio = WMM_REF_KM / rKm;
  POW_A_R[0] = 1.0;
  POW_A_R[1] = ratio;
  POW_A_R[2] = ratio * ratio;
  for (let k = 3; k <= WMM_MAX_DEGREE + 2; k++) {
    POW_A_R[k] = POW_A_R[k - 1] * ratio;
  }

  const nearPole = Math.abs(cosPhi) < 1e-10;
  let xp = 0;
  let yp = 0;
  let zp = 0;

  for (let n = 1; n <= WMM_MAX_DEGREE; n++) {
    const ar = POW_A_R[n + 2];
    let sumX = 0;
    let sumY = 0;
    let sumZ = 0;
    for (let m = 0; m <= n; m++) {
      const g = G0[n][m] + dt * DG[n][m];
      const h = H0[n][m] + dt * DH[n][m];
      const cm = COS_ML[m];
      const sm = SIN_ML[m];
      const ghCos = g * cm + h * sm;
      sumX += ghCos * DP[n][m];
      sumZ += ghCos * P[n][m];
      if (m > 0) {
        const pOverCos = nearPole ? (m === 1 ? -sinPhi * DP[n][1] : 0) : P[n][m] / cosPhi;
        sumY += m * (g * sm - h * cm) * pOverCos;
      }
    }
    xp -= ar * sumX;
    yp += ar * sumY;
    zp -= (n + 1) * ar * sumZ;
  }

  return { xp, yp, zp };
}

/**
 * Evaluate the WMM2025 geomagnetic field at WGS-84 geodetic coordinates.
 * @param {number} latDeg - Geodetic latitude in degrees [-90, 90]
 * @param {number} lonDeg - Geodetic longitude in degrees [-180, 180]
 * @param {number} [altKm=0] - Altitude above WGS-84 ellipsoid in km
 * @param {Date|number} [date=new Date()] - Evaluation time (Date or decimal year)
 * @returns {{ x: number, y: number, z: number, h: number, f: number, declination: number, inclination: number, lShell: number, saa: boolean }}
 */
export function wmmField(latDeg, lonDeg, altKm = 0, date = new Date()) {
  const lat = Math.max(-90, Math.min(90, Number(latDeg) || 0)) * DEG2RAD;
  const lon = (Number(lonDeg) || 0) * DEG2RAD;
  const hKm = Number.isFinite(altKm) ? altKm : 0;
  const decYear = typeof date === 'number' && date > 1900 && date < 2200 ? date : decimalYear(date);

  const sinLat = Math.sin(lat);
  const cosLat = Math.cos(lat);
  const rc = WGS84_A_KM / Math.sqrt(1 - WGS84_E2 * sinLat * sinLat);
  const p = (rc + hKm) * cosLat;
  const z = (rc * (1 - WGS84_E2) + hKm) * sinLat;
  const r = Math.hypot(p, z);
  const sinPhi = z / r;
  const cosPhi = p / r;

  const { xp, yp, zp } = evalGeocentric(r, sinPhi, cosPhi, lon, decYear);

  // Rotate geocentric (xp, yp, zp) to geodetic (X, Y, Z) by psi = lat - phi'
  const cosPsi = cosLat * cosPhi + sinLat * sinPhi;
  const sinPsi = sinLat * cosPhi - cosLat * sinPhi;
  const x = xp * cosPsi + zp * sinPsi;
  const y = yp;
  const zGeod = -xp * sinPsi + zp * cosPsi;

  const h = Math.hypot(x, y);
  const f = Math.hypot(h, zGeod);
  const declination = Math.atan2(y, x) * RAD2DEG;
  const inclination = Math.atan2(zGeod, h) * RAD2DEG;

  // Approximate McIlwain L-shell from local magnetic inclination (dipole relation tan(I) = 2 tan(lambda_m))
  const tanLambda = Math.tan(inclination * DEG2RAD) / 2;
  const cos2Lambda = 1 / (1 + tanLambda * tanLambda);
  const lShell = (r / WMM_REF_KM) / Math.max(0.015, cos2Lambda);

  // Altitude-normalized field strength reveals the South Atlantic Anomaly dip cleanly at any LEO altitude
  const normFactor = Math.pow((WMM_REF_KM + Math.max(0, hKm)) / WMM_REF_KM, 3);
  const fNorm = f * normFactor;
  const saa = Math.abs(latDeg) < 55 && fNorm < SAA_NORM_THRESHOLD_NT;

  return { x, y, z: zGeod, h, f, declination, inclination, lShell, saa };
}

/**
 * Compute the magnetic dip equator (inclination == 0°) across longitudes.
 * @returns {Array<[number, number]>} Array of [lonDeg, latDeg] points from -180 to +180
 */
export function computeDipEquator(date = new Date(), stepDeg = 5) {
  const pts = [];
  for (let lon = -180; lon <= 180; lon += stepDeg) {
    let lo = -30;
    let hi = 30;
    let fLo = wmmField(lo, lon, 0, date).inclination;
    for (let iter = 0; iter < 18; iter++) {
      const mid = 0.5 * (lo + hi);
      const fMid = wmmField(mid, lon, 0, date).inclination;
      if ((fLo <= 0 && fMid <= 0) || (fLo >= 0 && fMid >= 0)) {
        lo = mid;
        fLo = fMid;
      } else {
        hi = mid;
      }
    }
    pts.push([lon, 0.5 * (lo + hi)]);
  }
  return pts;
}

/**
 * Compute a global regular grid of magnetic total intensity F (nT) at a fixed altitude.
 */
export function computeMagneticGrid(altKm = 500, date = new Date(), dLon = 5, dLat = 5) {
  const cols = Math.round(360 / dLon);
  const rows = Math.round(180 / dLat) + 1;
  const fGrid = new Float32Array(cols * rows);
  let minF = Infinity;
  let maxF = -Infinity;
  for (let r = 0; r < rows; r++) {
    const lat = 90 - r * dLat;
    for (let c = 0; c < cols; c++) {
      const lon = -180 + (c + 0.5) * dLon;
      const { f } = wmmField(lat, lon, altKm, date);
      fGrid[r * cols + c] = f;
      if (f < minF) minF = f;
      if (f > maxF) maxF = f;
    }
  }
  const saaThresholdNt = SAA_NORM_THRESHOLD_NT / Math.pow((WMM_REF_KM + Math.max(0, altKm)) / WMM_REF_KM, 3);
  return { cols, rows, dLon, dLat, altKm, fGrid, minF, maxF, saaThresholdNt };
}

/**
 * Convert a geocentric ECF position (km) to unit magnetic field direction in ECF.
 */
function bUnitEcf(x, y, z, decYear) {
  const r = Math.hypot(x, y, z);
  const p = Math.hypot(x, y);
  if (r < 1) return [0, 0, 1];
  const sinPhi = z / r;
  const cosPhi = p / r;
  const lon = Math.atan2(y, x);
  const { xp, yp, zp } = evalGeocentric(r, sinPhi, cosPhi, lon, decYear);
  const cosLon = p > 1e-9 ? x / p : 1;
  const sinLon = p > 1e-9 ? y / p : 0;
  // Local geocentric NED -> ECF unit basis:
  // North = [-sinPhi*cosLon, -sinPhi*sinLon, cosPhi]
  // East  = [-sinLon, cosLon, 0]
  // Down  = [-cosPhi*cosLon, -cosPhi*sinLon, -sinPhi]
  const bx = -sinPhi * cosLon * xp - sinLon * yp - cosPhi * cosLon * zp;
  const by = -sinPhi * sinLon * xp + cosLon * yp - cosPhi * sinLon * zp;
  const bz = cosPhi * xp - sinPhi * zp;
  const mag = Math.hypot(bx, by, bz) || 1;
  return [bx / mag, by / mag, bz / mag];
}

/**
 * Trace one closed geomagnetic field line in ECF (km) using 4th-order Runge-Kutta
 * starting from geodetic (startLatDeg, startLonDeg) at the surface.
 * Traces along both -B and +B until reaching Earth's surface (r <= WMM_REF_KM).
 */
export function traceFieldLine(startLatDeg, startLonDeg, date = new Date(), {
  stepKm = 220,
  maxSteps = 450,
  maxRadiusKm = 32000,
} = {}) {
  const decYear = typeof date === 'number' && date > 1900 && date < 2200 ? date : decimalYear(date);
  const lat = startLatDeg * DEG2RAD;
  const lon = startLonDeg * DEG2RAD;
  const r0 = WMM_REF_KM + 5;
  const p0 = [
    r0 * Math.cos(lat) * Math.cos(lon),
    r0 * Math.cos(lat) * Math.sin(lon),
    r0 * Math.sin(lat),
  ];

  const march = (dir) => {
    const pts = [];
    let [x, y, z] = p0;
    for (let i = 0; i < maxSteps; i++) {
      const k1 = bUnitEcf(x, y, z, decYear);
      const k2 = bUnitEcf(x + 0.5 * dir * stepKm * k1[0], y + 0.5 * dir * stepKm * k1[1], z + 0.5 * dir * stepKm * k1[2], decYear);
      const k3 = bUnitEcf(x + 0.5 * dir * stepKm * k2[0], y + 0.5 * dir * stepKm * k2[1], z + 0.5 * dir * stepKm * k2[2], decYear);
      const k4 = bUnitEcf(x + dir * stepKm * k3[0], y + dir * stepKm * k3[1], z + dir * stepKm * k3[2], decYear);
      const nx = x + (dir * stepKm / 6) * (k1[0] + 2 * k2[0] + 2 * k3[0] + k4[0]);
      const ny = y + (dir * stepKm / 6) * (k1[1] + 2 * k2[1] + 2 * k3[1] + k4[1]);
      const nz = z + (dir * stepKm / 6) * (k1[2] + 2 * k2[2] + 2 * k3[2] + k4[2]);
      const nr = Math.hypot(nx, ny, nz);
      if (nr <= WMM_REF_KM || nr > maxRadiusKm) {
        if (nr <= WMM_REF_KM && i > 0) {
          const s = WMM_REF_KM / nr;
          pts.push([nx * s, ny * s, nz * s]);
        }
        break;
      }
      pts.push([nx, ny, nz]);
      x = nx; y = ny; z = nz;
    }
    return pts;
  };

  // In the northern hemisphere B points downward (-r), so -B goes outward into space toward the southern hemisphere.
  const fwd = march(-1);
  const bwd = march(+1);
  const combined = fwd.length >= bwd.length
    ? [...bwd.reverse(), p0, ...fwd]
    : [...fwd.reverse(), p0, ...bwd];

  let maxR = r0;
  for (const [x, y, z] of combined) {
    const r = Math.hypot(x, y, z);
    if (r > maxR) maxR = r;
  }
  return { pointsKm: combined, maxAltKm: maxR - WMM_REF_KM, lShell: maxR / WMM_REF_KM };
}

/**
 * Generate a balanced global cage of 3D geomagnetic field lines (12 longitudes × 3 latitudes).
 */
export function generateFieldLineSet(date = new Date()) {
  const lats = [35, 50, 60];
  const lines = [];
  for (let lon = -165; lon <= 165; lon += 30) {
    for (const lat of lats) {
      const traced = traceFieldLine(lat, lon, date);
      if (traced.pointsKm.length >= 6) lines.push({ ...traced, seedLat: lat, seedLon: lon });
    }
  }
  return lines;
}
