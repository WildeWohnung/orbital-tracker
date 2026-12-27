import { describe, it, expect, vi, afterEach } from 'vitest';
import {
  CDSE_TILE_SIZE,
  CDSE_MIN_ZOOM,
  CDSE_MAX_ZOOM,
  CDSE_COLLECTIONS,
  tileToMercatorBbox,
  parseTimeRangeFromIso,
  normalizeS1Options,
  buildCdseProcessPayload,
  isAllowedRequestOrigin,
  getAllowedCorsOrigin,
  getCdseAccessToken,
  createCdseRateLimiter,
} from '../functions/_lib/cdse.js';

describe('tileToMercatorBbox', () => {
  it('computes accurate EPSG:3857 meter bounds for valid XYZ coordinates', () => {
    const bbox = tileToMercatorBbox(6, 0, 0);
    expect(bbox).not.toBeNull();
    expect(bbox[0]).toBeCloseTo(-20037508.342789244, 3);
    expect(bbox[3]).toBeCloseTo(20037508.342789244, 3);
    expect(bbox[2]).toBeGreaterThan(bbox[0]);
    expect(bbox[3]).toBeGreaterThan(bbox[1]);

    // Exact center of world at z=6 is tile (32, 32) NW corner at (0, 0)
    const center = tileToMercatorBbox(6, 32, 32);
    expect(center[0]).toBeCloseTo(0, 3);
    expect(center[3]).toBeCloseTo(0, 3);
  });

  it('rejects out-of-range zoom levels and malformed indices', () => {
    expect(tileToMercatorBbox(CDSE_MIN_ZOOM - 1, 0, 0)).toBeNull();
    expect(tileToMercatorBbox(CDSE_MAX_ZOOM + 1, 0, 0)).toBeNull();
    expect(tileToMercatorBbox(6, 64, 0)).toBeNull();
    expect(tileToMercatorBbox(6, -1, 0)).toBeNull();
    expect(tileToMercatorBbox('6a', '0', '0')).toBeNull();
    expect(tileToMercatorBbox(6, '1.5', 0)).toBeNull();

    // Per-collection zoom ranges (s3 allows z=6..9; z=5 fails at mid/low latitudes)
    expect(tileToMercatorBbox(5, 16, 16, CDSE_COLLECTIONS.s3)).toBeNull();
    expect(tileToMercatorBbox(6, 32, 32, CDSE_COLLECTIONS.s3)).not.toBeNull();
    expect(tileToMercatorBbox(10, 0, 0, CDSE_COLLECTIONS.s3)).toBeNull();
  });
});

describe('parseTimeRangeFromIso', () => {
  it('returns padded from/to ISO bounds covering long Sentinel-2 datatakes and intervals', () => {
    const range = parseTimeRangeFromIso('2026-12-25T10:00:00Z', 120);
    expect(range).toEqual({
      from: '2026-12-25T09:58:00.000Z',
      to: '2026-12-25T10:20:00.000Z',
      normalizedIso: '2026-12-25T10:00:00.000Z',
    });

    const interval = parseTimeRangeFromIso('2026-12-26T08:10:00Z/2026-12-26T08:25:00Z');
    expect(interval).toEqual({
      from: '2026-12-26T08:09:00.000Z',
      to: '2026-12-26T08:30:00.000Z',
      normalizedIso: '2026-12-26T08:10:00.000Z/2026-12-26T08:25:00.000Z',
    });
  });

  it('quantizes single timestamps and intervals to whole-minute cache buckets', () => {
    const a = parseTimeRangeFromIso('2026-12-25T10:00:19.123Z', 120);
    const b = parseTimeRangeFromIso('2026-12-25T10:00:58.999Z', 120);
    expect(a.normalizedIso).toBe('2026-12-25T10:00:00.000Z');
    expect(b).toEqual(a);

    const interval = parseTimeRangeFromIso('2026-12-26T08:10:15Z/2026-12-26T08:25:05Z');
    expect(interval).toEqual({
      from: '2026-12-26T08:09:00.000Z',
      to: '2026-12-26T08:31:00.000Z',
      normalizedIso: '2026-12-26T08:10:00.000Z/2026-12-26T08:26:00.000Z',
    });
  });

  it('rejects missing, invalid, ancient, far-future, inverted, or overly wide ranges', () => {
    expect(parseTimeRangeFromIso('')).toBeNull();
    expect(parseTimeRangeFromIso('not-a-date')).toBeNull();
    expect(parseTimeRangeFromIso('2010-01-01T00:00:00Z')).toBeNull();
    expect(parseTimeRangeFromIso(new Date(Date.now() + 8 * 3_600_000).toISOString())).toBeNull();
    expect(parseTimeRangeFromIso('2099-01-01T00:00:00Z')).toBeNull();
    expect(parseTimeRangeFromIso('2026-12-26T09:00:00Z/2026-12-26T08:00:00Z')).toBeNull();
    expect(parseTimeRangeFromIso('2026-12-26T08:00:00Z/2026-12-26T09:00:00Z')).toBeNull();
  });
});

describe('normalizeS1Options', () => {
  it('validates mode, polarization, and resolution with safe defaults', () => {
    expect(normalizeS1Options({})).toEqual({ pol: 'DV' });
    expect(normalizeS1Options({ mode: 'ew', pol: 'dh', res: 'medium' })).toEqual({
      pol: 'DH',
      mode: 'EW',
      res: 'MEDIUM',
    });
    expect(normalizeS1Options({ mode: 'INVALID', pol: 'XX', res: 'ULTRA' })).toEqual({ pol: 'DV' });
  });
});

describe('buildCdseProcessPayload', () => {
  it('builds a valid Sentinel Hub Process API 512x512 RGBA payload for s2, s1, and s3', () => {
    const timeRange = parseTimeRangeFromIso('2026-12-25T10:00:00Z');
    const s2 = buildCdseProcessPayload({ bbox: [0, 0, 1000, 1000], timeRange });
    expect(s2.input.bounds.bbox).toEqual([0, 0, 1000, 1000]);
    expect(s2.input.bounds.properties.crs).toBe('http://www.opengis.net/def/crs/EPSG/0/3857');
    expect(s2.input.data[0].type).toBe('sentinel-2-l2a');
    expect(s2.input.data[0].dataFilter.timeRange).toEqual({
      from: timeRange.from,
      to: timeRange.to,
    });
    expect(s2.output.width).toBe(CDSE_TILE_SIZE);
    expect(s2.output.height).toBe(CDSE_TILE_SIZE);
    expect(s2.output.responses[0].format.type).toBe('image/png');
    expect(s2.evalscript).toContain('dataMask');
    expect(s2.evalscript).toContain('B04');

    const s1dv = buildCdseProcessPayload({ col: 's1', bbox: [0, 0, 1000, 1000], timeRange, mode: 'IW', pol: 'DV', res: 'HIGH' });
    expect(s1dv.input.data[0].type).toBe('sentinel-1-grd');
    expect(s1dv.input.data[0].dataFilter.polarization).toBe('DV');
    expect(s1dv.input.data[0].dataFilter.acquisitionMode).toBe('IW');
    expect(s1dv.input.data[0].dataFilter.resolution).toBe('HIGH');
    expect(s1dv.input.data[0].processing).toEqual({ orthorectify: false });
    expect(s1dv.evalscript).toContain('"VV", "VH", "dataMask"');

    const s1dh = buildCdseProcessPayload({ col: 's1', bbox: [0, 0, 1000, 1000], timeRange, mode: 'EW', pol: 'DH', res: 'MEDIUM' });
    expect(s1dh.evalscript).toContain('"HH", "HV", "dataMask"');

    const s1sh = buildCdseProcessPayload({ col: 's1', bbox: [0, 0, 1000, 1000], timeRange, pol: 'SH' });
    expect(s1sh.evalscript).toContain('"HH", "dataMask"');

    const s3 = buildCdseProcessPayload({ col: 's3', bbox: [0, 0, 1000, 1000], timeRange });
    expect(s3.input.data[0].type).toBe('sentinel-3-olci');
    expect(s3.evalscript).toContain('"B08", "B06", "B04", "dataMask"');
    expect(s3.evalscript).toContain('Math.sqrt');
  });
});

describe('isAllowedRequestOrigin', () => {
  const mkReq = (url, headers = {}) => new Request(url, { headers });

  it('allows same-origin, orbital-live.pages.dev previews, localhost, and configured origins', () => {
    expect(isAllowedRequestOrigin(mkReq('https://orbital-live.pages.dev/api/cdse/tile/6/1/2', {
      Origin: 'https://orbital-live.pages.dev',
    }))).toBe(true);
    expect(isAllowedRequestOrigin(mkReq('https://orbital-live.pages.dev/api/cdse/tile/6/1/2', {
      Origin: 'https://preview-mobile.orbital-live.pages.dev',
    }))).toBe(true);
    expect(isAllowedRequestOrigin(mkReq('https://orbital-live.pages.dev/api/cdse/tile/6/1/2', {
      Origin: 'http://localhost:5173',
    }))).toBe(true);
    expect(isAllowedRequestOrigin(mkReq('https://orbital-live.pages.dev/api/cdse/tile/6/1/2', {
      'Sec-Fetch-Site': 'same-origin',
    }))).toBe(true);
    expect(isAllowedRequestOrigin(
      mkReq('https://orbital-live.pages.dev/api/cdse/tile/6/1/2', { Origin: 'https://my-custom.example' }),
      { CDSE_ALLOWED_ORIGINS: 'https://my-custom.example, https://other.example' },
    )).toBe(true);
  });

  it('blocks unknown cross-site origins and missing origin headers', () => {
    expect(isAllowedRequestOrigin(mkReq('https://orbital-live.pages.dev/api/cdse/tile/6/1/2', {
      Origin: 'https://evil.example',
    }))).toBe(false);
    expect(isAllowedRequestOrigin(mkReq('https://orbital-live.pages.dev/api/cdse/tile/6/1/2', {
      Referer: 'https://evil.example/page',
    }))).toBe(false);
    expect(isAllowedRequestOrigin(mkReq('https://orbital-live.pages.dev/api/cdse/tile/6/1/2'))).toBe(false);
  });
});

describe('getAllowedCorsOrigin', () => {
  const mkReq = (url, headers = {}) => new Request(url, { headers });

  it('returns the allowed Origin header value and empty string otherwise', () => {
    expect(getAllowedCorsOrigin(mkReq('https://orbital-live.pages.dev/api/cdse/status', {
      Origin: 'https://preview-mobile.orbital-live.pages.dev',
    }))).toBe('https://preview-mobile.orbital-live.pages.dev');
    expect(getAllowedCorsOrigin(mkReq('https://orbital-live.pages.dev/api/cdse/status', {
      Origin: 'http://localhost:5173',
    }))).toBe('http://localhost:5173');
    expect(getAllowedCorsOrigin(mkReq('https://orbital-live.pages.dev/api/cdse/status', {
      Origin: 'https://evil.example',
    }))).toBe('');
    expect(getAllowedCorsOrigin(mkReq('https://orbital-live.pages.dev/api/cdse/status'))).toBe('');
  });
});

describe('getCdseAccessToken deduplication', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('deduplicates concurrent OAuth token requests into a single fetch', async () => {
    let resolveFetch;
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(
      () => new Promise((resolve) => {
        resolveFetch = () => resolve(new Response(
          JSON.stringify({ access_token: 'tok-dedup-1', expires_in: 600 }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        ));
      }),
    );

    const env = { CDSE_CLIENT_ID: 'id-1', CDSE_CLIENT_SECRET: 'secret-1' };
    const p1 = getCdseAccessToken(env, { forceRefresh: true });
    const p2 = getCdseAccessToken(env);
    const p3 = getCdseAccessToken(env);

    expect(fetchSpy).toHaveBeenCalledTimes(1);
    resolveFetch();
    const [t1, t2, t3] = await Promise.all([p1, p2, p3]);
    expect(t1).toBe('tok-dedup-1');
    expect(t2).toBe('tok-dedup-1');
    expect(t3).toBe('tok-dedup-1');
    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });
});

describe('createCdseRateLimiter', () => {
  it('enforces per-IP limits, resets after windowMs, and enforces global limits', () => {
    const check = createCdseRateLimiter({ perIpLimit: 2, globalLimit: 3, windowMs: 10_000, maxKeys: 10 });
    expect(check('1.1.1.1', 0)).toEqual({ allowed: true, retryAfterSec: 0, reason: 'ok' });
    expect(check('1.1.1.1', 1000)).toEqual({ allowed: true, retryAfterSec: 0, reason: 'ok' });
    const blockedIp = check('1.1.1.1', 2000);
    expect(blockedIp.allowed).toBe(false);
    expect(blockedIp.reason).toBe('ip');
    expect(blockedIp.retryAfterSec).toBeGreaterThanOrEqual(1);

    // Another IP can make 1 more request before hitting globalLimit=3
    expect(check('2.2.2.2', 2000)).toEqual({ allowed: true, retryAfterSec: 0, reason: 'ok' });
    const blockedGlobal = check('3.3.3.3', 3000);
    expect(blockedGlobal.allowed).toBe(false);
    expect(blockedGlobal.reason).toBe('global');

    // After windowMs elapses, requests are allowed again
    expect(check('1.1.1.1', 11_000)).toEqual({ allowed: true, retryAfterSec: 0, reason: 'ok' });
  });
});
