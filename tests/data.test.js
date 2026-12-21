// TLE parsing + orbit-regime classification (pure functions from data.js).
import { describe, it, expect } from 'vitest';
import { parseTLEs, parseSatcat, inferOwnerFromName, classifyRegime, tleEpochMs, feedFailureKind, activeListNote, orbitFromElements, withMeta } from '../src/data.js';

const ISS = `ISS (ZARYA)
1 25544U 98067A   26001.50000000  .00016717  00000-0  10270-3 0  9002
2 25544  51.6400 208.9163 0006317  69.9862 290.2600 15.54225995 12406`;

describe('parseTLEs', () => {
  it('parses a 3LE block with name, ids and launch year', () => {
    const out = parseTLEs(ISS);
    expect(out).toHaveLength(1);
    expect(out[0].name).toBe('ISS (ZARYA)');
    expect(out[0].norad).toBe(25544);
    expect(out[0].launchYear).toBe(1998);
    expect(out[0].l2.startsWith('2 25544')).toBe(true);
  });
  it('skips malformed entries without derailing', () => {
    const out = parseTLEs(`garbage line\n${ISS}\ntrailing junk`);
    expect(out).toHaveLength(1);
  });
});

describe('tleEpochMs', () => {
  it('parses the epoch (year pivot + fractional day-of-year)', () => {
    // ISS TLE above: epoch 26001.50000000 → 2026 day 1.5 → 2026-01-01T12:00Z
    const l1 = ISS.split('\n')[1];
    expect(tleEpochMs(l1)).toBe(Date.UTC(2026, 0, 1) + 0.5 * 86400000);
  });
  it('applies the 1957 two-digit-year pivot', () => {
    const y99 = '1 00005U 58002B   99001.00000000  .0 0  0 0';
    const y01 = '1 00005U 58002B   01001.00000000  .0 0  0 0';
    expect(tleEpochMs(y99)).toBe(Date.UTC(1999, 0, 1));
    expect(tleEpochMs(y01)).toBe(Date.UTC(2001, 0, 1));
  });
});

describe('classifyRegime', () => {
  it('classifies by SATCAT period when present', () => {
    expect(classifyRegime({ period: 92.9, apogee: 421, perigee: 415 }, null)).toBe('LEO');
    expect(classifyRegime({ period: 1436, apogee: 35795, perigee: 35779 }, null)).toBe('GEO');
    expect(classifyRegime({ period: 718, apogee: 39100, perigee: 1000 }, null)).toBe('HEO');   // Molniya-like
  });
  it('falls back to TLE mean motion when SATCAT is missing', () => {
    expect(classifyRegime(null, 15.54)).toBe('LEO');     // ISS: 1440/15.54 ≈ 93 min
    expect(classifyRegime(null, 1.0027)).toBe('GEO');    // geosynchronous
  });
});

describe('feedFailureKind', () => {
  it('names why new data did not arrive, without any detail', () => {
    expect(feedFailureKind(Object.assign(new Error('The operation was aborted.'), { name: 'AbortError' }))).toBe('timeout');
    expect(feedFailureKind(new Error('HTTP 404'))).toBe('http-4xx');
    expect(feedFailureKind(new Error('HTTP 503'))).toBe('http-5xx');
    expect(feedFailureKind(new Error('HTTP 301'))).toBe('http-other');
    expect(feedFailureKind(new TypeError('Failed to fetch'))).toBe('network');
    expect(feedFailureKind(new SyntaxError('Unexpected token < in JSON'))).toBe('bad-data');
    expect(feedFailureKind(Object.assign(new Error('meta.json has no stamp'), { name: 'BadData' }))).toBe('bad-data');
  });
  it('never throws on an odd rejection value', () => {
    for (const v of [undefined, null, 'boom', 42, {}]) expect(feedFailureKind(v)).toBe('network');
  });
  it('only ever returns one of a fixed set of words', () => {
    const kinds = new Set(['timeout', 'http-4xx', 'http-5xx', 'http-other', 'network', 'bad-data']);
    for (const m of ['HTTP 404', 'HTTP 999', 'HTTP', 'secret-token=abc123', '']) expect(kinds.has(feedFailureKind(new Error(m)))).toBe(true);
  });
});

// The orbits come from Space-Track and the list of which satellites are active
// from CelesTrak.  When CelesTrak is down the last list stays in use.
describe('activeListNote — the active list is older than the data it was used with', () => {
  const DAY = 86_400_000;
  const fetchedAt = Date.UTC(2026, 10, 25, 14, 40);
  it('says nothing in the ordinary rhythm: a list from the same day, or the day before', () => {
    expect(activeListNote({ fetchedAt, activeListAt: fetchedAt })).toBe('');
    expect(activeListNote({ fetchedAt, activeListAt: fetchedAt - 23.7 * 3_600_000 })).toBe('');
  });
  it('says nothing for one failed day and the hold that follows it', () => {
    expect(activeListNote({ fetchedAt, activeListAt: fetchedAt - 2.9 * DAY })).toBe('');
  });
  it('names the list\'s date once it lags the data by three days', () => {
    expect(activeListNote({ fetchedAt, activeListAt: fetchedAt - 3 * DAY }))
      .toBe('list of active satellites: 22 Nov 2026 · a few may be shown as active or inactive wrongly');
    expect(activeListNote({ fetchedAt, activeListAt: Date.UTC(2026, 9, 31, 23, 59) })).toContain('31 Oct 2026');   // UTC, whatever the device's zone
  });
  it('goes by the gap between the two, not by how long ago either was: an old saved copy is not an outage', () => {
    const old = Date.UTC(2026, 5, 1);
    expect(activeListNote({ fetchedAt: old, activeListAt: old - 3_600_000 })).toBe('');
  });
  it('says nothing when either date is unknown (the bundled snapshot, a site from before the list was dated)', () => {
    for (const bad of [null, undefined, NaN, 0, 'yesterday']) {
      expect(activeListNote({ fetchedAt, activeListAt: bad })).toBe('');
      expect(activeListNote({ fetchedAt: bad, activeListAt: fetchedAt - 9 * DAY })).toBe('');
    }
    expect(activeListNote({})).toBe('');
  });
});

describe('orbitFromElements and withMeta without SATCAT row (Sentinel-2C)', () => {
  const S2C = `SENTINEL-2C
1 60989U 24157A   26327.19351651  .00000074  00000-0  44881-4 0  9992
2 60989  98.5723  39.6967 0000937 108.9777 251.1508 14.30816161115725`;

  it('derives complete orbital parameters and infers ESA owner when SATCAT lacks the entry', () => {
    const parsed = parseTLEs(S2C);
    const [sat] = withMeta(parsed, new Map());
    expect(sat.norad).toBe(60989);
    expect(sat.regime).toBe('LEO');
    expect(sat.meta).toBeTruthy();
    expect(sat.meta.period).toBeCloseTo(100.64, 1);
    expect(sat.meta.inclination).toBeCloseTo(98.5723, 3);
    expect(sat.meta.apogee).toBeGreaterThan(770);
    expect(sat.meta.apogee).toBeLessThan(810);
    expect(sat.meta.perigee).toBeGreaterThan(770);
    expect(sat.meta.perigee).toBeLessThan(810);
    expect(sat.meta.eccentricity).toBeCloseTo(0.0000937, 6);
    expect(sat.meta.epochMs).toBeGreaterThan(Date.UTC(2026, 10, 1));
    expect(sat.meta.intlDes).toBe('2024-157A');
    expect(sat.meta.owner).toBe('ESA');
    expect(sat.meta.ownerInferred).toBe(true);
  });

  it('fills missing orbit fields from elements even when SATCAT has an incomplete row', () => {
    const parsed = parseTLEs(S2C);
    const partialSatcat = new Map([[60989, { intlDes: '', owner: 'ESA', launchDate: '2024-09-05', launchSite: 'FRGUI', period: null, inclination: null, apogee: null, perigee: null, type: 'PAY' }]]);
    const [sat] = withMeta(parsed, partialSatcat);
    expect(sat.meta.period).toBeCloseTo(100.64, 1);
    expect(sat.meta.inclination).toBeCloseTo(98.5723, 3);
    expect(sat.meta.owner).toBe('ESA');
    expect(sat.meta.ownerInferred).toBeUndefined();
    expect(orbitFromElements(parsed[0].l1, parsed[0].l2).eccentricity).toBeCloseTo(0.0000937, 6);
  });

  it('infers UK owner for SKYNET and preserves 0 values in parseSatcat', () => {
    expect(inferOwnerFromName('SKYNET 5C')).toBe('UK');
    const csv = [
      'OBJECT_NAME,OBJECT_ID,NORAD_CAT_ID,OWNER,LAUNCH_DATE,LAUNCH_SITE,PERIOD,INCLINATION,APOGEE,PERIGEE,OBJECT_TYPE',
      'EQ-TEST,2026-001A,99901,ESA,2026-01-01,FRGUI,1436,0,35786,0,PAY',
    ].join('\n');
    const map = parseSatcat(csv, new Set([99901]));
    const row = map.get(99901);
    expect(row.inclination).toBe(0);
    expect(row.perigee).toBe(0);
    expect(row.period).toBe(1436);
  });
});
