// fetch-space-weather.mjs — Fetch a compact live NOAA SWPC snapshot into
// public/data/space-weather.json for 6-hour offline/outage fallback.
// Usage: node tools/fetch-space-weather.mjs

import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  parseSwpcSummary,
  parseGlotecGeoJson,
  parseOvationJson,
  parseDrapText,
} from '../src/atmosphere-math.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const OUT_PATH = join(ROOT, 'public', 'data', 'space-weather.json');
const TIMEOUT_MS = 20_000;

async function fetchWithRetry(url, asText = false, retries = 2) {
  let lastErr;
  for (let i = 0; i <= retries; i++) {
    try {
      const res = await fetch(url, {
        headers: { Connection: 'close' },
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
      return asText ? await res.text() : await res.json();
    } catch (err) {
      lastErr = err;
      if (i < retries) await new Promise((r) => setTimeout(r, 400 * (i + 1)));
    }
  }
  throw lastErr;
}

const fetchJson = (url) => fetchWithRetry(url, false);
const fetchText = (url) => fetchWithRetry(url, true);

async function resolveLatestGlotec(glotecIdx) {
  if (Array.isArray(glotecIdx) && glotecIdx.length) {
    const latest = glotecIdx[glotecIdx.length - 1];
    if (latest?.url) return { url: `https://services.swpc.noaa.gov${latest.url}`, timeTag: latest.time_tag || null };
  }
  const html = await safeFetch(
    () => fetchText('https://services.swpc.noaa.gov/products/glotec/geojson_2d_urt/'),
    'glotec-dir',
  );
  if (typeof html === 'string') {
    const matches = [...html.matchAll(/href="(glotec_icao_(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z\.geojson)"/g)];
    if (matches.length) {
      const last = matches[matches.length - 1];
      const timeTag = `${last[2]}-${last[3]}-${last[4]}T${last[5]}:${last[6]}:${last[7]}Z`;
      return { url: `https://services.swpc.noaa.gov/products/glotec/geojson_2d_urt/${last[1]}`, timeTag };
    }
  }
  return null;
}

async function safeFetch(fn, label) {
  try {
    return await fn();
  } catch (err) {
    console.warn(`space-weather: ${label} fetch failed (${err.message})`);
    return null;
  }
}

async function run() {
  const [scales, kp1m, kp3h, f107, wind, mag, glotecIdx, ovationRaw, drapRaw] = await Promise.all([
    safeFetch(() => fetchJson('https://services.swpc.noaa.gov/products/noaa-scales.json'), 'scales'),
    safeFetch(() => fetchJson('https://services.swpc.noaa.gov/json/planetary_k_index_1m.json'), 'kp-1m'),
    safeFetch(() => fetchJson('https://services.swpc.noaa.gov/products/noaa-planetary-k-index.json'), 'kp-3h'),
    safeFetch(() => fetchJson('https://services.swpc.noaa.gov/json/f107_cm_flux.json'), 'f10.7'),
    safeFetch(() => fetchJson('https://services.swpc.noaa.gov/products/summary/solar-wind-speed.json'), 'solar-wind-speed'),
    safeFetch(() => fetchJson('https://services.swpc.noaa.gov/products/summary/solar-wind-mag-field.json'), 'solar-wind-mag'),
    safeFetch(() => fetchJson('https://services.swpc.noaa.gov/products/glotec/geojson_2d_urt.json'), 'glotec-index'),
    safeFetch(() => fetchJson('https://services.swpc.noaa.gov/json/ovation_aurora_latest.json'), 'ovation'),
    safeFetch(() => fetchText('https://services.swpc.noaa.gov/text/drap_global_frequencies.txt'), 'drap'),
  ]);

  let glotecGrid = null;
  const glotecLatest = await resolveLatestGlotec(glotecIdx);
  if (glotecLatest?.url) {
    const gj = await safeFetch(() => fetchJson(glotecLatest.url), 'glotec-latest');
    glotecGrid = parseGlotecGeoJson(gj, glotecLatest.timeTag);
  }

  const ovationGrid = parseOvationJson(ovationRaw);
  const drapGrid = parseDrapText(drapRaw);
  const hasAnySummary = scales || kp1m || kp3h || f107 || wind || mag;
  const summary = hasAnySummary ? parseSwpcSummary({ scales, kp1m, kp3h, f107, wind, mag }) : null;

  if (!summary && !glotecGrid && !ovationGrid && !drapGrid) {
    const existing = await readFile(OUT_PATH, 'utf8').catch(() => null);
    if (existing) {
      console.warn('space-weather: all upstream SWPC feeds failed — keeping existing snapshot');
      return;
    }
    await mkdir(dirname(OUT_PATH), { recursive: true });
    await writeFile(OUT_PATH, `${JSON.stringify({ v: 1, fetchedAt: null, summary: null, glotec: null, ovation: null, drap: null })}\n`);
    console.warn('space-weather: all upstream SWPC feeds failed — wrote empty stub');
    return;
  }

  // Keep snapshot compact (<100 KB): quantize TEC to tenths, sparse OVATION points >= 8%, D-RAP to tenths
  const glotec = glotecGrid
    ? {
      timeTag: glotecGrid.timeTag,
      tec10: Array.from(glotecGrid.tec, (v) => (Number.isFinite(v) ? Math.round(v * 10) : -1)),
    }
    : null;

  let ovation = null;
  if (ovationGrid) {
    const pts = [];
    for (let r = 0; r < ovationGrid.rows; r++) {
      const lat = r - 90;
      for (let c = 0; c < ovationGrid.cols; c++) {
        const p = ovationGrid.prob[r * ovationGrid.cols + c];
        if (p >= 8) pts.push([c, lat, p]);
      }
    }
    ovation = {
      obsTime: ovationGrid.obsTime,
      forecastTime: ovationGrid.forecastTime,
      pts,
    };
  }

  const drap = drapGrid
    ? {
      validAt: drapGrid.validAt,
      xrayMsg: drapGrid.xrayMsg,
      protonMsg: drapGrid.protonMsg,
      freq10: Array.from(drapGrid.freq, (v) => Math.round(v * 10)),
    }
    : null;

  const payload = {
    v: 1,
    fetchedAt: new Date().toISOString(),
    summary,
    glotec,
    ovation,
    drap,
  };

  await mkdir(dirname(OUT_PATH), { recursive: true });
  const serialized = JSON.stringify(payload);
  await writeFile(OUT_PATH, `${serialized}\n`);
  console.log(
    `space-weather: wrote ${OUT_PATH} (${(serialized.length / 1024).toFixed(1)} KB; ` +
    `Kp=${summary?.kp ?? '—'}, F10.7=${summary?.f107 ?? '—'}, ` +
    `maxTEC=${glotecGrid ? glotecGrid.maxTec.toFixed(1) : '—'}, ` +
    `auroraPts=${ovation ? ovation.pts.length : 0})`,
  );
}

run().catch((err) => {
  console.error('fetch-space-weather error:', err);
  process.exit(1);
});
