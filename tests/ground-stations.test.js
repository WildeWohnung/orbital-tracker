import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { inAzSector, stationMatchesSat, findStationContacts, buildHorizonPolygon } from '../src/ground-stations-math.js';
import { DEG2RAD, stationFrameKm } from '../src/astro.js';

const GS_DATA = JSON.parse(readFileSync(new URL('../public/data/ground-stations.json', import.meta.url), 'utf8'));

describe('ground-stations.json schema & curation', () => {
  it('contains valid categories and curated stations', () => {
    expect(GS_DATA.v).toBe(1);
    expect(GS_DATA.categories.length).toBeGreaterThanOrEqual(8);
    expect(GS_DATA.stations.length).toBeGreaterThanOrEqual(85);
    const catIds = new Set(GS_DATA.categories.map((c) => c.id));
    expect(catIds.has('galileo')).toBe(true);
    expect(catIds.has('gnss')).toBe(true);
    for (const st of GS_DATA.stations) {
      expect(catIds.has(st.category)).toBe(true);
      expect(st.lat).toBeGreaterThanOrEqual(-90);
      expect(st.lat).toBeLessThanOrEqual(90);
      expect(st.lon).toBeGreaterThanOrEqual(-180);
      expect(st.lon).toBeLessThanOrEqual(180);
    }
  });
});

describe('inAzSector', () => {
  it('handles full-circle sensors and wrap-around sectors like Cape Cod (347..227)', () => {
    expect(inAzSector(120, 0, 360)).toBe(true);
    expect(inAzSector(350, 347, 227)).toBe(true);
    expect(inAzSector(0, 347, 227)).toBe(true);
    expect(inAzSector(180, 347, 227)).toBe(true);
    expect(inAzSector(280, 347, 227)).toBe(false);
    expect(inAzSector(180, 120, 240)).toBe(true);
    expect(inAzSector(90, 120, 240)).toBe(false);
  });
});

describe('findStationContacts & stationMatchesSat', () => {
  it('filters relevant vs all visible contacts correctly', () => {
    const kiruna = GS_DATA.stations.find((s) => s.id === 'est-kiruna');
    const frame = stationFrameKm(kiruna.lat * DEG2RAD, kiruna.lon * DEG2RAD, kiruna.altM);
    // Place two synthetic satellites 600 km straight up (zenith) above Kiruna
    const satPosM = [
      (frame.pos[0] + frame.up[0] * 600) * 1000,
      (frame.pos[1] + frame.up[1] * 600) * 1000,
      (frame.pos[2] + frame.up[2] * 600) * 1000,
    ];
    const catalog = [
      { norad: 60989, name: 'SENTINEL-2C', kind: 'SAT', regime: 'LEO', meta: { owner: 'ESA' } },
      { norad: 50001, name: 'STARLINK-3000', kind: 'SAT', regime: 'LEO', meta: { owner: 'US' } },
    ];
    const buf = new Float64Array([...satPosM, ...satPosM]);

    expect(stationMatchesSat(kiruna, catalog[0])).toBe(true);
    expect(stationMatchesSat(kiruna, catalog[1])).toBe(false);

    const relevant = findStationContacts(kiruna, catalog, buf, { mode: 'relevant' });
    expect(relevant.map((c) => c.sat.norad)).toEqual([60989]);
    expect(relevant[0].el).toBeGreaterThan(85);

    const all = findStationContacts(kiruna, catalog, buf, { mode: 'all' });
    expect(all.map((c) => c.sat.norad)).toEqual([60989, 50001]);
  });

  it('builds closed horizon rings and wedges', () => {
    const kiruna = GS_DATA.stations.find((s) => s.id === 'est-kiruna');
    const cod = GS_DATA.stations.find((s) => s.id === 'surv-capecod');
    const ring = buildHorizonPolygon(kiruna, 800, 36);
    const wedge = buildHorizonPolygon(cod, 800, 36);
    expect(ring.length).toBeGreaterThan(20);
    expect(wedge[0]).toEqual([cod.lon, cod.lat]);
    expect(wedge[wedge.length - 1]).toEqual([cod.lon, cod.lat]);

    const polar = buildHorizonPolygon({ lat: 90, lon: 0, minEl: 5 }, 800, 36);
    expect(polar.length).toBeGreaterThan(20);
    for (const [lon, lat] of polar) {
      expect(Number.isFinite(lon)).toBe(true);
      expect(Number.isFinite(lat)).toBe(true);
    }
  });
});
