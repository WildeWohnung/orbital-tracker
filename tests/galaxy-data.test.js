import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { encodeStars, decodeStars, tint } from '../src/galaxy-data.js';

const file = (name) => new URL(`../public/galaxy/${name}`, import.meta.url);
const dist = (p) => Math.hypot(p[0], p[1], p[2]);

describe('the star file format', () => {
  const stars = [
    { p: [0, 0, 0], M: 4.85, ci: 0.656 },                       // the Sun
    { p: [0.95, -0.9, -0.02], M: 4.38, ci: 0.71 },              // about where Alpha Centauri is
    { p: [-41.2, 127.6, -54.3], M: -2.4, ci: -0.09 },           // about where the Pleiades are
    { p: [3900, 250, -120], M: -6.1, ci: 1.6 },                 // a far supergiant
    { p: [0, 0, 55], M: 14.2, ci: 2.0 },                        // straight up out of the galaxy's plane
    { p: [0, 0, -55], M: 0, ci: 0 },                            // and straight down
    { p: [-10, -0.0001, 0], M: 1, ci: 0.3 },                    // just short of longitude 180°
  ];

  it('gives every star back where it was put, to a hair', () => {
    const back = decodeStars(encodeStars(stars));
    expect(back.count).toBe(stars.length);
    stars.forEach((s, i) => {
      const got = [back.pos[3 * i], back.pos[3 * i + 1], back.pos[3 * i + 2]], d = dist(s.p) || 1;
      expect(Math.hypot(got[0] - s.p[0], got[1] - s.p[1], got[2] - s.p[2]) / d).toBeLessThan(3e-4);
      expect(Math.abs(back.mag[i] - s.M)).toBeLessThanOrEqual(1 / 12 + 1e-6);
      expect(Math.abs(back.ci[i] - s.ci)).toBeLessThanOrEqual(0.005 + 1e-6);
    });
  });

  it('keeps the Sun exactly at the middle', () => {
    const back = decodeStars(encodeStars(stars));
    expect([back.pos[0], back.pos[1], back.pos[2]]).toEqual([0, 0, 0]);
  });

  it('takes eight bytes a star after a sixteen-byte header', () => {
    expect(encodeStars(stars).byteLength).toBe(16 + 8 * stars.length);
  });

  it('holds magnitudes and colours beyond its range at the nearest value it can', () => {
    const back = decodeStars(encodeStars([{ p: [1, 2, 3], M: -40, ci: 9 }, { p: [1, 2, 3], M: 99, ci: -9 }]));
    expect(back.mag[0]).toBe(-12); expect(back.ci[0]).toBeCloseTo(2.05, 5);
    expect(back.mag[1]).toBeCloseTo(30.5, 5); expect(back.ci[1]).toBe(-0.5);
  });

  it('refuses a file that is not one, or is cut short', () => {
    expect(() => decodeStars(new ArrayBuffer(4))).toThrow(/not a star file/);
    expect(() => decodeStars(new TextEncoder().encode('<!doctype html><html>…not found…').buffer)).toThrow(/not a star file/);
    const whole = encodeStars(stars);
    expect(() => decodeStars(whole.slice(0, whole.byteLength - 5))).toThrow(/cut short/);
  });
});

describe('the Solar System sky star file (public/galaxy/sky-stars.bin)', () => {
  const bin = readFileSync(file('sky-stars.bin'));
  const s = decodeStars(bin.buffer.slice(bin.byteOffset, bin.byteOffset + bin.byteLength));

  it('decodes the magnitude-8 Gaia/HYG sky stars cleanly', () => {
    expect(s.count).toBeGreaterThan(40_000);
    expect(s.count).toBeLessThan(80_000);
    for (let i = 0; i < Math.min(100, s.count); i++) {
      expect(Number.isFinite(s.pos[3 * i])).toBe(true);
      expect(Number.isFinite(s.mag[i])).toBe(true);
      expect(Number.isFinite(s.ci[i])).toBe(true);
    }
  });

  it('tints hot stars blue-white and cool stars orange', () => {
    const hot = tint(-0.2), sun = tint(0.65), cool = tint(1.8);
    expect(hot[2]).toBeGreaterThan(hot[0]);
    expect(cool[0]).toBeGreaterThan(cool[2] + 0.3);
    for (const c of [hot, sun, cool]) for (const v of c) { expect(v).toBeGreaterThanOrEqual(0.25); expect(v).toBeLessThanOrEqual(1); }
  });
});
