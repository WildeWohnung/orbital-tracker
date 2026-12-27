import {
  CDSE_TILE_SIZE,
  CDSE_MIN_ZOOM,
  CDSE_MAX_ZOOM,
  CDSE_COLLECTIONS,
  getAllowedCorsOrigin,
} from '../../_lib/cdse.js';

export async function onRequestGet({ request, env }) {
  const configured = Boolean(env?.CDSE_CLIENT_ID && env?.CDSE_CLIENT_SECRET);
  const corsOrigin = getAllowedCorsOrigin(request, env);
  const headers = {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'public, max-age=300',
    'X-Content-Type-Options': 'nosniff',
  };
  if (corsOrigin) {
    headers['Access-Control-Allow-Origin'] = corsOrigin;
    headers['Vary'] = 'Origin';
  }
  return new Response(
    JSON.stringify({
      configured,
      tileSize: CDSE_TILE_SIZE,
      minZoom: CDSE_MIN_ZOOM,
      maxZoom: CDSE_MAX_ZOOM,
      collections: Object.keys(CDSE_COLLECTIONS),
    }),
    {
      status: 200,
      headers,
    },
  );
}
