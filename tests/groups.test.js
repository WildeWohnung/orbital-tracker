// groups.js — the numbers on the "Focus a group" chips.
import { describe, it, expect } from 'vitest';
import { tallyGroups } from '../src/groups.js';

const sat = (name, kind, owner) => ({ name, kind, meta: { owner } });
const CATALOG = [
  sat('STARLINK-1008', 'SAT', 'US'),
  sat('STARLINK-1010', 'SAT', 'US'),
  sat('STARLINK-24', 'DEAD', 'US'),          // a Starlink that has stopped working
  sat('ISS (ZARYA)', 'SAT', 'ISS'),
  sat('DELTA 2 R/B', 'RB', 'US'),
  sat('DELTA 1 DEB', 'DEB', 'US'),
  sat('FENGYUN 1C DEB', 'DEB', 'PRC'),
  sat('NAVSTAR 43 (USA 132)', 'SAT', 'US'),
];

describe('group chip numbers', () => {
  it('counts every member when every kind is shown', () => {
    const { all, shown } = tallyGroups(CATALOG);
    expect(all.starlink).toBe(3);
    expect(all.us).toBe(6);
    expect(all.gps).toBe(1);
    expect(shown).toEqual(all);
  });
  it('counts only the kinds ticked in the legend', () => {
    const { all, shown } = tallyGroups(CATALOG, (s) => s.kind === 'SAT');
    expect(shown.starlink).toBe(2);           // the dead Starlink is not among the dots
    expect(shown.us).toBe(3);                 // no American rocket bodies or debris
    expect(shown.prc).toBe(0);                // China has only a debris fragment here…
    expect(all.prc).toBe(1);                  // …but the chip is still offered
    expect(all.us).toBe(6);
  });
  it('a group with nothing in the catalog is zero both ways', () => {
    const { all, shown } = tallyGroups(CATALOG);
    expect(all.oneweb).toBe(0);
    expect(shown.oneweb).toBe(0);
  });
  it('includes Finnish (FIN) satellites under Europe', () => {
    const { all, shown } = tallyGroups([sat('ICEYE-X2', 'SAT', 'FIN')], (s) => s.kind === 'SAT');
    expect(all.esa).toBe(1);
    expect(shown.esa).toBe(1);
  });
});

describe('recently launched group', () => {
  const NOW = Date.parse('2026-12-22T12:00:00Z');
  const mk = (name, kind, launchDate) => ({ name, kind, meta: launchDate === undefined ? undefined : { owner: 'US', launchDate } });
  const LIST = [
    mk('NEW A', 'SAT', '2026-12-21'),
    mk('NEW B', 'RB', '2026-11-23'),
    mk('OLD', 'SAT', '2026-11-01'),
    mk('NO DATE', 'SAT', ''),
    mk('NO META', 'SAT', undefined),
  ];
  it('counts objects launched within the last 30 days', () => {
    expect(tallyGroups(LIST, undefined, NOW).all.recent).toBe(2);
  });
  it('shown follows the legend', () => {
    const { all, shown } = tallyGroups(LIST, (s) => s.kind === 'SAT', NOW);
    expect(all.recent).toBe(2);
    expect(shown.recent).toBe(1);
  });
});
