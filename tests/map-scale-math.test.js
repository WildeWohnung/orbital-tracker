import { describe, it, expect } from 'vitest';
import { formatScaleLabel, pickNiceScale, bboxDimensionsKm } from '../src/map-scale-math.js';

describe('formatScaleLabel', () => {
  it('formats metric labels cleanly', () => {
    expect(formatScaleLabel(50, 'metric')).toBe('50 m');
    expect(formatScaleLabel(500, 'metric')).toBe('500 m');
    expect(formatScaleLabel(1000, 'metric')).toBe('1 km');
    expect(formatScaleLabel(2000000, 'metric')).toBe('2,000 km');
  });

  it('formats imperial labels cleanly', () => {
    expect(formatScaleLabel(100 * 0.3048, 'imperial')).toBe('100 ft');
    expect(formatScaleLabel(0.5 * 1609.344, 'imperial')).toBe('0.5 mi');
    expect(formatScaleLabel(50 * 1609.344, 'imperial')).toBe('50 mi');
    expect(formatScaleLabel(1000 * 1609.344, 'imperial')).toBe('1,000 mi');
  });

  it('returns empty string for invalid inputs', () => {
    expect(formatScaleLabel(0, 'metric')).toBe('');
    expect(formatScaleLabel(-10, 'metric')).toBe('');
    expect(formatScaleLabel(NaN, 'metric')).toBe('');
  });
});

describe('pickNiceScale', () => {
  it('picks readable metric bars from close-up 10m-scene zoom to planetary zoom', () => {
    const close = pickNiceScale(0.8, { unit: 'metric' }); // ~80 m across 100 px
    expect(close).toEqual({ meters: 100, widthPx: 125, label: '100 m' });

    const city = pickNiceScale(100, { unit: 'metric' }); // 10 km across 100 px
    expect(city).toEqual({ meters: 10000, widthPx: 100, label: '10 km' });

    const regional = pickNiceScale(1000, { unit: 'metric' }); // 100 km across 100 px
    expect(regional).toEqual({ meters: 100000, widthPx: 100, label: '100 km' });

    const planetary = pickNiceScale(20000, { unit: 'metric' }); // 2,000 km across 100 px
    expect(planetary).toEqual({ meters: 2000000, widthPx: 100, label: '2,000 km' });
  });

  it('picks readable imperial bars', () => {
    const close = pickNiceScale(1.5, { unit: 'imperial' }); // ~492 ft across 100 px
    expect(close?.label).toBe('500 ft');
    expect(close?.widthPx).toBe(102);

    const wide = pickNiceScale(1500, { unit: 'imperial' }); // ~93 mi across 100 px
    expect(wide?.label).toBe('100 mi');
    expect(wide?.widthPx).toBe(107);
  });

  it('returns null for invalid or extreme out-of-range inputs', () => {
    expect(pickNiceScale(0)).toBeNull();
    expect(pickNiceScale(-5)).toBeNull();
    expect(pickNiceScale(Infinity)).toBeNull();
    expect(pickNiceScale(500000)).toBeNull(); // largest 5000km step is 10px < 24px
  });
});

describe('bboxDimensionsKm', () => {
  it('computes approximate physical width and height in km', () => {
    // 1° × 1° at equator is ~111 × 111 km
    expect(bboxDimensionsKm([10, 0, 11, 1])).toEqual({ widthKm: 111, heightKm: 111 });
    // At 60°N, longitude width halves (~cos 60° = 0.5)
    expect(bboxDimensionsKm([10, 59.5, 11, 60.5])).toEqual({ widthKm: 56, heightKm: 111 });
    // Unwrapped antimeridian Sentinel-3 bbox reports true swath width (~1,060 km), not 10,379 km
    const s3 = bboxDimensionsKm([-199.78, -80.22, -162.87, -69.76]);
    expect(s3?.heightKm).toBe(1164);
    expect(s3?.widthKm).toBeGreaterThan(950);
    expect(s3?.widthKm).toBeLessThan(1200);
  });

  it('returns null for invalid bboxes', () => {
    expect(bboxDimensionsKm(null)).toBeNull();
    expect(bboxDimensionsKm([10, 20, 5, 30])).toBeNull();
    expect(bboxDimensionsKm([10, 20, 15])).toBeNull();
  });
});
