// legend-prefs.js — what the globe opens with, and what is remembered.
import { describe, it, expect } from 'vitest';
import { initialVisibility, prefsToSave, OPTIONAL_KINDS } from '../src/legend-prefs.js';
import { CATEGORIES } from '../src/catalog-parse.js';

describe('initialVisibility — which legend rows start ticked', () => {
  it('opens on the working satellites only', () => {
    expect(initialVisibility(null)).toEqual({ LEO: true, MEO: true, GEO: true, HEO: true, DEAD: false, RB: false, DEB: false });
  });
  it('has an answer for every legend row', () => {
    expect(Object.keys(initialVisibility(null)).sort()).toEqual([...CATEGORIES].sort());
  });
  it('brings back what the visitor chose for the three optional kinds', () => {
    const v = initialVisibility(JSON.stringify({ DEAD: true, RB: false, DEB: true }));
    expect([v.DEAD, v.RB, v.DEB]).toEqual([true, false, true]);
  });
  it('never starts with an orbit row off, whatever was saved', () => {
    const v = initialVisibility(JSON.stringify({ LEO: false, MEO: false, GEO: false, HEO: false, DEB: true }));
    expect([v.LEO, v.MEO, v.GEO, v.HEO, v.DEB]).toEqual([true, true, true, true, true]);
  });
  it('falls back to the default on anything unreadable', () => {
    const fresh = initialVisibility(null);
    for (const raw of ['', 'not json', '[]', '"yes"', '42', 'null', '{"DEB":"true","RB":1,"DEAD":null}', '{"__proto__":{"DEB":true}}']) {
      expect(initialVisibility(raw)).toEqual(fresh);
    }
  });
});

describe('prefsToSave', () => {
  it('saves the three optional kinds and nothing else', () => {
    const saved = JSON.parse(prefsToSave({ LEO: false, MEO: true, GEO: true, HEO: true, DEAD: true, RB: false, DEB: true }));
    expect(Object.keys(saved)).toEqual(OPTIONAL_KINDS);
    expect(saved).toEqual({ DEAD: true, RB: false, DEB: true });
  });
  it('round-trips', () => {
    const chosen = { ...initialVisibility(null), RB: true };
    expect(initialVisibility(prefsToSave(chosen))).toEqual(chosen);
  });
});
