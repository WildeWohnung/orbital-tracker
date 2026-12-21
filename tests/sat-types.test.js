import { describe, it, expect } from 'vitest';
import { classifySatType, SAT_TYPES } from '../src/sat-types.js';

describe('classifySatType', () => {
  it('defines all 6 functional categories', () => {
    expect(SAT_TYPES.map((t) => t.id)).toEqual(['eo', 'comms', 'nav', 'weather', 'science', 'tech']);
  });

  it('classifies via GCAT purpose codes when available', () => {
    expect(classifySatType({ name: 'OBJ-1', kind: 'SAT' }, [0, 'IMG-R'])).toBe('eo');
    expect(classifySatType({ name: 'OBJ-2', kind: 'SAT' }, [0, 'COM/TECH'])).toBe('comms');
    expect(classifySatType({ name: 'OBJ-3', kind: 'SAT' }, [0, 'NAV'])).toBe('nav');
    expect(classifySatType({ name: 'OBJ-4', kind: 'SAT' }, [0, 'MET'])).toBe('weather');
    expect(classifySatType({ name: 'OBJ-5', kind: 'SAT' }, [0, 'AST'])).toBe('science');
    expect(classifySatType({ name: 'OBJ-6', kind: 'SAT' }, [0, 'EW'])).toBe('tech');
  });

  it('falls back to name heuristics for recent launches without GCAT data', () => {
    expect(classifySatType({ name: 'SENTINEL-2C', kind: 'SAT' })).toBe('eo');
    expect(classifySatType({ name: 'STARLINK-31000', kind: 'SAT' })).toBe('comms');
    expect(classifySatType({ name: 'GPS III SV06', kind: 'SAT' })).toBe('nav');
    expect(classifySatType({ name: 'GOES-19', kind: 'SAT' })).toBe('weather');
    expect(classifySatType({ name: 'ISS (ZARYA)', kind: 'SAT' })).toBe('science');
    expect(classifySatType({ name: 'NROL-123', kind: 'SAT' })).toBe('tech');
    expect(classifySatType({ name: 'USA-345', kind: 'SAT' })).toBe('tech');
    expect(classifySatType({ name: 'USA 245', kind: 'SAT' })).toBe('tech');
    expect(classifySatType({ name: 'COSMOS 2554', kind: 'SAT' })).toBe('tech');
  });

  it('excludes rocket bodies and debris', () => {
    expect(classifySatType({ name: 'SENTINEL-2C DEB', kind: 'DEB' })).toBeNull();
    expect(classifySatType({ name: 'FALCON 9 R/B', kind: 'RB' })).toBeNull();
  });
});
