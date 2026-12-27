import { describe, it, expect } from 'vitest';
import { buildOrbitTrackOffsets } from '../src/orbit.js';

describe('buildOrbitTrackOffsets', () => {
  it('returns an empty array for invalid or non-positive periods', () => {
    expect(buildOrbitTrackOffsets(0)).toEqual([]);
    expect(buildOrbitTrackOffsets(-1000)).toEqual([]);
    expect(buildOrbitTrackOffsets(Number.NaN)).toEqual([]);
    expect(buildOrbitTrackOffsets(Number.POSITIVE_INFINITY)).toEqual([]);
  });

  it('produces symmetric, strictly monotonic offsets centered at 0 with seam at ±period/2', () => {
    const periodMs = 92.6 * 60_000;
    const offsets = buildOrbitTrackOffsets(periodMs);
    expect(offsets.length).toBe(1081);
    const mid = (offsets.length - 1) / 2;
    expect(offsets[mid]).toBe(0);
    expect(offsets[0]).toBe(-periodMs / 2);
    expect(offsets[offsets.length - 1]).toBe(periodMs / 2);

    for (let i = 1; i < offsets.length; i++) {
      expect(offsets[i]).toBeGreaterThan(offsets[i - 1]);
    }
    for (let i = 0; i < mid; i++) {
      expect(offsets[i]).toBeCloseTo(-offsets[offsets.length - 1 - i], 6);
    }

    const centerStep = offsets[mid + 1] - offsets[mid];
    const farStep = offsets[offsets.length - 1] - offsets[offsets.length - 2];
    expect(centerStep).toBeLessThan(1000); // < 1 s near LEO satellite
    expect(farStep).toBeGreaterThan(centerStep * 10);
  });
});
