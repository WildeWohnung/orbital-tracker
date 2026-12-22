import { describe, it, expect } from 'vitest';
import {
  EARTH_OVERVIEW_ALT_M,
  MODEL_SWAP_M,
  MODEL_PX_REF_M,
  MODEL_PX_REF,
  MODEL_PX_MIN,
  MODEL_PX_MAX,
  computeModelMinPixelSize,
  computeSatStandoffRange,
  computeEarthReturnCoords,
  predictFlightArrivalMs,
  computePaddedFlyBbox,
  geoTargetLonLat,
  angularLonDiffDeg,
  shouldFlyToGeoOverlay,
} from '../src/camera-math.js';
import { IMAGERY_SPECS } from '../src/imagery-sources.js';

describe('computeSatStandoffRange', () => {
  it('computes scaled standoff distances across LEO, MEO, GEO, and high HEO', () => {
    expect(computeSatStandoffRange(6_778_000)).toBe(2_000_000);
    expect(computeSatStandoffRange(26_560_000)).toBeCloseTo(5_843_200, 0);
    expect(computeSatStandoffRange(42_164_000)).toBeCloseTo(9_276_080, 0);
    expect(computeSatStandoffRange(200_000_000)).toBe(25_000_000);
  });

  it('falls back to 2,000 km for invalid inputs', () => {
    expect(computeSatStandoffRange(0)).toBe(2_000_000);
    expect(computeSatStandoffRange(-100)).toBe(2_000_000);
    expect(computeSatStandoffRange(NaN)).toBe(2_000_000);
  });
});

describe('predictFlightArrivalMs', () => {
  const base = Date.UTC(2026, 11, 2, 12, 0, 0);

  it('predicts arrival time scaled by clock multiplier', () => {
    expect(predictFlightArrivalMs(base, 1.4, 1, true)).toBe(base + 1400);
    expect(predictFlightArrivalMs(base, 1.4, 60, true)).toBe(base + 84_000);
    expect(predictFlightArrivalMs(base, 1.4, 7200, true)).toBe(base + 10_080_000);
  });

  it('returns nowMs when paused or instant duration', () => {
    expect(predictFlightArrivalMs(base, 1.4, 60, false)).toBe(base);
    expect(predictFlightArrivalMs(base, 0, 60, true)).toBe(base);
    expect(predictFlightArrivalMs(base, -1, 60, true)).toBe(base);
  });
});

describe('computePaddedFlyBbox', () => {
  it('pads a single scene bbox', () => {
    const box = computePaddedFlyBbox([[10, 48, 12, 50]], { padFraction: 0.5, minPadDeg: 0.4 });
    expect(box.crossesAntimeridian).toBe(false);
    expect(box.west).toBeCloseTo(9, 5);
    expect(box.east).toBeCloseTo(13, 5);
    expect(box.south).toBeCloseTo(47, 5);
    expect(box.north).toBeCloseTo(51, 5);
  });

  it('pads a multi-scene normal swath without wrapping', () => {
    const box = computePaddedFlyBbox([
      [10, 40, 11, 41],
      [11, 41, 13, 43],
    ]);
    expect(box.crossesAntimeridian).toBe(false);
    expect(box.west).toBeCloseTo(10 - 0.54, 5);
    expect(box.east).toBeCloseTo(13 + 0.54, 5);
    expect(box.south).toBeCloseTo(40 - 0.54, 5);
    expect(box.north).toBeCloseTo(43 + 0.54, 5);
  });

  it('keeps Prime Meridian crossings standard (non-wrapping)', () => {
    const box = computePaddedFlyBbox([
      [-2, 50, 0, 51],
      [0, 51, 2, 52],
    ]);
    expect(box.crossesAntimeridian).toBe(false);
    expect(box.west).toBeLessThan(0);
    expect(box.east).toBeGreaterThan(0);
    expect(box.east - box.west).toBeLessThan(10);
  });

  it('handles antimeridian-crossing swaths tightly with west > east', () => {
    const box = computePaddedFlyBbox([
      [178.5, 10, 179.9, 11],
      [-179.9, 11, -178.5, 12],
    ]);
    expect(box.crossesAntimeridian).toBe(true);
    expect(box.west).toBeGreaterThan(175);
    expect(box.east).toBeLessThan(-175);
  });

  it('clamps latitude to maxLat and skips invalid bboxes', () => {
    expect(computePaddedFlyBbox([])).toBeNull();
    expect(computePaddedFlyBbox([[10, 20, 5, 30]])).toBeNull();
    const polar = computePaddedFlyBbox([[0, 82, 5, 84.5]], { maxLat: 85 });
    expect(polar.north).toBe(85);
    expect(polar.south).toBeGreaterThan(75);
  });
});

describe('geoTargetLonLat', () => {
  const byId = (id) => IMAGERY_SPECS.find((s) => s.id === id);

  it('resolves centers for GOES, Himawari, and Meteosat specs', () => {
    expect(geoTargetLonLat(byId('goes-east'))).toEqual({ lon: -75, lat: 0 });
    expect(geoTargetLonLat(byId('goes-west'))).toEqual({ lon: -136, lat: 0 });
    expect(geoTargetLonLat(byId('himawari'))).toEqual({ lon: 140, lat: 0 });
    expect(geoTargetLonLat(byId('meteosat-mtg'))).toEqual({ lon: 0, lat: 0 });
    expect(geoTargetLonLat(byId('meteosat-iodc'))).toEqual({ lon: 45.5, lat: 0 });
  });

  it('returns null for global daily and STAC specs', () => {
    expect(geoTargetLonLat(byId('terra'))).toBeNull();
    expect(geoTargetLonLat(byId('sentinel-2a'))).toBeNull();
    expect(geoTargetLonLat(byId('sentinel-3a'))).toBeNull();
  });
});

describe('angularLonDiffDeg and shouldFlyToGeoOverlay', () => {
  it('computes shortest longitudinal arc across the antimeridian', () => {
    expect(angularLonDiffDeg(170, -170)).toBe(20);
    expect(angularLonDiffDeg(-170, 170)).toBe(20);
    expect(angularLonDiffDeg(10, -170)).toBe(180);
  });

  it('decides when to fly for GEO overlays', () => {
    // Already facing GOES-East (-75°) at full-disk altitude (22,000 km)
    expect(shouldFlyToGeoOverlay(-60, 22_000_000, -75)).toBe(false);
    // Facing Europe (10°) when turning on GOES-East (-75°)
    expect(shouldFlyToGeoOverlay(10, 22_000_000, -75)).toBe(true);
    // Across antimeridian near Himawari (140°) from -170° (diff = 50° > 45°)
    expect(shouldFlyToGeoOverlay(-170, 22_000_000, 140)).toBe(true);
    // Across antimeridian near -136° from +179° (diff = 45° -> no fly)
    expect(shouldFlyToGeoOverlay(179, 22_000_000, -136)).toBe(false);
    // Too zoomed in (< 8,000 km) or too far out (> 45,000 km)
    expect(shouldFlyToGeoOverlay(-75, 2_000_000, -75)).toBe(true);
    expect(shouldFlyToGeoOverlay(-75, 60_000_000, -75)).toBe(true);
  });
});

describe('computeEarthReturnCoords', () => {
  it('keeps mid-latitude coordinates centered at EARTH_OVERVIEW_ALT_M', () => {
    expect(computeEarthReturnCoords(12.5, 48.1)).toEqual({
      lon: 12.5,
      lat: 48.1,
      altM: EARTH_OVERVIEW_ALT_M,
    });
  });

  it('clamps polar latitudes to avoid gimbal lock', () => {
    expect(computeEarthReturnCoords(10, 89)).toEqual({
      lon: 10,
      lat: 75,
      altM: EARTH_OVERVIEW_ALT_M,
    });
    expect(computeEarthReturnCoords(-20, -88)).toEqual({
      lon: -20,
      lat: -75,
      altM: EARTH_OVERVIEW_ALT_M,
    });
  });

  it('wraps out-of-range longitudes into [-180, 180]', () => {
    expect(computeEarthReturnCoords(200, 10)).toEqual({
      lon: -160,
      lat: 10,
      altM: EARTH_OVERVIEW_ALT_M,
    });
    expect(computeEarthReturnCoords(-190, -10)).toEqual({
      lon: 170,
      lat: -10,
      altM: EARTH_OVERVIEW_ALT_M,
    });
  });

  it('falls back to (0, 0, EARTH_OVERVIEW_ALT_M) for non-finite inputs', () => {
    expect(computeEarthReturnCoords(NaN, 10)).toEqual({
      lon: 0,
      lat: 0,
      altM: EARTH_OVERVIEW_ALT_M,
    });
    expect(computeEarthReturnCoords(10, Infinity, -500)).toEqual({
      lon: 0,
      lat: 0,
      altM: EARTH_OVERVIEW_ALT_M,
    });
  });
});

describe('computeModelMinPixelSize', () => {
  it('hits anchor values at reference, swap, and clamp bounds', () => {
    expect(computeModelMinPixelSize(MODEL_PX_REF_M)).toBeCloseTo(MODEL_PX_REF, 5);
    expect(computeModelMinPixelSize(MODEL_SWAP_M)).toBeCloseTo(MODEL_PX_MIN, 5);
    expect(computeModelMinPixelSize(MODEL_SWAP_M * 2)).toBe(MODEL_PX_MIN);
    expect(computeModelMinPixelSize(1)).toBe(MODEL_PX_MAX);
  });

  it('decreases strictly monotonically from close-up to MODEL_SWAP_M with no flat plateau', () => {
    const dists = [50, 100, 200, 400, 1000, 3000, 10_000, 25_000, MODEL_SWAP_M];
    const sizes = dists.map((d) => computeModelMinPixelSize(d));
    for (let i = 1; i < sizes.length; i++) {
      expect(sizes[i]).toBeLessThan(sizes[i - 1]);
    }
  });

  it('falls back to MODEL_PX_REF for invalid distances', () => {
    expect(computeModelMinPixelSize(0)).toBe(MODEL_PX_REF);
    expect(computeModelMinPixelSize(-10)).toBe(MODEL_PX_REF);
    expect(computeModelMinPixelSize(NaN)).toBe(MODEL_PX_REF);
  });
});
