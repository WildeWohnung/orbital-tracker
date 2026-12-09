// make-guide-shots.mjs — the screenshots in the illustrated guide (public/guide/img/).
//
// Run it again whenever the app's look changes materially, then look at every
// picture before committing: each is a live view, so the globe, the clock and
// the pass list differ from run to run.
//
//   npm run build && node scripts/serve-dist.mjs 4173      (in another terminal)
//   node tools/make-guide-shots.mjs                        (all thirteen)
//   node tools/make-guide-shots.mjs earth,station          (only these)
//   node tools/make-guide-shots.mjs all <folder>           (somewhere else than public/guide/img)
//
// Uses the local build and its dist/data/ folder by default.  Set
// ORBITAL_SITE_BASE to proxy data/ from a deployed site instead.  Nothing here
// contacts CelesTrak.
import { chromium } from 'playwright-core';
import { mkdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { CELESTRAK } from '../scripts/celestrak-stub.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const SITE = process.env.SMOKE_URL || `http://localhost:${process.env.PORT || '4173'}/`;
const LIVE = process.env.ORBITAL_SITE_BASE ? process.env.ORBITAL_SITE_BASE.replace(/\/$/, '') : null;
const ONLY = (process.argv[2] && process.argv[2] !== 'all') ? process.argv[2].split(',') : null;
const OUT = resolve(process.argv[3] || join(ROOT, 'public', 'guide', 'img'));
const SIZE = { width: 1440, height: 900 };
// The ground station in the pass-list picture.  The caption talks about passes
// you can see with the naked eye, and those happen only where the sky is dark
// and the satellites overhead are still sunlit.  So the spot is chosen by the
// clock: near the equator (sunset there is about 18:00 all year), at the
// longitude where it is now 18:45 by the Sun.  STATION=lat,lon overrides it.
const duskLon = () => { const h = new Date().getUTCHours() + new Date().getUTCMinutes() / 60; return ((((18.75 - h) * 15 + 180) % 360) + 360) % 360 - 180; };
const STATION = process.env.STATION
  ? { lat: Number(process.env.STATION.split(',')[0]), lon: Number(process.env.STATION.split(',')[1]) }
  : { lat: 10, lon: Math.round(duskLon() * 100) / 100 };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
mkdirSync(OUT, { recursive: true });

const browser = await chromium.launch({ channel: 'chrome', headless: true, args: ['--enable-unsafe-swiftshader', '--use-gl=angle', '--enable-gpu'] });

/** A fresh visitor (own storage) on `hash`, with the catalog loaded. */
async function open(hash = '', { firstVisit = false, viewport = SIZE, storage = {} } = {}) {
  const ctx = await browser.newContext({ viewport, deviceScaleFactor: 1, serviceWorkers: 'block' });
  await ctx.route(CELESTRAK, (route) => route.abort('blockedbyclient'));
  if (LIVE) {
    await ctx.route(`${SITE}data/**`, async (route) => {
      const res = await fetch(`${LIVE}/data/${route.request().url().split('/data/')[1]}`);
      if (!res.ok) return route.abort('failed');
      return route.fulfill({ status: 200, contentType: res.headers.get('content-type') || 'application/octet-stream', body: Buffer.from(await res.arrayBuffer()) });
    });
  }
  const page = await ctx.newPage();
  await page.addInitScript(({ first, extra }) => {
    try {
      if (!first) localStorage.setItem('orbital.welcomed', '1');
      for (const [k, v] of Object.entries(extra)) localStorage.setItem(k, v);
    } catch { /* storage blocked */ }
  }, { first: firstVisit, extra: storage });
  await page.goto(`${SITE}${hash}`, { waitUntil: 'load', timeout: 60000 });
  await page.waitForFunction(() => window.__orbital?.catalog?.length > 5000 && window.__orbital.feedSettled, null, { timeout: 120000 });
  return page;
}
const earthSettled = (page) => page.waitForFunction(() => window.__orbital.viewer.scene.globe.tilesLoaded, null, { timeout: 60000 }).catch(() => {});
const systemSettled = async (page, ms = 6000) => { await page.waitForFunction(() => window.__orbital.systemView.visible, null, { timeout: 30000 }); await sleep(ms); };
const setRange = (page, id, value) => page.evaluate(([i, v]) => { const el = document.getElementById(i); el.value = String(v); el.dispatchEvent(new Event('input', { bubbles: true })); el.dispatchEvent(new Event('change', { bubbles: true })); }, [id, value]);
// Swing the camera round what it is looking at, by an exact angle.  (A real
// drag does this too, but how far it turns varies from run to run.)
const turn = async (page, view, degrees) => {
  // Not before the camera has stopped arriving: a turn made mid-flight is overwritten.
  await page.evaluate(async (v) => {
    const cam = (v === 'system' ? window.__orbital.systemView.viewer : window.__orbital.viewer).camera;
    const nap = (ms) => new Promise((r) => setTimeout(r, ms));
    let last = cam.position.clone(), still = 0;
    for (let i = 0; i < 80 && still < 5; i++) {
      await nap(250);
      const d = Math.hypot(cam.position.x - last.x, cam.position.y - last.y, cam.position.z - last.z);
      const size = Math.hypot(cam.position.x, cam.position.y, cam.position.z) || 1;
      still = d / size < 1e-4 ? still + 1 : 0;
      last = cam.position.clone();
    }
  }, view);
  await page.evaluate(([v, rad]) => {
    const viewer = v === 'system' ? window.__orbital.systemView.viewer : window.__orbital.viewer;
    viewer.camera.rotateRight(rad);
  }, [view, (degrees * Math.PI) / 180]);
  await sleep(1500);
};
const save = async (page, name, target = page) => {
  const problems = await page.evaluate(() => ({
    old: !document.getElementById('drift-badge')?.hidden && !!document.getElementById('drift-badge')?.textContent.trim(),
    stopped: !!document.getElementById('recover-card') && !document.getElementById('recover-card').hidden,
  }));
  if (problems.old) console.warn(`  ! ${name}: the "positions extrapolated" warning is showing — the data is old`);
  if (problems.stopped) console.warn(`  ! ${name}: the reload card is showing`);
  await target.screenshot({ path: join(OUT, `${name}.jpg`), type: 'jpeg', quality: 84 });
  console.log(`  ${name}.jpg`);
  await page.context().close();
};

const SHOTS = {
  // The opening view, as a first-time visitor gets it (starter card and all).
  earth: async () => {
    const p = await open('', { firstVisit: true });
    await earthSettled(p); await sleep(5000);
    await save(p, 'earth');
  },
  // The ISS, selected and followed: its model, its panel, "Stop following".
  select: async () => {
    // The first-visit card's "Find the Space Station": a close-up, following.
    const p = await open('', { firstVisit: true });
    await p.locator('#starter-iss').click();
    await p.waitForFunction(() => !document.getElementById('infopanel').hidden, null, { timeout: 30000 });
    await earthSettled(p); await sleep(14000);
    await save(p, 'select');
  },
  groups: async () => {
    const p = await open('#group=starlink');
    await earthSettled(p); await sleep(5000);
    await save(p, 'groups');
  },
  coverage: async () => {
    const p = await open('#group=starlink');
    await p.locator('#toggle-coverage').check();
    await earthSettled(p); await sleep(7000);
    await save(p, 'coverage');
  },
  'coverage-gps': async () => {
    const p = await open('#group=gps');
    await p.locator('#toggle-coverage').check();
    await earthSettled(p); await sleep(7000);
    await save(p, 'coverage-gps');
  },
  // The control panel with a ground station set: a tall window, so the whole
  // panel is in view, and only the panel is kept.
  station: async () => {
    const p = await open('', { viewport: { width: 1440, height: 2600 }, storage: { 'orbital.station': JSON.stringify(STATION) } });
    await p.evaluate(() => { document.getElementById('sec-stations').open = true; });
    if (!(await p.locator('#toggle-station').isChecked())) await p.locator('#toggle-station').check();
    await p.locator('#toggle-conj').check();
    // The pass scan covers the whole catalog; wait for it to finish (or for five minutes).
    await p.waitForFunction(() => !/scanning/i.test(document.getElementById('pass-status').textContent) && document.querySelectorAll('#pass-list > *').length > 3, null, { timeout: 300000 }).catch(() => console.warn('  ! station: the pass scan had not finished'));
    await sleep(2000);
    await save(p, 'station', p.locator('#legend'));
  },
  timeline: async () => {
    // With every kind ticked, so 1978 shows all of today's objects that were up by then.
    const p = await open('', { storage: { 'orbital.show': JSON.stringify({ DEAD: true, RB: true, DEB: true }) } });
    await p.locator('#toggle-timeline').check();
    await sleep(600);
    await p.evaluate(() => { if (window.__orbital.timelinePlaying) document.getElementById('tl-play').click(); });
    await setRange(p, 'tl-year', 1978);
    await earthSettled(p); await sleep(4000);
    await save(p, 'timeline');
  },
  system: async () => {
    const p = await open('#system');
    await systemSettled(p, 8000);
    await save(p, 'system');
  },
  saturn: async () => {
    const p = await open('#body=Saturn');
    await systemSettled(p, 6000);
    await p.locator('#sys-moon-orbits').click();
    await sleep(5000);
    await save(p, 'saturn');
  },
  // Mars in 2006 on the spacecraft timeline.
  probes: async () => {
    const p = await open('#body=Mars');
    await systemSettled(p, 6000);
    if (!(await p.locator('#ptl-toggle').isChecked())) await p.locator('#ptl-toggle').check();
    await sleep(500);
    await setRange(p, 'ptl-year', 2006);
    await sleep(5000);
    await save(p, 'probes');
  },
  pluto: async () => {
    const p = await open('#body=Pluto');
    await systemSettled(p, 7000);
    // Charon circles Pluto every 6.4 days and is sometimes in front of it from
    // the opening angle.  PLUTO_TURN (degrees) swings the view round; try other
    // values if the two overlap on the day.
    await turn(p, 'system', Number(process.env.PLUTO_TURN ?? -60));
    await sleep(2000);
    await save(p, 'pluto');
  },
  moon: async () => {
    const p = await open('#luna');
    await p.waitForFunction(() => window.__orbital.moonView.visible, null, { timeout: 30000 });
    await sleep(9000);
    await save(p, 'moon');
  },
  jwst: async () => {
    const p = await open('#jwst');
    await sleep(12000);                                    // the fly-out and the model's arrival
    // The model sits on a slow turntable (src/showpieces.js: 0.1 radians a second,
    // by the clock).  Wait for the part of the turn that shows the gold mirror.
    const phase = Number(process.env.JWST_PHASE ?? 5.6);
    await p.waitForFunction((t) => { const a = ((Date.now() / 1000) * 0.1) % (2 * Math.PI); return a >= t && a < t + 0.03; }, phase, { timeout: 80000, polling: 50 });
    await save(p, 'jwst');
  },
};

const names = Object.keys(SHOTS).filter((n) => !ONLY || ONLY.includes(n));
console.log(`guide screenshots → ${OUT}`);
for (const n of names) {
  try { await SHOTS[n](); } catch (err) { console.error(`  ✗ ${n}: ${err.message.split('\n')[0]}`); process.exitCode = 1; }
}
await browser.close();
