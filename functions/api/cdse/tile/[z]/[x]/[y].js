import {
  CDSE_PROCESS_URL,
  CDSE_TILE_SIZE,
  CDSE_COLLECTIONS,
  tileToMercatorBbox,
  parseTimeRangeFromIso,
  normalizeS1Options,
  buildCdseProcessPayload,
  isAllowedRequestOrigin,
  getAllowedCorsOrigin,
  getCdseAccessToken,
  checkCdseRateLimit,
} from '../../../../../_lib/cdse.js';

function withCorsHeaders(response, corsOrigin) {
  if (!corsOrigin) return response;
  const headers = new Headers(response.headers);
  headers.set('Access-Control-Allow-Origin', corsOrigin);
  headers.set('Vary', 'Origin');
  return new Response(response.body, {
    status: response.status,
    headers,
  });
}

function jsonError(message, status, extraHeaders = {}, corsOrigin = '') {
  const headers = {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    ...extraHeaders,
  };
  if (corsOrigin) {
    headers['Access-Control-Allow-Origin'] = corsOrigin;
    headers['Vary'] = 'Origin';
  }
  return new Response(JSON.stringify({ error: message }), {
    status,
    headers,
  });
}

async function fetchProcessTile(token, payload) {
  return fetch(CDSE_PROCESS_URL, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
      Accept: 'image/png',
    },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(15_000),
  });
}

export async function onRequestGet(context) {
  const { request, env, params, waitUntil } = context;
  const corsOrigin = getAllowedCorsOrigin(request, env);

  if (!isAllowedRequestOrigin(request, env)) {
    return jsonError('Forbidden origin', 403);
  }

  if (!env?.CDSE_CLIENT_ID || !env?.CDSE_CLIENT_SECRET) {
    return jsonError('CDSE credentials not configured', 503, {}, corsOrigin);
  }

  const url = new URL(request.url);
  const col = String(url.searchParams.get('col') || 's2').trim().toLowerCase();
  const colCfg = CDSE_COLLECTIONS[col];
  if (!colCfg) {
    return jsonError('Unsupported collection', 400, {}, corsOrigin);
  }

  const bbox = tileToMercatorBbox(params?.z, params?.x, params?.y, {
    minZoom: colCfg.minZoom,
    maxZoom: colCfg.maxZoom,
  });
  if (!bbox) {
    return jsonError('Invalid tile coordinates or zoom level', 400, {}, corsOrigin);
  }

  const timeRange = parseTimeRangeFromIso(url.searchParams.get('dt'));
  if (!timeRange) {
    return jsonError('Invalid or missing dt query parameter', 400, {}, corsOrigin);
  }

  const s1Opts = col === 's1'
    ? normalizeS1Options({
      mode: url.searchParams.get('mode'),
      pol: url.searchParams.get('pol'),
      res: url.searchParams.get('res'),
    })
    : {};

  const cacheParams = new URLSearchParams();
  cacheParams.set('v', '4');
  cacheParams.set('col', col);
  cacheParams.set('dt', timeRange.normalizedIso);
  if (col === 's1') {
    cacheParams.set('pol', s1Opts.pol);
    if (s1Opts.mode) cacheParams.set('mode', s1Opts.mode);
    if (s1Opts.res) cacheParams.set('res', s1Opts.res);
  }
  const canonicalUrl = `${url.origin}/api/cdse/tile/${params.z}/${params.x}/${params.y}?${cacheParams.toString()}`;
  const cacheKey = new Request(canonicalUrl, { method: 'GET' });
  const cache = caches.default;

  const cached = await cache.match(cacheKey);
  if (cached) {
    const hitHeaders = new Headers(cached.headers);
    hitHeaders.set('X-CDSE-Cache', 'HIT');
    hitHeaders.set('X-Content-Type-Options', 'nosniff');
    return withCorsHeaders(new Response(cached.body, {
      status: cached.status,
      headers: hitHeaders,
    }), corsOrigin);
  }

  // Throttle only uncached upstream Process API calls so Edge cache HITs remain fast.
  const clientIp = request.headers.get('CF-Connecting-IP')
    || request.headers.get('X-Forwarded-For')?.split(',')[0]?.trim()
    || 'unknown';
  const rl = checkCdseRateLimit(clientIp);
  if (!rl.allowed) {
    return jsonError(
      'Too many uncached tile requests — please wait briefly',
      429,
      { 'Retry-After': String(rl.retryAfterSec), 'X-CDSE-Quota': 'rate-limited' },
      corsOrigin,
    );
  }

  try {
    const payload = buildCdseProcessPayload({
      col,
      bbox,
      width: CDSE_TILE_SIZE,
      height: CDSE_TILE_SIZE,
      timeRange,
      ...s1Opts,
    });

    let token = await getCdseAccessToken(env);
    let upstream = await fetchProcessTile(token, payload);
    if (upstream.status === 401) {
      token = await getCdseAccessToken(env, { forceRefresh: true });
      upstream = await fetchProcessTile(token, payload);
    }

    if (upstream.status === 429) {
      const retryRaw = upstream.headers.get('Retry-After') || '';
      const retryAfter = /^\d+$/.test(retryRaw.trim()) ? retryRaw.trim() : '60';
      return jsonError(
        'CDSE quota or rate limit reached',
        429,
        { 'X-CDSE-Quota': 'exhausted', 'Retry-After': retryAfter },
        corsOrigin,
      );
    }
    if (!upstream.ok) {
      const status = upstream.status >= 400 && upstream.status < 600 ? upstream.status : 502;
      return jsonError(`CDSE upstream error (HTTP ${upstream.status})`, status, {}, corsOrigin);
    }

    const bodyBuf = await upstream.arrayBuffer();
    const isLikelyBlank = bodyBuf.byteLength < 1600;
    const res = new Response(bodyBuf, {
      status: 200,
      headers: {
        'Content-Type': 'image/png',
        'X-Content-Type-Options': 'nosniff',
        'Cache-Control': isLikelyBlank
          ? 'public, max-age=180, s-maxage=180'
          : 'public, max-age=86400, s-maxage=86400',
        'X-CDSE-Cache': isLikelyBlank ? 'BYPASS' : 'MISS',
      },
    });
    if (!isLikelyBlank) {
      waitUntil(cache.put(cacheKey, res.clone()));
    }
    return withCorsHeaders(res, corsOrigin);
  } catch (err) {
    console.error('CDSE proxy error:', err?.message || err);
    return jsonError('CDSE proxy request failed', 502, {}, corsOrigin);
  }
}
