// atmosphere-math.js — Pure space-weather parsers, ionospheric/tropospheric GNSS
// propagation models, empirical thermospheric drag proxy, and GNSS DOP solver.
// Zero DOM or Cesium dependencies so it runs cleanly in Vitest.

import { DEG2RAD, RAD2DEG, stationFrameKm, lookElAz } from './astro.js';
import { isActiveSat } from './catalog-parse.js';

export const RE_KM = 6371.0;
export const H_IONO_KM = 350.0;

export const GNSS_FREQS_MHZ = {
  L1: 1575.42,
  L2: 1227.60,
  L5: 1176.45,
};

const K_IONO = 40.3; // m^3 / s^2 (first-order ionospheric refraction constant)

/**
 * Normalize SWPC / GIBS timestamp strings into canonical UTC ISO-8601 (`...Z`).
 * Handles Z-less SWPC JSON timestamps (`2026-12-10T12:00:00`), D-RAP headers
 * (`2026-12-10 00:53 UTC`), and date-only strings without local-timezone drift.
 */
export function normalizeUtcIso(input) {
  if (typeof input === 'number') {
    return Number.isFinite(input) ? new Date(input).toISOString() : null;
  }
  if (typeof input !== 'string') return null;
  const s = input.trim();
  if (!s) return null;

  const drapMatch = s.match(/^(\d{4}-\d{2}-\d{2})\s+(\d{2}:\d{2})(?::(\d{2}))?\s*UTC$/i);
  if (drapMatch) {
    const iso = `${drapMatch[1]}T${drapMatch[2]}:${drapMatch[3] || '00'}Z`;
    const ms = Date.parse(iso);
    return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
  }

  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) {
    const ms = Date.parse(`${s}T00:00:00Z`);
    return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
  }

  const noTzMatch = s.match(/^(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?)$/);
  if (noTzMatch) {
    const ms = Date.parse(`${noTzMatch[1]}T${noTzMatch[2]}Z`);
    return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
  }

  const ms = Date.parse(s);
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
}

/** Map planetary Kp index to NOAA G-scale storm category. */
export function kpToGScale(kp) {
  const k = Number(kp);
  if (!Number.isFinite(k) || k < 5) {
    return { g: 0, label: 'G0', summary: 'Quiet', color: '#5be0c8' };
  }
  if (k < 6) return { g: 1, label: 'G1', summary: 'Minor storm', color: '#a8e05f' };
  if (k < 7) return { g: 2, label: 'G2', summary: 'Moderate storm', color: '#f7d147' };
  if (k < 8) return { g: 3, label: 'G3', summary: 'Strong storm', color: '#ff9636' };
  if (k < 9) return { g: 4, label: 'G4', summary: 'Severe storm', color: '#ff5247' };
  return { g: 5, label: 'G5', summary: 'Extreme storm', color: '#e843ff' };
}

/**
 * Parse live or snapshot NOAA SWPC summary payloads into a normalized object.
 * Handles both current SWPC JSON object shapes and legacy array-of-arrays shapes.
 */
export function parseSwpcSummary({ scales, kp1m, kp3h, f107, wind, mag } = {}) {
  let kp = null;
  let kpTime = null;
  if (Array.isArray(kp1m) && kp1m.length) {
    const last = kp1m[kp1m.length - 1];
    const val = Number(last?.estimated_kp ?? last?.kp_index ?? last?.Kp);
    if (Number.isFinite(val)) {
      kp = val;
      kpTime = last?.time_tag || null;
    }
  }
  if (kp == null && Array.isArray(kp3h) && kp3h.length) {
    for (let i = kp3h.length - 1; i >= 0; i--) {
      const row = kp3h[i];
      if (Array.isArray(row)) {
        if (i === 0 && typeof row[1] === 'string' && isNaN(Number(row[1]))) continue;
        const val = Number(row[1]);
        if (Number.isFinite(val)) { kp = val; kpTime = row[0] || null; break; }
      } else if (row && typeof row === 'object') {
        const val = Number(row.Kp ?? row.kp_index ?? row.estimated_kp);
        if (Number.isFinite(val)) { kp = val; kpTime = row.time_tag || null; break; }
      }
    }
  }

  let f107Flux = null;
  let f107Time = null;
  if (Array.isArray(f107)) {
    for (let i = f107.length - 1; i >= 0; i--) {
      const row = f107[i];
      const val = Number(row?.flux);
      if (Number.isFinite(val) && val > 0) {
        f107Flux = val;
        f107Time = row?.time_tag || null;
        break;
      }
    }
  }

  let windSpeed = null;
  if (Array.isArray(wind) && wind.length) {
    const last = wind[wind.length - 1];
    const val = Number(last?.proton_speed ?? last?.WindSpeed ?? last?.[1]);
    if (Number.isFinite(val)) windSpeed = val;
  } else if (wind && typeof wind === 'object') {
    const val = Number(wind.proton_speed ?? wind.WindSpeed);
    if (Number.isFinite(val)) windSpeed = val;
  }

  let bt = null;
  let bz = null;
  if (Array.isArray(mag) && mag.length) {
    const last = mag[mag.length - 1];
    const vBt = Number(last?.bt ?? last?.Bt);
    const vBz = Number(last?.bz_gsm ?? last?.Bz);
    if (Number.isFinite(vBt)) bt = vBt;
    if (Number.isFinite(vBz)) bz = vBz;
  } else if (mag && typeof mag === 'object') {
    const vBt = Number(mag.bt ?? mag.Bt);
    const vBz = Number(mag.bz_gsm ?? mag.Bz);
    if (Number.isFinite(vBt)) bt = vBt;
    if (Number.isFinite(vBz)) bz = vBz;
  }

  const s0 = scales?.['0'] || scales?.[0] || null;
  const gFromScale = Number(s0?.G?.Scale);
  const rScale = Number(s0?.R?.Scale);
  const sScale = Number(s0?.S?.Scale);
  const gInfo = kp != null ? kpToGScale(kp) : kpToGScale(0);
  const gScale = Number.isFinite(gFromScale) && gFromScale > gInfo.g ? gFromScale : gInfo.g;

  return {
    kp,
    kpTime,
    gScale,
    gLabel: `G${gScale}`,
    gSummary: kpToGScale(gScale >= 1 ? gScale + 4 : 0).summary,
    rScale: Number.isFinite(rScale) ? rScale : 0,
    sScale: Number.isFinite(sScale) ? sScale : 0,
    f107: f107Flux,
    f107Time,
    windSpeed,
    bt,
    bz,
  };
}

/**
 * Parse a live NOAA SWPC GloTEC 2D GeoJSON into a regular 72x72 grid.
 */
export function parseGlotecGeoJson(gj, timeTag = null) {
  if (!gj || !Array.isArray(gj.features) || !gj.features.length) return null;
  const cols = 72;
  const rows = 72;
  const lonMin = -177.5;
  const lonStep = 5;
  const latMin = -88.75;
  const latStep = 2.5;
  const tec = new Float32Array(cols * rows);
  const anomaly = new Float32Array(cols * rows);
  const hmF2 = new Float32Array(cols * rows);
  tec.fill(NaN);

  let maxTec = 0;
  let sumTec = 0;
  let count = 0;

  for (const f of gj.features) {
    const coords = f?.geometry?.coordinates;
    const props = f?.properties;
    if (!coords || !props) continue;
    const lon = Number(coords[0]);
    const lat = Number(coords[1]);
    const t = Number(props.tec);
    if (!Number.isFinite(lon) || !Number.isFinite(lat) || !Number.isFinite(t)) continue;
    const c = Math.round((lon - lonMin) / lonStep);
    const r = Math.round((lat - latMin) / latStep);
    if (c < 0 || c >= cols || r < 0 || r >= rows) continue;
    const idx = r * cols + c;
    tec[idx] = t;
    anomaly[idx] = Number.isFinite(props.anomaly) ? props.anomaly : 0;
    hmF2[idx] = Number.isFinite(props.hmF2) ? props.hmF2 : 320;
    if (t > maxTec) maxTec = t;
    sumTec += t;
    count++;
  }
  if (!count) return null;
  return {
    cols, rows, lonMin, lonStep, latMin, latStep,
    tec, anomaly, hmF2,
    maxTec,
    meanTec: sumTec / count,
    timeTag,
  };
}

/** Parse compact snapshot GloTEC object from public/data/space-weather.json. */
export function parseGlotecCompact(obj) {
  if (!obj || !Array.isArray(obj.tec10) || obj.tec10.length !== 72 * 72) return null;
  const cols = 72;
  const rows = 72;
  const tec = new Float32Array(cols * rows);
  const anomaly = new Float32Array(cols * rows);
  const hmF2 = new Float32Array(cols * rows);
  let maxTec = 0;
  let sumTec = 0;
  let count = 0;
  for (let i = 0; i < cols * rows; i++) {
    const v = obj.tec10[i];
    if (v == null || v < 0) { tec[i] = NaN; continue; }
    const t = v / 10;
    tec[i] = t;
    hmF2[i] = Array.isArray(obj.hmF2) && Number.isFinite(obj.hmF2[i]) ? obj.hmF2[i] : 320;
    if (t > maxTec) maxTec = t;
    sumTec += t;
    count++;
  }
  if (!count) return null;
  return {
    cols, rows, lonMin: -177.5, lonStep: 5, latMin: -88.75, latStep: 2.5,
    tec, anomaly, hmF2, maxTec, meanTec: sumTec / count,
    timeTag: obj.timeTag || null,
  };
}

/**
 * Parse live NOAA SWPC OVATION aurora JSON (`coordinates: [[lon, lat, prob]]`).
 * Stores as a 360x181 Uint8Array (lon 0..359, lat -90..90).
 */
export function parseOvationJson(json) {
  if (!json || !Array.isArray(json.coordinates) || !json.coordinates.length) return null;
  const cols = 360;
  const rows = 181;
  const prob = new Uint8Array(cols * rows);
  let maxProb = 0;
  for (const pt of json.coordinates) {
    if (!Array.isArray(pt) || pt.length < 3) continue;
    const lon = ((Math.round(Number(pt[0])) % 360) + 360) % 360;
    const lat = Math.round(Number(pt[1]));
    const p = Math.max(0, Math.min(100, Math.round(Number(pt[2]) || 0)));
    if (lat < -90 || lat > 90) continue;
    const r = lat + 90;
    prob[r * cols + lon] = p;
    if (p > maxProb) maxProb = p;
  }
  return {
    cols, rows,
    lonMin: 0, lonStep: 1, latMin: -90, latStep: 1,
    prob,
    maxProb,
    obsTime: json['Observation Time'] || null,
    forecastTime: json['Forecast Time'] || null,
  };
}

/** Parse compact sparse OVATION snapshot object (`pts: [[lon, lat, prob], ...]`). */
export function parseOvationCompact(obj) {
  if (!obj || !Array.isArray(obj.pts)) return null;
  const cols = 360;
  const rows = 181;
  const prob = new Uint8Array(cols * rows);
  let maxProb = 0;
  for (const pt of obj.pts) {
    if (!Array.isArray(pt) || pt.length < 3) continue;
    const lon = ((Math.round(Number(pt[0])) % 360) + 360) % 360;
    const lat = Math.round(Number(pt[1]));
    const p = Math.max(0, Math.min(100, Math.round(Number(pt[2]) || 0)));
    if (lat < -90 || lat > 90) continue;
    prob[(lat + 90) * cols + lon] = p;
    if (p > maxProb) maxProb = p;
  }
  return {
    cols, rows,
    lonMin: 0, lonStep: 1, latMin: -90, latStep: 1,
    prob,
    maxProb,
    obsTime: obj.obsTime || null,
    forecastTime: obj.forecastTime || null,
  };
}

/**
 * Parse NOAA SWPC D-RAP tabular text (`drap_global_frequencies.txt`) into a 90x90 grid.
 */
export function parseDrapText(text) {
  if (typeof text !== 'string' || !text.trim()) return null;
  const lines = text.split(/\r?\n/);
  let validAt = null;
  let xrayMsg = '';
  let protonMsg = '';
  let longitudes = null;
  const dataRows = [];

  for (const line of lines) {
    if (line.startsWith('#')) {
      const mValid = line.match(/^#\s*Product Valid At\s*:\s*(.+)$/i);
      if (mValid) validAt = mValid[1].trim();
      const mXray = line.match(/^#\s*X-RAY Message\s*:\s*(.+)$/i);
      if (mXray) xrayMsg = mXray[1].trim();
      const mProton = line.match(/^#\s*Proton Message\s*:\s*(.+)$/i);
      if (mProton) protonMsg = mProton[1].trim();
      continue;
    }
    if (!line.trim() || line.startsWith('---')) continue;
    if (!longitudes && !line.includes('|')) {
      const vals = line.trim().split(/\s+/).map(Number);
      if (vals.length >= 20 && vals.every(Number.isFinite)) longitudes = vals;
      continue;
    }
    const bar = line.indexOf('|');
    if (bar > 0) {
      const lat = Number(line.slice(0, bar).trim());
      const vals = line.slice(bar + 1).trim().split(/\s+/).map(Number);
      if (Number.isFinite(lat) && vals.length) dataRows.push({ lat, vals });
    }
  }

  if (!longitudes || !dataRows.length) return null;
  const cols = longitudes.length;
  const rows = dataRows.length;
  const freq = new Float32Array(cols * rows);
  let maxMhz = 0;
  for (let r = 0; r < rows; r++) {
    const vals = dataRows[r].vals;
    for (let c = 0; c < cols; c++) {
      const v = Number.isFinite(vals[c]) ? vals[c] : 0;
      freq[r * cols + c] = v;
      if (v > maxMhz) maxMhz = v;
    }
  }
  const lonMin = longitudes[0];
  const lonStep = cols > 1 ? longitudes[1] - longitudes[0] : 4;
  const latFirst = dataRows[0].lat;
  const latStepSigned = rows > 1 ? dataRows[1].lat - dataRows[0].lat : -2;

  return {
    cols, rows,
    lonMin, lonStep,
    latMin: latFirst,
    latStep: latStepSigned,
    freq,
    maxMhz,
    validAt,
    xrayMsg,
    protonMsg,
  };
}

/** Parse compact D-RAP snapshot object. */
export function parseDrapCompact(obj) {
  if (!obj || !Array.isArray(obj.freq10) || obj.freq10.length !== 90 * 90) return null;
  const freq = new Float32Array(90 * 90);
  let maxMhz = 0;
  for (let i = 0; i < freq.length; i++) {
    const v = (Number(obj.freq10[i]) || 0) / 10;
    freq[i] = v;
    if (v > maxMhz) maxMhz = v;
  }
  return {
    cols: 90, rows: 90,
    lonMin: -178, lonStep: 4,
    latMin: 89, latStep: -2,
    freq,
    maxMhz,
    validAt: obj.validAt || null,
    xrayMsg: obj.xrayMsg || '',
    protonMsg: obj.protonMsg || '',
  };
}

/**
 * Bilinearly sample a regular lon/lat grid with periodic longitude wrap and clamped latitude.
 */
export function sampleRegularGrid(grid, values, latDeg, lonDeg) {
  if (!grid || !values) return NaN;
  const { cols, rows, lonMin, lonStep, latMin, latStep } = grid;
  const lonSpan = cols * lonStep;
  // Normalize lon relative to lonMin into [0, lonSpan)
  let dLon = ((lonDeg - lonMin) % lonSpan + lonSpan) % lonSpan;
  const fc = dLon / lonStep;
  const c0 = Math.floor(fc) % cols;
  const c1 = (c0 + 1) % cols;
  const tc = fc - Math.floor(fc);

  const frRaw = (latDeg - latMin) / latStep;
  const fr = Math.max(0, Math.min(rows - 1, frRaw));
  const r0 = Math.floor(fr);
  const r1 = Math.min(rows - 1, r0 + 1);
  const tr = fr - r0;

  const v00 = values[r0 * cols + c0];
  const v10 = values[r0 * cols + c1];
  const v01 = values[r1 * cols + c0];
  const v11 = values[r1 * cols + c1];

  const vals = [v00, v10, v01, v11];
  if (vals.every(Number.isFinite)) {
    const top = v00 * (1 - tc) + v10 * tc;
    const bot = v01 * (1 - tc) + v11 * tc;
    return top * (1 - tr) + bot * tr;
  }
  // Fallback weighted average of finite corners
  const weights = [(1 - tc) * (1 - tr), tc * (1 - tr), (1 - tc) * tr, tc * tr];
  let sum = 0;
  let wSum = 0;
  for (let i = 0; i < 4; i++) {
    if (Number.isFinite(vals[i])) { sum += vals[i] * weights[i]; wSum += weights[i]; }
  }
  return wSum > 0 ? sum / wSum : NaN;
}

/**
 * Compute single-layer Ionospheric Pierce Point (IPP) lat/lon and obliquity factor
 * for an observer look angle (elevation, azimuth in degrees) at shell height hIonoKm.
 */
export function ionosphericPiercePoint(obsLatDeg, obsLonDeg, elDeg, azDeg, hIonoKm = H_IONO_KM) {
  const el = Math.max(0.5, Math.min(90, elDeg)) * DEG2RAD;
  const az = azDeg * DEG2RAD;
  const phiU = obsLatDeg * DEG2RAD;
  const lamU = obsLonDeg * DEG2RAD;

  const ratio = RE_KM / (RE_KM + hIonoKm);
  const cosZPrime = ratio * Math.cos(el);
  const sinZPrime = Math.sqrt(Math.max(1e-6, 1 - cosZPrime * cosZPrime));
  const obliquity = 1 / sinZPrime;

  // Earth-central angle psi between observer and IPP
  const psi = Math.PI / 2 - el - Math.asin(Math.min(1, cosZPrime));
  const sinPhiI = Math.sin(phiU) * Math.cos(psi) + Math.cos(phiU) * Math.sin(psi) * Math.cos(az);
  const phiI = Math.asin(Math.max(-1, Math.min(1, sinPhiI)));
  const cosPhiI = Math.cos(phiI);

  let lamI = lamU;
  if (Math.abs(cosPhiI) > 1e-6) {
    const sinDLam = (Math.sin(psi) * Math.sin(az)) / cosPhiI;
    const cosDLam = (Math.cos(psi) - Math.sin(phiU) * sinPhiI) / (Math.cos(phiU) * cosPhiI);
    lamI = lamU + Math.atan2(sinDLam, cosDLam);
  }
  const lonDeg = ((((lamI * RAD2DEG) + 180) % 360) + 360) % 360 - 180;
  return { latDeg: phiI * RAD2DEG, lonDeg, obliquity };
}

/**
 * First-order GNSS ionospheric group delay in meters from vertical TEC (TECU).
 * Dual-frequency ('DUAL') cancels 1st-order 1/f^2 delay, leaving ~1.5% higher-order residual.
 */
export function ionoGroupDelayMeters(vtecTecu, elDeg = 90, band = 'L1', hIonoKm = H_IONO_KM) {
  const tec = Math.max(0, Number(vtecTecu) || 0);
  const { obliquity } = ionosphericPiercePoint(0, 0, elDeg, 0, hIonoKm);
  const f1Hz = GNSS_FREQS_MHZ.L1 * 1e6;
  const l1Zenith = (K_IONO * tec * 1e16) / (f1Hz * f1Hz);

  let zenithDelayM = l1Zenith;
  if (band === 'L2' || band === 'L5') {
    const fHz = GNSS_FREQS_MHZ[band] * 1e6;
    zenithDelayM = (K_IONO * tec * 1e16) / (fHz * fHz);
  } else if (band === 'DUAL') {
    // Higher-order I2/I3 & ray-bending residual (~0.015 of L1)
    zenithDelayM = l1Zenith * 0.015;
  }
  return {
    zenithDelayM,
    slantDelayM: zenithDelayM * obliquity,
    obliquity,
  };
}

/**
 * Analytical Saastamoinen tropospheric GNSS zenith delay + elevation mapping.
 */
export function tropoDelayMeters(elDeg = 90, altM = 0, latDeg = 0) {
  const hKm = Math.max(-0.5, Math.min(50, (Number(altM) || 0) / 1000));
  const latRad = (Number(latDeg) || 0) * DEG2RAD;
  const p = 1013.25 * Math.pow(Math.max(0.01, 1 - 2.2557e-5 * Math.max(0, altM)), 5.25588);
  const eWater = 11.7 * Math.exp(-hKm / 2.2); // standard mid-latitude water vapor partial pressure (hPa)
  const tempK = 288.15 - 6.5 * Math.min(11, Math.max(0, hKm));
  const denom = 1 - 0.00266 * Math.cos(2 * latRad) - 0.00028 * hKm;
  const zhdM = (0.0022768 * p) / Math.max(0.95, denom);
  const zwdM = 0.002277 * (1255 / tempK + 0.05) * eWater;
  const zenithDelayM = zhdM + zwdM;

  const sinEl = Math.sin(Math.max(2, Math.min(90, elDeg)) * DEG2RAD);
  // Simplified Niell-like smooth mapping function bounded near horizon
  const dryMap = 1.001 / Math.sqrt(0.002001 + sinEl * sinEl);
  const wetMap = 1.0005 / Math.sqrt(0.001 + sinEl * sinEl);
  const slantDelayM = zhdM * dryMap + zwdM * wetMap;
  return {
    zenithDelayM,
    slantDelayM,
    zhdM,
    zwdM,
    mapping: zenithDelayM > 0 ? slantDelayM / zenithDelayM : 1,
  };
}

/**
 * Empirical Jacchia/exponential thermospheric density & LEO drag proxy (100–1200 km).
 * Responds to F10.7 solar EUV flux, geomagnetic Kp storm heating, and local solar time.
 */
export function thermosphereModel({ altKm, f107 = 140, kp = 2, lonDeg = 0, date = new Date() } = {}) {
  const h = Number(altKm);
  if (!Number.isFinite(h) || h > 1200) {
    return {
      inThermosphere: false,
      densityKgM3: 0,
      exosphericTempK: null,
      scaleHeightKm: null,
      dragLevel: 'Negligible',
      decayMetersPerDay: 0,
    };
  }
  const f = Number.isFinite(f107) && f107 > 40 ? f107 : 140;
  const k = Number.isFinite(kp) ? Math.max(0, Math.min(9, kp)) : 2;
  const d = date instanceof Date ? date : new Date(date);
  const utcHours = d.getUTCHours() + d.getUTCMinutes() / 60;
  const lst = ((utcHours + lonDeg / 15) % 24 + 24) % 24;
  // Diurnal bulge peaks near 14:30 local solar time
  const diurnal = 0.14 * Math.cos((lst - 14.5) * (Math.PI / 12));

  // Jacchia-like exospheric temperature (K)
  const tc = 380 + 3.6 * (f - 65);
  const dTKp = 28 * k + 0.03 * Math.exp(k);
  const tExo = Math.max(550, Math.min(2200, tc * (1 + diurnal) + dTKp));

  // Piecewise exponential reference profile anchored at 200, 400, 700 km, scaled by T_exo
  const hClamped = Math.max(100, h);
  const tRatio = (tExo - 900) / 500;
  let rhoBase;
  let scaleH;
  if (hClamped < 250) {
    scaleH = 32 + 6 * tRatio;
    rhoBase = 2.7e-10 * Math.exp(-(hClamped - 200) / Math.max(18, scaleH));
  } else if (hClamped < 500) {
    scaleH = 54 + 14 * tRatio;
    const rho250 = 2.7e-10 * Math.exp(-50 / Math.max(18, 32 + 6 * tRatio));
    rhoBase = rho250 * Math.exp(-(hClamped - 250) / Math.max(28, scaleH));
  } else {
    scaleH = 85 + 25 * tRatio;
    const rho250 = 2.7e-10 * Math.exp(-50 / Math.max(18, 32 + 6 * tRatio));
    const rho500 = rho250 * Math.exp(-250 / Math.max(28, 54 + 14 * tRatio));
    rhoBase = rho500 * Math.exp(-(hClamped - 500) / Math.max(40, scaleH));
  }

  // Solar/geomagnetic inflation factor at orbital height
  const stormBoost = 1 + Math.max(0, hClamped - 180) * 0.0022 * Math.max(-0.4, tRatio);
  const densityKgM3 = Math.max(1e-18, rhoBase * Math.max(0.25, stormBoost));

  // Approximate circular-orbit semi-major-axis decay (|da/dt| = B * rho * v * r, nominal B = 0.015 m^2/kg)
  const rM = (RE_KM + hClamped) * 1000;
  const vOrb = Math.sqrt(3.986004418e14 / rM);
  const decayMetersPerDay = 0.015 * densityKgM3 * vOrb * rM * 86400;

  let dragLevel = 'Very low';
  if (densityKgM3 >= 1e-10) dragLevel = 'Severe (reentry)';
  else if (densityKgM3 >= 5e-12) dragLevel = 'High';
  else if (densityKgM3 >= 3e-13) dragLevel = 'Moderate';
  else if (densityKgM3 >= 1e-14) dragLevel = 'Low';

  return {
    inThermosphere: true,
    densityKgM3,
    exosphericTempK: Math.round(tExo),
    scaleHeightKm: Math.round(scaleH),
    dragLevel,
    decayMetersPerDay,
  };
}

/** Identify active GNSS constellation of a satellite, or null if not GNSS. */
export function gnssConstellationOf(sat) {
  if (!sat || !isActiveSat(sat)) return null;
  const n = (sat.name || '').toUpperCase();
  if (/\bNAVSTAR\b/.test(n) || /^GPS\b/.test(n)) return 'GPS';
  if (/\bGALILEO\b/.test(n)) return 'Galileo';
  if (/\bGLONASS\b/.test(n)) return 'GLONASS';
  if (/\bBEIDOU\b/.test(n)) return 'BeiDou';
  return null;
}

export function isGnssSat(sat) {
  return gnssConstellationOf(sat) !== null;
}

/** Invert a 4x4 row-major matrix via Gauss-Jordan elimination; returns null if singular. */
export function invert4x4(m) {
  const a = new Float64Array(16);
  const inv = new Float64Array(16);
  for (let i = 0; i < 16; i++) a[i] = m[i];
  inv[0] = inv[5] = inv[10] = inv[15] = 1;

  for (let col = 0; col < 4; col++) {
    let pivot = col;
    let maxAbs = Math.abs(a[col * 4 + col]);
    for (let r = col + 1; r < 4; r++) {
      const v = Math.abs(a[r * 4 + col]);
      if (v > maxAbs) { maxAbs = v; pivot = r; }
    }
    if (maxAbs < 1e-10) return null;
    if (pivot !== col) {
      for (let k = 0; k < 4; k++) {
        const t1 = a[col * 4 + k]; a[col * 4 + k] = a[pivot * 4 + k]; a[pivot * 4 + k] = t1;
        const t2 = inv[col * 4 + k]; inv[col * 4 + k] = inv[pivot * 4 + k]; inv[pivot * 4 + k] = t2;
      }
    }
    const diag = a[col * 4 + col];
    for (let k = 0; k < 4; k++) {
      a[col * 4 + k] /= diag;
      inv[col * 4 + k] /= diag;
    }
    for (let r = 0; r < 4; r++) {
      if (r === col) continue;
      const factor = a[r * 4 + col];
      if (factor === 0) continue;
      for (let k = 0; k < 4; k++) {
        a[r * 4 + k] -= factor * a[col * 4 + k];
        inv[r * 4 + k] -= factor * inv[col * 4 + k];
      }
    }
  }
  return inv;
}

/**
 * Compute live GNSS Signal Budget & DOP for a ground location from the propagator buffer.
 */
export function computeGnssBudget({
  latDeg,
  lonDeg,
  altM = 0,
  catalog,
  lastBuf,
  glotecGrid = null,
  band = 'L1',
  minElDeg = 10,
} = {}) {
  if (!catalog || !lastBuf || !Number.isFinite(latDeg) || !Number.isFinite(lonDeg)) return null;
  const f = stationFrameKm(latDeg * DEG2RAD, lonDeg * DEG2RAD, altM);
  const st = { pos: f.pos.map((k) => k * 1000), east: f.east, north: f.north, up: f.up };

  const counts = { GPS: 0, Galileo: 0, GLONASS: 0, BeiDou: 0 };
  // Normal matrix G^T G (4x4 in ENU + clock bias)
  const gtg = new Float64Array(16);
  let total = 0;
  let sumEl = 0;
  let sumIonoSlant = 0;
  let sumTropoSlant = 0;
  let sumVtec = 0;

  const zenithTecRaw = glotecGrid ? sampleRegularGrid(glotecGrid, glotecGrid.tec, latDeg, lonDeg) : NaN;
  const hasLiveTec = Number.isFinite(zenithTecRaw);
  const zenithTec = hasLiveTec ? zenithTecRaw : 25;

  for (let i = 0; i < catalog.length; i++) {
    const con = gnssConstellationOf(catalog[i]);
    if (!con) continue;
    const x = lastBuf[i * 3];
    const y = lastBuf[i * 3 + 1];
    const z = lastBuf[i * 3 + 2];
    if (!Number.isFinite(x)) continue;

    const look = lookElAz(x, y, z, st);
    if (!look || look.el < minElDeg) continue;

    counts[con]++;
    total++;
    sumEl += look.el;

    const elRad = look.el * DEG2RAD;
    const azRad = look.az * DEG2RAD;
    const cosEl = Math.cos(elRad);
    const ue = cosEl * Math.sin(azRad);
    const un = cosEl * Math.cos(azRad);
    const uu = Math.sin(elRad);
    const row = [ue, un, uu, 1];
    for (let r = 0; r < 4; r++) {
      for (let c = 0; c < 4; c++) gtg[r * 4 + c] += row[r] * row[c];
    }

    const ipp = ionosphericPiercePoint(latDeg, lonDeg, look.el, look.az);
    const ippTecRaw = glotecGrid ? sampleRegularGrid(glotecGrid, glotecGrid.tec, ipp.latDeg, ipp.lonDeg) : NaN;
    const vtec = Number.isFinite(ippTecRaw) ? ippTecRaw : zenithTec;
    sumVtec += vtec;
    sumIonoSlant += ionoGroupDelayMeters(vtec, look.el, band).slantDelayM;
    sumTropoSlant += tropoDelayMeters(look.el, altM, latDeg).slantDelayM;
  }

  let pdop = null;
  let hdop = null;
  let vdop = null;
  let gdop = null;
  if (total >= 4) {
    const q = invert4x4(gtg);
    if (q && q[0] > 0 && q[5] > 0 && q[10] > 0 && q[15] > 0) {
      hdop = Math.sqrt(q[0] + q[5]);
      vdop = Math.sqrt(q[10]);
      pdop = Math.sqrt(q[0] + q[5] + q[10]);
      gdop = Math.sqrt(q[0] + q[5] + q[10] + q[15]);
    }
  }

  const ionoZenithM = ionoGroupDelayMeters(zenithTec, 90, band).zenithDelayM;
  const tropoZenithM = tropoDelayMeters(90, altM, latDeg).zenithDelayM;
  const meanIonoSlantM = total > 0 ? sumIonoSlant / total : ionoGroupDelayMeters(zenithTec, 45, band).slantDelayM;
  const meanTropoSlantM = total > 0 ? sumTropoSlant / total : tropoDelayMeters(45, altM, latDeg).slantDelayM;
  const meanVtec = total > 0 ? sumVtec / total : zenithTec;

  // Broadcast ephemeris/clock/multipath UERE (~1.1 m) + residual unmodeled iono/tropo error
  const ionoUnmodeled = band === 'DUAL' ? 0.08 : meanIonoSlantM * 0.28;
  const tropoUnmodeled = 0.05;
  const uere = Math.hypot(1.1, ionoUnmodeled, tropoUnmodeled);
  const estHorizErrM = hdop != null ? hdop * uere : null;
  const est3dErrM = pdop != null ? pdop * uere : null;

  return {
    band,
    minElDeg,
    total,
    counts,
    pdop,
    hdop,
    vdop,
    gdop,
    hasLiveTec,
    zenithTec,
    meanVtec,
    ionoZenithM,
    meanIonoSlantM,
    tropoZenithM,
    meanTropoSlantM,
    meanElDeg: total > 0 ? sumEl / total : null,
    estHorizErrM,
    est3dErrM,
  };
}
