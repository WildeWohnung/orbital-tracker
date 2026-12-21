import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { computeLaunchAzimuth, buildLaunchCorridorArc } from '../src/launch-azimuth.js';
import { isCoarseTbdLaunch, isPastLaunch, formatLaunchTag, formatLaunchBanner } from '../src/launch-time.js';

const SITES_DATA = JSON.parse(readFileSync(new URL('../public/data/launch-sites.json', import.meta.url), 'utf8'));

describe('launch-sites.json', () => {
  it('contains 25+ valid active spaceports', () => {
    expect(SITES_DATA.v).toBe(1);
    expect(SITES_DATA.sites.length).toBeGreaterThanOrEqual(25);
    let withImage = 0;
    for (const s of SITES_DATA.sites) {
      expect(s.id).toBeTruthy();
      expect(s.description).toBeTruthy();
      expect(s.lat).toBeGreaterThanOrEqual(-90);
      expect(s.lat).toBeLessThanOrEqual(90);
      expect(s.lon).toBeGreaterThanOrEqual(-180);
      expect(s.lon).toBeLessThanOrEqual(180);
      if (s.image && s.imageCredit) withImage++;
    }
    expect(withImage).toBeGreaterThanOrEqual(18);
  });
});

describe('computeLaunchAzimuth', () => {
  it('computes ~45 deg azimuth for Cape Canaveral (28.5 N) to ISS (51.6 deg)', () => {
    const r = computeLaunchAzimuth(28.4889, 51.6, [35, 130]);
    expect(r.clamped).toBe(false);
    expect(r.azimuthDeg).toBeGreaterThan(40);
    expect(r.azimuthDeg).toBeLessThan(50);
  });

  it('computes ~90 deg eastward for equatorial/GTO launches from Cape', () => {
    const r = computeLaunchAzimuth(28.4889, 28.5, [35, 130]);
    expect(r.azimuthDeg).toBeGreaterThan(88);
    expect(r.azimuthDeg).toBeLessThan(92);
  });

  it('computes southward SSO azimuth (~190 deg) from Vandenberg (34.7 N, 97.6 deg)', () => {
    const r = computeLaunchAzimuth(34.742, 97.6, [145, 225]);
    expect(r.clamped).toBe(false);
    expect(r.azimuthDeg).toBeGreaterThan(185);
    expect(r.azimuthDeg).toBeLessThan(200);
  });

  it('clamps gracefully when target inclination is lower than pad latitude', () => {
    const r = computeLaunchAzimuth(45.96, 28.5, [25, 110]);
    expect(r.clamped).toBe(true);
    expect(r.azimuthDeg).toBeCloseTo(90, 0);
  });

  it('preserves equatorial 0 deg inclination and handles wrap-around preferred azimuth ranges', () => {
    const eq = computeLaunchAzimuth(0, 0, [35, 130]);
    expect(eq.clamped).toBe(false);
    expect(eq.azimuthDeg).toBeCloseTo(90, 1);

    const wrap = computeLaunchAzimuth(60, 90, [330, 30]);
    expect(wrap.clamped).toBe(false);
    expect(wrap.azimuthDeg).toBeCloseTo(0, 1);
  });
});

describe('buildLaunchCorridorArc', () => {
  it('produces an ascending great-circle arc starting at the pad', () => {
    const arc = buildLaunchCorridorArc(28.5, -80.6, 45, { distanceKm: 2000, maxAltKm: 200, steps: 20 });
    expect(arc).toHaveLength(21);
    expect(arc[0][0]).toBeCloseTo(-80.6, 4);
    expect(arc[0][1]).toBeCloseTo(28.5, 4);
    expect(arc[0][2]).toBe(0);
    expect(arc[20][2]).toBeCloseTo(200_000, 0);
    expect(arc[20][1]).toBeGreaterThan(28.5);
    expect(arc[20][0]).toBeGreaterThan(-80.6);

    const polar = buildLaunchCorridorArc(90, 0, 180, { distanceKm: 500, maxAltKm: 100, steps: 10 });
    for (const [lon, lat, alt] of polar) {
      expect(Number.isFinite(lon)).toBe(true);
      expect(Number.isFinite(lat)).toBe(true);
      expect(Number.isFinite(alt)).toBe(true);
    }
  });
});

describe('launch-time helpers', () => {
  const now = Date.parse('2026-12-01T00:00:00Z');

  it('detects coarse TBD placeholder precision and formats NET tags honestly', () => {
    const monthLaunch = { net: '2026-12-31T00:00:00Z', status: 'TBD', netPrecision: 'M', netPrecisionName: 'Month' };
    const q4Launch = { net: '2026-12-31T00:00:00Z', status: 'TBD', netPrecision: 'Q4', netPrecisionName: 'Quarter 4' };
    const yearLaunch = { net: '2026-12-31T00:00:00Z', status: 'TBD', netPrecision: 'Y', netPrecisionName: 'Year' };
    const fallbackLaunch = { net: '2026-12-31T00:00:00Z', status: 'TBD' };

    expect(isCoarseTbdLaunch(monthLaunch)).toBe(true);
    expect(isCoarseTbdLaunch(q4Launch)).toBe(true);
    expect(isCoarseTbdLaunch(yearLaunch)).toBe(true);
    expect(isCoarseTbdLaunch(fallbackLaunch)).toBe(true);

    expect(formatLaunchTag(monthLaunch, now)).toBe('NET Dec 2026');
    expect(formatLaunchTag(q4Launch, now)).toBe('NET Q4 2026');
    expect(formatLaunchTag(yearLaunch, now)).toBe('NET 2026');
    expect(formatLaunchBanner(q4Launch, now)).toBe('NET Q4 2026 · TBD (no exact launch date yet)');
  });

  it('handles DAY, MIN/HR/SEC precision, and past launch detection', () => {
    const dayLaunch = { net: '2026-12-15T00:00:00Z', status: 'TBC', netPrecision: 'DAY', netPrecisionName: 'Day' };
    const exactLaunch = { net: '2026-12-02T12:00:00Z', status: 'Go', netPrecision: 'MIN', netPrecisionName: 'Minute' };
    const pastSuccess = { net: '2026-11-30T04:22:05Z', status: 'Success', statusName: 'Launch Successful', netPrecision: 'SEC' };

    expect(isCoarseTbdLaunch(dayLaunch)).toBe(false);
    expect(isCoarseTbdLaunch(exactLaunch)).toBe(false);
    expect(formatLaunchTag(dayLaunch, now)).toBe('NET Dec 15, 2026');
    expect(formatLaunchBanner(dayLaunch, now)).toBe('NET Dec 15, 2026 · Exact launch time TBD');

    expect(formatLaunchTag(exactLaunch, now)).toBe('T− 1d 12:00:00');
    expect(formatLaunchBanner(exactLaunch, now)).toContain('T− 1d 12:00:00 ·');
    expect(isPastLaunch(pastSuccess, now)).toBe(true);
    expect(isPastLaunch(exactLaunch, now)).toBe(false);
  });
});
