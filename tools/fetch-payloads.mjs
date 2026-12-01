// fetch-payloads.mjs — build public/data/payloads.json from our curated
// flagship set + optional WMO OSCAR/Space enrichment (weekly cadence).
//
// Usage: node tools/fetch-payloads.mjs [--force]

import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildCuratedPayloads } from './payload-catalog.mjs';
import { parseTLEs } from '../src/catalog-parse.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const OUT = join(ROOT, 'public', 'data', 'payloads.json');
const ACTIVE_TLE = join(ROOT, 'public', 'data', 'active.tle');
const OSCAR_URL = 'https://space.oscar.wmo.int/oscar/satellites/api/satellites';
const UA = 'orbital-tracker (open-source hobby satellite tracker; weekly OSCAR payload sync)';
const WEEKLY_MS = 6.5 * 86_400_000;
const FORCE = process.argv.includes('--force');

const normName = (s) => String(s ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '');

async function fetchOscarMatches() {
  let activeText = '';
  try { activeText = await readFile(ACTIVE_TLE, 'utf8'); } catch { return []; }
  const tles = parseTLEs(activeText);
  const byNorm = new Map();
  for (const t of tles) {
    const k = normName(t.name);
    if (k && !byNorm.has(k)) byNorm.set(k, t.norad);
  }

  let data;
  try {
    const res = await fetch(OSCAR_URL, {
      headers: { 'User-Agent': UA, Accept: 'application/json' },
      signal: AbortSignal.timeout(20_000),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const ct = res.headers.get('content-type') || '';
    if (!ct.includes('json')) throw new Error(`unexpected content-type ${ct}`);
    data = await res.json();
  } catch (err) {
    console.warn(`payloads: WMO OSCAR unavailable (${err.message}) — using curated flagship set`);
    return [];
  }

  const rows = Array.isArray(data) ? data : (Array.isArray(data?.satellites) ? data.satellites : []);
  const matched = [];
  for (const sat of rows) {
    const name = sat.acronym || sat.name || sat.fullName;
    if (!name) continue;
    const norad = byNorm.get(normName(name));
    if (!norad) continue;
    const instruments = Array.isArray(sat.instruments)
      ? sat.instruments.slice(0, 4).map((inst) => ({
          name: String(inst.acronym || inst.name || 'Instrument').slice(0, 80),
          type: String(inst.type || 'Earth Observation / Weather').slice(0, 60),
          geometry: Number(inst.swathKm) > 0 ? 'frustum' : 'cone',
          swathKm: Number(inst.swathKm) > 0 ? Number(inst.swathKm) : undefined,
          fovDeg: Number(inst.fovDeg) > 0 ? Number(inst.fovDeg) : undefined,
          resolution: inst.resolution ? String(inst.resolution).slice(0, 60) : undefined,
          bands: inst.bands ? String(inst.bands).slice(0, 80) : undefined,
        }))
      : [];
    if (!instruments.length) continue;
    matched.push({
      norad,
      payload: {
        missionFamily: String(sat.fullName || name).slice(0, 80),
        source: 'WMO OSCAR/Space',
        instruments,
      },
    });
  }
  return matched;
}

async function run() {
  try {
    const existing = JSON.parse(await readFile(OUT, 'utf8'));
    if (!FORCE && existing?.updatedAt && existing?.v === 1) {
      const age = Date.now() - Date.parse(existing.updatedAt);
      if (Number.isFinite(age) && age < WEEKLY_MS) {
        console.log(`payloads: reusing payloads.json (${(age / 86_400_000).toFixed(1)} d old, ${Object.keys(existing.byNorad || {}).length} NORADs + ${(existing.families || []).length} families)`);
        return;
      }
    }
  } catch { /* no existing file */ }

  const oscar = await fetchOscarMatches();
  const data = buildCuratedPayloads(oscar);
  await mkdir(dirname(OUT), { recursive: true });
  await writeFile(OUT, `${JSON.stringify(data, null, 2)}\n`);
  console.log(`payloads: wrote ${Object.keys(data.byNorad).length} NORAD entries + ${data.families.length} families (${oscar.length} from OSCAR) → ${OUT}`);
}

await run();
