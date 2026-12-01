// fetch-launches.mjs — fetch upcoming orbital launches from Launch Library 2
// (free, keyless, 15 req/hr limit -> we make 1 single request at most every 30 min)
// and write public/data/launches.json.
//
// Usage: node tools/fetch-launches.mjs [--force]

import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const OUT = join(ROOT, 'public', 'data', 'launches.json');
const SITES_PATH = join(ROOT, 'public', 'data', 'launch-sites.json');
const API = 'https://ll.thespacedevs.com/2.2.0/launch/upcoming/?limit=40&mode=detailed';
const UA = 'orbital-tracker (open-source hobby satellite tracker; scheduled 6h launch fetch)';
const MIN_GAP_MS = 30 * 60_000;
const FORCE = process.argv.includes('--force');

const DEG2RAD = Math.PI / 180;

function haversineKm(lat1, lon1, lat2, lon2) {
  const dLat = (lat2 - lat1) * DEG2RAD;
  const dLon = (lon2 - lon1) * DEG2RAD;
  const a = Math.sin(dLat / 2) ** 2
    + Math.cos(lat1 * DEG2RAD) * Math.cos(lat2 * DEG2RAD) * Math.sin(dLon / 2) ** 2;
  return 6371 * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

export function inferTargetInclination(launch) {
  const abbrev = String(launch.mission?.orbit?.abbrev ?? '').toUpperCase();
  const orbitName = String(launch.mission?.orbit?.name ?? '').toUpperCase();
  const title = `${launch.name ?? ''} ${launch.mission?.name ?? ''} ${launch.mission?.description ?? ''}`.toUpperCase();
  const padLat = Math.abs(Number(launch.pad?.latitude) || 0);

  if (/\bISS\b|CYGNUS|DRAGON|SOYUZ MS|PROGRESS MS|TIANGONG|SHENZHOU|TIANZHOU/.test(title)) {
    return /\bTIANGONG\b|\bSHENZHOU\b|\bTIANZHOU\b/.test(title) ? 41.5 : 51.6;
  }
  if (abbrev === 'SSO' || orbitName.includes('SUN-SYNCHRONOUS') || /\bSSO\b/.test(title)) return 97.6;
  if (abbrev === 'PO' || orbitName.includes('POLAR')) return 90.0;
  if (abbrev === 'GEO' || abbrev === 'GTO' || orbitName.includes('GEOSTATIONARY') || orbitName.includes('GEOSYNCHRONOUS')) {
    return Number(Math.max(padLat, 5.2).toFixed(1));
  }
  if (abbrev === 'HEO' || orbitName.includes('MOLNIYA')) return 63.4;
  if (title.includes('STARLINK')) {
    if (padLat > 32) return 53.2; // Vandenberg group / polar Starlink also possible, 53.2/97.6
    return 43.0;
  }
  if (title.includes('GALILEO')) return 56.0;
  if (title.includes('GPS')) return 55.0;
  if (abbrev === 'MEO') return Number(Math.max(padLat, 55.0).toFixed(1));
  return Number(Math.max(padLat + 1.5, 43.0).toFixed(1));
}

function matchSite(sites, lat, lon, locationName) {
  if (!sites.length || !Number.isFinite(lat) || !Number.isFinite(lon)) return null;
  let best = null, bestKm = 90;
  for (const s of sites) {
    const d = haversineKm(lat, lon, s.lat, s.lon);
    if (d < bestKm) { bestKm = d; best = s.id; }
  }
  if (best) return best;
  const loc = String(locationName ?? '').toLowerCase();
  for (const s of sites) {
    if (loc.includes(s.shortName.toLowerCase())) return s.id;
  }
  return null;
}

function extractLivestreams(l) {
  const urls = [];
  const seen = new Set();
  for (const v of l.vidURLs ?? []) {
    const u = typeof v === 'string' ? v : v?.url;
    if (typeof u === 'string' && u.startsWith('https://') && !seen.has(u)) {
      seen.add(u);
      urls.push({
        url: u,
        title: typeof v === 'object' && v?.title ? String(v.title).slice(0, 80) : 'Watch Livestream',
      });
    }
  }
  return urls.slice(0, 4);
}

async function run() {
  let existing = null;
  try {
    existing = JSON.parse(await readFile(OUT, 'utf8'));
    if (!FORCE && existing?.updatedAt) {
      const age = Date.now() - Date.parse(existing.updatedAt);
      if (Number.isFinite(age) && age < MIN_GAP_MS && Array.isArray(existing.launches) && existing.launches.length) {
        console.log(`launches: reusing recent launches.json (${Math.round(age / 60_000)} min old, ${existing.launches.length} launches)`);
        return;
      }
    }
  } catch { /* no existing file */ }

  let sites = [];
  try { sites = JSON.parse(await readFile(SITES_PATH, 'utf8')).sites ?? []; } catch { /* ignore */ }

  let body;
  try {
    const res = await fetch(API, {
      headers: { 'User-Agent': UA, Accept: 'application/json' },
      signal: AbortSignal.timeout(30_000),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    body = await res.json();
    if (!Array.isArray(body?.results)) throw new Error('missing results array');
  } catch (err) {
    console.warn(`launches: fetch failed (${err.message})${existing ? ' — keeping existing launches.json' : ' — writing empty launches.json'}`);
    if (!existing) {
      await mkdir(dirname(OUT), { recursive: true });
      await writeFile(OUT, `${JSON.stringify({ v: 1, updatedAt: null, launches: [] }, null, 2)}\n`);
    }
    return;
  }

  const launches = body.results.map((l) => {
    const padLat = Number(l.pad?.latitude);
    const padLon = Number(l.pad?.longitude);
    const locationName = String(l.pad?.location?.name ?? '').slice(0, 80);
    return {
      id: String(l.id ?? ''),
      name: String(l.name ?? '').slice(0, 120),
      rocket: String(l.rocket?.configuration?.full_name || l.rocket?.configuration?.name || '').slice(0, 80),
      provider: String(l.launch_service_provider?.name ?? '').slice(0, 60),
      mission: String(l.mission?.name ?? '').slice(0, 80),
      missionDesc: String(l.mission?.description ?? '').replace(/\s+/g, ' ').trim().slice(0, 280),
      orbitAbbrev: String(l.mission?.orbit?.abbrev ?? '').slice(0, 16),
      orbitName: String(l.mission?.orbit?.name ?? '').slice(0, 60),
      targetInclination: inferTargetInclination(l),
      status: String(l.status?.abbrev ?? '').slice(0, 20),
      statusName: String(l.status?.name ?? '').slice(0, 48),
      net: l.net ?? null,
      netPrecision: String(l.net_precision?.abbrev ?? '').slice(0, 12) || null,
      netPrecisionName: String(l.net_precision?.name ?? '').slice(0, 32) || null,
      windowStart: l.window_start ?? null,
      windowEnd: l.window_end ?? null,
      webcastLive: Boolean(l.webcast_live),
      livestreams: extractLivestreams(l),
      padName: String(l.pad?.name ?? '').slice(0, 80),
      padLat: Number.isFinite(padLat) ? padLat : null,
      padLon: Number.isFinite(padLon) ? padLon : null,
      locationName,
      siteId: matchSite(sites, padLat, padLon, locationName),
      image: typeof l.image === 'string' && l.image.startsWith('https://') ? l.image : null,
    };
  });

  const payload = { v: 1, updatedAt: new Date().toISOString(), launches };
  await mkdir(dirname(OUT), { recursive: true });
  await writeFile(OUT, `${JSON.stringify(payload, null, 2)}\n`);
  console.log(`launches: wrote ${launches.length} upcoming launches → ${OUT}`);
}

const isCli = process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1];
if (isCli) await run();
