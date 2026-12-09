// legend-prefs.js — which kinds of object the globe starts with.
//
// The opening view is the working satellites only.  It used to be everything
// in orbit — about 33,000 dots, half of them dead satellites, spent rocket
// stages and debris — and a first-time tester's first words were that the
// screen "seems a little bit overloaded" (a usability test, November 2026).
// The other three kinds are one tick away in the legend, and a visitor's
// choice of those three is remembered on their device, so someone who wants
// the whole sky gets it every time.  The four orbit rows always start on: an
// empty globe on the next visit would look broken, not chosen.

import { CATEGORIES } from './catalog-parse.js';

/** The kinds that start hidden, and whose setting is remembered. */
export const OPTIONAL_KINDS = ['DEAD', 'RB', 'DEB'];
export const PREFS_KEY = 'orbital.show';

/**
 * Pure: { category: shown? } for every legend row, from what was saved (the
 * raw localStorage string, or null).  Anything unreadable falls back to the
 * default; only the optional kinds are ever taken from it.
 */
export function initialVisibility(raw) {
  const out = Object.fromEntries(CATEGORIES.map((c) => [c, !OPTIONAL_KINDS.includes(c)]));
  let saved = null;
  try { saved = JSON.parse(raw); } catch { /* default */ }
  if (saved && typeof saved === 'object' && !Array.isArray(saved)) {
    for (const k of OPTIONAL_KINDS) if (typeof saved[k] === 'boolean') out[k] = saved[k];
  }
  return out;
}

/** Pure: what to save for the current settings. */
export const prefsToSave = (visible) => JSON.stringify(Object.fromEntries(OPTIONAL_KINDS.map((k) => [k, !!visible[k]])));
