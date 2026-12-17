import { describe, it, expect } from 'vitest';
import * as satellite from 'satellite.js';
import {
  GNSS_FREQS_MHZ,
  normalizeUtcIso,
  kpToGScale,
  parseSwpcSummary,
  parseGlotecGeoJson,
  parseGlotecCompact,
  parseOvationJson,
  parseOvationCompact,
  parseDrapText,
  parseDrapCompact,
  sampleRegularGrid,
  ionosphericPiercePoint,
  ionoGroupDelayMeters,
  tropoDelayMeters,
  thermosphereModel,
  isGnssSat,
  gnssConstellationOf,
  computeGnssBudget,
} from '../src/atmosphere-math.js';
import {
  HEATMAP_LAYERS,
  VECTOR_OVERLAYS,
  GNSS_BANDS,
  getHeatmapConfig,
  selectCompleteGibsDates,
  formatEoDateButtonLabel,
  normalizeAtmoPrefs,
  prefsToSave,
} from '../src/atmosphere-config.js';
import { stationFrameKm } from '../src/astro.js';

describe('SWPC summary & grid parsers', () => {
  it('normalizes Z-less SWPC ISO strings, D-RAP timestamps, and date-only strings as UTC', () => {
    expect(normalizeUtcIso('2026-12-10T12:00:00')).toBe('2026-12-10T12:00:00.000Z');
    expect(normalizeUtcIso('2026-12-10 00:53 UTC')).toBe('2026-12-10T00:53:00.000Z');
    expect(normalizeUtcIso('2026-12-10T00:47:00Z')).toBe('2026-12-10T00:47:00.000Z');
    expect(normalizeUtcIso('2026-12-10')).toBe('2026-12-10T00:00:00.000Z');
    expect(normalizeUtcIso('')).toBeNull();
    expect(normalizeUtcIso(null)).toBeNull();
  });

  it('maps Kp to NOAA G-scales', () => {
    expect(kpToGScale(2.3).g).toBe(0);
    expect(kpToGScale(5.3).label).toBe('G1');
    expect(kpToGScale(7.0).label).toBe('G3');
    expect(kpToGScale(9.0).label).toBe('G5');
  });

  it('parses current object-shaped SWPC summary feeds and legacy arrays', () => {
    const parsed = parseSwpcSummary({
      scales: { '0': { G: { Scale: '1' }, R: { Scale: '0' }, S: { Scale: '0' } } },
      kp1m: [{ time_tag: '2026-12-10T01:00:00', estimated_kp: 5.33 }],
      kp3h: [{ time_tag: '2026-12-10T00:00:00', Kp: 4.0 }],
      f107: [{ time_tag: '2026-12-09T20:00:00', flux: 145.5 }],
      wind: [{ proton_speed: 512, time_tag: '2026-12-10T01:00:00Z' }],
      mag: [{ bt: 9.2, bz_gsm: -6.4, time_tag: '2026-12-10T01:00:00Z' }],
    });
    expect(parsed.kp).toBeCloseTo(5.33, 2);
    expect(parsed.gLabel).toBe('G1');
    expect(parsed.f107).toBeCloseTo(145.5, 1);
    expect(parsed.windSpeed).toBe(512);
    expect(parsed.bz).toBeCloseTo(-6.4, 1);

    const legacy = parseSwpcSummary({
      kp3h: [['time_tag', 'Kp'], ['2026-12-10', '3.67']],
      wind: { WindSpeed: '410' },
      mag: { Bt: '5.1', Bz: '-1.2' },
    });
    expect(legacy.kp).toBeCloseTo(3.67, 2);
    expect(legacy.windSpeed).toBe(410);
    expect(legacy.bz).toBeCloseTo(-1.2, 1);
  });

  it('parses GloTEC GeoJSON and compact snapshots and wraps across antimeridian', () => {
    const features = [];
    for (let r = 0; r < 72; r++) {
      const lat = -88.75 + r * 2.5;
      for (let c = 0; c < 72; c++) {
        const lon = -177.5 + c * 5;
        features.push({
          type: 'Feature',
          geometry: { type: 'Point', coordinates: [lon, lat] },
          properties: { tec: 20 + (lat > 0 ? 10 : 0) + (Math.abs(lon) > 170 ? 30 : 0), hmF2: 330 },
        });
      }
    }
    const grid = parseGlotecGeoJson({ features }, '2026-12-10T00:25:00Z');
    expect(grid.cols).toBe(72);
    expect(grid.maxTec).toBe(60);

    // Antimeridian wrap check (+/- 179.9 deg should match smoothly)
    const eastEdge = sampleRegularGrid(grid, grid.tec, 10, 179.9);
    const westEdge = sampleRegularGrid(grid, grid.tec, 10, -179.9);
    expect(Math.abs(eastEdge - westEdge)).toBeLessThan(0.5);
    expect(eastEdge).toBeGreaterThan(55);

    const compact = parseGlotecCompact({
      timeTag: '2026-12-10T00:25:00Z',
      tec10: Array.from(grid.tec, (v) => Math.round(v * 10)),
    });
    expect(compact.maxTec).toBeCloseTo(60, 1);
    expect(sampleRegularGrid(compact, compact.tec, 10, 179.9)).toBeCloseTo(eastEdge, 1);
  });

  it('parses OVATION and D-RAP live and compact payloads', () => {
    const ov = parseOvationJson({
      'Observation Time': '2026-12-10T00:47:00Z',
      coordinates: [[0, 66, 45], [180, -68, 72]],
    });
    expect(ov.maxProb).toBe(72);
    expect(sampleRegularGrid(ov, ov.prob, 66, 0)).toBe(45);
    expect(sampleRegularGrid(ov, ov.prob, -68, 180)).toBe(72);

    const ovC = parseOvationCompact({ obsTime: 't', pts: [[10, 65, 55]] });
    expect(sampleRegularGrid(ovC, ovC.prob, 65, 10)).toBe(55);

    const lons = Array.from({ length: 90 }, (_, i) => -178 + i * 4).join(' ');
    const rows = Array.from({ length: 90 }, (_, r) => {
      const lat = 89 - r * 2;
      const vals = Array.from({ length: 90 }, (_, c) => (lat === 1 && c === 45 ? '14.5' : '0.0')).join(' ');
      return `${String(lat).padStart(3)} | ${vals}`;
    }).join('\n');
    const drap = parseDrapText(`# Product Valid At : 2026-12-10 00:53 UTC\n${lons}\n---\n${rows}`);
    expect(drap.maxMhz).toBeCloseTo(14.5, 1);
    expect(sampleRegularGrid(drap, drap.freq, 1, 2)).toBeCloseTo(14.5, 1);

    const drapC = parseDrapCompact({ validAt: 't', freq10: Array.from(drap.freq, (v) => Math.round(v * 10)) });
    expect(drapC.maxMhz).toBeCloseTo(14.5, 1);
  });
});

describe('GNSS ionospheric, tropospheric & thermospheric models', () => {
  it('computes IPP obliquity and frequency-scaled iono delay', () => {
    const ipp = ionosphericPiercePoint(40, -75, 15, 90, 350);
    expect(ipp.obliquity).toBeGreaterThan(2.2);
    expect(ipp.obliquity).toBeLessThan(3.0);
    expect(ipp.lonDeg).toBeGreaterThan(-75);

    const l1 = ionoGroupDelayMeters(50, 90, 'L1');
    const l2 = ionoGroupDelayMeters(50, 90, 'L2');
    const dual = ionoGroupDelayMeters(50, 90, 'DUAL');
    expect(l1.zenithDelayM).toBeCloseTo(8.12, 1);
    const ratio = l2.zenithDelayM / l1.zenithDelayM;
    expect(ratio).toBeCloseTo((GNSS_FREQS_MHZ.L1 / GNSS_FREQS_MHZ.L2) ** 2, 3);
    expect(dual.zenithDelayM).toBeLessThan(l1.zenithDelayM * 0.05);
  });

  it('computes Saastamoinen tropospheric zenith and slant delays', () => {
    const z = tropoDelayMeters(90, 0, 45);
    expect(z.zenithDelayM).toBeGreaterThan(2.2);
    expect(z.zenithDelayM).toBeLessThan(2.6);

    const lowEl = tropoDelayMeters(10, 0, 45);
    expect(lowEl.slantDelayM).toBeGreaterThan(z.zenithDelayM * 4.5);
    expect(lowEl.slantDelayM).toBeLessThan(z.zenithDelayM * 7.0);
  });

  it('models thermospheric density decay with altitude and scaling with F10.7 / Kp', () => {
    const t250 = thermosphereModel({ altKm: 250, f107: 140, kp: 2 });
    const t420 = thermosphereModel({ altKm: 420, f107: 140, kp: 2 });
    const t700 = thermosphereModel({ altKm: 700, f107: 140, kp: 2 });
    expect(t250.inThermosphere).toBe(true);
    expect(t250.densityKgM3).toBeGreaterThan(t420.densityKgM3);
    expect(t420.densityKgM3).toBeGreaterThan(t700.densityKgM3);
    expect(t420.decayMetersPerDay).toBeGreaterThan(10);
    expect(t420.decayMetersPerDay).toBeLessThan(500);

    const storm = thermosphereModel({ altKm: 420, f107: 220, kp: 7 });
    expect(storm.densityKgM3).toBeGreaterThan(t420.densityKgM3);
    expect(storm.exosphericTempK).toBeGreaterThan(t420.exosphericTempK);

    const gps = thermosphereModel({ altKm: 20200, f107: 140, kp: 2 });
    expect(gps.inThermosphere).toBe(false);
  });
});

describe('computeGnssBudget & constellation matching', () => {
  it('identifies active GNSS satellites and computes finite PDOP/HDOP & signal budget', () => {
    expect(gnssConstellationOf({ name: 'GPS BIIR-2 (PRN 13)', kind: 'SAT' })).toBe('GPS');
    expect(gnssConstellationOf({ name: 'GALILEO-15 (GSAT0209)', kind: 'SAT' })).toBe('Galileo');
    expect(gnssConstellationOf({ name: 'COSMOS 2545 (GLONASS)', kind: 'SAT' })).toBe('GLONASS');
    expect(gnssConstellationOf({ name: 'BEIDOU-3 M1', kind: 'SAT' })).toBe('BeiDou');
    expect(isGnssSat({ name: 'STARLINK-1007', kind: 'SAT' })).toBe(false);
    expect(isGnssSat({ name: 'GPS BIIA-10', kind: 'DEAD' })).toBe(false);

    // Build a synthetic 6-satellite MEO constellation spread around zenith of (40N, 10E)
    const latDeg = 40;
    const lonDeg = 10;
    const f = stationFrameKm(latDeg * Math.PI / 180, lonDeg * Math.PI / 180, 0);
    const catalog = [
      { name: 'GPS BIII-1', kind: 'SAT' },
      { name: 'GPS BIII-2', kind: 'SAT' },
      { name: 'GALILEO-21', kind: 'SAT' },
      { name: 'COSMOS 2550 (GLONASS)', kind: 'SAT' },
      { name: 'BEIDOU-3 M19', kind: 'SAT' },
      { name: 'GPS BIIF-12', kind: 'SAT' },
    ];
    const looks = [
      [25, 20],
      [35, 110],
      [30, 200],
      [40, 290],
      [75, 45],
      [60, 230],
    ];
    const lastBuf = new Float64Array(catalog.length * 3);
    const r = 22_000_000;
    looks.forEach(([elDeg, azDeg], idx) => {
      const el = elDeg * Math.PI / 180;
      const az = azDeg * Math.PI / 180;
      const de = Math.cos(el) * Math.sin(az) * r;
      const dn = Math.cos(el) * Math.cos(az) * r;
      const du = Math.sin(el) * r;
      lastBuf[idx * 3] = f.pos[0] * 1000 + de * f.east[0] + dn * f.north[0] + du * f.up[0];
      lastBuf[idx * 3 + 1] = f.pos[1] * 1000 + de * f.east[1] + dn * f.north[1] + du * f.up[1];
      lastBuf[idx * 3 + 2] = f.pos[2] * 1000 + de * f.east[2] + dn * f.north[2] + du * f.up[2];
    });

    const bL1 = computeGnssBudget({ latDeg, lonDeg, catalog, lastBuf, band: 'L1', minElDeg: 10 });
    expect(bL1.total).toBe(6);
    expect(bL1.counts).toEqual({ GPS: 3, Galileo: 1, GLONASS: 1, BeiDou: 1 });
    expect(bL1.pdop).toBeGreaterThan(1.0);
    expect(bL1.pdop).toBeLessThan(6.0);
    expect(bL1.hdop).toBeLessThan(bL1.pdop);
    expect(bL1.meanIonoSlantM).toBeGreaterThan(bL1.ionoZenithM);

    const bDual = computeGnssBudget({ latDeg, lonDeg, catalog, lastBuf, band: 'DUAL', minElDeg: 10 });
    expect(bDual.meanIonoSlantM).toBeLessThan(0.2);
    expect(bDual.est3dErrM).toBeLessThan(bL1.est3dErrM);
  });
});

describe('atmosphere-config & persistence', () => {
  it('defines unique heatmap layers, vector overlays, and rich info metadata', () => {
    const ids = new Set(HEATMAP_LAYERS.map((l) => l.id));
    expect(ids.size).toBe(HEATMAP_LAYERS.length);
    expect(getHeatmapConfig('tec').altKm).toBe(350);
    expect(getHeatmapConfig('unknown').id).toBe('none');
    expect(GNSS_BANDS).toEqual(['L1', 'L2', 'L5', 'DUAL']);

    for (const l of HEATMAP_LAYERS) {
      if (l.id === 'none') continue;
      expect(l.info.what.length).toBeGreaterThan(10);
      expect(l.info.source.length).toBeGreaterThan(5);
      expect(l.info.relevance.length).toBeGreaterThan(10);
      expect(l.info.cadence.length).toBeGreaterThan(5);
    }
    for (const v of Object.values(VECTOR_OVERLAYS)) {
      expect(v.info.what.length).toBeGreaterThan(10);
      expect(v.info.source.length).toBeGreaterThan(5);
      expect(v.info.relevance.length).toBeGreaterThan(10);
      expect(v.info.cadence.length).toBeGreaterThan(5);
    }
  });

  it('filters GIBS candidates to only available complete full-globe dates and formats labels', () => {
    // Water vapor case: Today is partial swath (7.2 KB vs ~18.3 KB median), keep older 3
    expect(selectCompleteGibsDates([
      { dateStr: '2026-12-11', ok: true, bytes: 7214 },
      { dateStr: '2026-12-10', ok: true, bytes: 19359 },
      { dateStr: '2026-12-09', ok: true, bytes: 18267 },
      { dateStr: '2026-12-08', ok: true, bytes: 16829 },
    ])).toEqual(['2026-12-10', '2026-12-09', '2026-12-08']);

    // Clouds / Aerosols case: 404 or newest complete
    expect(selectCompleteGibsDates([
      { dateStr: '2026-12-11', ok: false, bytes: 0 },
      { dateStr: '2026-12-10', ok: true, bytes: 3897 },
      { dateStr: '2026-12-09', ok: true, bytes: 3929 },
      { dateStr: '2026-12-08', ok: true, bytes: 3299 },
    ])).toEqual(['2026-12-10', '2026-12-09', '2026-12-08']);

    const nowMs = Date.UTC(2026, 11, 11, 13, 0, 0);
    expect(formatEoDateButtonLabel('2026-12-11', nowMs)).toBe('Today');
    expect(formatEoDateButtonLabel('2026-12-10', nowMs)).toBe('Yesterday');
    expect(formatEoDateButtonLabel('2026-12-09', nowMs)).toBe('Dec 9');
  });

  it('resets visual layers to OFF on reload while persisting opacity, readouts & gnssBand', () => {
    const norm = normalizeAtmoPrefs({
      heatmap: 'tec',
      aurora: true,
      fieldLines: true,
      opacity: 0.85,
      readouts: true,
      gnssBand: 'L5',
    });
    expect(norm).toEqual({
      heatmap: 'none',
      aurora: false,
      fieldLines: false,
      opacity: 0.85,
      readouts: true,
      gnssBand: 'L5',
    });

    const saved = JSON.parse(prefsToSave(norm));
    expect(saved).toEqual({ opacity: 0.85, readouts: true, gnssBand: 'L5' });
  });
});
