// prepare-data.mjs — make sure public/data/ exists before a build or dev server.
//
// The site serves its own satellite data from data/ (see tools/satellite-data.mjs).
// On the deploy runner tools/fetch-data.mjs has just put real files there, and
// this leaves them alone.  Anywhere else — a laptop, a fork, a build where the
// fetch found nothing — it builds the same four files from the snapshot
// committed with the code (public/fallback/active.tle), with NO network access,
// so the app and its tests always run the real loading path.
//
//   node tools/prepare-data.mjs        (runs automatically before `npm run dev` / `npm run build`)

import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { ABOUT_FILE, FILES, assemble, checkBundle } from './satellite-data.mjs';
import { checkAbout } from './about-data.mjs';
import { buildCuratedPayloads } from './payload-catalog.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const OUT = join(ROOT, 'public', 'data');
const SNAPSHOT = join(ROOT, 'public', 'fallback', 'active.tle');

async function ensureAuxiliaryFiles() {
  await mkdir(OUT, { recursive: true });
  const payloadsPath = join(OUT, 'payloads.json');
  const hasPayloads = await readFile(payloadsPath, 'utf8').then(() => true).catch(() => false);
  if (!hasPayloads) {
    await writeFile(payloadsPath, `${JSON.stringify(buildCuratedPayloads(), null, 2)}\n`);
  }
  const launchesPath = join(OUT, 'launches.json');
  const hasLaunches = await readFile(launchesPath, 'utf8').then(() => true).catch(() => false);
  if (!hasLaunches) {
    await writeFile(launchesPath, `${JSON.stringify({ v: 1, updatedAt: null, launches: [] }, null, 2)}\n`);
  }
  const swPath = join(OUT, 'space-weather.json');
  const hasSw = await readFile(swPath, 'utf8').then(() => true).catch(() => false);
  if (!hasSw) {
    await writeFile(swPath, `${JSON.stringify({ v: 1, fetchedAt: null, summary: null, glotec: null, ovation: null, drap: null })}\n`);
  }
}

await ensureAuxiliaryFiles();

const read = (name) => readFile(join(OUT, name), 'utf8').catch(() => null);
const have = {};
for (const k of Object.keys(FILES)) have[k] = await read(FILES[k]);
// (inactive.tle and rocketbodies.tle may be absent in a set fetched from CelesTrak alone)
have.inactive ??= ''; have.rocketbodies ??= '';

if (have.active != null && have.debris != null && have.satcat != null && have.meta != null) {
  const problems = checkBundle(have);
  let source = '';
  try { source = JSON.parse(have.meta).source; } catch { /* a problem, reported above */ }
  if (!problems.length && source !== 'snapshot') {
    const m = JSON.parse(have.meta);
    console.log(`satellite data: using the fetched files (${m.counts.active.toLocaleString()} active, ${(m.counts.inactive ?? 0).toLocaleString()} inactive, ${(m.counts.rocketbodies ?? 0).toLocaleString()} rocket bodies, ${m.counts.debris.toLocaleString()} debris; source ${m.source}; fetched ${new Date(m.fetchedAt).toISOString()})`);
    process.exit(0);
  }
  if (problems.length) console.warn(`satellite data: the files in public/data/ are not usable (${problems[0]}) — rebuilding from the snapshot`);
}

// From the committed snapshot: no debris lists and no catalog details (the app
// copes with both), dated by the snapshot's own element sets so its age is honest.
const active = await readFile(SNAPSHOT, 'utf8');
const draft = assemble({ active, source: 'snapshot', fetchedAt: 0 });
const epoch = JSON.parse(draft.meta).epoch;
const built = assemble({ active, source: 'snapshot', fetchedAt: epoch ?? 0 });
const problems = checkBundle(built);
if (problems.length) {
  console.error('satellite data: the committed snapshot is not usable:');
  for (const p of problems) console.error(`  • ${p}`);
  process.exit(1);
}
// Photos and descriptions: a small committed sample (five real entries — the ISS
// and Hubble among them) so the "about" panel has something to show, and its
// tests something to check, without any network.
const about = await readFile(join(ROOT, 'tools', 'data', 'about-sample.json'), 'utf8').catch(() => null);
if (about && !checkAbout(about).length) {
  const meta = JSON.parse(built.meta);
  const entries = Object.values(JSON.parse(about).objects);
  meta.about = { stamp: createHash('sha256').update(about).digest('hex').slice(0, 16), at: meta.fetchedAt, count: entries.length, photos: entries.filter((r) => r[6]).length, sample: true };
  built.meta = `${JSON.stringify(meta, null, 1)}\n`;
}
await mkdir(OUT, { recursive: true });
for (const k of Object.keys(FILES)) await writeFile(join(OUT, FILES[k]), built[k]);
if (about && JSON.parse(built.meta).about) await writeFile(join(OUT, ABOUT_FILE), about);
const m = JSON.parse(built.meta);
console.log(`satellite data: built from the committed snapshot (${m.counts.active.toLocaleString()} active, dated ${new Date(m.fetchedAt).toISOString().slice(0, 10)})`);
