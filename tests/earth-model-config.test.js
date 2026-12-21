import { describe, it, expect } from 'vitest';
import {
  DEFAULT_EARTH_MODEL_ID,
  GAIA_SKY_BRIGHTNESS,
  GAIA_STAR_ALPHA,
  EARTH_MODELS,
  BORDERS_OVERLAY,
  getEarthModel,
  normalizeEarthPrefs,
  effectiveOverlayState,
  effectiveLighting,
  shouldShowTopBorders,
  useBrowserRecommendedResolutionFor,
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
      gaiaSky: false,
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

describe('Gaia sky constants', () => {
  it('uses dimmed backdrop 0.40 and 56k stars alpha 0.55', () => {
    expect(GAIA_SKY_BRIGHTNESS).toBe(0.40);
    expect(GAIA_STAR_ALPHA).toBe(0.55);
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

    expect(effectiveOverlayState(sat, defaults)).toEqual({
      supported: true,
      checked: false,
      label: 'Country borders & labels',
    });
    expect(effectiveOverlayState(light, defaults)).toEqual({
      supported: true,
      checked: true,
      label: 'Place & country labels',
    });
    expect(effectiveOverlayState(dark, defaults)).toEqual({
      supported: true,
      checked: true,
      label: 'Place & country labels',
    });

    const custom = normalizeEarthPrefs({ satBorders: true, mapLabels: false });
    expect(effectiveOverlayState(sat, custom).checked).toBe(true);
    expect(effectiveOverlayState(light, custom).checked).toBe(false);
    expect(effectiveOverlayState(dark, custom).checked).toBe(false);

    expect(effectiveOverlayState(streets, custom)).toEqual({
      supported: false,
      checked: true,
      label: 'Borders & labels (built in)',
    });
    expect(effectiveOverlayState(topo, custom)).toEqual({
      supported: false,
      checked: true,
      label: 'Borders & labels (built in)',
    });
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
  it('maps nativeResolution to Cesium useBrowserRecommendedResolution', () => {
    expect(useBrowserRecommendedResolutionFor(false)).toBe(true);
    expect(useBrowserRecommendedResolutionFor(true)).toBe(false);
  });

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
