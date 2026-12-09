import { describe, it, expect, beforeEach } from 'vitest';
import {
  setAboutNames,
  fullNameFor,
  displayNameFor,
  searchRankFor,
  matchesQuery,
  cleanWikiTitle,
  isWikiExpansionOf,
} from '../src/sat-names.js';

beforeEach(() => {
  setAboutNames(null);
});

describe('curated satellite full names and search ranking', () => {
  it('expands CXO and allows searching by both chandra and cxo', () => {
    const cxo = { norad: 25867, name: 'CXO', kind: 'SAT' };
    expect(fullNameFor(cxo)).toBe('Chandra X-ray Observatory');
    expect(displayNameFor(cxo)).toBe('Chandra X-ray Observatory (CXO)');
    expect(searchRankFor(cxo, 'CHANDRA')).toBe(2);
    expect(searchRankFor(cxo, 'CXO')).toBe(2);
    expect(searchRankFor(cxo, 'OBSERVATORY')).toBe(3);
    expect(searchRankFor(cxo, '25867', true)).toBe(0);
    expect(matchesQuery(cxo, 'CHANDRA')).toBe(true);
  });

  it('expands flagship observatories, stations, and science satellites', () => {
    const cases = [
      [{ norad: 20580, name: 'HST', kind: 'SAT' }, 'Hubble Space Telescope', 'HUBBLE'],
      [{ norad: 25544, name: 'ISS (ZARYA)', kind: 'SAT' }, 'International Space Station', 'INTERNATIONAL SPACE'],
      [{ norad: 33053, name: 'FGRST (GLAST)', kind: 'SAT' }, 'Fermi Gamma-ray Space Telescope', 'FERMI'],
      [{ norad: 48274, name: 'CSS (TIANHE)', kind: 'SAT' }, 'Tiangong Space Station', 'TIANGONG'],
      [{ norad: 36395, name: 'SDO', kind: 'SAT' }, 'Solar Dynamics Observatory', 'SOLAR DYNAMICS'],
      [{ norad: 40376, name: 'SMAP', kind: 'SAT' }, 'Soil Moisture Active Passive', 'SOIL MOISTURE'],
      [{ norad: 54754, name: 'SWOT', kind: 'SAT' }, 'Surface Water and Ocean Topography', 'TOPOGRAPHY'],
      [{ norad: 39574, name: 'GPM-CORE', kind: 'SAT' }, 'Global Precipitation Measurement', 'PRECIPITATION'],
      [{ norad: 40059, name: 'OCO 2', kind: 'SAT' }, 'Orbiting Carbon Observatory 2', 'CARBON'],
      [{ norad: 57800, name: 'XRISM', kind: 'SAT' }, 'X-Ray Imaging and Spectroscopy Mission', 'SPECTROSCOPY'],
      [{ norad: 58928, name: 'PACE', kind: 'SAT' }, 'Plankton, Aerosol, Cloud, ocean Ecosystem', 'PLANKTON'],
      [{ norad: 65053, name: 'NISAR', kind: 'SAT' }, 'NASA-ISRO Synthetic Aperture Radar', 'SYNTHETIC'],
      [{ norad: 49954, name: 'IXPE', kind: 'SAT' }, 'Imaging X-ray Polarimetry Explorer', 'POLARIMETRY'],
      [{ norad: 38358, name: 'NUSTAR', kind: 'SAT' }, 'Nuclear Spectroscopic Telescope Array', 'NUCLEAR'],
      [{ norad: 38752, name: 'RBSP-A', kind: 'SAT' }, 'Van Allen Probe A', 'VAN ALLEN'],
    ];

    for (const [sat, expectedFull, query] of cases) {
      expect(fullNameFor(sat)).toBe(expectedFull);
      expect(searchRankFor(sat, query)).toBeGreaterThanOrEqual(2);
      expect(searchRankFor(sat, query)).toBeLessThanOrEqual(3);
    }

    // Aliases on curated entries also match
    expect(searchRankFor({ norad: 25544, name: 'ISS (ZARYA)', kind: 'SAT' }, 'ISS')).toBe(2);
    expect(searchRankFor({ norad: 25544, name: 'ISS (ZARYA)', kind: 'SAT' }, 'ZARYA')).toBe(2);
    expect(searchRankFor({ norad: 33053, name: 'FGRST (GLAST)', kind: 'SAT' }, 'GLAST')).toBe(2);
    expect(searchRankFor({ norad: 48274, name: 'CSS (TIANHE)', kind: 'SAT' }, 'TIANHE')).toBe(2);
  });

  it('expands numbered families via pattern rules', () => {
    const cyg = { norad: 41887, name: 'CYGFM01', kind: 'SAT' };
    expect(fullNameFor(cyg)).toBe('CYGNSS 1');
    expect(searchRankFor(cyg, 'CYGNSS')).toBe(2);
    expect(searchRankFor(cyg, 'CYCLONE')).toBe(2);

    const mms = { norad: 40482, name: 'MMS 1', kind: 'SAT' };
    expect(fullNameFor(mms)).toBe('Magnetospheric Multiscale 1');
    expect(searchRankFor(mms, 'MAGNETOSPHERIC')).toBe(2);

    const tdrs = { norad: 42915, name: 'TDRS 13', kind: 'SAT' };
    expect(fullNameFor(tdrs)).toBe('Tracking and Data Relay Satellite 13');
    expect(searchRankFor(tdrs, 'TRACKING AND DATA RELAY')).toBe(2);

    const goes = { norad: 41866, name: 'GOES 16', kind: 'SAT' };
    expect(fullNameFor(goes)).toBe('Geostationary Operational Environmental Satellite 16');
    expect(searchRankFor(goes, 'GOES-16')).toBe(2);
    expect(searchRankFor(goes, 'GEOSTATIONARY')).toBe(2);

    // THEMIS A keeps compact display name while matching full expansion alias
    const themis = { norad: 30580, name: 'THEMIS A', kind: 'SAT' };
    expect(fullNameFor(themis)).toBeNull();
    expect(searchRankFor(themis, 'TIME HISTORY')).toBe(2);
  });

  it('never expands debris or rocket bodies', () => {
    const deb = { norad: 25867, name: 'CXO DEB', kind: 'DEB' };
    const rb = { norad: 41866, name: 'GOES 16 R/B', kind: 'RB' };
    expect(fullNameFor(deb)).toBeNull();
    expect(fullNameFor(rb)).toBeNull();
    expect(displayNameFor(deb)).toBe('CXO DEB');
    expect(displayNameFor(rb)).toBe('GOES 16 R/B');
  });
});

describe('guarded about.json Wikipedia fallback', () => {
  it('cleans underscores and trailing generic disambiguators', () => {
    expect(cleanWikiTitle('Submillimeter_Wave_Astronomy_Satellite')).toBe('Submillimeter Wave Astronomy Satellite');
    expect(cleanWikiTitle('Solar_Monitor_(spacecraft)')).toBe('Solar Monitor');
    expect(cleanWikiTitle('Test_Bird_(weather_satellite)')).toBe('Test Bird');
  });

  it('accepts legitimate acronym and token expansions', () => {
    expect(isWikiExpansionOf('SWAS', 'Submillimeter Wave Astronomy Satellite')).toBe(true);
    expect(isWikiExpansionOf('LCS 1', 'Lincoln Calibration Sphere 1')).toBe(true);
    expect(isWikiExpansionOf('DAMPE', 'Dark Matter Particle Explorer')).toBe(true);
    expect(isWikiExpansionOf('ACS3', 'Advanced Composite Solar Sail System')).toBe(true);
    expect(isWikiExpansionOf('NEOSSAT', 'Near Earth Object Surveillance Satellite')).toBe(true);
    expect(isWikiExpansionOf('SENTINEL-5P', 'Sentinel-5 Precursor')).toBe(true);
  });

  it('rejects shorter codes, transliterations, trivial suffixes, multi-sat articles, and Wikidata mismatches', () => {
    expect(isWikiExpansionOf('DIRECTV 5 (TEMPO 1)', 'T5')).toBe(false);
    expect(isWikiExpansionOf('COSMOS 2433 [GLONASS-M]', 'Kosmos 2433')).toBe(false);
    expect(isWikiExpansionOf('KHAYYAM', 'Khayyam satellite')).toBe(false);
    expect(isWikiExpansionOf('STARLETTE', 'Starlette and Stella')).toBe(false);
    expect(isWikiExpansionOf('FLOCK 4BE-19', 'Arctic Weather Satellite')).toBe(false);
    expect(isWikiExpansionOf('CATCH-1', 'Space Variable Objects Monitor')).toBe(false);
  });

  it('resolves valid fallback entries after setAboutNames() and skips curated overrides', () => {
    const dampe = { norad: 41173, name: 'DAMPE', kind: 'SAT' };
    const flock = { norad: 60563, name: 'FLOCK 4BE-19', kind: 'SAT' };
    expect(fullNameFor(dampe)).toBeNull();

    setAboutNames({
      41173: ['Chinese observatory', 'AST', 0, 0, 0, 'Dark_Matter_Particle_Explorer'],
      60563: ['Wrong match', 'IMG', 0, 0, 0, 'Arctic_Weather_Satellite'],
    });

    expect(fullNameFor(dampe)).toBe('Dark Matter Particle Explorer');
    expect(searchRankFor(dampe, 'DARK MATTER')).toBe(2);
    expect(fullNameFor(flock)).toBeNull();
  });
});
