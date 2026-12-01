// imagery-sources.js — pure registry and URL/STAC helpers for free, keyless,
// CORS-enabled satellite imagery feeds (NASA GIBS, NOAA STAR CDN, EUMETSAT View WMS,
// Element84 EarthSearch STAC, Microsoft Planetary Computer STAC, Copernicus CDSE STAC).
// Zero DOM or Cesium dependencies so it can be unit-tested directly in Vitest.

const DAY_MS = 86_400_000;

/**
 * Format a timestamp as UTC 'YYYY-MM-DD' with an optional day offset.
 */
export function utcDateString(nowMs = Date.now(), offsetDays = 0) {
  const d = new Date(nowMs + offsetDays * DAY_MS);
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, '0');
  const day = String(d.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

/**
 * Pick the safest default daily GIBS date: before 14:00 UTC most of the globe
 * has not yet been mosaicked for today, so yesterday's complete mosaic is used.
 */
export function defaultGibsDate(nowMs = Date.now()) {
  const d = new Date(nowMs);
  return d.getUTCHours() < 14 ? utcDateString(nowMs, -1) : utcDateString(nowMs, 0);
}

/**
 * Format an ISO timestamp or epoch milliseconds into a concise relative age.
 */
export function formatRelativeAge(isoOrMs, nowMs = Date.now()) {
  const ms = typeof isoOrMs === 'number' ? isoOrMs : Date.parse(isoOrMs);
  if (!Number.isFinite(ms)) return '';
  const diffSec = Math.max(0, Math.round((nowMs - ms) / 1000));
  if (diffSec < 90) return 'just now';
  const mins = Math.round(diffSec / 60);
  if (mins < 90) return `~${mins} min ago`;
  const hrs = diffSec / 3600;
  if (hrs < 36) return `${hrs.toFixed(1)} h ago`;
  const days = Math.round(hrs / 24);
  return `${days} d ago`;
}

/**
 * Compute a clamped [south, west, north, east] EPSG:4326 bounding box around a
 * sub-satellite point. Shifts inward near +/-180 deg lon and +/-82 deg lat so
 * WMS 1.3.0 requests never cross the antimeridian or invert bounds.
 */
export function computeSubSatBbox(latDeg, lonDeg, spanDeg = 35) {
  const half = Math.max(2, Math.min(60, Number(spanDeg) || 35));
  const maxLat = 82;
  const maxLon = 179;

  let south = (Number(latDeg) || 0) - half;
  let north = (Number(latDeg) || 0) + half;
  if (south < -maxLat) {
    north = Math.min(maxLat, north + (-maxLat - south));
    south = -maxLat;
  }
  if (north > maxLat) {
    south = Math.max(-maxLat, south - (north - maxLat));
    north = maxLat;
  }

  let lon = Number(lonDeg) || 0;
  lon = ((((lon + 180) % 360) + 360) % 360) - 180;
  let west = lon - half;
  let east = lon + half;
  if (west < -maxLon) {
    east = Math.min(maxLon, east + (-maxLon - west));
    west = -maxLon;
  }
  if (east > maxLon) {
    west = Math.max(-maxLon, west - (east - maxLon));
    east = maxLon;
  }

  const r = (v) => Number(v.toFixed(3));
  return [r(south), r(west), r(north), r(east)];
}

/**
 * NASA GIBS WMTS tile URL template using EPSG:3857 (GoogleMapsCompatible_Level*),
 * which aligns 1:1 with Cesium's WebMercatorTilingScheme.
 */
export function gibsWmtsUrl(
  layer,
  dateStr = 'default',
  matrixSet = 'GoogleMapsCompatible_Level9',
  ext = 'jpg',
) {
  const cleanDate = dateStr || 'default';
  return `https://gibs.earthdata.nasa.gov/wmts/epsg3857/best/${encodeURIComponent(layer)}/default/${encodeURIComponent(cleanDate)}/${encodeURIComponent(matrixSet)}/{z}/{y}/{x}.${ext}`;
}

/**
 * NASA GIBS WMS 1.3.0 EPSG:4326 preview URL (BBOX order: south,west,north,east).
 */
export function gibsWmsPreviewUrl(
  layer,
  dateStr = 'default',
  bbox = [-75, -180, 75, 180],
  width = 640,
  height = 320,
  format = 'image/jpeg',
) {
  const timePart = dateStr && dateStr !== 'default' ? `&TIME=${encodeURIComponent(dateStr)}` : '';
  return `https://gibs.earthdata.nasa.gov/wms/epsg4326/best/wms.cgi?SERVICE=WMS&REQUEST=GetMap&VERSION=1.3.0&LAYERS=${encodeURIComponent(layer)}&STYLES=&CRS=EPSG:4326&BBOX=${bbox.join(',')}&WIDTH=${width}&HEIGHT=${height}&FORMAT=${encodeURIComponent(format)}${timePart}`;
}

/**
 * EUMETSAT View GeoServer WMS 1.3.0 EPSG:4326 preview URL (BBOX: south,west,north,east).
 */
export function eumetsatWmsPreviewUrl(
  layer,
  bbox = [-72, -72, 72, 72],
  width = 640,
  height = 640,
) {
  return `https://view.eumetsat.int/geoserver/wms?service=WMS&version=1.3.0&request=GetMap&layers=${encodeURIComponent(layer)}&styles=&crs=EPSG:4326&bbox=${bbox.join(',')}&width=${width}&height=${height}&format=image/png&transparent=true`;
}

/**
 * NOAA STAR CDN live GOES GeoColor full-disk JPEG URL.
 */
export function noaaStarFullDiskUrl(satCode, size = 678) {
  return `https://cdn.star.nesdis.noaa.gov/${encodeURIComponent(satCode)}/ABI/FD/GEOCOLOR/${size}x${size}.jpg`;
}

/**
 * Microsoft Planetary Computer Data API preview PNG URL for a Landsat Collection 2 L2 item.
 */
export function mpcLandsatPreviewUrl(itemId) {
  return `https://planetarycomputer.microsoft.com/api/data/v1/item/preview.png?collection=landsat-c2-l2&item=${encodeURIComponent(itemId)}&assets=red&assets=green&assets=blue&color_formula=gamma+RGB+2.7,+saturation+1.5,+sigmoidal+RGB+15+0.55&nodata=0&format=png`;
}

const STAC_PROVIDER_META = {
  'earthsearch-s2': {
    endpoint: 'https://earth-search.aws.element84.com/v1/search',
    sourceLabel: 'Element84 EarthSearch',
  },
  'mpc-landsat': {
    endpoint: 'https://planetarycomputer.microsoft.com/api/stac/v1/search',
    sourceLabel: 'Planetary Computer',
  },
  'cdse-s1': {
    endpoint: 'https://stac.dataspace.copernicus.eu/v1/search',
    sourceLabel: 'Copernicus CDSE',
  },
  'cdse-s3': {
    endpoint: 'https://stac.dataspace.copernicus.eu/v1/search',
    sourceLabel: 'Copernicus CDSE',
  },
};

export function stacEndpointFor(providerKey) {
  return STAC_PROVIDER_META[providerKey]?.endpoint || '';
}

/**
 * Normalize a STAC GeoJSON Feature into a compact scene record, or return null
 * if it lacks a valid HTTPS preview URL or 4-number [west, south, east, north] bbox.
 */
export function normalizeStacItem(feature, providerKey) {
  if (!feature || typeof feature !== 'object') return null;
  const bbox = feature.bbox;
  if (!Array.isArray(bbox) || bbox.length < 4) return null;
  const [west, south, east, north] = bbox.slice(0, 4).map(Number);
  if (![west, south, east, north].every(Number.isFinite)) return null;
  if (west >= east || south >= north) return null;

  let previewUrl = '';
  if (providerKey === 'mpc-landsat') {
    if (!feature.id) return null;
    previewUrl = mpcLandsatPreviewUrl(feature.id);
  } else {
    previewUrl = feature.assets?.thumbnail?.href || feature.assets?.quicklook?.href || '';
    previewUrl = previewUrl.replace(
      /^https:\/\/datahub\.creodias\.eu\/odata\/v1\/Assets\(/i,
      'https://zipper.creodias.eu/odata/v1/Assets(',
    );
  }
  if (!/^https:\/\//i.test(previewUrl)) return null;

  const props = feature.properties || {};
  const rawCloud = props['eo:cloud_cover'];
  const cloudCover = Number.isFinite(Number(rawCloud)) ? Number(rawCloud) : null;

  return {
    id: String(feature.id || ''),
    datetime: String(props.datetime || ''),
    platform: String(props.platform || ''),
    cloudCover,
    bbox: [west, south, east, north],
    centerLon: Number(((west + east) / 2).toFixed(2)),
    centerLat: Number(((south + north) / 2).toFixed(2)),
    previewUrl,
    fullUrl: previewUrl,
    sourceLabel: STAC_PROVIDER_META[providerKey]?.sourceLabel || providerKey,
  };
}

/**
 * Curated live & recent satellite imagery registry.
 * Ordered so exact satellite matches precede generic family regex fallbacks.
 */
export const IMAGERY_SPECS = [
  // ---- GEO Live Weather (~10-15 min) ----
  {
    id: 'goes-east',
    group: 'geo',
    label: 'GOES-19 / 16 (GOES-East)',
    sensorShort: 'ABI GeoColor',
    kind: 'noaa-goes',
    norads: [60133, 41866],
    pattern: '^GOES[- ]?(19|16)\\b',
    noaaCode: 'GOES19',
    gibsLayer: 'GOES-East_ABI_GeoColor',
    matrixSet: 'GoogleMapsCompatible_Level7',
    ext: 'png',
    maxLevel: 7,
    rectangle: [-81.3, -156.2, 81.3, 6.2],
    cadence: '~10 min',
    attribution: 'NOAA NESDIS / NASA GIBS',
    description: 'Latest full-disk GeoColor weather imagery over the Americas and Atlantic.',
  },
  {
    id: 'goes-west',
    group: 'geo',
    label: 'GOES-18 / 17 (GOES-West)',
    sensorShort: 'ABI GeoColor',
    kind: 'noaa-goes',
    norads: [51850, 43226],
    pattern: '^GOES[- ]?(18|17)\\b',
    noaaCode: 'GOES18',
    gibsLayer: 'GOES-West_ABI_GeoColor',
    matrixSet: 'GoogleMapsCompatible_Level7',
    ext: 'png',
    maxLevel: 7,
    rectangle: [-81.3, 143.0, 81.3, -55.0],
    cadence: '~10 min',
    attribution: 'NOAA NESDIS / NASA GIBS',
    description: 'Latest full-disk GeoColor weather imagery over the Pacific and Western Americas.',
  },
  {
    id: 'meteosat-mtg',
    group: 'geo',
    label: 'Meteosat-12 (MTG-I)',
    sensorShort: 'FCI Full-Disk',
    kind: 'eumetsat-wms',
    norads: [54743],
    pattern: '^(METEOSAT-12|MTG-I)',
    bbox: [-72, -72, 72, 72],
    variants: [
      { id: 'geocolour', label: 'GeoColor', layer: 'mtg_fd:rgb_geocolour' },
      { id: 'truecolour', label: 'True Color', layer: 'mtg_fd:rgb_truecolour' },
    ],
    cadence: '~10 min',
    attribution: 'EUMETSAT View',
    description: 'Latest Meteosat Third Generation full-disk imagery over Europe, Africa and the Atlantic.',
  },
  {
    id: 'meteosat-msg-0',
    group: 'geo',
    label: 'Meteosat-11 / 10 (0°)',
    sensorShort: 'SEVIRI Natural RGB',
    kind: 'eumetsat-wms',
    norads: [40732, 38552],
    pattern: '^(METEOSAT-1[01]|MSG-[34])',
    bbox: [-72, -72, 72, 72],
    variants: [
      { id: 'natural', label: 'Natural RGB', layer: 'msg_fes:rgb_naturalenhncd' },
    ],
    cadence: '~15 min',
    attribution: 'EUMETSAT View',
    description: 'Latest Meteosat Second Generation 0° longitude full-disk imagery.',
  },
  {
    id: 'meteosat-iodc',
    group: 'geo',
    label: 'Meteosat-9 (Indian Ocean)',
    sensorShort: 'SEVIRI IODC',
    kind: 'eumetsat-wms',
    norads: [28912],
    pattern: '^(METEOSAT-9|MSG-2)',
    bbox: [-72, -26, 72, 117],
    variants: [
      { id: 'natural-iodc', label: 'Natural RGB', layer: 'msg_iodc:rgb_naturalenhncd' },
    ],
    cadence: '~15 min',
    attribution: 'EUMETSAT View',
    description: 'Latest Meteosat Indian Ocean Data Coverage (IODC) full-disk imagery.',
  },
  {
    id: 'himawari',
    group: 'geo',
    label: 'Himawari-9 / 8',
    sensorShort: 'AHI Full-Disk',
    kind: 'gibs-geo',
    norads: [41836, 40267],
    pattern: '^HIMAWARI[- ]?[89]\\b',
    wmsBbox: [-60, 80, 60, 200],
    variants: [
      {
        id: 'vis',
        label: 'Visible 1km',
        layer: 'Himawari_AHI_Band3_Red_Visible_1km',
        matrixSet: 'GoogleMapsCompatible_Level7',
        ext: 'png',
        maxLevel: 7,
        wmsFormat: 'image/png',
      },
      {
        id: 'ir',
        label: 'Clean IR',
        layer: 'Himawari_AHI_Band13_Clean_Infrared',
        matrixSet: 'GoogleMapsCompatible_Level6',
        ext: 'png',
        maxLevel: 6,
        wmsFormat: 'image/png',
      },
    ],
    cadence: '~10 min',
    attribution: 'JMA / NASA GIBS',
    description: 'Latest JMA Himawari imagery over East Asia, Australia and the Western Pacific.',
  },

  // ---- Daily Global Polar Mosaics ----
  {
    id: 'terra',
    group: 'daily',
    label: 'Terra (MODIS)',
    sensorShort: 'MODIS TrueColor',
    kind: 'gibs-daily',
    norads: [25994],
    pattern: '^TERRA$',
    gibsLayer: 'MODIS_Terra_CorrectedReflectance_TrueColor',
    matrixSet: 'GoogleMapsCompatible_Level9',
    ext: 'jpg',
    maxLevel: 9,
    supportsDateToggle: true,
    cadence: 'Daily',
    attribution: 'NASA EOSDIS GIBS',
    description: 'Daily global morning-pass corrected reflectance mosaic from Terra MODIS.',
  },
  {
    id: 'aqua',
    group: 'daily',
    label: 'Aqua (MODIS)',
    sensorShort: 'MODIS TrueColor',
    kind: 'gibs-daily',
    norads: [27424],
    pattern: '^AQUA$',
    gibsLayer: 'MODIS_Aqua_CorrectedReflectance_TrueColor',
    matrixSet: 'GoogleMapsCompatible_Level9',
    ext: 'jpg',
    maxLevel: 9,
    supportsDateToggle: true,
    cadence: 'Daily',
    attribution: 'NASA EOSDIS GIBS',
    description: 'Daily global afternoon-pass corrected reflectance mosaic from Aqua MODIS.',
  },
  {
    id: 'noaa-20',
    group: 'daily',
    label: 'NOAA-20 (VIIRS)',
    sensorShort: 'VIIRS TrueColor',
    kind: 'gibs-daily',
    norads: [43013],
    pattern: '^NOAA[- ]?20\\b',
    gibsLayer: 'VIIRS_NOAA20_CorrectedReflectance_TrueColor',
    matrixSet: 'GoogleMapsCompatible_Level9',
    ext: 'jpg',
    maxLevel: 9,
    supportsDateToggle: true,
    cadence: 'Daily',
    attribution: 'NOAA / NASA GIBS',
    description: 'Daily global true-color mosaic from NOAA-20 VIIRS.',
  },
  {
    id: 'noaa-21',
    group: 'daily',
    label: 'NOAA-21 (VIIRS)',
    sensorShort: 'VIIRS TrueColor',
    kind: 'gibs-daily',
    norads: [54234],
    pattern: '^NOAA[- ]?21\\b',
    gibsLayer: 'VIIRS_NOAA21_CorrectedReflectance_TrueColor',
    matrixSet: 'GoogleMapsCompatible_Level9',
    ext: 'jpg',
    maxLevel: 9,
    supportsDateToggle: true,
    cadence: 'Daily',
    attribution: 'NOAA / NASA GIBS',
    description: 'Daily global true-color mosaic from NOAA-21 VIIRS.',
  },
  {
    id: 'suomi-npp',
    group: 'daily',
    label: 'Suomi NPP (VIIRS)',
    sensorShort: 'VIIRS TrueColor',
    kind: 'gibs-daily',
    norads: [37849],
    pattern: '^SUOMI[- ]?NPP\\b',
    gibsLayer: 'VIIRS_SNPP_CorrectedReflectance_TrueColor',
    matrixSet: 'GoogleMapsCompatible_Level9',
    ext: 'jpg',
    maxLevel: 9,
    useDefaultDate: true,
    supportsDateToggle: false,
    cadence: 'Latest Archive',
    attribution: 'NOAA / NASA GIBS',
    description: 'Latest available global VIIRS True Color mosaic from Suomi NPP.',
  },

  // ---- High-Res Scene Captures (STAC) ----
  {
    id: 'sentinel-2a',
    group: 'scenes',
    label: 'Sentinel-2A (MSI)',
    sensorShort: 'MSI Optical',
    kind: 'stac',
    norads: [40697],
    pattern: '^SENTINEL-2A\\b',
    stacProvider: 'earthsearch-s2',
    collection: 'sentinel-2-l2a',
    platform: 'sentinel-2a',
    maxCloud: 35,
    cadence: 'Latest scenes',
    attribution: 'ESA Copernicus / Element84 EarthSearch',
    description: 'Most recent Sentinel-2A 10 m multispectral optical scene captures.',
  },
  {
    id: 'sentinel-2b',
    group: 'scenes',
    label: 'Sentinel-2B (MSI)',
    sensorShort: 'MSI Optical',
    kind: 'stac',
    norads: [42063],
    pattern: '^SENTINEL-2B\\b',
    stacProvider: 'earthsearch-s2',
    collection: 'sentinel-2-l2a',
    platform: 'sentinel-2b',
    maxCloud: 35,
    cadence: 'Latest scenes',
    attribution: 'ESA Copernicus / Element84 EarthSearch',
    description: 'Most recent Sentinel-2B 10 m multispectral optical scene captures.',
  },
  {
    id: 'sentinel-2c',
    group: 'scenes',
    label: 'Sentinel-2C (MSI)',
    sensorShort: 'MSI Optical',
    kind: 'stac',
    norads: [60989],
    pattern: '^SENTINEL-2([C-Z])?\\b',
    stacProvider: 'earthsearch-s2',
    collection: 'sentinel-2-l2a',
    platform: 'sentinel-2c',
    maxCloud: 35,
    cadence: 'Latest scenes',
    attribution: 'ESA Copernicus / Element84 EarthSearch',
    description: 'Most recent Sentinel-2C 10 m multispectral optical scene captures.',
  },
  {
    id: 'landsat-9',
    group: 'scenes',
    label: 'Landsat 9 (OLI-2)',
    sensorShort: 'OLI-2 Optical',
    kind: 'stac',
    norads: [49260],
    pattern: '^LANDSAT[- ]?9\\b',
    stacProvider: 'mpc-landsat',
    collection: 'landsat-c2-l2',
    platform: 'landsat-9',
    maxCloud: 35,
    cadence: 'Latest scenes',
    attribution: 'USGS / NASA / Planetary Computer',
    description: 'Most recent Landsat 9 Collection 2 Level-2 true-color scene captures.',
  },
  {
    id: 'landsat-8',
    group: 'scenes',
    label: 'Landsat 8 (OLI)',
    sensorShort: 'OLI Optical',
    kind: 'stac',
    norads: [39084],
    pattern: '^LANDSAT[- ]?8\\b',
    stacProvider: 'mpc-landsat',
    collection: 'landsat-c2-l2',
    platform: 'landsat-8',
    maxCloud: 35,
    cadence: 'Latest scenes',
    attribution: 'USGS / NASA / Planetary Computer',
    description: 'Most recent Landsat 8 Collection 2 Level-2 true-color scene captures.',
  },
  {
    id: 'sentinel-1c',
    group: 'scenes',
    label: 'Sentinel-1C (C-SAR)',
    sensorShort: 'C-SAR Radar',
    kind: 'stac',
    norads: [62261],
    pattern: '^SENTINEL-1C\\b',
    stacProvider: 'cdse-s1',
    collection: 'sentinel-1-grd',
    platform: 'sentinel-1c',
    cadence: 'Latest SAR',
    attribution: 'ESA Copernicus Data Space',
    description: 'Most recent Sentinel-1C all-weather C-band synthetic aperture radar captures.',
  },
  {
    id: 'sentinel-1d',
    group: 'scenes',
    label: 'Sentinel-1D (C-SAR)',
    sensorShort: 'C-SAR Radar',
    kind: 'stac',
    norads: [66315],
    pattern: '^SENTINEL-1D\\b',
    stacProvider: 'cdse-s1',
    collection: 'sentinel-1-grd',
    platform: 'sentinel-1d',
    cadence: 'Latest SAR',
    attribution: 'ESA Copernicus Data Space',
    description: 'Most recent Sentinel-1D all-weather C-band synthetic aperture radar captures.',
  },
  {
    id: 'sentinel-1a',
    group: 'scenes',
    label: 'Sentinel-1A (C-SAR)',
    sensorShort: 'C-SAR Radar',
    kind: 'stac',
    norads: [39634],
    pattern: '^SENTINEL-1',
    stacProvider: 'cdse-s1',
    collection: 'sentinel-1-grd',
    platform: 'sentinel-1a',
    cadence: 'Latest SAR',
    attribution: 'ESA Copernicus Data Space',
    description: 'Most recent Sentinel-1A all-weather C-band synthetic aperture radar captures.',
  },
  {
    id: 'sentinel-3a',
    group: 'scenes',
    label: 'Sentinel-3A (OLCI)',
    sensorShort: 'OLCI Ocean/Land',
    kind: 'stac',
    norads: [41335],
    pattern: '^SENTINEL-3A\\b',
    stacProvider: 'cdse-s3',
    collection: 'sentinel-3-olci-1-efr-nrt',
    platform: 'sentinel-3a',
    globeOverlay: {
      type: 'eumetsat-wms',
      layer: 'copernicus:daily_sentinel3ab_olci_l1_rgb_fulres',
      attribution: 'EUMETSAT / Copernicus',
      label: 'Sentinel-3 OLCI Daily Global',
    },
    cadence: 'Latest NRT',
    attribution: 'ESA Copernicus Data Space / EUMETSAT',
    description: 'Most recent Sentinel-3A OLCI captures plus daily global OLCI mosaic.',
  },
  {
    id: 'sentinel-3b',
    group: 'scenes',
    label: 'Sentinel-3B (OLCI)',
    sensorShort: 'OLCI Ocean/Land',
    kind: 'stac',
    norads: [43437],
    pattern: '^SENTINEL-3',
    stacProvider: 'cdse-s3',
    collection: 'sentinel-3-olci-1-efr-nrt',
    platform: 'sentinel-3b',
    globeOverlay: {
      type: 'eumetsat-wms',
      layer: 'copernicus:daily_sentinel3ab_olci_l1_rgb_fulres',
      attribution: 'EUMETSAT / Copernicus',
      label: 'Sentinel-3 OLCI Daily Global',
    },
    cadence: 'Latest NRT',
    attribution: 'ESA Copernicus Data Space / EUMETSAT',
    description: 'Most recent Sentinel-3B OLCI captures plus daily global OLCI mosaic.',
  },
];

const BY_NORAD = new Map();
const COMPILED_PATTERNS = [];
for (const spec of IMAGERY_SPECS) {
  for (const n of spec.norads) BY_NORAD.set(Number(n), spec);
  COMPILED_PATTERNS.push({ spec, re: new RegExp(spec.pattern, 'i') });
}

export const IMAGERY_CATALOG = {
  geo: IMAGERY_SPECS.filter((s) => s.group === 'geo'),
  daily: IMAGERY_SPECS.filter((s) => s.group === 'daily'),
  scenes: IMAGERY_SPECS.filter((s) => s.group === 'scenes'),
};

/**
 * Resolve an imagery specification for a catalog satellite object, or null if
 * the object is debris/rocket body or has no live imagery feed.
 */
export function resolveImagerySpec(sat) {
  if (!sat || sat.kind === 'RB' || sat.kind === 'DEB') return null;
  const norad = Number(sat.norad);
  if (Number.isFinite(norad) && BY_NORAD.has(norad)) {
    return BY_NORAD.get(norad);
  }
  const upper = String(sat.name ?? '').trim().toUpperCase();
  if (!upper) return null;
  for (const entry of COMPILED_PATTERNS) {
    if (entry.re.test(upper)) return entry.spec;
  }
  return null;
}
