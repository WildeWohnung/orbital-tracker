import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { GAL_TO_ECL, GAL_TO_EQ, galacticToEcliptic, galacticToEquatorial, SKY_SPHERE, columnMajor, pictureToEcliptic, starLook } from '../src/sky-frame.js';
import { decodeStars } from '../src/galaxy-data.js';

const DEG = Math.PI / 180;
const lonLat = (v) => [((Math.atan2(v[1], v[0]) / DEG) + 360) % 360, Math.asin(v[2] / Math.hypot(...v)) / DEG];
const det = (M) => M[0][0] * (M[1][1] * M[2][2] - M[1][2] * M[2][1]) - M[0][1] * (M[1][0] * M[2][2] - M[1][2] * M[2][0]) + M[0][2] * (M[1][0] * M[2][1] - M[1][1] * M[2][0]);
const gal = (l, b) => [Math.cos(b * DEG) * Math.cos(l * DEG), Math.cos(b * DEG) * Math.sin(l * DEG), Math.sin(b * DEG)];

describe('the galaxy’s frame, turned into the solar system’s', () => {
  it('is a pure rotation', () => {
    expect(det(GAL_TO_ECL)).toBeCloseTo(1, 6);
    const v = galacticToEcliptic([0.3, -0.5, 0.81]);
    expect(Math.hypot(...v)).toBeCloseTo(Math.hypot(0.3, -0.5, 0.81), 9);
  });

  it('puts the galactic centre in Sagittarius, just south of the ecliptic', () => {
    // Sgr A*: ecliptic longitude 266.85°, latitude −5.61°
    const [lon, lat] = lonLat(galacticToEcliptic(gal(0, 0)));
    expect(lon).toBeCloseTo(266.84, 0);
    expect(lat).toBeCloseTo(-5.54, 0);
  });

  it('puts the galactic north pole in Coma Berenices, 30° above the ecliptic', () => {
    // ecliptic longitude 180.02°, latitude +29.81°
    const [lon, lat] = lonLat(galacticToEcliptic(gal(0, 90)));
    expect(lon).toBeCloseTo(180.02, 0);
    expect(lat).toBeCloseTo(29.81, 0);
  });

  it('puts the north ecliptic pole where it is on the galaxy’s map (l 96.4°, b +29.8°)', () => {
    const [lon, lat] = lonLat(galacticToEcliptic(gal(96.38, 29.81)));
    expect(lat).toBeGreaterThan(89.5);
    expect(Number.isFinite(lon)).toBe(true);
  });
});

describe('the sky picture on its sphere', () => {
  it('is mirrored, as a picture seen from inside must be', () => {
    expect(det(SKY_SPHERE)).toBeCloseTo(-1, 6);
    expect(columnMajor([[1, 2, 3], [4, 5, 6], [7, 8, 9]])).toEqual([1, 4, 7, 2, 5, 8, 3, 6, 9]);
  });

  it('agrees with the picture: a sphere point lands where the picture says that part of the sky is', () => {
    // Cesium wraps a texture with s = longitude/360° (from the sphere's +x axis) and t = latitude/180° + ½ (t = 1 at the top of the picture).
    for (const [lon, lat] of [[0, 0], [40, 10], [-100, -33], [170, 60], [-30, -80]]) {
      const local = gal(lon, lat);                                   // a point of the sphere, in the sphere's own frame
      const placed = SKY_SPHERE.map((r) => r[0] * local[0] + r[1] * local[1] + r[2] * local[2]);
      const u = ((lon / 360) % 1 + 1) % 1, v = 1 - (lat / 180 + 0.5);  // the picture's pixel there, from its top-left
      const want = pictureToEcliptic(u, v);
      for (let k = 0; k < 3; k++) expect(placed[k]).toBeCloseTo(want[k], 9);
    }
  });

  it('has the Large Magellanic Cloud to the lower right of the middle, as ESA draws it', () => {
    // LMC: l 280.5°, b −32.9° → right of centre (u > ½, since longitude grows leftward and 280° is −80°), below it (v > ½)
    const u = 0.5 - (280.5 - 360) / 360, v = 0.5 + 32.9 / 180;
    expect(u).toBeGreaterThan(0.7); expect(v).toBeGreaterThan(0.65);
    const want = galacticToEcliptic(gal(280.5, -32.9)), got = pictureToEcliptic(u, v);
    for (let k = 0; k < 3; k++) expect(got[k]).toBeCloseTo(want[k], 9);
  });
});

describe('how a star is drawn on the sky', () => {
  it('draws brighter stars larger, and the faintest ones faint', () => {
    const sirius = starLook(-1.46), vega = starLook(0.03), faint = starLook(8);
    expect(sirius.size).toBeGreaterThan(vega.size);
    expect(vega.size).toBeGreaterThan(faint.size);
    expect(sirius.alpha).toBe(1); expect(faint.alpha).toBeLessThan(0.7); expect(faint.alpha).toBeGreaterThan(0.4);
    expect(sirius.glow).toBeGreaterThan(20); expect(starLook(4).glow).toBe(0);
  });
});

describe('the stars of the System view’s sky (public/galaxy/sky-stars.bin)', () => {
  const bin = readFileSync(new URL('../public/galaxy/sky-stars.bin', import.meta.url));
  const s = decodeStars(bin.buffer.slice(bin.byteOffset, bin.byteOffset + bin.byteLength));
  const seen = (i) => s.mag[i] + 5 * Math.log10(Math.hypot(s.pos[3 * i], s.pos[3 * i + 1], s.pos[3 * i + 2])) - 5;

  it('holds the stars brighter than magnitude 8 from here, and no others', () => {
    expect(s.count).toBeGreaterThan(40_000); expect(s.count).toBeLessThan(80_000);
    let faintest = -9;
    for (let i = 0; i < s.count; i++) faintest = Math.max(faintest, seen(i));
    expect(faintest).toBeLessThan(8.1);
    expect(bin.byteLength).toBeLessThan(700_000);
  });

  it('has Sirius as the brightest, in Canis Major', () => {
    let best = 0;
    for (let i = 1; i < s.count; i++) if (seen(i) < seen(best)) best = i;
    expect(seen(best)).toBeCloseTo(-1.44, 0);
    // Sirius: ecliptic longitude 104.1°, latitude −39.6°
    const [lon, lat] = lonLat(galacticToEcliptic([s.pos[3 * best], s.pos[3 * best + 1], s.pos[3 * best + 2]]));
    expect(lon).toBeCloseTo(104.1, 0);
    expect(lat).toBeCloseTo(-39.6, 0);
  });
});

describe('galactic → J2000 equatorial (for Earth view)', () => {
  it('is a pure rotation', () => {
    expect(det(GAL_TO_EQ)).toBeCloseTo(1, 6);
    const v = galacticToEquatorial([0.3, -0.5, 0.81]);
    expect(Math.hypot(...v)).toBeCloseTo(Math.hypot(0.3, -0.5, 0.81), 9);
  });

  it('places the galactic centre and north pole at their J2000 RA/Dec', () => {
    const [gcRa, gcDec] = lonLat(galacticToEquatorial(gal(0, 0)));
    expect(gcRa).toBeCloseTo(266.4, 0);
    expect(gcDec).toBeCloseTo(-28.9, 0);

    const [gnpRa, gnpDec] = lonLat(galacticToEquatorial(gal(0, 90)));
    expect(gnpRa).toBeCloseTo(192.9, 0);
    expect(gnpDec).toBeCloseTo(27.1, 0);
  });

  it('places Sirius at RA 101.3°, Dec −16.7°', () => {
    const bin = readFileSync(new URL('../public/galaxy/sky-stars.bin', import.meta.url));
    const s = decodeStars(bin.buffer.slice(bin.byteOffset, bin.byteOffset + bin.byteLength));
    const seen = (i) => s.mag[i] + 5 * Math.log10(Math.hypot(s.pos[3 * i], s.pos[3 * i + 1], s.pos[3 * i + 2])) - 5;
    let best = 0;
    for (let i = 1; i < s.count; i++) if (seen(i) < seen(best)) best = i;
    const [ra, dec] = lonLat(galacticToEquatorial([s.pos[3 * best], s.pos[3 * best + 1], s.pos[3 * best + 2]]));
    expect(ra).toBeCloseTo(101.3, 0);
    expect(dec).toBeCloseTo(-16.7, 0);
  });
});
