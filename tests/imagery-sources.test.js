import { describe, it, expect } from 'vitest';
import {
  IMAGERY_SPECS,
  IMAGERY_CATALOG,
  resolveImagerySpec,
  utcDateString,
  defaultGibsDate,
  formatRelativeAge,
  computeSubSatBbox,
  gibsWmtsUrl,
  gibsWmsPreviewUrl,
  eumetsatWmsPreviewUrl,
  noaaStarFullDiskUrl,
  mpcLandsatPreviewUrl,
  normalizeStacItem,
} from '../src/imagery-sources.js';

describe('resolveImagerySpec', () => {
  it('resolves daily GIBS satellites by NORAD ID', () => {
    expect(resolveImagerySpec({ norad: 25994, name: 'TERRA', kind: 'SAT' })?.id).toBe('terra');
    expect(resolveImagerySpec({ norad: 27424, name: 'AQUA', kind: 'SAT' })?.id).toBe('aqua');
    expect(resolveImagerySpec({ norad: 43013, name: 'NOAA 20 (JPSS-1)', kind: 'SAT' })?.id).toBe('noaa-20');
    expect(resolveImagerySpec({ norad: 54234, name: 'NOAA 21 (JPSS-2)', kind: 'SAT' })?.id).toBe('noaa-21');
    expect(resolveImagerySpec({ norad: 37849, name: 'SUOMI NPP', kind: 'SAT' })?.id).toBe('suomi-npp');
  });

  it('resolves GEO weather satellites by NORAD ID', () => {
    expect(resolveImagerySpec({ norad: 60133, name: 'GOES 19', kind: 'SAT' })?.id).toBe('goes-east');
    expect(resolveImagerySpec({ norad: 41866, name: 'GOES 16', kind: 'SAT' })?.id).toBe('goes-east');
    expect(resolveImagerySpec({ norad: 51850, name: 'GOES 18', kind: 'SAT' })?.id).toBe('goes-west');
    expect(resolveImagerySpec({ norad: 41836, name: 'HIMAWARI-9', kind: 'SAT' })?.id).toBe('himawari');
    expect(resolveImagerySpec({ norad: 54743, name: 'METEOSAT-12 (MTG-I1)', kind: 'SAT' })?.id).toBe('meteosat-mtg');
    expect(resolveImagerySpec({ norad: 40732, name: 'METEOSAT-11 (MSG-4)', kind: 'SAT' })?.id).toBe('meteosat-msg-0');
    expect(resolveImagerySpec({ norad: 28912, name: 'METEOSAT-9 (MSG-2)', kind: 'SAT' })?.id).toBe('meteosat-iodc');
  });

  it('resolves STAC high-res imaging satellites by NORAD ID', () => {
    expect(resolveImagerySpec({ norad: 40697, name: 'SENTINEL-2A', kind: 'SAT' })?.id).toBe('sentinel-2a');
    expect(resolveImagerySpec({ norad: 42063, name: 'SENTINEL-2B', kind: 'SAT' })?.id).toBe('sentinel-2b');
    expect(resolveImagerySpec({ norad: 60989, name: 'SENTINEL-2C', kind: 'SAT' })?.id).toBe('sentinel-2c');
    expect(resolveImagerySpec({ norad: 39634, name: 'SENTINEL-1A', kind: 'SAT' })?.id).toBe('sentinel-1a');
    expect(resolveImagerySpec({ norad: 62261, name: 'SENTINEL-1C', kind: 'SAT' })?.id).toBe('sentinel-1c');
    expect(resolveImagerySpec({ norad: 66315, name: 'SENTINEL-1D', kind: 'SAT' })?.id).toBe('sentinel-1d');
    expect(resolveImagerySpec({ norad: 41335, name: 'SENTINEL-3A', kind: 'SAT' })?.id).toBe('sentinel-3a');
    expect(resolveImagerySpec({ norad: 43437, name: 'SENTINEL-3B', kind: 'SAT' })?.id).toBe('sentinel-3b');
    expect(resolveImagerySpec({ norad: 39084, name: 'LANDSAT 8', kind: 'SAT' })?.id).toBe('landsat-8');
    expect(resolveImagerySpec({ norad: 49260, name: 'LANDSAT 9', kind: 'SAT' })?.id).toBe('landsat-9');
  });

  it('falls back to name pattern matching for Alpha-5 or new launches', () => {
    expect(resolveImagerySpec({ norad: 'A0530', name: 'MTG-I2', kind: 'SAT' })?.id).toBe('meteosat-mtg');
    expect(resolveImagerySpec({ norad: 'A0690', name: 'SENTINEL-3C', kind: 'SAT' })?.id).toBe('sentinel-3b');
    expect(resolveImagerySpec({ norad: 99999, name: 'GOES-19', kind: 'SAT' })?.id).toBe('goes-east');
  });

  it('returns null for non-imaging satellites, rocket bodies, and debris', () => {
    expect(resolveImagerySpec({ norad: 25544, name: 'ISS (ZARYA)', kind: 'SAT' })).toBeNull();
    expect(resolveImagerySpec({ norad: 48274, name: 'CSS (TIANHE)', kind: 'SAT' })).toBeNull();
    expect(resolveImagerySpec({ norad: 70001, name: 'STARLINK-5001', kind: 'SAT' })).toBeNull();
    expect(resolveImagerySpec({ norad: 25994, name: 'TERRA DEB', kind: 'DEB' })).toBeNull();
    expect(resolveImagerySpec({ norad: 49260, name: 'LANDSAT 9 R/B', kind: 'RB' })).toBeNull();
    expect(resolveImagerySpec(null)).toBeNull();
  });

  it('exposes grouped catalog lists covering all specs', () => {
    const total = IMAGERY_CATALOG.geo.length + IMAGERY_CATALOG.daily.length + IMAGERY_CATALOG.scenes.length;
    expect(total).toBe(IMAGERY_SPECS.length);
  });
});

describe('date and age helpers', () => {
  it('formats UTC dates with offsets', () => {
    const t = Date.UTC(2026, 11, 1, 10, 0, 0);
    expect(utcDateString(t, 0)).toBe('2026-12-01');
    expect(utcDateString(t, -1)).toBe('2026-11-30');
  });

  it('chooses yesterday before 14:00 UTC and today from 14:00 UTC onward', () => {
    expect(defaultGibsDate(Date.UTC(2026, 11, 1, 13, 59, 0))).toBe('2026-11-30');
    expect(defaultGibsDate(Date.UTC(2026, 11, 1, 14, 0, 0))).toBe('2026-12-01');
  });

  it('formats relative age strings cleanly', () => {
    const now = Date.UTC(2026, 11, 1, 12, 0, 0);
    expect(formatRelativeAge(now - 30_000, now)).toBe('just now');
    expect(formatRelativeAge(now - 5 * 60_000, now)).toBe('~5 min ago');
    expect(formatRelativeAge(now - 3.2 * 3_600_000, now)).toBe('3.2 h ago');
    expect(formatRelativeAge(now - 2 * 86_400_000, now)).toBe('2 d ago');
    expect(formatRelativeAge('not-a-date', now)).toBe('');
  });
});

describe('computeSubSatBbox', () => {
  it('centers around mid-latitude points', () => {
    expect(computeSubSatBbox(10, 20, 30)).toEqual([-20, -10, 40, 50]);
  });

  it('clamps near poles without shrinking span excessively', () => {
    const [s, w, n, e] = computeSubSatBbox(75, 10, 30);
    expect(n).toBe(82);
    expect(s).toBe(22);
    expect(w).toBe(-20);
    expect(e).toBe(40);
  });

  it('shifts inward near +/-180 deg dateline so west < east', () => {
    const [s, w, n, e] = computeSubSatBbox(0, 175, 35);
    expect(s).toBe(-35);
    expect(n).toBe(35);
    expect(e).toBe(179);
    expect(w).toBeLessThan(e);
    expect(w).toBe(109);
  });
});

describe('imagery URL builders', () => {
  it('builds EPSG:3857 GIBS WMTS template URLs', () => {
    const u = gibsWmtsUrl('MODIS_Terra_CorrectedReflectance_TrueColor', '2026-11-30', 'GoogleMapsCompatible_Level9', 'jpg');
    expect(u).toBe('https://gibs.earthdata.nasa.gov/wmts/epsg3857/best/MODIS_Terra_CorrectedReflectance_TrueColor/default/2026-11-30/GoogleMapsCompatible_Level9/{z}/{y}/{x}.jpg');
  });

  it('builds GIBS WMS 1.3.0 preview URLs with optional TIME', () => {
    const u1 = gibsWmsPreviewUrl('MODIS_Terra_CorrectedReflectance_TrueColor', '2026-11-30', [-78, -180, 78, 180], 640, 320, 'image/jpeg');
    expect(u1).toContain('VERSION=1.3.0');
    expect(u1).toContain('BBOX=-78,-180,78,180');
    expect(u1).toContain('&TIME=2026-11-30');

    const u2 = gibsWmsPreviewUrl('Himawari_AHI_Band3_Red_Visible_1km', 'default', [-60, 80, 60, 200], 600, 600, 'image/png');
    expect(u2).not.toContain('&TIME=');
  });

  it('builds EUMETSAT WMS, NOAA STAR, and MPC Landsat preview URLs', () => {
    expect(eumetsatWmsPreviewUrl('mtg_fd:rgb_geocolour', [-72, -72, 72, 72], 640, 640))
      .toContain('layers=mtg_fd%3Argb_geocolour');
    expect(noaaStarFullDiskUrl('GOES19', 1808))
      .toBe('https://cdn.star.nesdis.noaa.gov/GOES19/ABI/FD/GEOCOLOR/1808x1808.jpg');
    expect(mpcLandsatPreviewUrl('LC09_L2SR_077113_20261129_02_T2'))
      .toContain('collection=landsat-c2-l2&item=LC09_L2SR_077113_20261129_02_T2');
  });
});

describe('normalizeStacItem', () => {
  it('normalizes EarthSearch Sentinel-2 features', () => {
    const item = normalizeStacItem({
      id: 'S2B_36UXA_20261201_0_L2A',
      bbox: [34.5, 50.3, 35.9, 50.5],
      properties: {
        datetime: '2026-12-01T08:46:14Z',
        platform: 'sentinel-2b',
        'eo:cloud_cover': 5.4,
      },
      assets: {
        thumbnail: { href: 'https://sentinel-cogs.s3.us-west-2.amazonaws.com/preview.jpg' },
      },
    }, 'earthsearch-s2');

    expect(item).toEqual({
      id: 'S2B_36UXA_20261201_0_L2A',
      datetime: '2026-12-01T08:46:14Z',
      platform: 'sentinel-2b',
      cloudCover: 5.4,
      bbox: [34.5, 50.3, 35.9, 50.5],
      centerLon: 35.2,
      centerLat: 50.4,
      previewUrl: 'https://sentinel-cogs.s3.us-west-2.amazonaws.com/preview.jpg',
      fullUrl: 'https://sentinel-cogs.s3.us-west-2.amazonaws.com/preview.jpg',
      sourceLabel: 'Element84 EarthSearch',
    });
  });

  it('normalizes Planetary Computer Landsat features via preview API URL', () => {
    const item = normalizeStacItem({
      id: 'LC09_L2SR_077113_20261129_02_T2',
      bbox: [-100, 30, -98, 32],
      properties: {
        datetime: '2026-11-29T22:41:41Z',
        platform: 'landsat-9',
        'eo:cloud_cover': 0.01,
      },
      assets: {},
    }, 'mpc-landsat');

    expect(item?.previewUrl).toContain('planetarycomputer.microsoft.com/api/data/v1/item/preview.png');
    expect(item?.cloudCover).toBe(0.01);
    expect(item?.sourceLabel).toBe('Planetary Computer');
  });

  it('normalizes CDSE Sentinel-1 and Sentinel-3 features without cloud cover', () => {
    const s1 = normalizeStacItem({
      id: 'S1C_IW_GRDH',
      bbox: [91.5, 38.7, 94.9, 40.6],
      properties: { datetime: '2026-11-30T23:50:43Z', platform: 'sentinel-1c' },
      assets: { thumbnail: { href: 'https://datahub.creodias.eu/odata/v1/Assets(123)/$value' } },
    }, 'cdse-s1');

    expect(s1?.cloudCover).toBeNull();
    expect(s1?.sourceLabel).toBe('Copernicus CDSE');
    expect(s1?.previewUrl).toBe('https://zipper.creodias.eu/odata/v1/Assets(123)/$value');
  });

  it('rejects invalid bboxes, non-HTTPS thumbnails, or missing assets', () => {
    expect(normalizeStacItem(null, 'earthsearch-s2')).toBeNull();
    expect(normalizeStacItem({
      id: 'BAD_BBOX',
      bbox: [10, 20, 5, 30],
      assets: { thumbnail: { href: 'https://example.com/a.jpg' } },
    }, 'earthsearch-s2')).toBeNull();
    expect(normalizeStacItem({
      id: 'S3_BBOX',
      bbox: [10, 20, 12, 22],
      assets: { thumbnail: { href: 's3://bucket/a.jpg' } },
    }, 'earthsearch-s2')).toBeNull();
    expect(normalizeStacItem({
      id: 'NO_ASSET',
      bbox: [10, 20, 12, 22],
      assets: {},
    }, 'cdse-s3')).toBeNull();
  });
});
