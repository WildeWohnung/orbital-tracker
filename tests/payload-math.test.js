import { describe, it, expect } from 'vitest';
import * as satellite from 'satellite.js';
import { RE_KM } from '../src/astro.js';
import {
  swathHalfAngleRad,
  computeFootprintPoints,
  computeGroundSwathCorridor,
  computePastOrbitSwathSegments,
} from '../src/payload-math.js';

describe('swathHalfAngleRad', () => {
  it('computes exact Earth central half-angle from swathKm (Sentinel-2 290 km)', () => {
    const lam = swathHalfAngleRad({ altKm: 786, swathKm: 290 });
    expect(lam * RE_KM * 2).toBeCloseTo(290, 1);
  });

  it('computes footprint from minElevDeg (Starlink 25 deg at 550 km)', () => {
    const lam = swathHalfAngleRad({ altKm: 550, minElevDeg: 25 });
    const groundRadiusKm = lam * RE_KM;
    expect(groundRadiusKm).toBeGreaterThan(750);
    expect(groundRadiusKm).toBeLessThan(1050);
  });

  it('clamps cleanly at Earth horizon for wide GEO/GNSS beams', () => {
    const lam = swathHalfAngleRad({ altKm: 35786, fovDeg: 22 });
    const maxHorizon = Math.acos(RE_KM / (RE_KM + 35786));
    expect(lam).toBeLessThanOrEqual(maxHorizon);
    expect(lam).toBeGreaterThan(maxHorizon * 0.98);
  });
});

describe('computeFootprintPoints & computeGroundSwathCorridor', () => {
  it('creates both circular cone and track-aligned frustum polygons', () => {
    const pos = [RE_KM * 1000 + 786_000, 0, 0];
    const vel = [0, 1.2, 7.3];
    const lam = swathHalfAngleRad({ altKm: 786, swathKm: 290 });
    const cone = computeFootprintPoints({ posEcfM: pos, velEcfKmS: vel, halfAngleRad: lam, geometry: 'cone', steps: 24 });
    const frustum = computeFootprintPoints({ posEcfM: pos, velEcfKmS: vel, halfAngleRad: lam, geometry: 'frustum', alongTrackKm: 160 });
    expect(cone).toHaveLength(24);
    expect(frustum).toHaveLength(24);
  });

  it('builds a closed ground swath corridor along Sentinel-2C orbit', () => {
    const l1 = '1 60989U 24157A   26327.19351651  .00000074  00000-0  44881-4 0  9992';
    const l2 = '2 60989  98.5723  39.6967 0000937 108.9777 251.1508 14.30816161115725';
    const satrec = satellite.twoline2satrec(l1, l2);
    const lam = swathHalfAngleRad({ altKm: 786, swathKm: 290 });
    const poly = computeGroundSwathCorridor(satrec, new Date(Date.UTC(2026, 10, 23, 12, 0, 0)), lam, { durationMin: 20, steps: 20 });
    expect(poly).toHaveLength(42);
  });

  it('builds full past-orbit swath segments without antimeridian wrapping jumps', () => {
    const l1 = '1 60989U 24157A   26327.19351651  .00000074  00000-0  44881-4 0  9992';
    const l2 = '2 60989  98.5723  39.6967 0000937 108.9777 251.1508 14.30816161115725';
    const satrec = satellite.twoline2satrec(l1, l2);
    const lam = swathHalfAngleRad({ altKm: 786, swathKm: 290 });
    const res = computePastOrbitSwathSegments(satrec, new Date(Date.UTC(2026, 10, 23, 12, 0, 0)), lam, { steps: 96, segmentSteps: 8 });
    expect(res.segments.length).toBeGreaterThanOrEqual(8);
    expect(res.leftLines.length).toBeGreaterThanOrEqual(1);
    expect(res.rightLines.length).toBeGreaterThanOrEqual(1);
    for (const seg of res.segments) {
      expect(seg.ring.length).toBeGreaterThanOrEqual(4);
      for (let k = 0; k < seg.ring.length; k++) {
        const a = seg.ring[k];
        const b = seg.ring[(k + 1) % seg.ring.length];
        expect(Math.abs(a[0] - b[0])).toBeLessThan(150);
      }
    }
  });
});
