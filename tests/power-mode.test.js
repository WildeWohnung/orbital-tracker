import { describe, it, expect } from 'vitest';
import {
  POWER_STORAGE_KEY,
  POWER_PROFILES,
  parseBatterySaverPref,
  getPowerProfile,
  shouldEarthRenderContinuously,
  shouldPropagateFullCatalog,
  shouldRecomputeKeplerBelt,
} from '../src/power-mode.js';

describe('POWER_PROFILES invariants', () => {
  it('uses a stable storage key and lighter saver settings than normal', () => {
    expect(POWER_STORAGE_KEY).toBe('orbital.batterySaver');
    const n = POWER_PROFILES.normal;
    const s = POWER_PROFILES.saver;
    expect(s.propagateMs).toBeGreaterThan(n.propagateMs);
    expect(s.coverageMs).toBeGreaterThan(n.coverageMs);
    expect(s.clockUiMs).toBeGreaterThan(n.clockUiMs);
    expect(n.targetFrameRate).toBeUndefined();
    expect(s.targetFrameRate).toBe(30);
    expect(s.msaaSamples).toBeLessThanOrEqual(n.msaaSamples);
    expect(s.msaaSamples).toBe(1);
    expect(s.maximumScreenSpaceError).toBeGreaterThan(n.maximumScreenSpaceError);
    expect(s.resolutionScale).toBeLessThan(n.resolutionScale);
    expect(n.disableBlur).toBe(false);
    expect(s.disableBlur).toBe(true);
    expect(n.disableAtmosphere).toBe(false);
    expect(s.disableAtmosphere).toBe(true);
    expect(s.beltMinSimDays).toBeGreaterThan(n.beltMinSimDays);
    expect(s.beltWallThrottleMs).toBeGreaterThan(n.beltWallThrottleMs);
  });
});

describe('parseBatterySaverPref', () => {
  it('accepts "1" and "true" only', () => {
    expect(parseBatterySaverPref('1')).toBe(true);
    expect(parseBatterySaverPref('true')).toBe(true);
    expect(parseBatterySaverPref('0')).toBe(false);
    expect(parseBatterySaverPref('false')).toBe(false);
    expect(parseBatterySaverPref(null)).toBe(false);
    expect(parseBatterySaverPref(undefined)).toBe(false);
    expect(parseBatterySaverPref('')).toBe(false);
  });
});

describe('getPowerProfile', () => {
  it('selects saver when truthy and normal when falsy', () => {
    expect(getPowerProfile(true)).toBe(POWER_PROFILES.saver);
    expect(getPowerProfile(false)).toBe(POWER_PROFILES.normal);
    expect(getPowerProfile(null)).toBe(POWER_PROFILES.normal);
  });
});

describe('shouldEarthRenderContinuously', () => {
  it('stays on-demand when idle in both modes', () => {
    expect(shouldEarthRenderContinuously({})).toBe(false);
    expect(shouldEarthRenderContinuously({ batterySaver: true })).toBe(false);
    expect(shouldEarthRenderContinuously({ batterySaver: false })).toBe(false);
  });

  it('renders continuously for follow, entity tracking, clip playback, and payload FOV even in saver mode', () => {
    expect(shouldEarthRenderContinuously({ batterySaver: true, following: true })).toBe(true);
    expect(shouldEarthRenderContinuously({ batterySaver: true, trackingEntity: true })).toBe(true);
    expect(shouldEarthRenderContinuously({ batterySaver: true, clipPlaying: true })).toBe(true);
    expect(shouldEarthRenderContinuously({ batterySaver: true, payloadFov: true })).toBe(true);
  });

  it('renders continuously when a satellite is selected only outside battery saver', () => {
    expect(shouldEarthRenderContinuously({ batterySaver: false, selected: true })).toBe(true);
    expect(shouldEarthRenderContinuously({ batterySaver: true, selected: true })).toBe(false);
  });
});

describe('shouldPropagateFullCatalog', () => {
  it('returns false when no full-catalog feature is active', () => {
    expect(shouldPropagateFullCatalog({})).toBe(false);
    expect(shouldPropagateFullCatalog({
      conjunctionsOn: false,
      coverageOn: false,
      groundStationSelected: false,
      skyChartVisible: false,
    })).toBe(false);
  });

  it('returns true whenever any full-catalog feature is active', () => {
    expect(shouldPropagateFullCatalog({ conjunctionsOn: true })).toBe(true);
    expect(shouldPropagateFullCatalog({ coverageOn: true })).toBe(true);
    expect(shouldPropagateFullCatalog({ groundStationSelected: true })).toBe(true);
    expect(shouldPropagateFullCatalog({ skyChartVisible: true })).toBe(true);
  });
});

describe('shouldRecomputeKeplerBelt', () => {
  it('always recomputes on force or uninitialized state', () => {
    expect(shouldRecomputeKeplerBelt({ force: true, lastWallMs: 100, nowMs: 100, lastSimDays: 0, simDays: 0, wallThrottleMs: 120, minSimDays: 0.05 })).toBe(true);
    expect(shouldRecomputeKeplerBelt({ force: false, lastWallMs: -1, nowMs: 100, lastSimDays: 0, simDays: 0, wallThrottleMs: 120, minSimDays: 0.05 })).toBe(true);
    expect(shouldRecomputeKeplerBelt({ force: false, lastWallMs: 100, nowMs: 100, lastSimDays: null, simDays: 0, wallThrottleMs: 120, minSimDays: 0.05 })).toBe(true);
  });

  it('requires both wall-clock throttle and minimum sim-day delta', () => {
    const base = { force: false, lastWallMs: 1000, lastSimDays: 10, wallThrottleMs: 120, minSimDays: 0.05 };
    expect(shouldRecomputeKeplerBelt({ ...base, nowMs: 1119, simDays: 11 })).toBe(false);
    expect(shouldRecomputeKeplerBelt({ ...base, nowMs: 1500, simDays: 10.01 })).toBe(false);
    expect(shouldRecomputeKeplerBelt({ ...base, nowMs: 1120, simDays: 10.05 })).toBe(true);
    expect(shouldRecomputeKeplerBelt({ ...base, nowMs: 1120, simDays: 9.95 })).toBe(true);
  });
});
