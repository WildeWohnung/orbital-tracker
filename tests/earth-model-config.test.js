import { describe, it, expect } from 'vitest';
import {
  DEFAULT_EARTH_MODEL_ID,
  EARTH_MODELS,
  BORDERS_OVERLAY,
  getEarthModel,
  normalizeEarthPrefs,
  effectiveOverlayState,
  effectiveLighting,
  effectiveGaiaSky,
  effectiveGaiaStars,
  shouldShowTopBorders,
  effectivePixelRatio,
  formatPixelRatio,
} from '../src/earth-model-config.js';

describe('EARTH_MODELS catalog', () => {
  it('has unique IDs with satellite first and valid MapServer configs', () => {
    expect(EARTH_MODELS.length).toBeGreaterThanOrEqual(5);
    expect(EARTH_MODELS[0].id).toBe(DEFAULT_EARTH_MODEL_ID);
    const ids = new Set();
    for (const m of EARTH_MODELS) {
      expect(ids.has(m.id)).toBe(false);
      ids.add(m.id);
      expect(m.name.length).toBeGreaterThan(0);
      expect(m.subtitle.length).toBeGreaterThan(0);
      expect(m.credit.length).toBeGreaterThan(0);
      expect(m.url).toMatch(/^https:\/\/services\.arcgisonline\.com\/.*\/MapServer$/);
      expect(m.baseColor).toMatch(/^#[0-9a-fA-F]{6}$/);
      if (m.overlay) {
        expect(m.overlay.url).toMatch(/^https:\/\/services\.arcgisonline\.com\/.*\/MapServer$/);
        expect(m.overlay.label.length).toBeGreaterThan(0);
        expect(m.overlay.prefKey.length).toBeGreaterThan(0);
      }
    }
  });
});

describe('getEarthModel', () => {
  it('resolves known IDs and falls back to satellite on invalid values', () => {
    for (const m of EARTH_MODELS) {
      expect(getEarthModel(m.id)).toBe(m);
    }
    expect(getEarthModel('unknown')).toBe(EARTH_MODELS[0]);
    expect(getEarthModel(null)).toBe(EARTH_MODELS[0]);
    expect(getEarthModel(undefined)).toBe(EARTH_MODELS[0]);
  });
});

describe('normalizeEarthPrefs', () => {
  it('returns default prefs for missing or malformed inputs', () => {
    const defaults = {
      id: 'satellite',
      satBorders: false,
      mapLabels: true,
      satLighting: true,
      mapLighting: false,
      bordersAboveImagery: false,
      gaiaSky: true,
      gaiaStars: true,
      nativeResolution: false,
    };
    expect(normalizeEarthPrefs(null)).toEqual(defaults);
    expect(normalizeEarthPrefs(undefined)).toEqual(defaults);
    expect(normalizeEarthPrefs('bad')).toEqual(defaults);
    expect(normalizeEarthPrefs({
      id: 'nonexistent',
      satBorders: 'yes',
      mapLabels: 0,
      satLighting: null,
      mapLighting: 1,
      bordersAboveImagery: 'true',
      gaiaSky: 'yes',
      gaiaStars: 'no',
      nativeResolution: 'yes',
    })).toEqual(defaults);
  });

  it('preserves valid IDs and boolean preferences', () => {
    expect(normalizeEarthPrefs({
      id: 'dark',
      satBorders: true,
      mapLabels: false,
      satLighting: false,
      mapLighting: true,
      bordersAboveImagery: true,
      gaiaSky: true,
      gaiaStars: false,
      nativeResolution: true,
    })).toEqual({
      id: 'dark',
      satBorders: true,
      mapLabels: false,
      satLighting: false,
      mapLighting: true,
      bordersAboveImagery: true,
      gaiaSky: true,
      gaiaStars: false,
      nativeResolution: true,
    });
  });
});

describe('effectiveOverlayState', () => {
  it('reflects overlay support and user preferences per model', () => {
    const defaults = normalizeEarthPrefs(null);
    const sat = getEarthModel('satellite');
    const light = getEarthModel('light');
    const dark = getEarthModel('dark');
    const streets = getEarthModel('streets');
    const topo = getEarthModel('topo');

    const satState = effectiveOverlayState(sat, defaults);
    expect(satState).toMatchObject({ supported: true, checked: false });
    expect(satState.label.length).toBeGreaterThan(0);

    const lightState = effectiveOverlayState(light, defaults);
    expect(lightState).toMatchObject({ supported: true, checked: true });
    expect(lightState.label.length).toBeGreaterThan(0);

    const darkState = effectiveOverlayState(dark, defaults);
    expect(darkState).toMatchObject({ supported: true, checked: true });
    expect(darkState.label.length).toBeGreaterThan(0);

    const custom = normalizeEarthPrefs({ satBorders: true, mapLabels: false });
    expect(effectiveOverlayState(sat, custom).checked).toBe(true);
    expect(effectiveOverlayState(light, custom).checked).toBe(false);
    expect(effectiveOverlayState(dark, custom).checked).toBe(false);

    const streetsState = effectiveOverlayState(streets, custom);
    expect(streetsState).toMatchObject({ supported: false, checked: true });
    expect(streetsState.label.length).toBeGreaterThan(0);

    const topoState = effectiveOverlayState(topo, custom);
    expect(topoState).toMatchObject({ supported: false, checked: true });
    expect(topoState.label.length).toBeGreaterThan(0);
  });
});

describe('effectiveLighting', () => {
  it('keeps satellite and map lighting preferences independent', () => {
    const prefs = normalizeEarthPrefs(null);
    expect(effectiveLighting(getEarthModel('satellite'), prefs)).toBe(true);
    expect(effectiveLighting(getEarthModel('streets'), prefs)).toBe(false);
    expect(effectiveLighting(getEarthModel('light'), prefs)).toBe(false);
    expect(effectiveLighting(getEarthModel('dark'), prefs)).toBe(false);
    expect(effectiveLighting(getEarthModel('topo'), prefs)).toBe(false);

    const flipped = normalizeEarthPrefs({ satLighting: false, mapLighting: true });
    expect(effectiveLighting(getEarthModel('satellite'), flipped)).toBe(false);
    expect(effectiveLighting(getEarthModel('streets'), flipped)).toBe(true);
  });

  it('defaults lighting off when global satellite imagery is active unless overridden', () => {
    const prefs = normalizeEarthPrefs({ satLighting: true, mapLighting: true });
    const sat = getEarthModel('satellite');
    expect(effectiveLighting(sat, prefs, { globalImageryActive: true })).toBe(false);
    expect(effectiveLighting(sat, prefs, { globalImageryActive: true, lightingOverride: false })).toBe(false);
    expect(effectiveLighting(sat, prefs, { globalImageryActive: true, lightingOverride: true })).toBe(true);
    expect(effectiveLighting(sat, prefs, { globalImageryActive: false })).toBe(true);
  });
});

describe('effectiveGaiaSky & effectiveGaiaStars', () => {
  it('defaults Real Sky on and turns it off automatically in battery saver', () => {
    const defaults = normalizeEarthPrefs(null);
    expect(effectiveGaiaSky(defaults, false)).toBe(true);
    expect(effectiveGaiaStars(defaults, false)).toBe(true);
    expect(effectiveGaiaSky(defaults, true)).toBe(false);
    expect(effectiveGaiaStars(defaults, true)).toBe(false);

    const skyOff = normalizeEarthPrefs({ gaiaSky: false, gaiaStars: true });
    expect(effectiveGaiaSky(skyOff, false)).toBe(false);
    expect(effectiveGaiaStars(skyOff, false)).toBe(false);

    const starsOff = normalizeEarthPrefs({ gaiaSky: true, gaiaStars: false });
    expect(effectiveGaiaSky(starsOff, false)).toBe(true);
    expect(effectiveGaiaStars(starsOff, false)).toBe(false);
  });
});

describe('BORDERS_OVERLAY & shouldShowTopBorders', () => {
  it('defines a valid Esri World_Boundaries_and_Places overlay', () => {
    expect(BORDERS_OVERLAY.url).toMatch(/^https:\/\/services\.arcgisonline\.com\/.*World_Boundaries_and_Places\/MapServer$/);
    expect(BORDERS_OVERLAY.credit.length).toBeGreaterThan(0);
    expect(BORDERS_OVERLAY.label.length).toBeGreaterThan(0);
  });

  it('enables top borders only when preference is true and imagery is active', () => {
    const off = normalizeEarthPrefs({ bordersAboveImagery: false });
    const on = normalizeEarthPrefs({ bordersAboveImagery: true });
    expect(shouldShowTopBorders(off, false)).toBe(false);
    expect(shouldShowTopBorders(off, true)).toBe(false);
    expect(shouldShowTopBorders(on, false)).toBe(false);
    expect(shouldShowTopBorders(on, true)).toBe(true);
  });
});

describe('native resolution (HiDPI) helpers', () => {
  it('computes effectivePixelRatio with safe fallbacks', () => {
    expect(effectivePixelRatio(false, 1.5)).toBe(1);
    expect(effectivePixelRatio(true, 1.5)).toBe(1.5);
    expect(effectivePixelRatio(true, 2)).toBe(2);
    expect(effectivePixelRatio(true, 0)).toBe(1);
    expect(effectivePixelRatio(true, -2)).toBe(1);
    expect(effectivePixelRatio(true, Number.NaN)).toBe(1);
    expect(effectivePixelRatio(true, Number.POSITIVE_INFINITY)).toBe(1);
  });

  it('formats pixel ratio labels concisely', () => {
    expect(formatPixelRatio(1)).toBe('1×');
    expect(formatPixelRatio(1.5)).toBe('1.5×');
    expect(formatPixelRatio(1.25)).toBe('1.25×');
    expect(formatPixelRatio(1.3333)).toBe('1.33×');
    expect(formatPixelRatio(0)).toBe('1×');
    expect(formatPixelRatio(Number.NaN)).toBe('1×');
  });
});
