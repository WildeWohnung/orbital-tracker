// earth-model-config.js — pure Earth basemap catalog and preference helpers (no Cesium imports).

export const DEFAULT_EARTH_MODEL_ID = 'satellite';
export const GAIA_SKY_BRIGHTNESS = 0.40;
export const GAIA_STAR_ALPHA = 0.55;
export const STORAGE_KEY = 'orbital.earthModel';

export const BORDERS_OVERLAY = {
  url: 'https://services.arcgisonline.com/ArcGIS/rest/services/Reference/World_Boundaries_and_Places/MapServer',
  maxLevel: 19,
  credit: 'Boundaries & Places © Esri, HERE, Garmin, OpenStreetMap contributors',
  label: 'Country borders & labels',
  prefKey: 'satBorders',
};

export const EARTH_MODELS = [
  {
    id: 'satellite',
    name: 'Satellite',
    subtitle: 'High-res satellite imagery',
    swatch: 'linear-gradient(135deg, #1b4d3e 0%, #0d2b45 100%)',
    url: 'https://services.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer',
    maxLevel: 19,
    credit: 'Imagery © Esri — Maxar, Earthstar Geographics, and the GIS User Community',
    baseColor: '#0b1626',
    lightingGroup: 'satellite',
    missingTileCheck: true,
    overlay: BORDERS_OVERLAY,
  },
  {
    id: 'streets',
    name: 'Street Map',
    subtitle: 'Google Maps style · borders & areas',
    swatch: 'linear-gradient(135deg, #e8e4d8 0%, #a5c9e8 100%)',
    url: 'https://services.arcgisonline.com/ArcGIS/rest/services/World_Street_Map/MapServer',
    maxLevel: 19,
    credit: 'Map © Esri, HERE, Garmin, FAO, NOAA, USGS, OpenStreetMap contributors',
    baseColor: '#a8cae6',
    lightingGroup: 'map',
    missingTileCheck: false,
    overlay: null,
  },
  {
    id: 'light',
    name: 'Light Canvas',
    subtitle: 'Plain minimal map · borders & regions',
    swatch: 'linear-gradient(135deg, #f0f1f2 0%, #d4dadc 100%)',
    url: 'https://services.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Light_Gray_Base/MapServer',
    maxLevel: 16,
    credit: 'Map © Esri, HERE, Garmin, OpenStreetMap contributors',
    baseColor: '#d2d6d8',
    lightingGroup: 'map',
    missingTileCheck: false,
    overlay: {
      url: 'https://services.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Light_Gray_Reference/MapServer',
      maxLevel: 16,
      credit: 'Labels © Esri, HERE, Garmin, OpenStreetMap contributors',
      label: 'Place & country labels',
      prefKey: 'mapLabels',
    },
  },
  {
    id: 'dark',
    name: 'Dark Canvas',
    subtitle: 'Minimal dark globe · high orbit contrast',
    swatch: 'linear-gradient(135deg, #2b2f36 0%, #16191e 100%)',
    url: 'https://services.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Dark_Gray_Base/MapServer',
    maxLevel: 16,
    credit: 'Map © Esri, HERE, Garmin, OpenStreetMap contributors',
    baseColor: '#1c1f24',
    lightingGroup: 'map',
    missingTileCheck: false,
    overlay: {
      url: 'https://services.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Dark_Gray_Reference/MapServer',
      maxLevel: 16,
      credit: 'Labels © Esri, HERE, Garmin, OpenStreetMap contributors',
      label: 'Place & country labels',
      prefKey: 'mapLabels',
    },
  },
  {
    id: 'topo',
    name: 'Topographic',
    subtitle: 'Terrain relief, borders & areas',
    swatch: 'linear-gradient(135deg, #c6d4b3 0%, #9fc3dc 100%)',
    url: 'https://services.arcgisonline.com/ArcGIS/rest/services/World_Topo_Map/MapServer',
    maxLevel: 19,
    credit: 'Map © Esri, HERE, Garmin, Intermap, USGS, OpenStreetMap contributors',
    baseColor: '#a9cbe0',
    lightingGroup: 'map',
    missingTileCheck: false,
    overlay: null,
  },
];

const DEFAULT_PREFS = {
  id: DEFAULT_EARTH_MODEL_ID,
  satBorders: false,
  mapLabels: true,
  satLighting: true,
  mapLighting: false,
  bordersAboveImagery: false,
  gaiaSky: true,
  gaiaStars: true,
  nativeResolution: false,
};

/** Look up an Earth basemap configuration by ID, defaulting to Satellite. */
export function getEarthModel(id) {
  return EARTH_MODELS.find((m) => m.id === id) || EARTH_MODELS[0];
}

/** Normalize persisted Earth model preferences with safe defaults. */
export function normalizeEarthPrefs(raw) {
  const obj = raw && typeof raw === 'object' ? raw : {};
  return {
    id: getEarthModel(obj.id).id,
    satBorders: typeof obj.satBorders === 'boolean' ? obj.satBorders : DEFAULT_PREFS.satBorders,
    mapLabels: typeof obj.mapLabels === 'boolean' ? obj.mapLabels : DEFAULT_PREFS.mapLabels,
    satLighting: typeof obj.satLighting === 'boolean' ? obj.satLighting : DEFAULT_PREFS.satLighting,
    mapLighting: typeof obj.mapLighting === 'boolean' ? obj.mapLighting : DEFAULT_PREFS.mapLighting,
    bordersAboveImagery: typeof obj.bordersAboveImagery === 'boolean'
      ? obj.bordersAboveImagery
      : DEFAULT_PREFS.bordersAboveImagery,
    gaiaSky: typeof obj.gaiaSky === 'boolean' ? obj.gaiaSky : DEFAULT_PREFS.gaiaSky,
    gaiaStars: typeof obj.gaiaStars === 'boolean' ? obj.gaiaStars : DEFAULT_PREFS.gaiaStars,
    nativeResolution: typeof obj.nativeResolution === 'boolean'
      ? obj.nativeResolution
      : DEFAULT_PREFS.nativeResolution,
  };
}

/** Return whether the top-most borders & labels layer should be mounted above draped imagery. */
export function shouldShowTopBorders(prefs, imageryActive) {
  return Boolean(prefs?.bordersAboveImagery) && Boolean(imageryActive);
}

/** Compute overlay checkbox availability, state, and label for a model. */
export function effectiveOverlayState(model, prefs) {
  if (!model?.overlay) {
    return {
      supported: false,
      checked: true,
      label: 'Borders & labels (built in)',
    };
  }
  return {
    supported: true,
    checked: Boolean(prefs?.[model.overlay.prefKey]),
    label: model.overlay.label,
  };
}

/** Return whether day/night globe lighting is enabled for the active model. */
export function effectiveLighting(model, prefs, { globalImageryActive = false, lightingOverride = null } = {}) {
  if (globalImageryActive) {
    return lightingOverride !== null ? Boolean(lightingOverride) : false;
  }
  return model?.lightingGroup === 'satellite'
    ? Boolean(prefs?.satLighting)
    : Boolean(prefs?.mapLighting);
}

/** Return whether the Real Sky (Gaia Milky Way) backdrop is active. */
export function effectiveGaiaSky(prefs, batterySaver = false) {
  return Boolean(prefs?.gaiaSky) && !Boolean(batterySaver);
}

/** Return whether Gaia catalog stars are overlaid on the Real Sky backdrop. */
export function effectiveGaiaStars(prefs, batterySaver = false) {
  return effectiveGaiaSky(prefs, batterySaver) && Boolean(prefs?.gaiaStars);
}

/** Return the Cesium Viewer useBrowserRecommendedResolution flag for the HiDPI preference. */
export function useBrowserRecommendedResolutionFor(nativeResolution) {
  return !Boolean(nativeResolution);
}

/** Return the effective canvas pixel ratio for the HiDPI preference and display DPR. */
export function effectivePixelRatio(nativeResolution, devicePixelRatio = 1) {
  if (!nativeResolution) return 1;
  return Number.isFinite(devicePixelRatio) && devicePixelRatio > 0 ? devicePixelRatio : 1;
}

/** Format a pixel ratio badge label (e.g. "1×", "1.5×", "2×"). */
export function formatPixelRatio(ratio) {
  const safe = Number.isFinite(ratio) && ratio > 0 ? ratio : 1;
  return `${Number(safe.toFixed(2))}×`;
}
