import { describe, it, expect } from 'vitest';
import {
  decimalYear,
  wmmField,
  computeDipEquator,
  computeMagneticGrid,
  traceFieldLine,
  generateFieldLineSet,
} from '../src/geomag.js';

// Official test cases from NOAA NCEI WMM2025_TestValues.txt:
// [year, altKm, latDeg, lonDeg, decl, incl, H, X, Y, Z, F]
const WMM_REF_CASES = [
  [2025.0, 28, 89, -121, -99.77, 88.47, 1504.298146, -255.388723, -1482.460628, 56194.288771, 56214.419888],
  [2025.0, 65, 43, 93, 0.50, 64.10, 24300.764692, 24299.852822, 210.517066, 50037.923998, 55626.621348],
  [2025.5, 8, -52, -75, 14.91, -49.63, 20005.506364, 19331.857134, 5147.774727, -23532.664273, 30886.996822],
  [2026.5, 44, -46, -42, -11.36, -54.39, 14140.316272, 13863.176808, -2785.834358, -19744.304022, 24285.511845],
  [2027.5, 0, -13, -59, -17.49, -15.26, 22401.493010, 21365.849306, -6732.560620, -6112.313520, 23220.406233],
  [2029.5, 64, 22, -132, 10.23, 43.76, 26014.780783, 25601.266218, 4619.955329, 24914.378368, 36020.758857],
];

describe('decimalYear', () => {
  it('converts UTC dates accurately', () => {
    expect(decimalYear(new Date('2025-01-01T00:00:00Z'))).toBeCloseTo(2025.0, 6);
    expect(decimalYear(new Date('2026-07-02T12:00:00Z'))).toBeCloseTo(2026.5, 2);
  });
});

describe('wmmField (WMM2025)', () => {
  it('matches official NOAA NCEI WMM2025 reference test values within < 1 nT and < 0.02°', () => {
    for (const [yr, alt, lat, lon, dec, inc, H, X, Y, Z, F] of WMM_REF_CASES) {
      const r = wmmField(lat, lon, alt, yr);
      expect(Math.abs(r.x - X)).toBeLessThan(0.5);
      expect(Math.abs(r.y - Y)).toBeLessThan(0.5);
      expect(Math.abs(r.z - Z)).toBeLessThan(0.5);
      expect(Math.abs(r.h - H)).toBeLessThan(0.5);
      expect(Math.abs(r.f - F)).toBeLessThan(0.5);
      let dd = Math.abs(r.declination - dec);
      if (dd > 180) dd = 360 - dd;
      expect(dd).toBeLessThan(0.02);
      expect(Math.abs(r.inclination - inc)).toBeLessThan(0.02);
    }
  });

  it('detects the South Atlantic Anomaly at 500 km and stays false over Europe', () => {
    const saa = wmmField(-25, -45, 500, 2026.9);
    expect(saa.saa).toBe(true);
    expect(saa.f).toBeLessThan(21000);

    const europe = wmmField(50, 10, 500, 2026.9);
    expect(europe.saa).toBe(false);
    expect(europe.f).toBeGreaterThan(35000);
  });
});

describe('computeDipEquator', () => {
  it('traces zero inclination across all longitudes', () => {
    const pts = computeDipEquator(2026.9, 15);
    expect(pts.length).toBe(25);
    for (const [lon, lat] of pts) {
      const res = wmmField(lat, lon, 0, 2026.9);
      expect(Math.abs(res.inclination)).toBeLessThan(0.15);
    }
  });
});

describe('computeMagneticGrid & field-line tracing', () => {
  it('computes a global 500 km intensity grid with SAA minimum below threshold', () => {
    const g = computeMagneticGrid(500, 2026.9, 10, 10);
    expect(g.fGrid.length).toBe(g.cols * g.rows);
    expect(g.minF).toBeLessThan(g.saaThresholdNt);
    expect(g.maxF).toBeGreaterThan(45000);
  });

  it('traces smooth closed geomagnetic field lines connecting hemispheres', () => {
    const line = traceFieldLine(45, -75, 2026.9);
    expect(line.pointsKm.length).toBeGreaterThan(30);
    expect(line.maxAltKm).toBeGreaterThan(4000);
    expect(line.lShell).toBeGreaterThan(1.6);
    const first = line.pointsKm[0];
    const last = line.pointsKm[line.pointsKm.length - 1];
    expect(first[2] * last[2]).toBeLessThan(0); // opposite hemispheres
    for (const pt of line.pointsKm) {
      expect(pt.every(Number.isFinite)).toBe(true);
    }

    const set = generateFieldLineSet(2026.9);
    expect(set.length).toBe(36);
  });
});
