// fetch-all.mjs — orchestrate the 100% free data pipeline:
//   1. Satellite TLEs + SATCAT + GCAT/Wikidata about.json (tools/fetch-data.mjs)
//   2. Upcoming launches from Launch Library 2 (tools/fetch-launches.mjs)
//   3. Payload & sensor specs from curated catalog + WMO OSCAR (tools/fetch-payloads.mjs)
//
// Usage: node tools/fetch-all.mjs [--force] [--scheduled]

import { spawnSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const TOOLS_DIR = dirname(fileURLToPath(import.meta.url));
const passArgs = process.argv.slice(2).filter((a) => a === '--force' || a === '--scheduled' || a === '--no-celestrak');

const steps = [
  { label: 'satellite catalog (CelesTrak + about)', script: 'fetch-data.mjs', args: passArgs },
  { label: 'upcoming launches (Launch Library 2)', script: 'fetch-launches.mjs', args: passArgs.filter((a) => a === '--force') },
  { label: 'payload specs (WMO OSCAR + curated)', script: 'fetch-payloads.mjs', args: passArgs.filter((a) => a === '--force') },
  { label: 'space weather & ionosphere snapshot (NOAA SWPC)', script: 'fetch-space-weather.mjs', args: [] },
];

for (const step of steps) {
  console.log(`\n=== Fetching ${step.label} ===`);
  const res = spawnSync(process.execPath, [join(TOOLS_DIR, step.script), ...step.args], {
    stdio: 'inherit',
    env: process.env,
  });
  if (res.status !== 0) {
    console.error(`fetch-all: ${step.script} exited with code ${res.status}`);
    process.exit(res.status ?? 1);
  }
}

console.log('\n=== Data pipeline complete ===');
