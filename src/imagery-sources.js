// imagery-sources.js — pure registry and URL/STAC helpers for free, keyless,
// CORS-enabled satellite imagery feeds (NASA GIBS, NOAA STAR CDN, EUMETSAT View WMS,
// Element84 EarthSearch STAC, Microsoft Planetary Computer STAC, Copernicus CDSE STAC).
// Zero DOM or Cesium dependencies so it can be unit-tested directly in Vitest.

const DAY_MS = 86_400_000;
const GIBS_LAG_HOURS = 4;
const MONTHS_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

function formatShortUtcDate(dateStr) {
  if (typeof dateStr !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) return String(dateStr || '');
  const monthIdx = Number(dateStr.slice(5, 7)) - 1;
  const day = Number(dateStr.slice(8, 10));
  const mon = MONTHS_SHORT[monthIdx] || dateStr.slice(5, 7);
  return `${mon} ${day}`;
}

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
 * Compute daily NASA GIBS mosaic date selector options reflecting UTC-day assembly
 * plus ~4 h GIBS ingestion lag:
 * - Before 04:00 UTC (05:00 CET / 06:00 CEST): today's UTC mosaic is empty and omitted;
 *   yesterday UTC is still finishing (~85–95%) and 2 days ago UTC is the latest Full mosaic.
 * - From 04:00 UTC onward: today UTC is in progress and yesterday UTC is Full (100%).
 */
export function gibsDailyDateOptions(nowMs = Date.now()) {
  const d = new Date(nowMs);
  const utcH = d.getUTCHours() + d.getUTCMinutes() / 60;
  if (utcH < GIBS_LAG_HOURS) {
    const coveragePct = Math.min(95, Math.max(85, Math.round(((24 + utcH - GIBS_LAG_HOURS) / 24) * 100)));
    const yDate = utcDateString(nowMs, -1);
    const prevDate = utcDateString(nowMs, -2);
    return {
      defaultMode: 'complete',
      options: [
        {
          mode: 'partial',
          offsetDays: -1,
          dateStr: yDate,
          coveragePct,
          label: `Yesterday · ~${coveragePct}%`,
          title: `${yDate} UTC · still completing (~${coveragePct}%, full around 04:00 UTC). Today’s UTC mosaic begins after ~04:00 UTC.`,
          complete: false,
        },
        {
          mode: 'complete',
          offsetDays: -2,
          dateStr: prevDate,
          coveragePct: 100,
          label: '2 days ago · Full',
          title: `${prevDate} UTC · latest complete global mosaic`,
          complete: true,
        },
      ],
    };
  }

  const coveragePct = Math.min(85, Math.max(5, Math.round(((utcH - GIBS_LAG_HOURS) / 24) * 100)));
  const todayDate = utcDateString(nowMs, 0);
  const yDate = utcDateString(nowMs, -1);
  return {
    defaultMode: 'complete',
    options: [
      {
        mode: 'partial',
        offsetDays: 0,
        dateStr: todayDate,
        coveragePct,
        label: `Today UTC · ~${coveragePct}%`,
        title: `${todayDate} UTC · in progress (~${coveragePct}%, completes after end of UTC day + ~4 h processing lag)`,
        complete: false,
      },
      {
        mode: 'complete',
        offsetDays: -1,
        dateStr: yDate,
        coveragePct: 100,
        label: 'Yesterday · Full',
        title: `${yDate} UTC · latest complete global mosaic`,
        complete: true,
      },
    ],
  };
}

/**
 * Pick the safest default daily GIBS date: always the latest complete UTC mosaic
 * (2 days ago before 04:00 UTC; yesterday from 04:00 UTC onward).
 */
export function defaultGibsDate(nowMs = Date.now()) {
  const { options } = gibsDailyDateOptions(nowMs);
  return options.find((o) => o.complete)?.dateStr || utcDateString(nowMs, -1);
}

/**
 * Inspect probed NASA GIBS tile `0/0/0.{ext}` results (`[{ dateStr, ok, bytes }]`,
 * ordered newest -> oldest), reject 404s and blank black tiles, and build date
 * selector options anchored on the newest non-blank mosaic.
 */
export function resolveProbedGibsDailyOptions(
  candidates,
  nowMs = Date.now(),
  { minNonBlankBytes = 2400, minNonBlankRatio = 0.22, completeRatio = 0.68 } = {},
) {
  if (!Array.isArray(candidates) || !candidates.length) return null;
  const okCandidates = candidates.filter((c) => (
    c
    && c.ok === true
    && typeof c.dateStr === 'string'
    && /^\d{4}-\d{2}-\d{2}$/.test(c.dateStr)
    && Number.isFinite(c.bytes)
    && c.bytes >= minNonBlankBytes
  ));
  if (!okCandidates.length) return null;

  const maxBytes = Math.max(...okCandidates.map((c) => c.bytes));
  const minAccepted = Math.max(minNonBlankBytes, maxBytes * minNonBlankRatio);
  const nonBlank = okCandidates.filter((c) => c.bytes >= minAccepted);
  if (!nonBlank.length) return null;

  const sortedOlder = nonBlank.slice(1).map((c) => c.bytes).sort((a, b) => a - b);
  const refBytes = sortedOlder.length
    ? sortedOlder[Math.floor(sortedOlder.length / 2)]
    : nonBlank[0].bytes;
  const completeThreshold = refBytes * completeRatio;

  const tagged = nonBlank.map((c) => ({
    ...c,
    complete: c.bytes >= completeThreshold,
  }));
  const latestComplete = tagged.find((c) => c.complete) || tagged[0];
  const latestPartial = tagged[0] !== latestComplete && !tagged[0].complete ? tagged[0] : null;
  const expectedComplete = defaultGibsDate(nowMs);
  const isDelayed = latestComplete.dateStr < expectedComplete;
  const todayStr = utcDateString(nowMs, 0);
  const yesterdayStr = utcDateString(nowMs, -1);

  const completeWord = latestComplete.dateStr === todayStr
    ? 'Today'
    : latestComplete.dateStr === yesterdayStr
      ? 'Yesterday'
      : formatShortUtcDate(latestComplete.dateStr);
  const completeOpt = {
    mode: 'complete',
    dateStr: latestComplete.dateStr,
    coveragePct: 100,
    label: `${completeWord} · Full`,
    title: isDelayed
      ? `${latestComplete.dateStr} UTC · latest available complete mosaic (newer day not yet published on NASA GIBS)`
      : `${latestComplete.dateStr} UTC · latest complete global mosaic`,
    complete: true,
    delayed: isDelayed,
  };

  if (latestPartial) {
    const partialWord = latestPartial.dateStr === todayStr
      ? 'Today UTC'
      : latestPartial.dateStr === yesterdayStr
        ? 'Yesterday'
        : formatShortUtcDate(latestPartial.dateStr);
    const coveragePct = Math.min(95, Math.max(5, Math.round((latestPartial.bytes / refBytes) * 100)));
    const partialOpt = {
      mode: 'partial',
      dateStr: latestPartial.dateStr,
      coveragePct,
      label: `${partialWord} · ~${coveragePct}%`,
      title: `${latestPartial.dateStr} UTC · in progress (~${coveragePct}%)`,
      complete: false,
      delayed: false,
    };
    return {
      defaultMode: 'complete',
      options: [partialOpt, completeOpt],
      delayed: isDelayed,
    };
  }

  const prevComplete = tagged.find((c) => c.complete && c.dateStr !== latestComplete.dateStr);
  const prevOpt = prevComplete
    ? {
      mode: 'prev',
      dateStr: prevComplete.dateStr,
      coveragePct: 100,
      label: `${formatShortUtcDate(prevComplete.dateStr)} · Full`,
      title: `${prevComplete.dateStr} UTC · previous complete global mosaic`,
      complete: true,
      delayed: isDelayed,
    }
    : null;

  return {
    defaultMode: 'complete',
    options: prevOpt ? [completeOpt, prevOpt] : [completeOpt],
    delayed: isDelayed,
  };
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
 * Format an ISO timestamp or epoch milliseconds into UTC 'YYYY-MM-DD HH:MM UTC'
 * (or 'YYYY-MM-DD' when `dateOnly` is true), or '' if invalid.
 */
export function formatCaptureTime(isoOrMs, { dateOnly = false } = {}) {
  const ms = typeof isoOrMs === 'number' ? isoOrMs : Date.parse(isoOrMs);
  if (!Number.isFinite(ms)) return '';
  const iso = new Date(ms).toISOString();
  if (dateOnly) return iso.slice(0, 10);
  return `${iso.slice(0, 10)} ${iso.slice(11, 16)} UTC`;
}

/**
 * Parse EUMETSAT View WMS GetCapabilities XML to map each layer `<Name>` to its
 * latest `default` time dimension ISO timestamp.
 */
export function parseEumetsatLayerTimes(xmlText) {
  const out = {};
  if (typeof xmlText !== 'string' || !xmlText) return out;
  const nameRe = /<Name>([^<]+)<\/Name>/g;
  let match;
  while ((match = nameRe.exec(xmlText))) {
    const layer = match[1].trim();
    if (!layer || !layer.includes(':')) continue;
    const start = match.index + match[0].length;
    const endLayer = xmlText.indexOf('</Layer>', start);
    const limit = endLayer >= 0 ? Math.min(endLayer, start + 2400) : start + 2400;
    const block = xmlText.slice(start, limit);
    const dimMatch = block.match(/<Dimension\b[^>]*\bname=["']time["'][^>]*>/i);
    if (!dimMatch) continue;
    const defMatch = dimMatch[0].match(/\bdefault=["']([^"']+)["']/i);
    if (defMatch?.[1]) out[layer] = defMatch[1].trim();
  }
  return out;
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
 * Convert a [south, west, north, east] EPSG:4326 degree bbox into an integer
 * [minX, minY, maxX, maxY] EPSG:3857 WebMercator meter bbox.
 */
export function lonLatBboxToMercator3857(bbox4326 = [-72, -72, 72, 72]) {
  const [rawS, rawW, rawN, rawE] = Array.isArray(bbox4326) && bbox4326.length >= 4
    ? bbox4326.map(Number)
    : [-72, -72, 72, 72];
  const s = Math.max(-82, Math.min(82, Number.isFinite(rawS) ? rawS : -72));
  const n = Math.max(-82, Math.min(82, Number.isFinite(rawN) ? rawN : 72));
  const w = Math.max(-180, Math.min(180, Number.isFinite(rawW) ? rawW : -72));
  const e = Math.max(-180, Math.min(180, Number.isFinite(rawE) ? rawE : 72));
  const R = 20037508.342789244;
  const toX = (lon) => Math.round((lon * R) / 180);
  const toY = (lat) => Math.round((Math.log(Math.tan(((90 + lat) * Math.PI) / 360)) * R) / Math.PI);
  return [toX(w), toY(s), toX(e), toY(n)];
}

/**
 * EUMETSAT View GeoServer WMS 1.1.1 EPSG:3857 preview URL.
 * Uses EPSG:3857 because EUMETSAT GeoServer cleanly projects full-disk layers
 * in WebMercator (avoiding EPSG:4326 reprojection holes/blanks) and optional `timeIso`.
 */
export function eumetsatWmsPreviewUrl(
  layer,
  bbox = [-72, -72, 72, 72],
  width = 640,
  height = 640,
  timeIso = '',
) {
  const merc = lonLatBboxToMercator3857(bbox);
  const timePart = timeIso ? `&time=${encodeURIComponent(timeIso)}` : '';
  return `https://view.eumetsat.int/geoserver/wms?service=WMS&version=1.1.1&request=GetMap&layers=${encodeURIComponent(layer)}&styles=&srs=EPSG:3857&bbox=${merc.join(',')}&width=${width}&height=${height}&format=image/png&transparent=true${timePart}`;
}

/**
 * NOAA STAR CDN live GOES GeoColor full-disk JPEG URL.
 */
export function noaaStarFullDiskUrl(satCode, size = 678) {
  return `https://cdn.star.nesdis.noaa.gov/${encodeURIComponent(satCode)}/ABI/FD/GEOCOLOR/${size}x${size}.jpg`;
}

/**
 * Append a cache-busting query parameter `_t` when a non-zero token is provided.
 */
export function withCacheBust(url, token) {
  if (!url || !token) return url;
  return `${url}${url.includes('?') ? '&' : '?'}_t=${encodeURIComponent(String(token))}`;
}

/**
 * Parse a SSEC RealEarth timestamp token `'YYYYMMDD.HHMMSS'` into its parts and
 * UTC ISO string, or return null if invalid.
 */
export function parseRealEarthTimestamp(token) {
  if (typeof token !== 'string') return null;
  const m = /^(\d{4})(\d{2})(\d{2})\.(\d{2})(\d{2})(\d{2})$/.exec(token.trim());
  if (!m) return null;
  const [, yyyy, mm, dd, hh, min, ss] = m;
  const iso = `${yyyy}-${mm}-${dd}T${hh}:${min}:${ss}Z`;
  if (!Number.isFinite(Date.parse(iso))) return null;
  return {
    token: token.trim(),
    datePart: `${yyyy}${mm}${dd}`,
    timePart: `${hh}${min}${ss}`,
    iso,
  };
}

/**
 * SSEC RealEarth available timestamps endpoint for a product ID.
 */
export function realEarthTimesUrl(product) {
  return `https://realearth.ssec.wisc.edu/api/times?products=${encodeURIComponent(product)}`;
}

/**
 * SSEC RealEarth WebMercator XYZ tile URL template (pinned to a scan timestamp
 * when `parsedTs` is provided so tiles match the displayed capture time).
 */
export function realEarthTileUrl(product, parsedTs = null) {
  const base = `https://realearth.ssec.wisc.edu/tiles/${encodeURIComponent(product)}`;
  if (parsedTs?.datePart && parsedTs?.timePart) {
    return `${base}/${parsedTs.datePart}/${parsedTs.timePart}/{z}/{x}/{y}.png`;
  }
  return `${base}/{z}/{x}/{y}.png`;
}

/**
 * SSEC RealEarth static preview image URL centered on a GEO satellite's disk.
 */
export function realEarthPreviewUrl(
  product,
  centerLat = 0,
  centerLon = 140,
  zoom = 2,
  width = 600,
  height = 600,
) {
  return `https://realearth.ssec.wisc.edu/api/image?products=${encodeURIComponent(product)}&center=${centerLat},${centerLon}&zoom=${zoom}&width=${width}&height=${height}`;
}

/**
 * Microsoft Planetary Computer Data API preview WebP URL for a Sentinel-2 L2A item.
 */
export function mpcS2PreviewUrl(itemId, size = 400) {
  return `https://planetarycomputer.microsoft.com/api/data/v1/item/preview.webp?collection=sentinel-2-l2a&item=${encodeURIComponent(itemId)}&assets=visual&asset_bidx=visual%7C1,2,3&nodata=0&width=${size}&height=${size}`;
}

/**
 * Microsoft Planetary Computer TiTiler XYZ tile URL template for native 10 m/px Sentinel-2 L2A.
 */
export function mpcS2TileUrl(itemId) {
  return `https://planetarycomputer.microsoft.com/api/data/v1/item/tiles/WebMercatorQuad/{z}/{x}/{y}@1x.webp?collection=sentinel-2-l2a&item=${encodeURIComponent(itemId)}&assets=visual&asset_bidx=visual%7C1,2,3&nodata=0`;
}

/**
 * Microsoft Planetary Computer TiTiler Mosaic XYZ tile URL template for a registered searchId.
 */
export function mpcMosaicTileUrl(searchId, collection = 'sentinel-2-l2a') {
  return `https://planetarycomputer.microsoft.com/api/data/v1/mosaic/${encodeURIComponent(searchId)}/tiles/WebMercatorQuad/{z}/{x}/{y}@1x.webp?collection=${encodeURIComponent(collection)}&assets=visual&asset_bidx=visual%7C1,2,3&nodata=0`;
}

/**
 * Return true iff `tileBbox = [tw, ts, te, tn]` overlaps at least one scene bbox
 * `[w, s, e, n]` in `sceneBboxes` (strict open-interval overlap).
 */
export function bboxIntersectsAny(tileBbox, sceneBboxes) {
  if (!Array.isArray(tileBbox) || tileBbox.length < 4 || !Array.isArray(sceneBboxes) || !sceneBboxes.length) {
    return false;
  }
  const [tw, ts, te, tn] = tileBbox.slice(0, 4).map(Number);
  if (![tw, ts, te, tn].every(Number.isFinite) || tw >= te || ts >= tn) return false;
  for (const sb of sceneBboxes) {
    if (!Array.isArray(sb) || sb.length < 4) continue;
    const w = Number(sb[0]);
    const s = Number(sb[1]);
    const e = Number(sb[2]);
    const n = Number(sb[3]);
    if (![w, s, e, n].every(Number.isFinite) || w >= e || s >= n) continue;
    if (tw < e && te > w && ts < n && tn > s) return true;
  }
  return false;
}

/**
 * Compute offscreen canvas dimensions `{ width, height }` matching the ground aspect ratio
 * of `unionBbox = [w, s, e, n]`, scaled so the larger edge is `maxDim` and smaller >= `minDim`.
 */
export function computeOverviewCanvasSize(unionBbox, maxDim = 1536, minDim = 256) {
  if (!Array.isArray(unionBbox) || unionBbox.length < 4) {
    return { width: minDim, height: minDim };
  }
  const [w, s, e, n] = unionBbox.slice(0, 4).map(Number);
  const dLon = Math.max(1e-6, e - w);
  const dLat = Math.max(1e-6, n - s);
  const midLatRad = (((s + n) / 2) * Math.PI) / 180;
  const cosLat = Math.max(0.2, Math.cos(midLatRad));
  const aspect = (dLon * cosLat) / dLat;
  const clamp = (v) => Math.max(minDim, Math.min(maxDim, Math.round(v)));
  if (aspect >= 1) {
    return { width: maxDim, height: clamp(maxDim / aspect) };
  }
  return { width: clamp(maxDim * aspect), height: maxDim };
}

/**
 * Extract a non-antimeridian-wrapping exterior polygon ring `[[lon, lat], ...]`
 * from a STAC GeoJSON Polygon feature (closing duplicate vertex omitted), or null.
 */
export function extractFootprintRing(feature) {
  const geom = feature?.geometry;
  if (!geom || geom.type !== 'Polygon') return null;
  const raw = geom.coordinates?.[0];
  if (!Array.isArray(raw) || raw.length < 4) return null;
  const ring = raw.map((pt) => [Number(pt?.[0]), Number(pt?.[1])]);
  if (ring.some(([lon, lat]) => !Number.isFinite(lon) || !Number.isFinite(lat))) return null;
  const first = ring[0];
  const last = ring[ring.length - 1];
  const unique = (ring.length > 4 && first[0] === last[0] && first[1] === last[1])
    ? ring.slice(0, -1)
    : ring;
  if (unique.length < 3) return null;
  let minLon = Infinity;
  let maxLon = -Infinity;
  for (const [lon] of unique) {
    if (lon < minLon) minLon = lon;
    if (lon > maxLon) maxLon = lon;
  }
  if (maxLon - minLon > 120) return null;
  return unique;
}

/**
 * Map a 4-corner Sentinel-1 CDSE Polygon geometry `[P0=EndNear, P1=StartNear, P2=StartFar, P3=EndFar]`
 * plus `sat:orbit_state` into exact image corners `{ tl, tr, br, bl }` in `[lon, lat]`.
 *
 * Descending (`north -> south`, right-looking West): `P2=NW, P1=NE, P0=SE, P3=SW`.
 * Ascending (`south -> north`, right-looking East): ESA quick-look row 0 is Start (South),
 * bottom row is End (North), Near-Range (West) on left: `P1=SW, P2=SE, P3=NE, P0=NW`.
 */
export function extractSarQuad(feature) {
  const ring = extractFootprintRing(feature);
  if (!ring || ring.length !== 4) return null;
  const [p0, p1, p2, p3] = ring;
  const orbitState = String(feature?.properties?.['sat:orbit_state'] || '').toLowerCase();
  if (orbitState === 'ascending') {
    return { tl: p1, tr: p2, br: p3, bl: p0 };
  }
  return { tl: p2, tr: p1, br: p0, bl: p3 };
}

/**
 * Group scenes into spatial clusters so contiguous/nearby granules stitch into one
 * crisp canvas while large inter-orbit gaps or antimeridian wraps stay separate.
 * Returns clusters sorted by descending granule count: `[{ scenes, bbox }, ...]`.
 */
export function clusterScenesForDrape(scenes, {
  maxGapDeg = 6,
  maxSpanLat = 35,
  maxGroundSpanLon = 28,
  maxSpanLon = 90,
} = {}) {
  if (!Array.isArray(scenes) || !scenes.length) return [];
  const clusters = [];
  for (const sc of scenes) {
    const b = sc?.bbox;
    if (!Array.isArray(b) || b.length < 4) continue;
    const [w, s, e, n] = b.slice(0, 4).map(Number);
    if (![w, s, e, n].every(Number.isFinite) || w >= e || s >= n) continue;
    if (e - w > 120) continue; // skip antimeridian-wrapping MultiPolygons
    clusters.push({ scenes: [sc], bbox: [w, s, e, n] });
  }

  let merged = true;
  while (merged) {
    merged = false;
    outer: for (let i = 0; i < clusters.length; i++) {
      for (let j = i + 1; j < clusters.length; j++) {
        const a = clusters[i].bbox;
        const b = clusters[j].bbox;
        const near = a[0] - maxGapDeg <= b[2]
          && b[0] - maxGapDeg <= a[2]
          && a[1] - maxGapDeg <= b[3]
          && b[1] - maxGapDeg <= a[3];
        if (!near) continue;
        const mw = Math.min(a[0], b[0]);
        const ms = Math.min(a[1], b[1]);
        const me = Math.max(a[2], b[2]);
        const mn = Math.max(a[3], b[3]);
        const dLon = me - mw;
        const dLat = mn - ms;
        const cosLat = Math.max(0.2, Math.cos((((ms + mn) / 2) * Math.PI) / 180));
        if (dLat <= maxSpanLat && dLon <= maxSpanLon && dLon * cosLat <= maxGroundSpanLon) {
          clusters[i] = {
            scenes: clusters[i].scenes.concat(clusters[j].scenes),
            bbox: [mw, ms, me, mn],
          };
          clusters.splice(j, 1);
          merged = true;
          break outer;
        }
      }
    }
  }

  clusters.sort((a, b) => b.scenes.length - a.scenes.length);
  return clusters;
}

/**
 * Project a scene bbox `[sw, ss, se, sn]` linearly into canvas pixel coordinates within
 * `unionBbox = [uw, us, ue, un]`, matching Cesium `GeographicTilingScheme`.
 */
export function projectBboxToCanvasRect(sceneBbox, unionBbox, canvasW, canvasH) {
  const [sw, ss, se, sn] = sceneBbox;
  const [uw, us, ue, un] = unionBbox;
  const spanLon = Math.max(1e-9, ue - uw);
  const spanLat = Math.max(1e-9, un - us);
  return {
    x: ((sw - uw) / spanLon) * canvasW,
    y: ((un - sn) / spanLat) * canvasH,
    width: ((se - sw) / spanLon) * canvasW,
    height: ((sn - ss) / spanLat) * canvasH,
  };
}

/**
 * Compute the union [minWest, minSouth, maxEast, maxNorth] across normalized scene bboxes,
 * clamped to [-180, -85, 180, 85], or null if no valid bboxes are present.
 */
export function unionBboxes(items) {
  if (!Array.isArray(items) || !items.length) return null;
  let minW = Infinity;
  let minS = Infinity;
  let maxE = -Infinity;
  let maxN = -Infinity;
  for (const it of items) {
    const b = it?.bbox;
    if (!Array.isArray(b) || b.length < 4) continue;
    const [w, s, e, n] = b.slice(0, 4).map(Number);
    if (![w, s, e, n].every(Number.isFinite) || w >= e || s >= n) continue;
    if (w < minW) minW = w;
    if (s < minS) minS = s;
    if (e > maxE) maxE = e;
    if (n > maxN) maxN = n;
  }
  if (!Number.isFinite(minW)) return null;
  return [
    Math.max(-180, minW),
    Math.max(-85, minS),
    Math.min(180, maxE),
    Math.min(85, maxN),
  ];
}

/**
 * Filter normalized scenes to keep all granules belonging to the latest contiguous pass burst
 * (within `windowMs` of the newest item's timestamp).
 */
export function filterLatestBurst(items, windowMs = 10 * 60_000) {
  if (!Array.isArray(items) || !items.length) return [];
  let maxMs = -Infinity;
  for (const it of items) {
    const ms = Date.parse(it?.datetime);
    if (Number.isFinite(ms) && ms > maxMs) maxMs = ms;
  }
  if (!Number.isFinite(maxMs)) return items.slice();
  return items.filter((it) => {
    const ms = Date.parse(it?.datetime);
    return Number.isFinite(ms) && (maxMs - ms) <= windowMs;
  });
}

/**
 * Microsoft Planetary Computer Data API preview WebP URL for a Landsat Collection 2 L2 item.
 */
export function mpcLandsatPreviewUrl(itemId, size = 400) {
  return `https://planetarycomputer.microsoft.com/api/data/v1/item/preview.webp?collection=landsat-c2-l2&item=${encodeURIComponent(itemId)}&assets=red&assets=green&assets=blue&color_formula=gamma+RGB+2.7,+saturation+1.5,+sigmoidal+RGB+15+0.55&nodata=0&width=${size}&height=${size}`;
}

/**
 * Microsoft Planetary Computer TiTiler XYZ tile URL template for native 30 m/px Landsat C2 L2.
 */
export function mpcLandsatTileUrl(itemId) {
  return `https://planetarycomputer.microsoft.com/api/data/v1/item/tiles/WebMercatorQuad/{z}/{x}/{y}@1x.webp?collection=landsat-c2-l2&item=${encodeURIComponent(itemId)}&assets=red&assets=green&assets=blue&color_formula=gamma+RGB+2.7,+saturation+1.5,+sigmoidal+RGB+15+0.55&nodata=0`;
}

const STAC_PROVIDER_META = {
  'mpc-s2': {
    endpoint: 'https://planetarycomputer.microsoft.com/api/stac/v1/search',
    sourceLabel: 'Planetary Computer',
  },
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
 * Build a preflight-free STAC API GET search URL (`collection(s)`, `limit`,
 * `sortby`, `datetime`, JSON `query`, and optional `fields` filter).
 */
export function stacGetSearchUrl(endpoint, {
  collections,
  limit,
  sortby,
  datetime,
  query,
  fields,
} = {}) {
  const sp = new URLSearchParams();
  if (Array.isArray(collections) && collections.length) {
    sp.set('collections', collections.join(','));
  } else if (typeof collections === 'string' && collections) {
    sp.set('collections', collections);
  }
  if (Number.isFinite(limit)) sp.set('limit', String(limit));
  if (sortby) sp.set('sortby', sortby);
  if (datetime) sp.set('datetime', datetime);
  if (query && typeof query === 'object') sp.set('query', JSON.stringify(query));
  if (fields) sp.set('fields', fields);
  const qs = sp.toString();
  return qs ? `${endpoint}?${qs}` : endpoint;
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

  const props = feature.properties || {};
  let previewUrl = '';
  let thumbUrl = '';
  let fullUrl = '';
  let tileUrl = '';
  let noDataPct = null;
  let tileCode = '';

  if (providerKey === 'mpc-s2') {
    if (!feature.id) return null;
    thumbUrl = mpcS2PreviewUrl(feature.id, 160);
    previewUrl = mpcS2PreviewUrl(feature.id, 400);
    fullUrl = mpcS2PreviewUrl(feature.id, 1024);
    tileUrl = mpcS2TileUrl(feature.id);
    const rawNd = props['s2:nodata_pixel_percentage'];
    noDataPct = Number.isFinite(Number(rawNd)) ? Number(rawNd) : null;
    tileCode = String(props['s2:mgrs_tile'] || (/_T([0-9]{2}[A-Z]{3})_/.exec(String(feature.id))?.[1]) || '');
  } else if (providerKey === 'mpc-landsat') {
    if (!feature.id) return null;
    thumbUrl = mpcLandsatPreviewUrl(feature.id, 160);
    previewUrl = mpcLandsatPreviewUrl(feature.id, 400);
    fullUrl = mpcLandsatPreviewUrl(feature.id, 1024);
    tileUrl = mpcLandsatTileUrl(feature.id);
  } else {
    previewUrl = feature.assets?.thumbnail?.href || feature.assets?.quicklook?.href || '';
    previewUrl = previewUrl.replace(
      /^https:\/\/datahub\.creodias\.eu\/odata\/v1\/Assets\(/i,
      'https://zipper.creodias.eu/odata/v1/Assets(',
    );
    thumbUrl = previewUrl;
    fullUrl = previewUrl;
    if (providerKey === 'earthsearch-s2') {
      const gridCode = String(props['grid:code'] || '').replace(/^MGRS-/i, '');
      tileCode = gridCode || (/^S2[A-Z]_([0-9]{1,2}[A-Z]{3})_/.exec(String(feature.id))?.[1] || '');
    }
  }
  if (!/^https:\/\//i.test(previewUrl)) return null;

  const rawCloud = props['eo:cloud_cover'];
  const cloudCover = Number.isFinite(Number(rawCloud)) ? Number(rawCloud) : null;
  const orbitState = String(props['sat:orbit_state'] || '').toLowerCase();
  const sarMode = String(props['sar:instrument_mode'] || '');
  const footprint = extractFootprintRing(feature);
  const sarQuad = providerKey === 'cdse-s1' ? extractSarQuad(feature) : null;
  const flipPreviewY = providerKey === 'cdse-s1' && orbitState === 'ascending';

  return {
    id: String(feature.id || ''),
    datetime: String(props.datetime || ''),
    platform: String(props.platform || ''),
    cloudCover,
    noDataPct,
    tileCode,
    bbox: [west, south, east, north],
    centerLon: Number(((west + east) / 2).toFixed(2)),
    centerLat: Number(((south + north) / 2).toFixed(2)),
    thumbUrl,
    previewUrl,
    fullUrl,
    tileUrl,
    sourceLabel: STAC_PROVIDER_META[providerKey]?.sourceLabel || providerKey,
    ...(orbitState ? { orbitState } : {}),
    ...(sarMode ? { sarMode } : {}),
    ...(footprint ? { footprint } : {}),
    ...(sarQuad ? { sarQuad } : {}),
    ...(flipPreviewY ? { flipPreviewY: true } : {}),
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
    realEarthProduct: 'G19-ABI-FD-geo-color',
    gibsLayer: 'GOES-East_ABI_GeoColor',
    matrixSet: 'GoogleMapsCompatible_Level7',
    ext: 'png',
    maxLevel: 7,
    rectangle: [-81.3, -156.2, 81.3, 6.2],
    globeRect: [-156.2, -81.3, 6.2, 81.3],
    resolution: '~1 km/px',
    nativeResLabel: '~1 km/px globe tiles',
    cadence: '~10 min',
    attribution: 'NOAA NESDIS / SSEC RealEarth / NASA GIBS',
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
    realEarthProduct: 'G18-ABI-FD-geo-color',
    gibsLayer: 'GOES-West_ABI_GeoColor',
    matrixSet: 'GoogleMapsCompatible_Level7',
    ext: 'png',
    maxLevel: 7,
    rectangle: [-81.3, 143.0, 81.3, -55.0],
    globeRect: [143.0, -81.3, -55.0, 81.3],
    resolution: '~1 km/px',
    nativeResLabel: '~1 km/px globe tiles',
    cadence: '~10 min',
    attribution: 'NOAA NESDIS / SSEC RealEarth / NASA GIBS',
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
    subSatLon: 0,
    maxLevel: 7,
    bbox: [-72, -72, 72, 72],
    globeRect: [-81.3, -77.4, 81.3, 77.4],
    variants: [
      { id: 'geocolour', label: 'GeoColor', layer: 'mtg_fd:rgb_geocolour', resolution: '~1 km/px' },
      { id: 'truecolour', label: 'True Color', layer: 'mtg_fd:rgb_truecolour', resolution: '~1 km/px' },
    ],
    resolution: '~1 km/px',
    nativeResLabel: '~1 km/px globe tiles',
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
    subSatLon: 0,
    maxLevel: 7,
    bbox: [-72, -72, 72, 72],
    globeRect: [-77.0, -77.0, 77.0, 77.0],
    variants: [
      { id: 'natural', label: 'Natural RGB', layer: 'msg_fes:rgb_naturalenhncd', resolution: '~3 km/px', dayOnly: true },
      { id: 'ir', label: 'IR 10.8μm', layer: 'msg_fes:ir108', resolution: '~3 km/px', isNightSafe: true },
    ],
    resolution: '~3 km/px',
    nativeResLabel: '~3 km/px globe tiles',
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
    subSatLon: 45.5,
    maxLevel: 7,
    bbox: [-72, -30, 72, 115],
    globeRect: [-35.5, -77.0, 118.5, 77.0],
    variants: [
      { id: 'natural-iodc', label: 'Natural RGB', layer: 'msg_iodc:rgb_naturalenhncd', resolution: '~3 km/px', dayOnly: true },
      { id: 'ir-iodc', label: 'IR 10.8μm', layer: 'msg_iodc:ir108', resolution: '~3 km/px', isNightSafe: true },
    ],
    resolution: '~3 km/px',
    nativeResLabel: '~3 km/px globe tiles',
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
    subSatLon: 140,
    previewCenter: [0, 140],
    wmsBbox: [-60, 80, 60, 200],
    globeRect: [80.0, -60.0, -160.0, 60.0],
    variants: [
      {
        id: 'truecolor',
        label: 'True Color',
        realEarthProduct: 'HIMAWARI-true-color',
        realEarthMaxLevel: 7,
        layer: 'Himawari_AHI_Band3_Red_Visible_1km',
        matrixSet: 'GoogleMapsCompatible_Level7',
        ext: 'png',
        maxLevel: 7,
        wmsFormat: 'image/png',
        resolution: '~1 km/px',
        dayOnly: true,
      },
      {
        id: 'ir',
        label: 'Clean IR',
        realEarthProduct: 'HIMAWARI-B13',
        realEarthMaxLevel: 7,
        layer: 'Himawari_AHI_Band13_Clean_Infrared',
        matrixSet: 'GoogleMapsCompatible_Level6',
        ext: 'png',
        maxLevel: 6,
        wmsFormat: 'image/png',
        resolution: '~2 km/px',
        isNightSafe: true,
      },
      {
        id: 'vis',
        label: 'Visible 1km',
        realEarthProduct: 'HIMAWARI-B03',
        realEarthMaxLevel: 7,
        layer: 'Himawari_AHI_Band3_Red_Visible_1km',
        matrixSet: 'GoogleMapsCompatible_Level7',
        ext: 'png',
        maxLevel: 7,
        wmsFormat: 'image/png',
        resolution: '~1 km/px',
        dayOnly: true,
      },
    ],
    resolution: '~1 km/px',
    nativeResLabel: '~1–2 km/px globe tiles',
    cadence: '~10 min',
    attribution: 'JMA / SSEC RealEarth / NASA GIBS',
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
    resolution: '~250 m/px',
    nativeResLabel: '~250 m/px daily mosaic',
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
    resolution: '~250 m/px',
    nativeResLabel: '~250 m/px daily mosaic',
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
    resolution: '~375 m/px',
    nativeResLabel: '~375 m/px daily mosaic',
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
    resolution: '~375 m/px',
    nativeResLabel: '~375 m/px daily mosaic',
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
    resolution: '~375 m/px',
    nativeResLabel: '~375 m/px daily mosaic',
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
    stacProvider: 'mpc-s2',
    collection: 'sentinel-2-l2a',
    platform: 'Sentinel-2A',
    fetchAllLatestTimestamp: true,
    supportsMosaic: true,
    mosaicMinZoom: 9,
    tileMaxLevel: 15,
    resolution: '10 m/px',
    nativeResLabel: '10 m/px zoomable on globe',
    cadence: 'Latest scenes',
    attribution: 'ESA Copernicus / Planetary Computer',
    description: 'All tiles from the latest Sentinel-2A 10 m multispectral capture.',
  },
  {
    id: 'sentinel-2b',
    group: 'scenes',
    label: 'Sentinel-2B (MSI)',
    sensorShort: 'MSI Optical',
    kind: 'stac',
    norads: [42063],
    pattern: '^SENTINEL-2B\\b',
    stacProvider: 'mpc-s2',
    collection: 'sentinel-2-l2a',
    platform: 'Sentinel-2B',
    fetchAllLatestTimestamp: true,
    supportsMosaic: true,
    mosaicMinZoom: 9,
    tileMaxLevel: 15,
    resolution: '10 m/px',
    nativeResLabel: '10 m/px zoomable on globe',
    cadence: 'Latest scenes',
    attribution: 'ESA Copernicus / Planetary Computer',
    description: 'All tiles from the latest Sentinel-2B 10 m multispectral capture.',
  },
  {
    id: 'sentinel-2c',
    group: 'scenes',
    label: 'Sentinel-2C (MSI)',
    sensorShort: 'MSI Optical',
    kind: 'stac',
    norads: [60989],
    pattern: '^SENTINEL-2([C-Z])?\\b',
    stacProvider: 'mpc-s2',
    collection: 'sentinel-2-l2a',
    platform: 'Sentinel-2C',
    fetchAllLatestTimestamp: true,
    supportsMosaic: true,
    mosaicMinZoom: 9,
    tileMaxLevel: 15,
    resolution: '10 m/px',
    nativeResLabel: '10 m/px zoomable on globe',
    cadence: 'Latest scenes',
    attribution: 'ESA Copernicus / Planetary Computer',
    description: 'All tiles from the latest Sentinel-2C 10 m multispectral capture.',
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
    tileMaxLevel: 13,
    resolution: '30 m/px',
    nativeResLabel: '30 m/px zoomable on globe',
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
    tileMaxLevel: 13,
    resolution: '30 m/px',
    nativeResLabel: '30 m/px zoomable on globe',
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
    fetchLatestBurst: true,
    supportsSwathDrape: true,
    resolution: '~1.5 km/px quicklook',
    nativeResLabel: '~1–2 km/px SAR quicklook',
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
    fetchLatestBurst: true,
    supportsSwathDrape: true,
    resolution: '~1.5 km/px quicklook',
    nativeResLabel: '~1–2 km/px SAR quicklook',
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
    fetchLatestBurst: true,
    supportsSwathDrape: true,
    resolution: '~1.5 km/px quicklook',
    nativeResLabel: '~1–2 km/px SAR quicklook',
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
    fetchLatestBurst: true,
    globeOverlay: {
      type: 'eumetsat-wms',
      layer: 'copernicus:daily_sentinel3ab_olci_l1_rgb_fulres',
      attribution: 'EUMETSAT / Copernicus',
      label: 'Sentinel-3 OLCI Daily Global',
      resolution: '~1 km/px',
    },
    resolution: '~2 km/px quicklook',
    nativeResLabel: '~2 km/px OLCI quicklook',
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
    fetchLatestBurst: true,
    globeOverlay: {
      type: 'eumetsat-wms',
      layer: 'copernicus:daily_sentinel3ab_olci_l1_rgb_fulres',
      attribution: 'EUMETSAT / Copernicus',
      label: 'Sentinel-3 OLCI Daily Global',
      resolution: '~1 km/px',
    },
    resolution: '~2 km/px quicklook',
    nativeResLabel: '~2 km/px OLCI quicklook',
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
 * Pick the best default variant index for a GEO imagery spec based on local
 * solar time at its sub-satellite longitude (prefers IR over daytime-only
 * visible/natural channels during local night).
 */
export function defaultGeoVariantIndex(spec, nowMs = Date.now()) {
  if (!spec?.variants?.length || spec.variants.length < 2) return 0;
  const irIdx = spec.variants.findIndex((v) => v?.isNightSafe);
  if (irIdx < 0 || !spec.variants[0]?.dayOnly) return 0;
  if (!Number.isFinite(spec.subSatLon)) return 0;
  const d = new Date(nowMs);
  const utcH = d.getUTCHours() + d.getUTCMinutes() / 60;
  const localH = (((utcH + spec.subSatLon / 15) % 24) + 24) % 24;
  return (localH >= 7.5 && localH <= 16.5) ? 0 : irIdx;
}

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

/**
 * Format an effective pixel resolution string (`~150 m/px` or `~2.4 km/px`)
 * from a swath width in kilometers and an image width in pixels.
 */
export function formatPixelRes(widthKm, widthPx) {
  const kmW = Number(widthKm);
  const pxW = Number(widthPx);
  if (!Number.isFinite(kmW) || !Number.isFinite(pxW) || kmW <= 0 || pxW <= 0) return '';
  const mPerPx = (kmW * 1000) / pxW;
  if (mPerPx < 1000) {
    const step = mPerPx >= 100 ? 10 : 5;
    const rounded = Math.max(1, Math.round(mPerPx / step) * step);
    return `~${rounded} m/px`;
  }
  const kmPerPx = mPerPx / 1000;
  return kmPerPx >= 10
    ? `~${Math.round(kmPerPx)} km/px`
    : `~${Number(kmPerPx.toFixed(1))} km/px`;
}

/**
 * Resolve the honest effective display resolution label for a satellite imagery spec
 * and optional scene/fallback state (e.g. `10 m/px`, `~150 m/px overview`, `~1.5 km/px quicklook`).
 */
export function resolveResolutionLabel(spec, {
  variantIdx = 0,
  scene = null,
  isGlobeOverlay = false,
  hiResBlocked = false,
  naturalWidth = 0,
  widthKm = 0,
} = {}) {
  if (!spec) return '';
  if (isGlobeOverlay && spec.globeOverlay?.resolution) {
    return spec.globeOverlay.resolution;
  }
  if (spec.kind === 'stac') {
    if (hiResBlocked || (spec.supportsMosaic && scene && !scene.tileUrl)) {
      const dyn = formatPixelRes(widthKm, naturalWidth);
      return dyn ? `${dyn} overview` : '~150 m/px overview';
    }
    if (scene?.tileUrl) {
      return spec.resolution || (spec.stacProvider === 'mpc-s2' ? '10 m/px' : '30 m/px');
    }
    const dyn = formatPixelRes(widthKm, naturalWidth);
    return dyn ? `${dyn} quicklook` : (spec.resolution || '~1.5 km/px quicklook');
  }
  return spec.variants?.[variantIdx]?.resolution || spec.resolution || '';
}
