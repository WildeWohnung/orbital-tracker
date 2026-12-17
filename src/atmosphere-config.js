// atmosphere-config.js — pure catalog and preference helpers for Atmosphere & Space
// layers (no DOM or Cesium imports so it can be unit-tested directly).

import { utcDateString } from './imagery-sources.js';

export const STORAGE_KEY = 'orbital.atmosphere';
export const DEFAULT_OPACITY = 0.68;
export const DEFAULT_GNSS_BAND = 'L1';
export const GNSS_BANDS = ['L1', 'L2', 'L5', 'DUAL'];

const MONTHS_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

export const HEATMAP_LAYERS = [
  {
    id: 'none',
    group: 'none',
    label: 'Off',
    subtitle: 'No atmospheric heatmap',
    kind: 'none',
  },
  {
    id: 'tec',
    group: 'space',
    label: 'Ionosphere (TEC)',
    subtitle: 'NOAA GloTEC · 350 km shell · GPS delay',
    kind: 'shell',
    altKm: 350,
    credit: 'Ionosphere: NOAA SWPC GloTEC',
    info: {
      what: 'Global Total Electron Content (TECU = 10¹⁶ e⁻/m²) mapped onto a 350 km F2-peak shell.',
      source: 'NOAA SWPC GloTEC 2D data assimilation (GNSS ground network + radio occultation).',
      relevance: 'Primary driver of single-frequency GPS/Galileo range delay (~0.162 m/TECU at zenith, up to 3× near horizon).',
      cadence: 'Live 10-minute updates (6h fallback snapshot).',
    },
    legend: {
      gradient: 'linear-gradient(90deg, #0b2c5c 0%, #0d7a9c 30%, #26c485 55%, #f5c63b 78%, #f04736 100%)',
      ticks: ['0', '30', '60', '100+ TECU'],
      note: '100 TECU ≈ 16.2 m zenith L1 GPS delay (up to ~3× at 10° elev.)',
    },
  },
  {
    id: 'drap',
    group: 'space',
    label: 'D-RAP HF Absorption',
    subtitle: 'NOAA D-RAP · 80 km shell · radio blackouts',
    kind: 'shell',
    altKm: 80,
    credit: 'D-Region Absorption: NOAA SWPC D-RAP',
    info: {
      what: 'Highest HF radio frequency (MHz) absorbed by the sunlit D-region ionosphere at ~80 km altitude.',
      source: 'NOAA SWPC D-Region Absorption Prediction (GOES X-ray flux + energetic proton flux).',
      relevance: 'Shows sunlit R1–R5 radio blackout zones and polar-cap absorption disrupting HF & ground links.',
      cadence: 'Live ~1–5 minute updates (6h fallback snapshot).',
    },
    legend: {
      gradient: 'linear-gradient(90deg, rgba(24,52,82,0.5) 0%, #2ca25f 25%, #f2c94c 55%, #eb5757 85%, #d63384 100%)',
      ticks: ['0', '5', '15', '30+ MHz'],
      note: 'Highest HF radio frequency attenuated by solar X-ray / proton flares',
    },
  },
  {
    id: 'magnetic',
    group: 'space',
    label: 'Magnetic Field & SAA',
    subtitle: 'WMM2025 · 500 km shell · dip equator & SAA',
    kind: 'shell',
    altKm: 500,
    credit: 'Geomagnetic model: NOAA NCEI / BGS WMM2025',
    info: {
      what: 'Total magnetic field intensity |B| (nT) at 500 km altitude, plus the magnetic dip equator (I = 0°) and South Atlantic Anomaly contour.',
      source: 'Official NOAA NCEI / BGS World Magnetic Model 2025 (degree 12 spherical harmonics).',
      relevance: 'Inside the SAA (magenta), the inner Van Allen belt dips lowest, causing elevated radiation upsets on LEO craft like ISS, Hubble & EO missions.',
      cadence: 'Evaluated live at the simulation clock (valid 2025.0–2030.0).',
    },
    legend: {
      gradient: 'linear-gradient(90deg, #d93870 0%, #8e3b9b 25%, #3765b3 55%, #23a6a6 80%, #a8e6cf 100%)',
      ticks: ['<18k (SAA)', '28k', '40k', '55k+ nT'],
      note: 'Magenta contour marks the South Atlantic Anomaly; white curve is the dip equator',
    },
  },
  {
    id: 'clouds',
    group: 'eo',
    label: 'EO Cloud Top Height',
    subtitle: 'NASA VIIRS · draped · optical EO visibility',
    kind: 'gibs',
    gibsLayer: 'VIIRS_NOAA20_Cloud_Top_Height_Day',
    matrixSet: 'GoogleMapsCompatible_Level7',
    maxLevel: 7,
    ext: 'png',
    defaultDateMode: 'latest',
    credit: 'Cloud Top Height: NASA GIBS / NOAA-20 VIIRS',
    info: {
      what: 'Daytime cloud cover and cloud-top altitude (km) retrieved from thermal-IR & visible channels.',
      source: 'NASA GIBS / NOAA-20 VIIRS Level-2/3 mosaic.',
      relevance: 'Shows where thick clouds block optical/IR Earth Observation (Landsat, Sentinel-2) and pinpoints deep convection.',
      cadence: 'Daily composite (Today builds as orbits pass; Yesterday/Latest is complete).',
    },
    legend: {
      gradient: 'linear-gradient(90deg, #2b4f8c 0%, #4da6c9 35%, #e6d86c 68%, #f2843a 86%, #d9383a 100%)',
      ticks: ['Low (<2 km)', '6 km', '12 km', '18+ km'],
      note: 'Daytime cloud cover & top altitude blocking optical/IR Earth observation',
    },
  },
  {
    id: 'water-vapor',
    group: 'eo',
    label: 'Water Vapor (Troposphere)',
    subtitle: 'NASA MODIS Aqua · draped · GNSS wet delay',
    kind: 'gibs',
    gibsLayer: 'MODIS_Aqua_Water_Vapor_5km_Day',
    matrixSet: 'GoogleMapsCompatible_Level6',
    maxLevel: 6,
    ext: 'png',
    defaultDateMode: 'yesterday',
    credit: 'Water Vapor: NASA GIBS / MODIS Aqua',
    info: {
      what: 'Columnar precipitable water vapor (cm) from surface to top of atmosphere in daytime clear/partly cloudy columns.',
      source: 'NASA GIBS / Aqua MODIS 5 km near-IR retrieval.',
      relevance: 'Drives the variable wet component of GNSS tropospheric delay (0.05–0.40 m zenith) and attenuates Ka/Ku satellite links.',
      cadence: 'Daily swath mosaic (~14h UTC to complete Today; defaults to Yesterday for full Earth coverage).',
    },
    legend: {
      gradient: 'linear-gradient(90deg, #6e4e2e 0%, #c8b878 30%, #63b8a2 62%, #2478b5 85%, #163b78 100%)',
      ticks: ['Dry (<1 cm)', '2.5 cm', '4.5 cm', '6+ cm'],
      note: 'Columnar precipitable water vapor driving wet GNSS tropospheric delay',
    },
  },
  {
    id: 'aerosols',
    group: 'eo',
    label: 'Aerosols (AOD)',
    subtitle: 'NASA MODIS · draped · smoke, dust & haze',
    kind: 'gibs',
    gibsLayer: 'MODIS_Combined_Value_Added_AOD',
    matrixSet: 'GoogleMapsCompatible_Level6',
    maxLevel: 6,
    ext: 'png',
    defaultDateMode: 'latest',
    credit: 'Aerosol Optical Depth: NASA GIBS / MODIS',
    info: {
      what: 'Aerosol Optical Depth (550 nm) measuring atmospheric dust plumes, wildfire smoke, sea salt, and urban haze.',
      source: 'NASA GIBS / MODIS Terra+Aqua Combined Value-Added AOD.',
      relevance: 'Reduces optical Earth Observation contrast and requires atmospheric correction for Sentinel-2/Landsat surface reflectance.',
      cadence: 'Daily global composite (typically 1–2 days behind real time; Latest loads newest archive).',
    },
    legend: {
      gradient: 'linear-gradient(90deg, #1b4b6e 0%, #3aa374 35%, #f0c93d 65%, #e8682c 85%, #9e1b32 100%)',
      ticks: ['0.0 (clear)', '0.3', '0.7', '1.0+ AOD'],
      note: 'Atmospheric dust, wildfire smoke & haze degrading optical EO contrast',
    },
  },
];

export const VECTOR_OVERLAYS = {
  aurora: {
    id: 'aurora',
    label: 'Aurora oval (OVATION)',
    subtitle: 'NOAA OVATION Prime · 110 km shell · 30-min forecast',
    credit: 'Aurora: NOAA SWPC OVATION Prime',
    info: {
      what: 'Probability (0–100%) of visible & UV auroral precipitation at ~110 km E-region altitude.',
      source: 'NOAA SWPC OVATION Prime driven by real-time DSCOVR/ACE L1 solar wind.',
      relevance: 'Marks polar zones of intense ionospheric irregularities, GNSS phase scintillation, and HF polar disturbances.',
      cadence: 'Live 5-minute updates (~30-min short-term forecast; 6h fallback snapshot).',
    },
  },
  fieldLines: {
    id: 'fieldLines',
    label: '3D magnetic field lines',
    subtitle: 'WMM2025 RK4 · colored by McIlwain L-shell',
    credit: 'Geomagnetic model: NOAA NCEI / BGS WMM2025',
    info: {
      what: '36 closed 3D geomagnetic field lines traced via 4th-order Runge-Kutta from 35°/50°/60° latitudes (teal L<2, cyan L<3.4, violet L≥3.4).',
      source: 'Computed client-side from official WMM2025 spherical harmonics.',
      relevance: 'Visualizes dipole tilt, inner/outer Van Allen radiation-belt shells, and particle guiding paths into the auroral ovals.',
      cadence: 'Evaluated live at the simulation clock (valid 2025.0–2030.0).',
    },
  },
};

export function getHeatmapConfig(id) {
  return HEATMAP_LAYERS.find((l) => l.id === id) || HEATMAP_LAYERS[0];
}

/**
 * Filter probed GIBS tile candidates `[{ dateStr, ok, bytes }]` (ordered newest -> oldest)
 * down to only available, full-globe complete dates (rejecting 404s and partial-day swaths).
 */
export function selectCompleteGibsDates(candidates, { minBytes = 500, minRatio = 0.68, maxDates = 3 } = {}) {
  if (!Array.isArray(candidates) || !candidates.length) return [];
  const valid = candidates.filter((c) => c && c.ok && Number.isFinite(c.bytes) && c.bytes >= minBytes && c.dateStr);
  if (!valid.length) return [];

  // Reference full-globe byte size comes from the older completed days when present,
  // preventing an incomplete newest day from lowering the baseline.
  const older = valid.slice(1).map((c) => c.bytes).sort((a, b) => a - b);
  const refBytes = older.length
    ? older[Math.floor(older.length / 2)]
    : valid[0].bytes;
  const threshold = refBytes * minRatio;

  return valid
    .filter((c) => c.bytes >= threshold)
    .slice(0, maxDates)
    .map((c) => c.dateStr);
}

/**
 * Format a verified 'YYYY-MM-DD' date string into a compact button label
 * ('Today', 'Yesterday', or e.g. 'Dec 9').
 */
export function formatEoDateButtonLabel(dateStr, nowMs = Date.now()) {
  if (typeof dateStr !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) return String(dateStr || '');
  if (dateStr === utcDateString(nowMs, 0)) return 'Today';
  if (dateStr === utcDateString(nowMs, -1)) return 'Yesterday';
  const monthIdx = Number(dateStr.slice(5, 7)) - 1;
  const day = Number(dateStr.slice(8, 10));
  const mon = MONTHS_SHORT[monthIdx] || dateStr.slice(5, 7);
  return `${mon} ${day}`;
}

/**
 * Normalize persisted Atmosphere & Space preferences.
 * Visual layers always start OFF on every load so startup stays fast and keyless.
 */
export function normalizeAtmoPrefs(raw) {
  const obj = raw && typeof raw === 'object' ? raw : {};
  const opacityNum = Number(obj.opacity);
  const opacity = Number.isFinite(opacityNum)
    ? Math.max(0.2, Math.min(1.0, opacityNum))
    : DEFAULT_OPACITY;
  const readouts = typeof obj.readouts === 'boolean' ? obj.readouts : false;
  const gnssBand = GNSS_BANDS.includes(obj.gnssBand) ? obj.gnssBand : DEFAULT_GNSS_BAND;

  return {
    heatmap: 'none',
    aurora: false,
    fieldLines: false,
    opacity,
    readouts,
    gnssBand,
  };
}

/** Extract only the fields persisted across reloads. */
export function prefsToSave(state) {
  const norm = normalizeAtmoPrefs(state);
  return JSON.stringify({
    opacity: Number(norm.opacity.toFixed(2)),
    readouts: norm.readouts,
    gnssBand: norm.gnssBand,
  });
}
