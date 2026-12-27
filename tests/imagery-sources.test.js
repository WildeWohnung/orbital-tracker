import { describe, it, expect } from 'vitest';
import {
  IMAGERY_SPECS,
  IMAGERY_CATALOG,
  resolveImagerySpec,
  defaultGeoVariantIndex,
  formatPixelRes,
  resolveResolutionLabel,
  lonLatBboxToMercator3857,
  utcDateString,
  defaultGibsDate,
  gibsDailyDateOptions,
  resolveProbedGibsDailyOptions,
  resolveEumetsatDailyTime,
  formatRelativeAge,
  formatCaptureTime,
  parseEumetsatLayerTimes,
  computeSubSatBbox,
  gibsWmtsUrl,
  gibsWmsPreviewUrl,
  eumetsatWmsPreviewUrl,
  noaaStarFullDiskUrl,
  mpcS2PreviewUrl,
  mpcS2OverviewUrl,
  mpcS2TileUrl,
  mpcMosaicTileUrl,
  cdseS2TileUrl,
  cdseTileUrl,
  extractSarParams,
  selectBestCdseS2Datatake,
  stacPlatformVariants,
  mosaicDatetimeParam,
  isGlobalImageryOverlay,
  computeHiResSwitchAltM,
  groupScenesBySarPol,
  splitGlobeRect,
  splitUnwrappedBbox,
  scenePruneBboxes,
  mpcLandsatPreviewUrl,
  mpcLandsatOverviewUrl,
  mpcLandsatTileUrl,
  bboxIntersectsAny,
  computeOverviewCanvasSize,
  projectBboxToCanvasRect,
  extractFootprintRing,
  extractSarQuad,
  unwrapAntimeridianMultiPolygon,
  extractOlciPatch,
  alignOlciBurstPatches,
  evalCoonsPatch,
  clusterScenesForDrape,
  withCacheBust,
  parseRealEarthTimestamp,
  realEarthTimesUrl,
  realEarthTileUrl,
  realEarthPreviewUrl,
  unionBboxes,
  filterLatestBurst,
  pickDefaultSceneIndex,
  stacGetSearchUrl,
  normalizeStacItem,
} from '../src/imagery-sources.js';

describe('resolveImagerySpec', () => {
  it('resolves daily GIBS satellites by NORAD ID', () => {
    expect(resolveImagerySpec({ norad: 25994, name: 'TERRA', kind: 'SAT' })?.id).toBe('terra');
    expect(resolveImagerySpec({ norad: 43013, name: 'NOAA 20 (JPSS-1)', kind: 'SAT' })?.id).toBe('noaa-20');
  });

  it('resolves GEO weather satellites by NORAD ID', () => {
    expect(resolveImagerySpec({ norad: 60133, name: 'GOES 19', kind: 'SAT' })?.id).toBe('goes-east');
    expect(resolveImagerySpec({ norad: 54743, name: 'METEOSAT-12 (MTG-I1)', kind: 'SAT' })?.id).toBe('meteosat-mtg');
  });

  it('resolves STAC high-res imaging satellites by NORAD ID', () => {
    expect(resolveImagerySpec({ norad: 60989, name: 'SENTINEL-2C', kind: 'SAT' })?.id).toBe('sentinel-2c');
    expect(resolveImagerySpec({ norad: 49260, name: 'LANDSAT 9', kind: 'SAT' })?.id).toBe('landsat-9');
  });

  it('falls back to name pattern matching for Alpha-5 or new launches', () => {
    expect(resolveImagerySpec({ norad: 'A0530', name: 'MTG-I2', kind: 'SAT' })?.id).toBe('meteosat-mtg');
    expect(resolveImagerySpec({ norad: 'A0690', name: 'SENTINEL-3C', kind: 'SAT' })?.id).toBe('sentinel-3b');
    expect(resolveImagerySpec({ norad: 99999, name: 'GOES-19', kind: 'SAT' })?.id).toBe('goes-east');
  });

  it('returns null for non-imaging satellites, rocket bodies, and debris', () => {
    expect(resolveImagerySpec({ norad: 25544, name: 'ISS (ZARYA)', kind: 'SAT' })).toBeNull();
    expect(resolveImagerySpec({ norad: 48274, name: 'CSS (TIANHE)', kind: 'SAT' })).toBeNull();
    expect(resolveImagerySpec({ norad: 70001, name: 'STARLINK-5001', kind: 'SAT' })).toBeNull();
    expect(resolveImagerySpec({ norad: 25994, name: 'TERRA DEB', kind: 'DEB' })).toBeNull();
    expect(resolveImagerySpec({ norad: 49260, name: 'LANDSAT 9 R/B', kind: 'RB' })).toBeNull();
    expect(resolveImagerySpec(null)).toBeNull();
  });

  it('exposes grouped catalog lists covering all specs', () => {
    const total = IMAGERY_CATALOG.geo.length + IMAGERY_CATALOG.daily.length + IMAGERY_CATALOG.scenes.length;
    expect(total).toBe(IMAGERY_SPECS.length);
  });
});

describe('date and age helpers', () => {
  it('formats UTC dates with offsets', () => {
    const t = Date.UTC(2026, 11, 1, 10, 0, 0);
    expect(utcDateString(t, 0)).toBe('2026-12-01');
    expect(utcDateString(t, -1)).toBe('2026-11-30');
  });

  it('always selects the latest complete UTC GIBS date across the 04:00 UTC rollover', () => {
    expect(defaultGibsDate(Date.UTC(2026, 11, 1, 3, 59, 0))).toBe('2026-11-29');
    expect(defaultGibsDate(Date.UTC(2026, 11, 1, 4, 0, 0))).toBe('2026-11-30');
    expect(defaultGibsDate(Date.UTC(2026, 11, 1, 23, 30, 0))).toBe('2026-11-30');
  });

  it('builds UTC-aware GIBS selector options reflecting mosaic completion and lag', () => {
    // 01:30 UTC (02:30 CET): UTC today is empty and omitted; yesterday is ~90% complete, 2 days ago is Full
    const afterMidnight = gibsDailyDateOptions(Date.UTC(2026, 11, 11, 1, 30, 0));
    expect(afterMidnight.defaultMode).toBe('complete');
    expect(afterMidnight.options.map((o) => ({
      mode: o.mode, dateStr: o.dateStr, complete: o.complete, label: o.label,
    }))).toEqual([
      { mode: 'partial', dateStr: '2026-12-10', complete: false, label: 'Yesterday · ~90%' },
      { mode: 'complete', dateStr: '2026-12-09', complete: true, label: '2 days ago · Full' },
    ]);

    // 14:00 UTC (15:00 CET): today UTC is ~42% in progress, yesterday UTC is Full
    const afternoon = gibsDailyDateOptions(Date.UTC(2026, 11, 11, 14, 0, 0));
    expect(afternoon.defaultMode).toBe('complete');
    expect(afternoon.options.map((o) => ({
      mode: o.mode, dateStr: o.dateStr, complete: o.complete, label: o.label,
    }))).toEqual([
      { mode: 'partial', dateStr: '2026-12-11', complete: false, label: 'Today UTC · ~42%' },
      { mode: 'complete', dateStr: '2026-12-10', complete: true, label: 'Yesterday · Full' },
    ]);

    // 23:30 UTC (00:30 CET next local day): still UTC 2026-12-11 in progress (~81%), 2026-12-10 Full
    const lateUtc = gibsDailyDateOptions(Date.UTC(2026, 11, 11, 23, 30, 0));
    expect(lateUtc.options[0]).toMatchObject({ mode: 'partial', dateStr: '2026-12-11', complete: false, label: 'Today UTC · ~81%' });
    expect(lateUtc.options[1]).toMatchObject({ mode: 'complete', dateStr: '2026-12-10', complete: true, label: 'Yesterday · Full' });
  });

  it('skips blank GIBS days and selects the latest non-blank complete mosaic', () => {
    const now = Date.UTC(2026, 11, 21, 12, 30, 0);

    // NOAA-20 blank-yesterday gap: 2026-12-20 is a 1,835-byte blank tile
    const noaa20 = resolveProbedGibsDailyOptions([
      { dateStr: '2026-12-21', ok: false, bytes: 0 },
      { dateStr: '2026-12-20', ok: true, bytes: 1835 },
      { dateStr: '2026-12-19', ok: true, bytes: 15512 },
      { dateStr: '2026-12-18', ok: true, bytes: 16000 },
    ], now);
    expect(noaa20).toMatchObject({ defaultMode: 'complete', delayed: true });
    expect(noaa20.options.map((o) => ({ mode: o.mode, dateStr: o.dateStr, label: o.label, complete: o.complete }))).toEqual([
      { mode: 'complete', dateStr: '2026-12-19', label: 'Dec 19 · Full', complete: true },
      { mode: 'prev', dateStr: '2026-12-18', label: 'Dec 18 · Full', complete: true },
    ]);

    // Terra archive gap: 2026-12-02 is a 1,858-byte blank tile
    const terra = resolveProbedGibsDailyOptions([
      { dateStr: '2026-12-02', ok: true, bytes: 1858 },
      { dateStr: '2026-12-01', ok: true, bytes: 13749 },
      { dateStr: '2026-11-30', ok: true, bytes: 17127 },
    ], now);
    expect(terra).toMatchObject({ defaultMode: 'complete', delayed: true });
    expect(terra.options.map((o) => ({ mode: o.mode, dateStr: o.dateStr, label: o.label, complete: o.complete }))).toEqual([
      { mode: 'complete', dateStr: '2026-12-01', label: 'Dec 1 · Full', complete: true },
      { mode: 'prev', dateStr: '2026-11-30', label: 'Nov 30 · Full', complete: true },
    ]);

    // Healthy NOAA-21: partial today + complete yesterday
    const noaa21 = resolveProbedGibsDailyOptions([
      { dateStr: '2026-12-21', ok: true, bytes: 6805 },
      { dateStr: '2026-12-20', ok: true, bytes: 16341 },
      { dateStr: '2026-12-19', ok: true, bytes: 16500 },
    ], now);
    expect(noaa21).toMatchObject({ defaultMode: 'complete', delayed: false });
    expect(noaa21.options.map((o) => ({ mode: o.mode, dateStr: o.dateStr, label: o.label, complete: o.complete }))).toEqual([
      { mode: 'partial', dateStr: '2026-12-21', label: 'Today UTC · ~41%', complete: false },
      { mode: 'complete', dateStr: '2026-12-20', label: 'Yesterday · Full', complete: true },
    ]);

    // All 404 or all blank tiles return null
    expect(resolveProbedGibsDailyOptions([
      { dateStr: '2026-12-21', ok: false, bytes: 0 },
      { dateStr: '2026-12-20', ok: true, bytes: 1835 },
    ], now)).toBeNull();
  });

  it('enables date toggle on Sentinel-3 OLCI daily globe overlays and resolves EUMETSAT TIME params', () => {
    const s3a = resolveImagerySpec({ norad: 41335, name: 'SENTINEL-3A', kind: 'SAT' });
    const s3b = resolveImagerySpec({ norad: 43437, name: 'SENTINEL-3B', kind: 'SAT' });
    expect(s3a?.globeOverlay?.supportsDateToggle).toBe(true);
    expect(s3b?.globeOverlay?.supportsDateToggle).toBe(true);

    const afternoon = Date.UTC(2026, 11, 21, 12, 30, 0);
    // Complete day uses bare YYYY-MM-DD (never T23:59:59Z)
    expect(resolveEumetsatDailyTime('complete', '2026-12-21T08:19:00Z', afternoon)).toMatchObject({
      mode: 'complete',
      dateStr: '2026-12-20',
      timeParam: '2026-12-20',
      displayTime: '2026-12-20',
      complete: true,
    });
    // Partial day with matching latestIso keeps exact ISO timestamp
    expect(resolveEumetsatDailyTime('partial', '2026-12-21T08:19:00Z', afternoon)).toMatchObject({
      mode: 'partial',
      dateStr: '2026-12-21',
      timeParam: '2026-12-21T08:19:00Z',
      displayTime: '2026-12-21 08:19 UTC',
      complete: false,
    });
    // Partial day without latestIso falls back to bare date
    expect(resolveEumetsatDailyTime('partial', '', afternoon)).toMatchObject({
      mode: 'partial',
      dateStr: '2026-12-21',
      timeParam: '2026-12-21',
      complete: false,
    });
    // Complete day clamps when latestIso is older
    expect(resolveEumetsatDailyTime('complete', '2026-12-18T12:00:00Z', afternoon)).toMatchObject({
      mode: 'complete',
      dateStr: '2026-12-18',
      timeParam: '2026-12-18',
      complete: true,
    });
    // Pre-04:00 UTC rollover shifts complete to 2 days ago and partial to yesterday
    const earlyUtc = Date.UTC(2026, 11, 21, 2, 0, 0);
    expect(resolveEumetsatDailyTime('complete', '2026-12-20T22:00:00Z', earlyUtc)).toMatchObject({
      mode: 'complete',
      dateStr: '2026-12-19',
      timeParam: '2026-12-19',
    });
    expect(resolveEumetsatDailyTime('partial', '2026-12-20T22:00:00Z', earlyUtc)).toMatchObject({
      mode: 'partial',
      dateStr: '2026-12-20',
      timeParam: '2026-12-20T22:00:00Z',
    });
  });

  it('enables multi-granule swath draping and curved Coons patches for Sentinel-3 OLCI', () => {
    const s3a = resolveImagerySpec({ norad: 41335, name: 'SENTINEL-3A', kind: 'SAT' });
    const s3b = resolveImagerySpec({ norad: 43437, name: 'SENTINEL-3B', kind: 'SAT' });
    expect(s3a?.supportsSwathDrape).toBe(true);
    expect(s3b?.supportsSwathDrape).toBe(true);

    const makePoly = (ring, orbit = 'descending', id = 'x') => ({
      id,
      type: 'Feature',
      properties: { 'sat:orbit_state': orbit, platform: 'sentinel-3b', datetime: '2026-12-21T11:10:29Z' },
      geometry: { type: 'Polygon', coordinates: [ring] },
      assets: { thumbnail: { href: 'https://zipper.creodias.eu/odata/v1/Assets(1)/$value' } },
      bbox: [
        Math.min(...ring.map((p) => p[0])),
        Math.min(...ring.map((p) => p[1])),
        Math.max(...ring.map((p) => p[0])),
        Math.max(...ring.map((p) => p[1])),
      ],
    });

    // Adjacent mid-latitude Sentinel-3B granules over West Africa (11:10 & 11:13)
    const p1110 = extractOlciPatch(makePoly([
      [-24.249, 20.929], [-11.984, 18.500], [-9.032, 29.057], [-22.406, 31.455], [-24.249, 20.929],
    ], 'descending', '1110'));
    const p1113 = extractOlciPatch(makePoly([
      [-26.255, 10.394], [-14.573, 7.896], [-11.985, 18.497], [-24.250, 20.927], [-26.255, 10.394],
    ], 'descending', '1113'));
    expect(p1110).not.toBeNull();
    expect(p1113).not.toBeNull();
    expect(Math.hypot(p1110.bl[0] - p1113.tl[0], p1110.bl[1] - p1113.tl[1])).toBeLessThan(0.01);
    expect(Math.hypot(p1110.br[0] - p1113.tr[0], p1110.br[1] - p1113.tr[1])).toBeLessThan(0.01);

    // High-latitude curved granules across the South Pole (11:40, 11:43 desc, 11:46 asc)
    const p1140 = extractOlciPatch(makePoly([
      [-107.35, -72.49], [-101.45, -79.80], [-91.65, -83.92], [-60.62, -80.50],
      [-47.33, -75.89], [-64.68, -72.82], [-77.29, -68.23], [-90.72, -70.98], [-107.35, -72.49],
    ], 'descending', '1140'));
    const p1143 = extractOlciPatch(makePoly([
      [-141.85, -70.84], [-154.40, -76.71], [-172.19, -80.21], [-160.78, -82.22],
      [-142.87, -83.77], [-91.67, -83.92], [-101.46, -79.80], [-107.36, -72.49], [-125.39, -72.44], [-141.85, -70.84],
    ], 'descending', '1143'));
    const p1146 = extractOlciPatch(makePoly([
      [-148.29, -69.68], [-162.04, -75.11], [-179.10, -78.16], [-172.20, -80.21],
      [-161.96, -78.59], [-150.03, -75.18], [-141.85, -70.83], [-148.29, -69.68],
    ], 'ascending', '1146'));
    expect(p1140).not.toBeNull();
    expect(p1143).not.toBeNull();
    expect(p1146).not.toBeNull();
    // Shared seams stay seamless across high-latitude curvature and desc -> asc pole crossing
    expect(Math.hypot(p1140.bl[0] - p1143.tl[0], p1140.bl[1] - p1143.tl[1])).toBeLessThan(0.03);
    expect(Math.hypot(p1140.br[0] - p1143.tr[0], p1140.br[1] - p1143.tr[1])).toBeLessThan(0.03);
    expect(Math.hypot(p1143.bl[0] - p1146.tl[0], p1143.bl[1] - p1146.tl[1])).toBeLessThan(0.03);
    expect(Math.hypot(p1143.br[0] - p1146.tr[0], p1143.br[1] - p1146.tr[1])).toBeLessThan(0.03);

    // Coons patch hits all 4 corners and follows intermediate top-edge vertices
    expect(evalCoonsPatch(p1143, 0, 0)).toEqual(p1143.tl);
    expect(evalCoonsPatch(p1143, 1, 0)).toEqual(p1143.tr);
    expect(evalCoonsPatch(p1143, 1, 1)).toEqual(p1143.br);
    expect(evalCoonsPatch(p1143, 0, 1)).toEqual(p1143.bl);
    expect(p1143.topEdge.length).toBeGreaterThan(2);

    // Antimeridian-crossing MultiPolygons (S3A 12:22 desc + 12:25 asc)
    const f1222 = {
      id: '1222',
      type: 'Feature',
      properties: { 'sat:orbit_state': 'descending', platform: 'sentinel-3a', datetime: '2026-12-21T12:22:08Z' },
      geometry: {
        type: 'MultiPolygon',
        coordinates: [
          [[
            [-180.00, -80.57], [-152.59, -83.77], [-101.38, -83.91], [-111.21, -79.80],
            [-114.45, -76.78], [-117.13, -72.49], [-135.17, -72.44], [-151.63, -70.84], [-162.61, -76.22], [-180.00, -80.57],
          ]],
          [[
            [180.00, -80.57], [180.00, -79.96], [178.03, -80.22], [180.00, -80.57],
          ]],
        ],
      },
      assets: { thumbnail: { href: 'https://zipper.creodias.eu/odata/v1/Assets(2)/$value' } },
      bbox: [-180, -84.43, 180, -70.84],
    };
    const f1225 = {
      id: '1225',
      type: 'Feature',
      properties: { 'sat:orbit_state': 'ascending', platform: 'sentinel-3a', datetime: '2026-12-21T12:25:08Z' },
      geometry: {
        type: 'MultiPolygon',
        coordinates: [
          [[
            [-180.00, -79.96], [-162.62, -76.22], [-151.64, -70.84], [-158.17, -69.66],
            [-167.32, -73.71], [-180.00, -76.84], [-180.00, -79.96],
          ]],
          [[
            [180.00, -79.96], [180.00, -76.84], [178.32, -77.13], [176.02, -77.49],
            [173.59, -77.83], [171.02, -78.14], [178.02, -80.22], [180.00, -79.96],
          ]],
        ],
      },
      assets: { thumbnail: { href: 'https://zipper.creodias.eu/odata/v1/Assets(3)/$value' } },
      bbox: [-180, -80.22, 180, -69.66],
    };
    const ring1222 = unwrapAntimeridianMultiPolygon(f1222.geometry);
    const ring1225 = unwrapAntimeridianMultiPolygon(f1225.geometry);
    expect(ring1222).not.toBeNull();
    expect(ring1225).not.toBeNull();
    expect(Math.min(...ring1225.map((p) => p[0]))).toBeLessThan(-180);

    const n1219 = normalizeStacItem(makePoly([
      [-117.12, -72.49], [-111.19, -79.80], [-101.36, -83.91], [-70.38, -80.48],
      [-57.11, -75.88], [-74.48, -72.81], [-87.07, -68.22], [-100.49, -70.98], [-117.12, -72.49],
    ], 'descending', '1219'), 'cdse-s3');
    const n1222 = normalizeStacItem(f1222, 'cdse-s3');
    const n1225 = normalizeStacItem(f1225, 'cdse-s3');
    expect(n1222?.unwrappedBbox).toBeTruthy();
    expect(n1225?.unwrappedBbox).toBeTruthy();
    alignOlciBurstPatches([n1219, n1222, n1225]);
    expect(Math.hypot(n1219.swathPatch.bl[0] - n1222.swathPatch.tl[0], n1219.swathPatch.bl[1] - n1222.swathPatch.tl[1])).toBeLessThan(0.03);
    expect(Math.hypot(n1222.swathPatch.bl[0] - n1225.swathPatch.tl[0], n1222.swathPatch.bl[1] - n1225.swathPatch.tl[1])).toBeLessThan(0.03);
    expect(Math.hypot(n1222.swathPatch.br[0] - n1225.swathPatch.tr[0], n1222.swathPatch.br[1] - n1225.swathPatch.tr[1])).toBeLessThan(0.03);

    const clusters = clusterScenesForDrape([n1219, n1222, n1225], { maxSpanLon: 150, maxGroundSpanLon: 40 });
    expect(clusters.length).toBe(1);
    expect(clusters[0].scenes.length).toBe(3);
  });

  it('formats relative age strings cleanly', () => {
    const now = Date.UTC(2026, 11, 1, 12, 0, 0);
    expect(formatRelativeAge(now - 30_000, now)).toBe('just now');
    expect(formatRelativeAge(now - 5 * 60_000, now)).toBe('~5 min ago');
    expect(formatRelativeAge(now - 3.2 * 3_600_000, now)).toBe('3.2 h ago');
    expect(formatRelativeAge(now - 2 * 86_400_000, now)).toBe('2 d ago');
    expect(formatRelativeAge('not-a-date', now)).toBe('');
  });

  it('formats explicit UTC capture dates and times', () => {
    expect(formatCaptureTime('2026-12-01T13:35:39Z')).toBe('2026-12-01 13:35 UTC');
    expect(formatCaptureTime('2026-12-01T13:35:39Z', { dateOnly: true })).toBe('2026-12-01');
    expect(formatCaptureTime('bad')).toBe('');
  });

  it('parses EUMETSAT WMS GetCapabilities layer default timestamps', () => {
    const sampleXml = `
      <Layer>
        <Name>mtg_fd:rgb_geocolour</Name>
        <Dimension name="time" units="ISO8601" default="2026-12-01T13:30:00Z">2024/2026/PT10M</Dimension>
      </Layer>
      <Layer>
        <Name>msg_fes:rgb_naturalenhncd</Name>
        <Dimension default="2026-12-01T13:15:00Z" name="time" units="ISO8601">2020/2026/PT15M</Dimension>
      </Layer>
      <Layer>
        <Name>no_time_layer</Name>
      </Layer>
    `;
    expect(parseEumetsatLayerTimes(sampleXml)).toEqual({
      'mtg_fd:rgb_geocolour': '2026-12-01T13:30:00Z',
      'msg_fes:rgb_naturalenhncd': '2026-12-01T13:15:00Z',
    });
  });
});

describe('computeSubSatBbox', () => {
  it('centers around mid-latitude points', () => {
    expect(computeSubSatBbox(10, 20, 30)).toEqual([-20, -10, 40, 50]);
  });

  it('clamps near poles without shrinking span excessively', () => {
    const [s, w, n, e] = computeSubSatBbox(75, 10, 30);
    expect(n).toBe(82);
    expect(s).toBe(22);
    expect(w).toBe(-20);
    expect(e).toBe(40);
  });

  it('shifts inward near +/-180 deg dateline so west < east', () => {
    const [s, w, n, e] = computeSubSatBbox(0, 175, 35);
    expect(s).toBe(-35);
    expect(n).toBe(35);
    expect(e).toBe(179);
    expect(w).toBeLessThan(e);
    expect(w).toBe(109);
  });
});

describe('imagery URL builders', () => {
  it('builds EPSG:3857 GIBS WMTS template URLs', () => {
    const u = gibsWmtsUrl('MODIS_Terra_CorrectedReflectance_TrueColor', '2026-11-30', 'GoogleMapsCompatible_Level9', 'jpg');
    expect(u).toBe('https://gibs.earthdata.nasa.gov/wmts/epsg3857/best/MODIS_Terra_CorrectedReflectance_TrueColor/default/2026-11-30/GoogleMapsCompatible_Level9/{z}/{y}/{x}.jpg');
  });

  it('builds GIBS WMS 1.3.0 preview URLs with optional TIME', () => {
    const u1 = gibsWmsPreviewUrl('MODIS_Terra_CorrectedReflectance_TrueColor', '2026-11-30', [-78, -180, 78, 180], 640, 320, 'image/jpeg');
    expect(u1).toContain('VERSION=1.3.0');
    expect(u1).toContain('BBOX=-78,-180,78,180');
    expect(u1).toContain('&TIME=2026-11-30');

    const u2 = gibsWmsPreviewUrl('Himawari_AHI_Band3_Red_Visible_1km', 'default', [-60, 80, 60, 200], 600, 600, 'image/png');
    expect(u2).not.toContain('&TIME=');
  });

  it('builds EUMETSAT WMS, NOAA STAR, and MPC S2 / Landsat preview & tile URLs', () => {
    expect(eumetsatWmsPreviewUrl('mtg_fd:rgb_geocolour', [-72, -72, 72, 72], 640, 640))
      .toContain('layers=mtg_fd%3Argb_geocolour');
    expect(noaaStarFullDiskUrl('GOES19', 1808))
      .toBe('https://cdn.star.nesdis.noaa.gov/GOES19/ABI/FD/GEOCOLOR/1808x1808.jpg');
    expect(mpcS2PreviewUrl('S2C_MSIL2A_20261201', 400))
      .toContain('/item/preview.webp?collection=sentinel-2-l2a&item=S2C_MSIL2A_20261201&assets=visual');
    expect(mpcS2TileUrl('S2C_MSIL2A_20261201'))
      .toContain('/tiles/WebMercatorQuad/{z}/{x}/{y}@1x.webp?collection=sentinel-2-l2a');
    expect(mpcMosaicTileUrl('pc1.abc', 'sentinel-2-l2a'))
      .toBe('https://planetarycomputer.microsoft.com/api/data/v1/mosaic/pc1.abc/tiles/WebMercatorQuad/{z}/{x}/{y}@1x.webp?collection=sentinel-2-l2a&assets=visual&asset_bidx=visual%7C1,2,3&nodata=0');
    expect(mpcLandsatPreviewUrl('LC09_L2SR_077113_20261129_02_T2', 400))
      .toContain('/item/preview.webp?collection=landsat-c2-l2&item=LC09_L2SR_077113_20261129_02_T2');
    expect(mpcLandsatTileUrl('LC09_L2SR_077113_20261129_02_T2'))
      .toContain('/tiles/WebMercatorQuad/{z}/{x}/{y}@1x.webp?collection=landsat-c2-l2');
    expect(withCacheBust('https://example.com/a.jpg', 0)).toBe('https://example.com/a.jpg');
    expect(withCacheBust('https://example.com/a.jpg', 12345)).toBe('https://example.com/a.jpg?_t=12345');
    expect(withCacheBust('https://example.com/wms?layers=x', 12345)).toBe('https://example.com/wms?layers=x&_t=12345');
  });
});

describe('normalizeStacItem', () => {
  it('normalizes Planetary Computer Sentinel-2 features with preview, lightbox, and native XYZ tile URL', () => {
    const item = normalizeStacItem({
      id: 'S2C_MSIL2A_20261201T045811_R133_T43HGB_20261201T070708',
      bbox: [75.0, 32.0, 76.2, 33.0],
      properties: {
        datetime: '2026-12-01T04:58:11Z',
        platform: 'Sentinel-2C',
        'eo:cloud_cover': 1.46,
        's2:nodata_pixel_percentage': 0.45,
      },
      assets: {},
    }, 'mpc-s2');

    expect(item?.thumbUrl).toContain('preview.webp');
    expect(item?.thumbUrl).toContain('width=160&height=160');
    expect(item?.previewUrl).toContain('preview.webp');
    expect(item?.previewUrl).toContain('width=400&height=400');
    expect(item?.fullUrl).toContain('width=1024&height=1024');
    expect(item?.tileUrl).toContain('/tiles/WebMercatorQuad/{z}/{x}/{y}@1x.webp?collection=sentinel-2-l2a');
    expect(item?.tileCode).toBe('43HGB');
    expect(item?.noDataPct).toBe(0.45);
    expect(item?.cloudCover).toBe(1.46);
    expect(item?.sourceLabel).toBe('Planetary Computer');
  });

  it('normalizes EarthSearch Sentinel-2 features', () => {
    const item = normalizeStacItem({
      id: 'S2B_36UXA_20261201_0_L2A',
      bbox: [34.5, 50.3, 35.9, 50.5],
      properties: {
        datetime: '2026-12-01T08:46:14Z',
        platform: 'sentinel-2b',
        'eo:cloud_cover': 5.4,
      },
      assets: {
        thumbnail: { href: 'https://sentinel-cogs.s3.us-west-2.amazonaws.com/preview.jpg' },
      },
    }, 'earthsearch-s2');

    expect(item).toEqual({
      id: 'S2B_36UXA_20261201_0_L2A',
      datetime: '2026-12-01T08:46:14Z',
      platform: 'sentinel-2b',
      cloudCover: 5.4,
      noDataPct: null,
      tileCode: '36UXA',
      bbox: [34.5, 50.3, 35.9, 50.5],
      centerLon: 35.2,
      centerLat: 50.4,
      thumbUrl: 'https://sentinel-cogs.s3.us-west-2.amazonaws.com/preview.jpg',
      previewUrl: 'https://sentinel-cogs.s3.us-west-2.amazonaws.com/preview.jpg',
      fullUrl: 'https://sentinel-cogs.s3.us-west-2.amazonaws.com/preview.jpg',
      tileUrl: '',
      sourceLabel: 'Element84 EarthSearch',
    });
  });

  it('normalizes Planetary Computer Landsat features via preview API URL and tile URL', () => {
    const item = normalizeStacItem({
      id: 'LC09_L2SR_077113_20261129_02_T2',
      bbox: [-100, 30, -98, 32],
      properties: {
        datetime: '2026-11-29T22:41:41Z',
        platform: 'landsat-9',
        'eo:cloud_cover': 0.01,
      },
      assets: {},
    }, 'mpc-landsat');

    expect(item?.previewUrl).toContain('planetarycomputer.microsoft.com/api/data/v1/item/preview.webp');
    expect(item?.previewUrl).toContain('width=400&height=400');
    expect(item?.fullUrl).toContain('width=1024&height=1024');
    expect(item?.tileUrl).toContain('/tiles/WebMercatorQuad/{z}/{x}/{y}@1x.webp?collection=landsat-c2-l2');
    expect(item?.noDataPct).toBeNull();
    expect(item?.cloudCover).toBe(0.01);
    expect(item?.sourceLabel).toBe('Planetary Computer');
  });

  it('normalizes CDSE Sentinel-1 and Sentinel-3 features without cloud cover', () => {
    const s1 = normalizeStacItem({
      id: 'S1C_IW_GRDH',
      bbox: [91.5, 38.7, 94.9, 40.6],
      properties: { datetime: '2026-11-30T23:50:43Z', platform: 'sentinel-1c' },
      assets: { thumbnail: { href: 'https://datahub.creodias.eu/odata/v1/Assets(123)/$value' } },
    }, 'cdse-s1');

    expect(s1?.cloudCover).toBeNull();
    expect(s1?.sourceLabel).toBe('Copernicus CDSE');
    expect(s1?.previewUrl).toBe('https://zipper.creodias.eu/odata/v1/Assets(123)/$value');
  });

  it('rejects invalid bboxes, non-HTTPS thumbnails, or missing assets', () => {
    expect(normalizeStacItem(null, 'earthsearch-s2')).toBeNull();
    expect(normalizeStacItem({
      id: 'BAD_BBOX',
      bbox: [10, 20, 5, 30],
      assets: { thumbnail: { href: 'https://example.com/a.jpg' } },
    }, 'earthsearch-s2')).toBeNull();
    expect(normalizeStacItem({
      id: 'S3_BBOX',
      bbox: [10, 20, 12, 22],
      assets: { thumbnail: { href: 's3://bucket/a.jpg' } },
    }, 'earthsearch-s2')).toBeNull();
    expect(normalizeStacItem({
      id: 'NO_ASSET',
      bbox: [10, 20, 12, 22],
      assets: {},
    }, 'cdse-s3')).toBeNull();
  });
});

describe('unionBboxes and filterLatestBurst', () => {
  it('computes the union bbox across multiple tiles clamped to globe limits', () => {
    expect(unionBboxes([
      { bbox: [73.0, -35.0, 74.5, -34.0] },
      { bbox: [74.0, -36.5, 75.8, -33.0] },
    ])).toEqual([73.0, -36.5, 75.8, -33.0]);
    expect(unionBboxes([])).toBeNull();
  });

  it('keeps all granules within the latest pass burst window', () => {
    const items = [
      { id: 'g1', datetime: '2026-12-01T10:05:00Z' },
      { id: 'g2', datetime: '2026-12-01T10:02:00Z' },
      { id: 'g3', datetime: '2026-12-01T09:57:00Z' },
      { id: 'old', datetime: '2026-12-01T08:20:00Z' },
    ];
    expect(filterLatestBurst(items, 10 * 60_000).map((x) => x.id)).toEqual(['g1', 'g2', 'g3']);
    expect(filterLatestBurst([])).toEqual([]);
  });

  it('picks the clearest non-sliver scene as default hero and respects focusSceneId', () => {
    const scenes = [
      { id: 'sliver-clear', noDataPct: 92, cloudCover: 0 },
      { id: 'full-cloudy', noDataPct: 5, cloudCover: 40 },
      { id: 'full-clear', noDataPct: 10, cloudCover: 8 },
      { id: 'edge-clear', noDataPct: 55, cloudCover: 1 },
    ];
    expect(pickDefaultSceneIndex(scenes)).toBe(2);
    expect(pickDefaultSceneIndex(scenes, 'full-cloudy')).toBe(1);
    expect(pickDefaultSceneIndex(scenes, 'missing')).toBe(2);
    expect(pickDefaultSceneIndex([
      { id: 's1', noDataPct: 80, cloudCover: 20 },
      { id: 's2', noDataPct: 70, cloudCover: 5 },
    ])).toBe(1);
    expect(pickDefaultSceneIndex([
      { id: 'no-cloud-1', noDataPct: 0, cloudCover: null },
      { id: 'no-cloud-2', noDataPct: 10, cloudCover: null },
    ])).toBe(0);
    expect(pickDefaultSceneIndex([])).toBe(0);
  });
});

describe('spatial pruning and overview canvas helpers', () => {
  it('checks whether a tile bbox overlaps any scene bbox', () => {
    const scenes = [
      [10.0, 20.0, 11.0, 21.0],
      [11.0, 21.0, 12.0, 22.0],
    ];
    expect(bboxIntersectsAny([10.5, 20.5, 10.9, 20.9], scenes)).toBe(true);
    expect(bboxIntersectsAny([11.8, 21.8, 12.5, 22.5], scenes)).toBe(true);
    // Disjoint empty corner outside diagonal swath
    expect(bboxIntersectsAny([11.2, 20.1, 11.9, 20.8], scenes)).toBe(false);
    // Touching edge only (zero-area intersection) returns false
    expect(bboxIntersectsAny([9.0, 20.0, 10.0, 21.0], scenes)).toBe(false);
    // Invalid or empty inputs
    expect(bboxIntersectsAny([10, 20, 11, 21], [])).toBe(false);
    expect(bboxIntersectsAny(null, scenes)).toBe(false);
  });

  it('computes ground-aspect overview canvas dimensions with clamping', () => {
    // Tall swath near equator (4 deg wide x 12 deg tall => ~1:3 aspect)
    expect(computeOverviewCanvasSize([0, -6, 4, 6], 1500, 256)).toEqual({
      width: 500,
      height: 1500,
    });
    // Wide equatorial swath (12 deg wide x 4 deg tall => ~3:1 aspect)
    expect(computeOverviewCanvasSize([0, -2, 12, 2], 1500, 256)).toEqual({
      width: 1500,
      height: 500,
    });
    // High-latitude swath (60 deg: cos(60)=0.5 narrows width)
    const highLat = computeOverviewCanvasSize([0, 58, 8, 62], 1200, 256);
    expect(highLat.width).toBe(1200);
    expect(highLat.height).toBe(1200);
    // Very narrow tall swath clamps smaller edge to minDim
    expect(computeOverviewCanvasSize([0, 0, 1, 20], 1536, 256)).toEqual({
      width: 256,
      height: 1536,
    });
  });

  it('projects scene bboxes linearly onto the overview canvas rectangle', () => {
    const union = [10, 20, 14, 28]; // spanLon = 4, spanLat = 8
    // Top-left corner (north = 28, west = 10) maps to y = 0, x = 0
    expect(projectBboxToCanvasRect([10, 26, 11, 28], union, 400, 800)).toEqual({
      x: 0,
      y: 0,
      width: 100,
      height: 200,
    });
    // Bottom-right scene (south = 20, east = 14)
    expect(projectBboxToCanvasRect([12, 20, 14, 22], union, 400, 800)).toEqual({
      x: 200,
      y: 600,
      width: 200,
      height: 200,
    });
  });

  it('extracts grid:code MGRS tile codes on EarthSearch Sentinel-2 items', () => {
    const item = normalizeStacItem({
      id: 'S2C_6VUJ_20261201_0_L2A',
      bbox: [-144, 60, -142, 61],
      properties: {
        datetime: '2026-12-01T21:19:17Z',
        platform: 'sentinel-2c',
        'grid:code': 'MGRS-10SFG',
      },
      assets: { thumbnail: { href: 'https://sentinel-cogs.s3.us-west-2.amazonaws.com/preview.jpg' } },
    }, 'earthsearch-s2');
    expect(item?.tileCode).toBe('10SFG');
  });

  it('builds preflight-free STAC GET search URLs', () => {
    const url = stacGetSearchUrl('https://planetarycomputer.microsoft.com/api/stac/v1/search', {
      collections: ['sentinel-2-l2a'],
      limit: 200,
      sortby: '-properties.datetime',
      datetime: '2026-12-01T13:12:41.025000Z',
      query: { platform: { eq: 'Sentinel-2C' } },
      fields: '-assets,+id',
    });
    const parsed = new URL(url);
    expect(parsed.origin + parsed.pathname).toBe('https://planetarycomputer.microsoft.com/api/stac/v1/search');
    expect(parsed.searchParams.get('collections')).toBe('sentinel-2-l2a');
    expect(parsed.searchParams.get('limit')).toBe('200');
    expect(parsed.searchParams.get('sortby')).toBe('-properties.datetime');
    expect(parsed.searchParams.get('datetime')).toBe('2026-12-01T13:12:41.025000Z');
    expect(JSON.parse(parsed.searchParams.get('query'))).toEqual({ platform: { eq: 'Sentinel-2C' } });
    expect(parsed.searchParams.get('fields')).toBe('-assets,+id');
  });
});

describe('SSEC RealEarth live GEO helpers', () => {
  it('parses YYYYMMDD.HHMMSS tokens into date/time parts and UTC ISO strings', () => {
    expect(parseRealEarthTimestamp('20261202.131021')).toEqual({
      token: '20261202.131021',
      datePart: '20261202',
      timePart: '131021',
      iso: '2026-12-02T13:10:21Z',
    });
    expect(parseRealEarthTimestamp('2026-12-02')).toBeNull();
    expect(parseRealEarthTimestamp('20261399.999999')).toBeNull();
    expect(parseRealEarthTimestamp(null)).toBeNull();
  });

  it('builds RealEarth times, XYZ tile, and preview URLs', () => {
    expect(realEarthTimesUrl('G19-ABI-FD-geo-color'))
      .toBe('https://realearth.ssec.wisc.edu/api/times?products=G19-ABI-FD-geo-color');
    const ts = parseRealEarthTimestamp('20261202.131021');
    expect(realEarthTileUrl('G19-ABI-FD-geo-color', ts))
      .toBe('https://realearth.ssec.wisc.edu/tiles/G19-ABI-FD-geo-color/20261202/131021/{z}/{x}/{y}.png');
    expect(realEarthTileUrl('G19-ABI-FD-geo-color'))
      .toBe('https://realearth.ssec.wisc.edu/tiles/G19-ABI-FD-geo-color/{z}/{x}/{y}.png');
    expect(realEarthPreviewUrl('HIMAWARI-B03', 0, 140, 2, 600, 600))
      .toBe('https://realearth.ssec.wisc.edu/api/image?products=HIMAWARI-B03&center=0,140&zoom=2&width=600&height=600');
  });
});

describe('Meteosat EPSG:3857 and day/night variant helpers', () => {
  it('converts EPSG:4326 bboxes into WebMercator EPSG:3857 meters with clamping', () => {
    const m = lonLatBboxToMercator3857([-72, -72, 72, 72]);
    expect(m[0]).toBe(-8015003);
    expect(m[2]).toBe(8015003);
    expect(m[1]).toBe(-11753185);
    expect(m[3]).toBe(11753185);

    const clamped = lonLatBboxToMercator3857([-90, -180, 90, 180]);
    expect(clamped[0]).toBe(-20037508);
    expect(clamped[2]).toBe(20037508);
    expect(clamped[1]).toBeLessThan(0);
    expect(clamped[3]).toBeGreaterThan(0);
  });

  it('builds EUMETSAT WMS 1.1.1 EPSG:3857 preview URLs with optional time', () => {
    const plain = eumetsatWmsPreviewUrl('msg_iodc:rgb_naturalenhncd', [-72, -30, 72, 115], 640, 640);
    expect(plain).toContain('version=1.1.1');
    expect(plain).toContain('srs=EPSG:3857');
    expect(plain).not.toContain('&time=');

    const timed = eumetsatWmsPreviewUrl('mtg_fd:rgb_geocolour', [-72, -72, 72, 72], 640, 640, '2026-12-02T13:30:00Z');
    expect(timed).toContain('&time=2026-12-02T13%3A30%3A00Z');
  });

  it('picks Clean IR at local night and daytime True Color / Natural RGB during local day', () => {
    const byId = (id) => IMAGERY_SPECS.find((s) => s.id === id);
    const him = byId('himawari');
    const mtg = byId('meteosat-mtg');
    const msg0 = byId('meteosat-msg-0');
    const iodc = byId('meteosat-iodc');

    // 14:00 UTC -> ~23:20 solar at 140°E (Himawari night -> Clean IR index 1)
    expect(defaultGeoVariantIndex(him, Date.UTC(2026, 11, 2, 14, 0, 0))).toBe(1);
    // 03:00 UTC -> ~12:20 solar at 140°E (Himawari day -> True Color index 0)
    expect(defaultGeoVariantIndex(him, Date.UTC(2026, 11, 2, 3, 0, 0))).toBe(0);

    // 11:30 UTC -> afternoon at 0°E and 45.5°E (Meteosat-11/9 Natural RGB index 0)
    expect(defaultGeoVariantIndex(msg0, Date.UTC(2026, 11, 2, 11, 30, 0))).toBe(0);
    expect(defaultGeoVariantIndex(iodc, Date.UTC(2026, 11, 2, 11, 30, 0))).toBe(0);
    // 22:00 UTC -> night at 0°E and 45.5°E (Meteosat-11/9 IR 10.8μm index 1)
    expect(defaultGeoVariantIndex(msg0, Date.UTC(2026, 11, 2, 22, 0, 0))).toBe(1);
    expect(defaultGeoVariantIndex(iodc, Date.UTC(2026, 11, 2, 22, 0, 0))).toBe(1);

    // Meteosat-12 GeoColor supports both day and night, so always defaults to 0
    expect(defaultGeoVariantIndex(mtg, Date.UTC(2026, 11, 2, 22, 0, 0))).toBe(0);
    expect(byId('meteosat-mtg')?.globeRect).toBeDefined();
    expect(byId('meteosat-msg-0')?.globeRect).toBeDefined();
    expect(byId('meteosat-iodc')?.globeRect).toBeDefined();
  });
});

describe('Sentinel-1 SAR quad geometry and swath clustering helpers', () => {
  const descFeature = {
    id: 'S1C_EW_GRDM_1SDH_20261209T082722',
    bbox: [-30.13, 71.69, -13.12, 76.26],
    geometry: {
      type: 'Polygon',
      coordinates: [[
        [-18.27, 71.69], // P0 EndNear (SE)
        [-13.12, 75.03], // P1 StartNear (NE)
        [-27.52, 76.26], // P2 StartFar (NW)
        [-30.13, 72.72], // P3 EndFar (SW)
        [-18.27, 71.69],
      ]],
    },
    properties: {
      datetime: '2026-12-09T08:27:22Z',
      platform: 'sentinel-1c',
      'sat:orbit_state': 'descending',
      'sar:instrument_mode': 'EW',
    },
    assets: { thumbnail: { href: 'https://datahub.creodias.eu/odata/v1/Assets(1)/$value' } },
  };

  const ascFeature = {
    id: 'S1D_IW_GRDH_1SDV_20261209T084644',
    bbox: [142.37, -5.85, 144.88, -4.18],
    geometry: {
      type: 'Polygon',
      coordinates: [[
        [142.37, -4.67], // P0 EndNear (NW)
        [142.65, -5.85], // P1 StartNear (SW)
        [144.88, -5.35], // P2 StartFar (SE)
        [144.59, -4.18], // P3 EndFar (NE)
        [142.37, -4.67],
      ]],
    },
    properties: {
      datetime: '2026-12-09T08:46:44Z',
      platform: 'sentinel-1d',
      'sat:orbit_state': 'ascending',
      'sar:instrument_mode': 'IW',
    },
    assets: { thumbnail: { href: 'https://datahub.creodias.eu/odata/v1/Assets(2)/$value' } },
  };

  it('extracts descending and ascending SAR image corner quads cleanly', () => {
    expect(extractSarQuad(descFeature)).toEqual({
      tl: [-13.12, 75.03],
      tr: [-27.52, 76.26],
      br: [-30.13, 72.72],
      bl: [-18.27, 71.69],
    });
    expect(extractSarQuad(ascFeature)).toEqual({
      tl: [142.65, -5.85],
      tr: [144.88, -5.35],
      br: [144.59, -4.18],
      bl: [142.37, -4.67],
    });
    expect(extractSarQuad({
      geometry: { type: 'MultiPolygon', coordinates: [[[[170, -70], [180, -70], [180, -72], [170, -72], [170, -70]]]] },
    })).toBeNull();
  });

  it('extracts non-wrapping Polygon footprint rings and rejects wrapping ones', () => {
    expect(extractFootprintRing(descFeature)).toHaveLength(4);
    expect(extractFootprintRing({
      geometry: {
        type: 'Polygon',
        coordinates: [[[-179, 70], [179, 70], [179, 72], [-179, 72], [-179, 70]]],
      },
    })).toBeNull();
  });

  it('enriches normalized cdse-s1 items with sarQuad, footprint, orbitState, and ascending flipPreviewY', () => {
    const descItem = normalizeStacItem(descFeature, 'cdse-s1');
    expect(descItem?.orbitState).toBe('descending');
    expect(descItem?.sarMode).toBe('EW');
    expect(descItem?.flipPreviewY).toBeUndefined();
    expect(descItem?.flipPreviewX).toBe(true);
    expect(descItem?.sarQuad?.tl).toEqual([-13.12, 75.03]);
    expect(descItem?.footprint).toHaveLength(4);

    const ascItem = normalizeStacItem(ascFeature, 'cdse-s1');
    expect(ascItem?.orbitState).toBe('ascending');
    expect(ascItem?.sarMode).toBe('IW');
    expect(ascItem?.flipPreviewY).toBe(true);
    expect(ascItem?.flipPreviewX).toBeUndefined();
    expect(ascItem?.sarQuad?.tl).toEqual([142.65, -5.85]);
  });

  it('clusters adjacent granules together while keeping distant clusters and antimeridian wraps separate', () => {
    const clusters = clusterScenesForDrape([
      { id: 'g1', bbox: [-30.1, 71.7, -13.1, 76.3] },
      { id: 'g2', bbox: [-27.5, 75.0, -5.4, 79.8] },
      { id: 'g3', bbox: [-32.0, 68.3, -18.3, 72.7] },
      { id: 'polar-other', bbox: [68.1, 82.2, 117.5, 87.1] },
      { id: 'antimeridian', bbox: [-180, -75.0, 180, -69.5] },
    ]);
    expect(clusters).toHaveLength(2);
    expect(clusters[0].scenes.map((s) => s.id).sort()).toEqual(['g1', 'g2', 'g3']);
    expect(clusters[1].scenes.map((s) => s.id)).toEqual(['polar-other']);
  });
});

describe('effective image resolution labels', () => {
  const byId = (id) => IMAGERY_SPECS.find((s) => s.id === id);

  it('defines non-empty resolution and nativeResLabel for every imagery spec', () => {
    for (const spec of IMAGERY_SPECS) {
      expect(typeof spec.resolution, `${spec.id} resolution`).toBe('string');
      expect(spec.resolution.length, `${spec.id} resolution`).toBeGreaterThan(0);
      expect(typeof spec.nativeResLabel, `${spec.id} nativeResLabel`).toBe('string');
      expect(spec.nativeResLabel.length, `${spec.id} nativeResLabel`).toBeGreaterThan(0);
    }
  });

  it('formats pixel resolutions cleanly in meters and kilometers', () => {
    expect(formatPixelRes(110, 730)).toBe('~150 m/px');
    expect(formatPixelRes(523, 220)).toBe('~2.4 km/px');
    expect(formatPixelRes(3000, 220)).toBe('~14 km/px');
    expect(formatPixelRes(0, 220)).toBe('');
    expect(formatPixelRes(100, 0)).toBe('');
  });

  it('resolves honest effective resolutions across GEO, daily, optical STAC, fallback, and SAR/OLCI', () => {
    expect(resolveResolutionLabel(byId('goes-east'))).toBe('~1 km/px');
    expect(resolveResolutionLabel(byId('himawari'), { variantIdx: 0 })).toBe('~1 km/px');
    expect(resolveResolutionLabel(byId('himawari'), { variantIdx: 1 })).toBe('~2 km/px');
    expect(resolveResolutionLabel(byId('terra'))).toBe('~250 m/px');

    const s2 = byId('sentinel-2c');
    expect(resolveResolutionLabel(s2, { scene: { tileUrl: 'https://example.com/{z}/{x}/{y}' } })).toBe('10 m/px');
    expect(resolveResolutionLabel(s2, { scene: { tileUrl: '' }, widthKm: 110, naturalWidth: 730 })).toBe('~150 m/px overview');
    expect(resolveResolutionLabel(s2, { scene: { tileUrl: 'x' }, hiResBlocked: true })).toBe('~150 m/px overview');

    const s1 = byId('sentinel-1c');
    expect(resolveResolutionLabel(s1, { scene: { tileUrl: '' } })).toBe('~1.5 km/px quicklook');
    expect(resolveResolutionLabel(s1, { scene: { tileUrl: '' }, widthKm: 523, naturalWidth: 220 })).toBe('~2.4 km/px quicklook');

    const s3 = byId('sentinel-3a');
    expect(resolveResolutionLabel(s3, { scene: { tileUrl: '' } })).toBe('~2 km/px quicklook');
    expect(resolveResolutionLabel(s3, { isGlobeOverlay: true })).toBe('~1 km/px');
  });
});

describe('Landsat mosaic, Sentinel-2 platform casing, and global overlay helpers', () => {
  it('uses lowercase platform IDs for Sentinel-2 and enables supportsMosaic for Landsat', () => {
    for (const id of ['sentinel-2a', 'sentinel-2b', 'sentinel-2c']) {
      const spec = IMAGERY_SPECS.find((s) => s.id === id);
      expect(spec?.platform).toBe(id);
    }
    for (const id of ['landsat-8', 'landsat-9']) {
      const spec = IMAGERY_SPECS.find((s) => s.id === id);
      expect(spec?.supportsMosaic).toBe(true);
      expect(spec?.mosaicMinZoom).toBe(8);
    }
  });

  it('builds Landsat C2 L2 mosaic tile URLs with RGB band assets and color formula', () => {
    const url = mpcMosaicTileUrl('pc1.xyz', 'landsat-c2-l2');
    expect(url).toBe('https://planetarycomputer.microsoft.com/api/data/v1/mosaic/pc1.xyz/tiles/WebMercatorQuad/{z}/{x}/{y}@1x.webp?collection=landsat-c2-l2&assets=red&assets=green&assets=blue&color_formula=gamma+RGB+2.7,+saturation+1.5,+sigmoidal+RGB+15+0.55&nodata=0');
  });

  it('builds EPSG:4326-reprojected bbox overview URLs for Sentinel-2 and Landsat and populates overviewUrl', () => {
    expect(mpcS2OverviewUrl('S2C_ITEM', [10, 20, 11, 21], 256))
      .toBe('https://planetarycomputer.microsoft.com/api/data/v1/item/bbox/10.000000,20.000000,11.000000,21.000000/256x256.webp?collection=sentinel-2-l2a&item=S2C_ITEM&assets=visual&asset_bidx=visual%7C1,2,3&nodata=0');
    expect(mpcLandsatOverviewUrl('LC09_ITEM', [137.3, -68.47, 145.08, -65.42], 256))
      .toBe('https://planetarycomputer.microsoft.com/api/data/v1/item/bbox/137.300000,-68.470000,145.080000,-65.420000/256x256.webp?collection=landsat-c2-l2&item=LC09_ITEM&assets=red&assets=green&assets=blue&color_formula=gamma+RGB+2.7,+saturation+1.5,+sigmoidal+RGB+15+0.55&nodata=0');
    expect(mpcS2OverviewUrl('', [10, 20, 11, 21])).toBe('');
    expect(mpcLandsatOverviewUrl('LC09_ITEM', [10, 20])).toBe('');

    const s2 = normalizeStacItem({
      id: 'S2C_MSIL2A_20261225',
      bbox: [10, 20, 11, 21],
      properties: { datetime: '2026-12-25T01:00:00Z', platform: 'sentinel-2c' },
      assets: {},
    }, 'mpc-s2');
    expect(s2?.overviewUrl).toContain('/item/bbox/10.000000,20.000000,11.000000,21.000000/256x256.webp');

    const l9 = normalizeStacItem({
      id: 'LC09_L2SR_085107',
      bbox: [137.3, -68.47, 145.08, -65.42],
      properties: { datetime: '2026-12-23T23:28:47Z', platform: 'landsat-9' },
      assets: {},
    }, 'mpc-landsat');
    expect(l9?.overviewUrl).toContain('/item/bbox/137.300000,-68.470000,145.080000,-65.420000/256x256.webp');

    const es = normalizeStacItem({
      id: 'S2B_36UXA_20261201_0_L2A',
      bbox: [34.5, 50.3, 35.9, 50.5],
      properties: { datetime: '2026-12-01T08:46:14Z', platform: 'sentinel-2b' },
      assets: { thumbnail: { href: 'https://sentinel-cogs.s3.us-west-2.amazonaws.com/preview.jpg' } },
    }, 'earthsearch-s2');
    expect(es?.overviewUrl).toBeUndefined();
  });

  it('generates deduplicated STAC platform casing variants', () => {
    expect(stacPlatformVariants('sentinel-2a')).toEqual(['sentinel-2a', 'Sentinel-2A']);
    expect(stacPlatformVariants('Sentinel-2C')).toEqual(['Sentinel-2C', 'sentinel-2c']);
    expect(stacPlatformVariants('landsat-9')).toEqual(['landsat-9']);
    expect(stacPlatformVariants('')).toEqual([]);
  });

  it('computes exact or padded interval datetime params for MPC mosaic registration', () => {
    expect(mosaicDatetimeParam([])).toBe('');
    expect(mosaicDatetimeParam([
      { datetime: '2026-12-25T01:26:51.025000Z' },
      { datetime: '2026-12-25T01:26:51.025000Z' },
    ])).toBe('2026-12-25T01:26:51.025000Z');
    expect(mosaicDatetimeParam([
      { datetime: '2026-12-10T09:36:21.986Z' },
      { datetime: '2026-12-10T10:05:06.673Z' },
    ])).toBe('2026-12-10T09:36:20.986Z/2026-12-10T10:05:07.673Z');
  });

  it('identifies global imagery overlays cleanly', () => {
    const noaa20 = IMAGERY_SPECS.find((s) => s.id === 'noaa-20');
    const goes = IMAGERY_SPECS.find((s) => s.id === 'goes-east');
    const s3a = IMAGERY_SPECS.find((s) => s.id === 'sentinel-3a');
    const l9 = IMAGERY_SPECS.find((s) => s.id === 'landsat-9');
    expect(isGlobalImageryOverlay(noaa20)).toBe(true);
    expect(isGlobalImageryOverlay(goes)).toBe(false);
    expect(isGlobalImageryOverlay(s3a)).toBe(true);
    expect(isGlobalImageryOverlay(s3a, { scene: { id: 'x' } })).toBe(false);
    expect(isGlobalImageryOverlay(s3a, { mosaicAll: true })).toBe(false);
    expect(isGlobalImageryOverlay(l9)).toBe(false);
    expect(isGlobalImageryOverlay(null)).toBe(false);
  });

  it('builds CDSE Sentinel-2 tile proxy URLs and picks the newest non-sliver datatake', () => {
    expect(cdseS2TileUrl('2026-12-26T08:30:29.024000Z', '/'))
      .toBe('/api/cdse/tile/{z}/{x}/{y}?dt=2026-12-26T08%3A30%3A29.024000Z&v=4');
    expect(cdseS2TileUrl('2026-12-26T08:30:29.024000Z', '/orbital-tracker'))
      .toBe('/orbital-tracker/api/cdse/tile/{z}/{x}/{y}?dt=2026-12-26T08%3A30%3A29.024000Z&v=4');

    const features = [
      { id: 'sliver1', properties: { datetime: '2026-12-26T08:30:29Z', statistics: { nodata: 92 } } },
      { id: 'sliver2', properties: { datetime: '2026-12-26T08:30:29Z', statistics: { nodata: 81 } } },
      { id: 'full1', properties: { datetime: '2026-12-26T07:52:39Z', statistics: { nodata: 12 } } },
      { id: 'edge1', properties: { datetime: '2026-12-26T07:52:39Z', statistics: { nodata: 88 } } },
    ];
    expect(selectBestCdseS2Datatake(features).map((f) => f.id)).toEqual(['full1', 'edge1']);
    expect(selectBestCdseS2Datatake(features.slice(0, 2)).map((f) => f.id)).toEqual(['sliver1', 'sliver2']);
    expect(selectBestCdseS2Datatake([])).toEqual([]);
  });

  it('normalizes CDSE Sentinel-2 items with 512px proxy tiles and zipper thumbnails', () => {
    const item = normalizeStacItem({
      id: 'S2B_MSIL2A_20261226T075239_N0513_R135_T40VEN_20261226T100405',
      bbox: [55.0, 61.0, 56.5, 62.0],
      properties: {
        datetime: '2026-12-26T07:52:39.024000Z',
        platform: 'sentinel-2b',
        'grid:code': 'MGRS-40VEN',
        'eo:cloud_cover': 4.2,
        statistics: { nodata: 18.5 },
      },
      assets: {
        thumbnail: { href: 'https://datahub.creodias.eu/odata/v1/Assets(abc-123)/$value' },
      },
    }, 'cdse-s2', { baseUrl: '/' });

    expect(item?.providerKey).toBe('cdse-s2');
    expect(item?.tileCode).toBe('40VEN');
    expect(item?.noDataPct).toBe(18.5);
    expect(item?.cloudCover).toBe(4.2);
    expect(item?.tileSize).toBe(512);
    expect(item?.minZoom).toBe(6);
    expect(item?.maxLevel).toBe(13);
    expect(item?.sourceLabel).toBe('Copernicus CDSE');
    expect(item?.thumbUrl).toBe('https://zipper.creodias.eu/odata/v1/Assets(abc-123)/$value');
    expect(item?.tileUrl).toBe('/api/cdse/tile/{z}/{x}/{y}?dt=2026-12-26T07%3A52%3A39.024000Z&v=4');
  });

  it('builds CDSE URLs for s1/s3, extracts SAR params, and resolves CDSE active resolution labels', () => {
    expect(cdseTileUrl({ col: 's1', dt: '2026-12-26T08:19:16Z', mode: 'IW', pol: 'DV', res: 'HIGH' }, '/'))
      .toBe('/api/cdse/tile/{z}/{x}/{y}?col=s1&dt=2026-12-26T08%3A19%3A16Z&pol=DV&mode=IW&res=HIGH&v=4');
    expect(cdseTileUrl({ col: 's3', dt: '2026-12-26T08:00:00Z/2026-12-26T08:12:00Z' }, '/'))
      .toBe('/api/cdse/tile/{z}/{x}/{y}?col=s3&dt=2026-12-26T08%3A00%3A00Z%2F2026-12-26T08%3A12%3A00Z&v=4');

    expect(extractSarParams({
      id: 'S1C_EW_GRDM_1SDH_20261226T091333',
      properties: { 'sar:instrument_mode': 'EW', 'sar:polarizations': ['HH', 'HV'] },
    })).toEqual({ sarMode: 'EW', sarPol: 'DH', sarRes: 'MEDIUM' });
    expect(extractSarParams({
      id: 'S1D_IW_GRDH_1SSH_20261226T082934',
      properties: {},
    })).toEqual({ sarMode: 'IW', sarPol: 'SH', sarRes: 'HIGH' });

    const s1c = IMAGERY_SPECS.find((s) => s.id === 'sentinel-1c');
    const s3a = IMAGERY_SPECS.find((s) => s.id === 'sentinel-3a');
    expect(resolveResolutionLabel(s1c, { scene: { sarRes: 'HIGH' }, cdseActive: true })).toBe('~10 m/px SAR');
    expect(resolveResolutionLabel(s1c, { scene: { sarRes: 'MEDIUM' }, cdseActive: true })).toBe('~25–40 m/px SAR');
    expect(resolveResolutionLabel(s3a, { cdseActive: true })).toBe('300 m/px OLCI');
  });

  it('computes conservative Cesium overview->hi-res switch altitudes by zoom and latitude', () => {
    const z6Eq = computeHiResSwitchAltM(6, 0);
    const z6Mid = computeHiResSwitchAltM(6, 40);
    const z6High = computeHiResSwitchAltM(6, 60);
    const z9Eq = computeHiResSwitchAltM(9, 0);
    expect(z6Eq).toBeGreaterThan(700_000);
    expect(z6Eq).toBeLessThan(900_000);
    expect(z6Mid).toBe(z6Eq);
    expect(z6High).toBeLessThan(z6Eq);
    expect(z9Eq).toBeLessThan(z6Eq / 4);
    expect(computeHiResSwitchAltM(-1, 0)).toBe(0);
    expect(computeHiResSwitchAltM(Number.NaN, 0)).toBe(0);
  });

  it('groups Sentinel-1 bursts by polarization while keeping mixed EW/IW scenes together', () => {
    // S1C case: 1 EW + 3 IW, all SH -> single SH group
    const s1c = [
      { id: 'ew', datetime: '2026-12-27T11:47:22Z', sarMode: 'EW', sarPol: 'SH', bbox: [112, -65, 123, -59] },
      { id: 'iw1', datetime: '2026-12-27T11:46:45Z', sarMode: 'IW', sarPol: 'SH', bbox: [119, -66.5, 126, -63.7] },
      { id: 'iw2', datetime: '2026-12-27T11:46:20Z', sarMode: 'IW', sarPol: 'SH', bbox: [121, -67.8, 128, -65.2] },
    ];
    const g1 = groupScenesBySarPol(s1c);
    expect(g1).toHaveLength(1);
    expect(g1[0].pol).toBe('SH');
    expect(g1[0].scenes).toHaveLength(3);
    expect(g1[0].bbox).toEqual([112, -67.8, 128, -59]);

    // S1A case: 2 SV + 4 DV -> 2 groups, largest (DV) first
    const s1a = [
      { id: 'sm1', datetime: '2026-06-29T19:41:51Z', sarPol: 'SV', bbox: [143.9, -39.6, 145.1, -38.7] },
      { id: 'sm2', datetime: '2026-06-29T19:41:23Z', sarPol: 'SV', bbox: [144.1, -38.9, 145.6, -37.0] },
      { id: 'iw1', datetime: '2026-06-29T19:40:52Z', sarPol: 'DV', bbox: [142.0, -36.4, 145.2, -34.5] },
      { id: 'iw2', datetime: '2026-06-29T19:40:27Z', sarPol: 'DV', bbox: [142.5, -35.2, 145.7, -33.0] },
      { id: 'iw3', datetime: '2026-06-29T19:40:02Z', sarPol: 'DV', bbox: [143.0, -33.7, 146.2, -31.5] },
      { id: 'iw4', datetime: '2026-06-29T19:39:37Z', sarPol: 'DV', bbox: [143.5, -32.2, 146.6, -30.1] },
    ];
    const g2 = groupScenesBySarPol(s1a);
    expect(g2.map((g) => [g.pol, g.scenes.length])).toEqual([['DV', 4], ['SV', 2]]);
    expect(groupScenesBySarPol([])).toEqual([]);
  });

  it('splits antimeridian-wrapping globeRect bounds into non-wrapping halves', () => {
    expect(splitGlobeRect([-156.2, -81.3, 6.2, 81.3])).toEqual([[-156.2, -81.3, 6.2, 81.3]]);
    expect(splitGlobeRect([143.0, -81.3, -55.0, 81.3])).toEqual([
      [143.0, -81.3, 180, 81.3],
      [-180, -81.3, -55.0, 81.3],
    ]);
    expect(splitGlobeRect([80.0, -60.0, -160.0, 60.0])).toEqual([
      [80.0, -60.0, 180, 60.0],
      [-180, -60.0, -160.0, 60.0],
    ]);
    expect(splitGlobeRect([180, -60, -160, 60])).toEqual([[-180, -60, -160, 60]]);
    expect(splitGlobeRect([80, -60, -180, 60])).toEqual([[80, -60, 180, 60]]);
    expect(splitGlobeRect(null)).toEqual([]);
    expect(splitGlobeRect([0, 60, 10, 50])).toEqual([]);
  });

  it('splits unwrapped antimeridian bboxes and computes wrapped centerLon/prune boxes', () => {
    expect(splitUnwrappedBbox([-188.98, -80.22, -151.64, -69.66])).toEqual([
      [171.02, -80.22, 180, -69.66],
      [-180, -80.22, -151.64, -69.66],
    ]);
    expect(splitUnwrappedBbox([170, 10, 190, 20])).toEqual([
      [170, 10, 180, 20],
      [-180, 10, -170, 20],
    ]);
    expect(splitUnwrappedBbox([10, 20, 30, 40])).toEqual([[10, 20, 30, 40]]);
    expect(splitUnwrappedBbox([30, 20, 10, 40])).toEqual([]);

    const s3Am = {
      id: 'S3A_AM',
      type: 'Feature',
      properties: { 'sat:orbit_state': 'ascending', platform: 'sentinel-3a', datetime: '2026-12-21T12:25:08Z' },
      geometry: {
        type: 'MultiPolygon',
        coordinates: [
          [[
            [-180.00, -79.96], [-162.62, -76.22], [-151.64, -70.84], [-158.17, -69.66],
            [-167.32, -73.71], [-180.00, -76.84], [-180.00, -79.96],
          ]],
          [[
            [180.00, -79.96], [180.00, -76.84], [178.32, -77.13], [176.02, -77.49],
            [173.59, -77.83], [171.02, -78.14], [178.02, -80.22], [180.00, -79.96],
          ]],
        ],
      },
      assets: { thumbnail: { href: 'https://zipper.creodias.eu/odata/v1/Assets(3)/$value' } },
      bbox: [-180, -80.22, 180, -69.66],
    };
    const norm = normalizeStacItem(s3Am, 'cdse-s3');
    expect(norm?.unwrappedBbox).toBeTruthy();
    expect(Math.abs(norm.centerLon)).toBeGreaterThan(165);
    const prune = scenePruneBboxes(norm);
    expect(prune).toHaveLength(2);
    expect(prune[0][0]).toBeGreaterThan(170);
    expect(prune[1][2]).toBeLessThan(-150);
    expect(scenePruneBboxes({ bbox: [10, 20, 12, 22] })).toEqual([[10, 20, 12, 22]]);
    expect(scenePruneBboxes(null)).toEqual([]);
  });

  it('removes dead GOES rectangle fields and marks retired archive missions honestly', () => {
    const byId = (id) => IMAGERY_SPECS.find((s) => s.id === id);
    expect('rectangle' in byId('goes-east')).toBe(false);
    expect('rectangle' in byId('goes-west')).toBe(false);
    expect(byId('goes-east')?.globeRect).toBeDefined();
    expect(byId('goes-west')?.globeRect).toBeDefined();
    expect(byId('terra')?.cadence).toBe('Archive (Dec 2026)');
    expect(byId('suomi-npp')?.cadence).toBe('Archive (Nov 2026)');
    expect(byId('sentinel-1a')?.cadence).toBe('Archive (Jun 2026)');
  });
});
