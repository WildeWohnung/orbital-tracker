// main.js — scene setup, render loop, and UI wiring.

import {
  Viewer, EllipsoidTerrainProvider,
  Cartesian3, PointPrimitiveCollection, JulianDate,
  ScreenSpaceEventHandler, ScreenSpaceEventType, Moon, defined,
  PolylineCollection, DistanceDisplayCondition, Quaternion,
  CallbackProperty, LabelCollection, TrackingReferenceFrame, ArcType,
} from 'cesium';
import 'cesium/Build/Cesium/Widgets/widgets.css';
import * as satellite from 'satellite.js';
import { loadCatalog, loadCatalogLocal, loadAbout, cacheExpiresInMs, dataFetchedAt, dataListNote, medianEpochMs, CATEGORIES, categoryOf, isActiveSat, KIND_LABEL } from './data.js';
import { decodeOwner, decodeSite } from './decode.js';
import { buildOrbitTrackOffsets } from './orbit.js';
import { SatSwarm } from './swarm.js';
import { initMoonView } from './moon.js';
import { initSystemView } from './solarsystem.js';
import { writeHash, readHash } from './deeplink.js';
import { initCameraController } from './camera.js';
import { MODEL_SWAP_M, MODEL_PX_REF, computeModelMinPixelSize } from './camera-math.js';
import { CAT_COLORS, CAT_SIZE, SELECT_COLOR } from './palette.js';
import { modelFor, orientationFor } from './models.js';
import { initShowpieces } from './showpieces.js';
import { initConjunctions } from './conjunctions.js';
import { initStation } from './station.js';
import { initTimeline } from './timeline.js';
import { initGroups } from './groups.js';
import { initCoverage } from './coverage.js';
import { initTour } from './tour.js';
import { initStarter } from './starter.js';
import { initialVisibility, prefsToSave, PREFS_KEY } from './legend-prefs.js';
import { initAbout } from './about.js';
import { initMissions } from './missions.js';
import { initCatalogBrowser } from './catalog-browser.js';
import { initSatTypes } from './sat-types.js';
import { setAboutNames, fullNameFor, searchRankFor } from './sat-names.js';
import { initGroundStations } from './ground-stations.js';
import { initLaunches } from './launches.js';
import { initPayload } from './payload.js';
import { initImagery } from './imagery.js';
import { initMapScale } from './map-scale.js';
import { createInitialEarthLayer, initEarthModel } from './earth-model.js';
import { useBrowserRecommendedResolutionFor } from './earth-model-config.js';
import {
  POWER_STORAGE_KEY,
  parseBatterySaverPref,
  getPowerProfile,
  shouldEarthRenderContinuously,
  shouldPropagateFullCatalog,
} from './power-mode.js';
import { initAtmosphere } from './atmosphere.js';
import { esc } from './esc.js';
import { initAnalytics, track, trackedEvents } from './analytics.js';
import { initClip, clipMode } from './clip.js';
import { guardWorker } from './worker-guard.js';
import { initRecovery, watchViewer, reloadCard, renderStopped } from './recover.js';
import { VERSION, BUILD, versionLabel, initUpdateCheck } from './version.js';

initAnalytics();   // anonymous feature-use + return-visit counts; inert off the production host
initRecovery();    // count failures; recover from a lost graphics context (recover.js)

// ---------------------------------------------------------------- scene ----

const initialEarth = createInitialEarthLayer();
let batterySaver = (() => {
  try { return parseBatterySaverPref(localStorage.getItem(POWER_STORAGE_KEY)); }
  catch { return false; }
})();
const initialPowerProfile = getPowerProfile(batterySaver);

const viewer = new Viewer('cesiumContainer', {
  baseLayer: initialEarth.baseLayer,
  terrainProvider: new EllipsoidTerrainProvider(),
  scene3DOnly: true,
  requestRenderMode: true,
  maximumRenderTimeChange: Infinity,
  msaaSamples: initialPowerProfile.msaaSamples,
  useBrowserRecommendedResolution: batterySaver ? true : useBrowserRecommendedResolutionFor(initialEarth.prefs.nativeResolution),
  baseLayerPicker: false, geocoder: false, homeButton: false,
  sceneModePicker: false, navigationHelpButton: false, animation: false,
  timeline: false, fullscreenButton: false, infoBox: false,
  selectionIndicator: false,
});
watchViewer(viewer, 'earth');

viewer.scene.moon = new Moon();
viewer.scene.globe.enableLighting = true;
// Close-range horizon fog triggers a Cesium 1.147 terminator artifact over sunlit polar
// snow/ocean under dynamic atmosphere lighting; skyAtmosphere, showGroundAtmosphere,
// and day/night shading remain enabled.
viewer.scene.fog.enabled = false;
viewer.clock.shouldAnimate = true;
viewer.clock.multiplier = 1;
const cam = initCameraController({
  viewer,
  onReleaseFollow: () => syncFollowUiOff(),
});
const earthModel = initEarthModel({
  viewer,
  initialBaseLayer: initialEarth.baseLayer,
  initialPrefs: initialEarth.prefs,
  initialBatterySaver: batterySaver,
});

// The "◐ Moon" toggle flies to a separate lunar globe (LRO imagery on the
// Moon ellipsoid) you can zoom into; see src/moon.js.
const moonView = initMoonView(
  viewer,
  () => writeHash(selected ? { sat: catalog[selected.index].norad } : null),
  () => { if (systemView.visible) systemView.hide({ recenter: false }); },
);

// The "☉ System" toggle flies out to a heliocentric solar-system view (globe
// off, planets on real Keplerian orbits); see src/solarsystem.js.  It can hand
// off into the Moon globe, so it gets a reference to the Moon view.  The third
// argument re-centres Earth when you come back: the Earth viewer's render loop
// is idled while the system view is up, so it never picks up viewport changes
// (mobile chrome show/hide) or sheds a leftover follow-lock — leaving Earth
// off-centre and un-recentreable.  Resize, drop any selection, and fly home.
function returnToEarthView() {
  clearSelection();
  $('infopanel').hidden = true;
  viewer.resize();
  cam.flyHome(1.0);
}
const systemView = initSystemView(viewer, moonView, returnToEarthView);

// The whole catalog renders through one GPU point-cloud primitive; this
// little collection only ever holds the enlarged selection highlight.
const overlay = viewer.scene.primitives.add(new PointPrimitiveCollection());

// Conjunction overlays: connector lines and endpoint markers, updated on
// every worker tick while the conjunction toggle is on (≤ 100 pairs).
// Pooled rather than rebuilt — PolylineCollection.removeAll() destroys each
// polyline's Material, so re-adding every tick crashes the render loop.
const conjLines = viewer.scene.primitives.add(new PolylineCollection());
const conjMarkers = viewer.scene.primitives.add(new PointPrimitiveCollection());

// Ground-station marker (point + label).  Its own collections, not viewer.entities
// — clearSelection() does entities.removeAll() and would wipe the station.
const stationPoints = viewer.scene.primitives.add(new PointPrimitiveCollection());
const stationLabels = viewer.scene.primitives.add(new LabelCollection());

// ---------------------------------------------------------------- state ----

let catalog = [];          // [{ name, l1, l2, norad, kind, meta, regime }] — kind: SAT (active), DEAD, RB or DEB
let swarm = null;          // SatSwarm, one point per catalog index
let dotScale = 1;          // swarm.scale, kept here so it survives a catalog swap (the tour's GPS stop enlarges the dots)
let selected = null;       // { index, satrec, highlight }
let following = false;
let autoFollowDisabled = false; // set when the user manually stops following
let lastBuf = null;        // most recent worker position buffer (meters, ECF)
// Which legend rows are on.  Working satellites only to begin with; the visitor's
// choice of the other three kinds is remembered (legend-prefs.js).
const catVisible = (() => {
  let raw = null;
  try { raw = localStorage.getItem(PREFS_KEY); } catch { /* storage blocked: the default */ }
  return initialVisibility(raw);
})();
let catalogEpochMs = null;   // median TLE epoch — how far the propagation is being extrapolated
let feedSettled = false;      // this load's attempt at the live list has finished, one way or the other (see boot)
const catOf = categoryOf;   // an active satellite by its orbit regime; anything else by what it is

const $ = (id) => document.getElementById(id);
const status = (msg) => { $('status').textContent = msg; };

// --------------------------------------------------------------- worker ----

let workerBusy = false;
let busyMs = 0;            // foreground time spent waiting on one answer (stall watchdog)
let lastTickMs = 0;
// Catalog generation: bumped on every hot-swap / in-place element refresh.
// Stamped on outbound worker requests and echoed back, so a response computed
// against the previous catalog (indices now point at different satellites) is
// dropped instead of mis-indexing conjunctions, TCA keys, or pass lists.
let catalogGen = 0;
let posTicks = 0;   // debug: count of applied full-catalog updates (idle-pause verification)
let clipPlaying = false;
let lastReadoutTickMs = 0;
let propagateTimer = null;
let clockUiTimer = null;
let lastClockText = '';
const initMsg = () => ({ type: 'init', tles: catalog.map(({ norad, l1, l2 }) => ({ norad, l1, l2 })) });

function sendVisibilityMask() {
  if (!swarm?.visibilityMask || !catalog.length) return;
  const copy = new Uint8Array(swarm.visibilityMask);
  worker.post({ type: 'mask', mask: copy }, [copy.buffer]);
}

function updateSelectedReadoutFromCurrent(date = JulianDate.toDate(viewer.clock.currentTime)) {
  if (!selected) return;
  const pv = satellite.propagate(selected.satrec, date);
  if (!pv?.position) return;
  const gmst = satellite.gstime(date);
  const ecf = satellite.eciToEcf(pv.position, gmst);
  const pos = new Cartesian3(ecf.x * 1000, ecf.y * 1000, ecf.z * 1000);
  selected.highlight.position = pos;

  const camDist = Cartesian3.distance(viewer.camera.positionWC, pos);
  if (autoFollowDisabled && camDist > MODEL_SWAP_M) autoFollowDisabled = false;
  if (!following && !autoFollowDisabled && !cam.isAutoFollowHeld()
      && camDist < MODEL_SWAP_M * 0.85) {
    engageFollow({ preserveView: true, smooth: false });
  }

  const geo = satellite.eciToGeodetic(pv.position, gmst);
  $('info-alt').textContent = `${(geo.height).toFixed(0)} km`;
  const v = pv.velocity;
  $('info-speed').textContent = `${Math.hypot(v.x, v.y, v.z).toFixed(2)} km/s`;
  atmosphere.updateSelectedSatReadout(catalog[selected.index], geo, date);
}

// A crashed worker must never deadlock the tracker, and a dead one must not
// stay dead (every dot would freeze at its last position): the guard replaces
// it and we hand the new one the catalog again.  If it keeps dying, stop and
// say so rather than loop.
const worker = guardWorker({
  create: () => new Worker(new URL('./propagator.worker.js', import.meta.url), { type: 'module' }),
  onDown: (err) => {
    workerBusy = false; busyMs = 0;
    console.error('propagator worker error', err);
    track('error/worker-propagator');
    status('position engine hiccuped — restarting…');
  },
  onRestart: () => {
    if (catalog.length) {
      worker.post(initMsg());
      sendVisibilityMask();
    }
  },
  onGiveUp: () => {
    track('error/worker-gave-up');
    status('position engine stopped');
    reloadCard('Satellite positions stopped updating', 'The part of the app that moves the satellites keeps failing on this device. Reload to try again.');
  },
  onMessage: (e) => {
    const msg = e.data;
    if (msg.type === 'ready') {
      status(`${msg.count.toLocaleString()} objects on orbit`);
      return;
    }
    if (msg.type === 'positions') {
      workerBusy = false; busyMs = 0;
      if (msg.gen !== catalogGen) return;   // computed against a now-replaced catalog — drop it
      if (msg.sparse) {
        if (lastBuf && msg.indices && msg.coords) {
          for (let k = 0; k < msg.indices.length; k++) {
            const idx = msg.indices[k];
            const b = idx * 3;
            if (b + 2 < lastBuf.length) {
              lastBuf[b] = msg.coords[k * 3];
              lastBuf[b + 1] = msg.coords[k * 3 + 1];
              lastBuf[b + 2] = msg.coords[k * 3 + 2];
            }
          }
        }
        swarm?.updateSparsePositions(msg.indices, msg.coords);
      } else {
        lastBuf = msg.buf;
        swarm?.updatePositions(msg.buf);
      }
      posTicks++;                           // debug: applied catalog updates (idle-pause check)
      if (!msg.sparse) conj.render(msg.pairs ?? []);
      groundStation.renderSky();
      gsNetwork.onPositionsTick();
      atmosphere.onPositionsTick();
      if (selected && viewer.scene.requestRenderMode) {
        updateSelectedReadoutFromCurrent();
      }
      viewer.scene.requestRender();
    }
  },
});
// A worker stuck in a loop raises no error, so nothing above would ever fire.
// A full-catalog pass takes well under a second even on a slow phone; 30 s of
// visible, foreground waiting on one answer means it is not coming.
const STALL_MS = 30_000;
const STALL_STEP_CAP_MS = 2000;   // most one tick may add — see the watchdog below

function requestPropagateTick() {
  if (catalog.length === 0) return;
  const tickMs = performance.now();
  const sinceLast = tickMs - lastTickMs; lastTickMs = tickMs;
  if (workerBusy) {
    // Count real elapsed time (ticks arrive late on a busy main thread), but
    // only in the foreground and at most 2 s per tick: a hidden or frozen tab's
    // timers and workers stop together, and that gap is not a stall.
    if (!document.hidden) busyMs += Math.min(sinceLast, STALL_STEP_CAP_MS);
    if (busyMs >= STALL_MS) worker.restart('propagator stalled');
    return;
  }
  // Don't propagate the whole catalog when the Earth view isn't on screen — a
  // System / Moon view is up (its own render loop drives the shared clock), or
  // the tab is backgrounded.  The swarm, conjunctions and sky chart are all
  // hidden then; propagation resumes on the next tick once Earth is showing again.
  if (document.hidden) return;
  const mode = document.body.classList;
  if (mode.contains('system-mode') || mode.contains('moon-mode')) return;
  const fullCatalog = shouldPropagateFullCatalog({
    conjunctionsOn: $('toggle-conj').checked,
    coverageOn: coverage.enabled,
    groundStationSelected: Boolean(gsNetwork.selected),
    skyChartVisible: $('toggle-station').checked && !$('sky-now').hidden,
  });
  workerBusy = worker.post({   // false while the worker is being restarted — try again next tick
    type: 'propagate',
    isoTime: JulianDate.toIso8601(viewer.clock.currentTime),
    conjKm: $('toggle-conj').checked ? Number($('conj-range').value) : 0,
    fullCatalog,
    gen: catalogGen,
  });
  busyMs = 0;
  updateDriftBadge();
}

function restartPropagateTimer(ms) {
  if (propagateTimer !== null) clearInterval(propagateTimer);
  propagateTimer = setInterval(requestPropagateTick, ms);
}
restartPropagateTimer(initialPowerProfile.propagateMs);

// SGP4 accuracy decays as the propagation time moves away from the element
// epoch (~km/day for LEO).  Warn once the sim clock — under time-warp, or just a
// stale bundled fallback whose epochs are already old — is more than a few days
// off the catalog's median epoch, so extrapolated positions aren't mistaken for
// live truth.
const DRIFT_WARN_DAYS = 3;
function updateDriftBadge() {
  const el = $('drift-badge');
  // Not while the live list is still on its way: boot draws a saved copy first,
  // and warning about ITS age for the few seconds before it is replaced would
  // be a false alarm.  If the live list never comes, the warning stands.
  if (catalogEpochMs == null || !feedSettled) { el.hidden = true; return; }
  const days = (JulianDate.toDate(viewer.clock.currentTime).getTime() - catalogEpochMs) / 86400000;
  if (Math.abs(days) < DRIFT_WARN_DAYS) { el.hidden = true; return; }
  const n = Math.round(Math.abs(days));
  el.textContent = days > 0
    ? `⚠ positions extrapolated ~${n} day${n === 1 ? '' : 's'} past the latest elements — accuracy degrades`
    : `⚠ positions computed ~${n} day${n === 1 ? '' : 's'} before the elements' epoch`;
  el.hidden = false;
}

// ----------------------------------------------------------------- boot ----

// Swap in a (new) catalog: rebuild the swarm, re-init the worker, reset
// everything index-based.  Called at boot and again on auto-refresh.
function applyCatalog(list) {
  // A hot-swap renumbers every index, so the current selection is about to be
  // torn down.  Remember which satellite (by NORAD) and whether it was being
  // followed, so an auto-refresh doesn't yank the user off the object they were
  // watching — it's re-selected below if it survived into the new catalog.
  const keepNorad = selected ? catalog[selected.index]?.norad : null;
  const wasFollowing = following;

  // Carry each satellite's last known position across the swap, so the dots
  // stay where they were until the worker's first answer for the new list
  // instead of vanishing for a beat (the saved-copy → live swap at boot happens
  // seconds into a first visit, in full view).
  let carried = null;
  if (lastBuf && catalog.length) {
    const at = new Map();
    for (let i = 0; i < catalog.length; i++) at.set(catalog[i].norad, i);
    carried = new Float64Array(list.length * 3).fill(NaN);
    for (let j = 0; j < list.length; j++) {
      const i = at.get(list[j].norad);
      if (i === undefined || i * 3 + 2 >= lastBuf.length) continue;
      carried[j * 3] = lastBuf[i * 3]; carried[j * 3 + 1] = lastBuf[i * 3 + 1]; carried[j * 3 + 2] = lastBuf[i * 3 + 2];
    }
  }

  catalogGen++;   // invalidate any in-flight worker results tied to the old indices
  clearSelection();
  closeResults();   // open search rows hold now-stale indices — drop them
  $('infopanel').hidden = true;
  conj.onCatalogSwap();
  if (swarm) viewer.scene.primitives.remove(swarm);   // destroys GL resources

  catalog = list;
  swarm = new SatSwarm(catalog.length);
  swarm.scale = dotScale;
  if (carried) { swarm.updatePositions(carried); lastBuf = carried; }   // (lastBuf is indexed like the catalog — keep them in step)
  for (let i = 0; i < catalog.length; i++) {
    const cat = catOf(catalog[i]);
    swarm.setStyle(i, CAT_COLORS[cat], CAT_SIZE[cat]);
  }
  groups.recount();               // group-chip counts + hide groups absent from today's catalog
  satTypes.recount();
  timeline.refreshVisibility();   // apply category toggles + timeline + group focus
  viewer.scene.primitives.add(swarm);
  catalogEpochMs = medianEpochMs(catalog);   // freshness reference for the drift badge
  // The timeline module owns the legend's per-regime numbers — they always
  // describe the dots on screen (group-filtered; year-filtered while scrubbing).
  timeline.refreshCounts();

  worker.post(initMsg());   // if the worker is mid-restart, its onRestart sends this instead
  sendVisibilityMask();
  viewer.scene.requestRender();

  // A hot-swap renumbers every index, so any pass results point at the wrong
  // satellites now — drop them and re-scan if the station feature is live.
  groundStation.onCatalogSwap();
  gsNetwork.onCatalogSwap();
  imagery.onCatalogSwap();
  loadAbout().then(applyAbout);

  // Restore the user's selection if their satellite is still on orbit (it may
  // have decayed out of the catalog, in which case diffAndToast already said so).
  if (keepNorad != null) {
    const i = catalog.findIndex((c) => c.norad === keepNorad);
    if (i >= 0) {
      selectByIndex(i);
      if (wasFollowing) engageFollow({ preserveView: true, smooth: false });
    }
  }
}

// Humane, on-globe failure notice with a Retry — the status line lives in the
// legend drawer, which is off-screen on phones, so a bare "fetch failed" there
// leaves a mobile visitor staring at an empty globe with no explanation.
function bootFailed() {
  status('couldn’t load the catalog');
  const el = document.createElement('div');
  el.className = 'toast boot-error';
  el.innerHTML = '<div class="t-head">Couldn’t load the satellite catalog</div>'
    + '<div>Check your connection, then retry.</div>';
  const btn = document.createElement('button');
  btn.type = 'button'; btn.className = 'toast-retry'; btn.textContent = 'Retry';
  btn.addEventListener('click', () => { el.remove(); status('loading catalog…'); boot(); });
  el.appendChild(btn);
  $('toasts').appendChild(el);
}

// Boot draws satellites from this device's saved copy when it has one
// (loadCatalogLocal: no network, so about as fast as the page itself), then
// asks the site whether there is newer data and swaps it in if so.  A
// returning visitor never waits on the network to see the sky.  A first visit
// has nothing saved and downloads the lists — from this site's own data/
// folder, never from CelesTrak (see data.js).
let bootSettled = false;   // a catalog is on screen, or the load failed — retry loops key off this, not a fixed try-count
async function boot() {
  bootSettled = false;
  feedSettled = false;
  const settle = () => {
    bootSettled = true;
    $('boot-chip')?.remove();   // loading feedback the drawer-bound status can't give on phones
    // Always restore the shared view: a #system / #luna / #guide / #show link
    // needs no Earth catalog, so it must still open even if the catalog failed.
    applyDeepLink();
  };
  let local = null;
  try { local = await loadCatalogLocal(); }
  catch (err) { console.warn('no saved catalog to start from', err); }
  if (local) {
    // Not diffAndToast: "what changed since your last visit" is measured against
    // the live list, when it lands.  Just remember the names for that report.
    prevNames = new Map(local.map((s) => [s.norad, s.name]));
    applyCatalog(local);
    settle();
    // Every load asks the site whether it has newer data (one tiny request), so
    // "reload" always means "latest" — it used to be skipped if the last check
    // was under half an hour ago, which left one device showing yesterday's
    // catalogue beside another showing today's.
    await refreshCatalog({ patient: true });
    loadAbout().then(applyAbout);
    feedSettled = true;
    showDataDate();
    return;
  }
  try {
    const list = await loadCatalog(status);
    diffAndToast(list);
    applyCatalog(list);
  } catch (err) {
    console.error(err);
    track('error/boot');
    bootFailed();
  } finally {
    feedSettled = true;
    showDataDate();
    settle();
  }
}
// When the satellite data on screen was fetched (foot of the welcome card,
// under the version) — the answer to "is this device up to date?" — and, when
// the list of active satellites is days older than that, a line saying so.
function showDataDate() {
  const at = dataFetchedAt();
  $('data-list-note').textContent = dataListNote();
  $('data-version').textContent = at === null ? '' : `satellite data: ${new Date(at).toLocaleString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', timeZone: 'UTC' })} UTC`;
}
boot();

// ----------------------------------------------------------- auto-refresh ----
// Every half hour, ask the site whether it has newer data (it is refreshed
// every four hours); when it does, download it and hot-swap the catalog.
// New NORAD IDs are launches (or newly cataloged objects), dropped IDs are
// decays/delistings; both get a toast.  The ID snapshot persists across
// sessions, so tomorrow's first load reports what changed overnight.

const ID_SNAPSHOT_KEY = 'orbital.known-ids';
let prevNames = new Map();   // norad → name from the previous catalog (in-memory)

function diffAndToast(list) {
  let prev = null;
  try { prev = JSON.parse(localStorage.getItem(ID_SNAPSHOT_KEY)); } catch { /* none */ }
  const nowIds = new Set(list.map((s) => s.norad));
  if (prev?.ids?.length) {
    // A >20% size jump means a partial load (source down) or its recovery,
    // not launches/decays — rebaseline silently instead of toasting 15k
    // "new" objects.
    const ratio = list.length / prev.ids.length;
    if (ratio >= 0.8 && ratio <= 1.25) {
      const prevIds = new Set(prev.ids);
      const added = list.filter((s) => !prevIds.has(s.norad));
      const removed = prev.ids
        .filter((id) => !nowIds.has(id))
        .map((id) => prevNames.get(id) ?? `#${id}`);
      if (added.length || removed.length) {
        toastCatalogDiff(added.map((s) => s.name), removed, prev.t);
      }
    } else {
      console.warn(`catalog size jumped ${prev.ids.length} → ${list.length}; rebaselining without diff`);
    }
  }
  try {
    localStorage.setItem(ID_SNAPSHOT_KEY, JSON.stringify({ t: Date.now(), ids: [...nowIds] }));
  } catch { /* quota — skip */ }
  prevNames = new Map(list.map((s) => [s.norad, s.name]));
}

function toastCatalogDiff(addedNames, removedNames, sinceMs) {
  const fmtList = (names) => names.slice(0, 4).map(esc).join(', ')
    + (names.length > 4 ? ` +${names.length - 4} more` : '');
  const h = (Date.now() - sinceMs) / 3.6e6;
  const ago = h < 1.5 ? `${Math.round(h * 60)} min` : `${h.toFixed(1)} h`;
  const parts = [`<div class="t-head">catalog updated · vs ${ago} ago</div>`];
  if (addedNames.length) {
    parts.push(`<div class="t-add">▲ ${addedNames.length} new on orbit: ${fmtList(addedNames)}</div>`);
  }
  if (removedNames.length) {
    parts.push(`<div class="t-del">▼ ${removedNames.length} gone (decayed/delisted): ${fmtList(removedNames)}</div>`);
  }
  toast(parts.join(''));
}

function toast(html, ms = 15_000) {
  const el = document.createElement('div');
  el.className = 'toast';
  el.innerHTML = html;
  $('toasts').appendChild(el);
  setTimeout(() => {
    el.classList.add('out');
    setTimeout(() => el.remove(), 700);
  }, ms);
}

let lastRefreshAttempt = 0;

async function refreshCatalog({ patient = false } = {}) {
  lastRefreshAttempt = Date.now();
  try {
    // have: the saved copy is what is on screen, so "nothing newer" comes back
    // as null and costs one tiny request — no download, no re-parse, no swap.
    const list = await loadCatalog(status, { patient, have: true });
    if (!list) { status(`${catalog.length.toLocaleString()} objects on orbit`); return; }
    const unchanged = list.length === catalog.length
      && list.every((s, i) => (
        s.norad === catalog[i].norad
        && s.name === catalog[i].name
        && s.kind === catalog[i].kind
        && s.regime === catalog[i].regime
      ));
    if (unchanged) {
      // Same objects, but freshly fetched element sets carry new epochs.  Update
      // them in place (indices unchanged, so selection / passes / TCA stay valid)
      // and re-init the worker.  Skipping this let a days-long session keep flying
      // the boot-time satrecs — SGP4 drifts ~km/day for LEO.
      for (let i = 0; i < catalog.length; i++) {
        catalog[i].l1 = list[i].l1;
        catalog[i].l2 = list[i].l2;
        catalog[i].launchYear = list[i].launchYear;
        if (list[i].meta) catalog[i].meta = list[i].meta;
      }
      catalogGen++;   // drop any in-flight results propagated from the old elements
      catalogEpochMs = medianEpochMs(catalog);
      conj.onElementsRefresh();   // clears TCA cache and resets any running screen (indices still valid)
      worker.post(initMsg());
      groundStation.onElementsRefresh();
      gsNetwork.onElementsRefresh();
      // The swarm/passes/TCA now use the fresh elements, but the selected
      // satellite's satrec (and its model's CallbackProperties, readout, orbit
      // ring) still close over the boot-time elements — rebuild the selection so
      // the one object rendered at per-frame precision isn't left drifting.
      if (selected) {
        const wasF = following;
        selectByIndex(selected.index);
        if (wasF) engageFollow({ preserveView: true, smooth: false });
      }
      status(`${catalog.length.toLocaleString()} objects on orbit`);
      showDataDate();
      return;
    }
    diffAndToast(list);
    applyCatalog(list);
    showDataDate();
  } catch (err) {
    console.warn('catalog refresh failed — keeping current data', err);
  }
}

// When the site cannot be reached, cacheExpiresInMs() stays at 0 — so space
// the attempts out rather than retry every five minutes.
setInterval(() => {
  if (!catalog.length) return;
  if (cacheExpiresInMs() > 0) return;
  if (Date.now() - lastRefreshAttempt < 20 * 60 * 1000) return;
  refreshCatalog();
}, 5 * 60 * 1000);

// ------------------------------------------------------------- selection ----

// ------------------------------------------------------------- 3D models ----
// Inside this camera range the selected satellite's dot hands off to a real
// 3D model: NASA's published glTFs for the ISS and Hubble, class-appropriate
// generics (built by tools/make-models.mjs) for everything else.

// ECF position of a satrec at the sim clock's current time, or null.
function currentPosition(satrec) {
  const date = JulianDate.toDate(viewer.clock.currentTime);
  const pv = satellite.propagate(satrec, date);
  if (!pv?.position) return null;
  const ecf = satellite.eciToEcf(pv.position, satellite.gstime(date));
  return new Cartesian3(ecf.x * 1000, ecf.y * 1000, ecf.z * 1000);
}

function selectByIndex(index) {
  track('use/select-satellite');
  starter.dismiss();   // they have found the dots — the first-visit card has done its job
  gsNetwork.closePanel();
  launches.closePanel();
  clearSelection();
  const sat = catalog[index];
  const satrec = satellite.twoline2satrec(sat.l1, sat.l2);
  const pos = currentPosition(satrec) ?? Cartesian3.ZERO;
  const highlight = overlay.add({
    position: pos,
    pixelSize: 7,
    color: SELECT_COLOR,
    id: index,
    // beyond the swap range the dot shows; inside it the model takes over
    distanceDisplayCondition: new DistanceDisplayCondition(MODEL_SWAP_M, Number.MAX_VALUE),
  });
  // CallbackProperties evaluate the orbit at exact render time, so the model
  // is glassy-smooth under camera tracking (imperative per-tick updates lag
  // the entity-view camera by one frame — fatal at 200 m range / 7.6 km/s).
  const scratchDate = { time: undefined, pv: null, gmst: 0 };
  const scratchModelPos = new Cartesian3();
  const stateAt = (time) => {
    if (scratchDate.time && JulianDate.equals(scratchDate.time, time)) return scratchDate.pv;
    const date = JulianDate.toDate(time);
    const pv = satellite.propagate(satrec, date);
    scratchDate.time = JulianDate.clone(time, scratchDate.time);
    scratchDate.pv = pv?.position ? pv : null;
    scratchDate.gmst = scratchDate.pv ? satellite.gstime(date) : 0;
    return scratchDate.pv;
  };
  const modelEntity = viewer.entities.add({
    trackingReferenceFrame: TrackingReferenceFrame.ENU,
    position: new CallbackProperty((time, result) => {
      const pv = stateAt(time);
      if (!pv) return undefined;
      const e = satellite.eciToEcf(pv.position, scratchDate.gmst);
      return Cartesian3.fromElements(e.x * 1000, e.y * 1000, e.z * 1000, result);
    }, false),
    orientation: new CallbackProperty((time, result) => {
      const pv = stateAt(time);
      if (!pv) return undefined;
      const p = satellite.eciToEcf(pv.position, scratchDate.gmst);
      const v = satellite.eciToEcf(pv.velocity, scratchDate.gmst);
      const q = orientationFor(new Cartesian3(p.x * 1000, p.y * 1000, p.z * 1000), v);
      return Quaternion.clone(q, result);
    }, false),
    model: {
      ...modelFor(sat),
      minimumPixelSize: new CallbackProperty((time) => {
        const pv = stateAt(time);
        if (!pv) return MODEL_PX_REF;
        const e = satellite.eciToEcf(pv.position, scratchDate.gmst);
        Cartesian3.fromElements(e.x * 1000, e.y * 1000, e.z * 1000, scratchModelPos);
        return computeModelMinPixelSize(Cartesian3.distance(viewer.camera.positionWC, scratchModelPos));
      }, false),
      distanceDisplayCondition: new DistanceDisplayCondition(0, MODEL_SWAP_M),
    },
  });
  selected = { index, satrec, highlight, modelEntity };
  swarm.setSuppressed(index);   // the overlay point replaces the swarm dot
  drawOrbitTrack(satrec);
  fillInfoPanel(sat);
  payload.show(sat, satrec);
  // A background reselect (catalog hot-swap / in-place refresh) can fire while a
  // System or Moon view is up — don't pop the Earth panel, fetch hidden imagery,
  // or clobber that view's shareable hash with #sat=… ; those views own the hash.
  const m = document.body.classList;
  if (!m.contains('system-mode') && !m.contains('moon-mode')) {
    imagery.show(sat, satrec);
    $('infopanel').hidden = false;
    // Start minimized on mobile so selecting a satellite keeps the globe clear.
    setDetailCollapsed($('infopanel'), drawerMq.matches);
    writeHash({ sat: sat.norad });
  }
  syncEarthRenderMode();
}

function setDetailCollapsed(panel, collapsed) {
  if (!panel) return;
  panel.classList.toggle('collapsed', collapsed);
  const btn = panel.querySelector('.detail-collapse');
  if (btn) {
    btn.textContent = collapsed ? '▴' : '▾';
    btn.setAttribute('aria-expanded', String(!collapsed));
    const label = collapsed ? 'Expand panel' : 'Collapse panel';
    btn.setAttribute('aria-label', label);
    btn.title = label;
  }
}

function syncFollowUiOff() {
  following = false;
  document.body.classList.remove('following');
  $('info-track').classList.remove('active');
  $('info-track').textContent = 'Follow this satellite';
  syncEarthRenderMode();
}

function clearSelection({ restoreEarthView = false } = {}) {
  cam.stopTracking({ levelHorizon: restoreEarthView });
  if (!selected) return;
  payload.clear();
  imagery.clearPanel();
  atmosphere.clearSelectedSatReadout();
  conj.cancelScreening();
  conj.resetScreenUi();
  swarm.setSuppressed(-1);
  overlay.removeAll();
  // Remove ONLY what this selection added — not viewer.entities.removeAll(), which
  // would also destroy the showpiece entities (JWST, Voyagers, SOHO…) that share
  // this viewer's entity collection and are never re-added (they'd fly to empty
  // space forever after the first deselect).
  if (selected.modelEntity) viewer.entities.remove(selected.modelEntity);
  if (selected.trackEntity) viewer.entities.remove(selected.trackEntity);
  autoFollowDisabled = false;   // a fresh selection auto-follows normally again
  syncFollowUiOff();
  selected = null;
  // Only reached when a real selection was cleared (the guard above returns
  // early otherwise), so this never wipes a deep-link hash on a fresh boot.
  // While the system / Moon views are up they own the hash — don't clobber it
  // (hide() drops the body class before it calls back here, so returning to
  // Earth still clears the hash as it should).
  const m = document.body.classList;
  if (!m.contains('system-mode') && !m.contains('moon-mode')) writeHash(null);
  syncEarthRenderMode();
}

// Closed-ellipse orbit track: sample one full period in ECI centered on the
// current sim epoch with sinh concentration around the satellite so close-up
// views stay sub-meter smooth and the open J2-precession seam sits on the
// opposite side of Earth.  Rotation to Earth-fixed coordinates runs inside the
// polyline CallbackProperty so the ring stays frame-locked with modelEntity.
function ensureOrbitTrackEntity() {
  if (!selected || selected.trackEntity) return;
  selected.trackEntity = viewer.entities.add({
    polyline: {
      arcType: ArcType.NONE,
      positions: new CallbackProperty((time) => {
        if (!selected?.trackEci?.length) return undefined;
        const d = time ? JulianDate.toDate(time) : JulianDate.toDate(viewer.clock.currentTime);
        const gmst = satellite.gstime(d);
        if (gmst !== selected.trackGmst || !selected.trackPositions || selected.trackPositions.length !== selected.trackEci.length) {
          renderOrbitTrack(d, gmst);
        }
        return selected.trackPositions;
      }, false),
      width: 1.4,
      material: SELECT_COLOR.withAlpha(0.6),
    },
  });
}

function drawOrbitTrack(satrec) {
  if (!$('toggle-orbit').checked || !selected) return;
  const now = JulianDate.toDate(viewer.clock.currentTime);
  const periodMs = ((2 * Math.PI) / satrec.no) * 60_000; // satrec.no = rad/min
  const offsets = buildOrbitTrackOffsets(periodMs);
  const eci = [];
  for (let s = 0; s < offsets.length; s++) {
    const t = new Date(now.getTime() + offsets[s]);
    const pv = satellite.propagate(satrec, t);
    if (pv?.position) eci.push(pv.position);
  }
  selected.trackEci = eci;   // km, inertial — re-rotated to the current GMST on draw
  selected.trackSampledMs = now.getTime();   // sim epoch these samples were taken at
  selected.trackSampledWallMs = performance.now();
  selected.trackGmst = Number.NaN;
  renderOrbitTrack(now);
  ensureOrbitTrackEntity();
  viewer.scene.requestRender();
}

// Rotate the stored ECI samples into the Earth-fixed frame at the current GMST.
function renderOrbitTrack(date = JulianDate.toDate(viewer.clock.currentTime), gmstOverride = undefined) {
  if (!selected?.trackEci) return;
  const gmst = Number.isFinite(gmstOverride) ? gmstOverride : satellite.gstime(date);
  const cg = Math.cos(gmst), sg = Math.sin(gmst);
  const eci = selected.trackEci;
  let positions = selected.trackPositions;
  if (!positions || positions.length !== eci.length) {
    positions = eci.map((p) =>
      new Cartesian3((p.x * cg + p.y * sg) * 1000, (-p.x * sg + p.y * cg) * 1000, p.z * 1000));
    selected.trackPositions = positions;
  } else {
    for (let k = 0; k < eci.length; k++) {
      const p = eci[k];
      Cartesian3.fromElements(
        (p.x * cg + p.y * sg) * 1000,
        (-p.x * sg + p.y * cg) * 1000,
        p.z * 1000,
        positions[k],
      );
    }
  }
  selected.trackGmst = gmst;
}

const scratchTrackPos = new Cartesian3();
viewer.scene.preRender.addEventListener(() => {
  if (!selected?.trackEntity || !selected?.trackEci) return;
  if (document.body.classList.contains('system-mode') || document.body.classList.contains('moon-mode')) return;
  const date = JulianDate.toDate(viewer.clock.currentTime);
  const simDriftMs = Math.abs(date.getTime() - selected.trackSampledMs);
  const wallElapsedMs = performance.now() - (selected.trackSampledWallMs || 0);
  if (simDriftMs > 900_000 && wallElapsedMs >= 250) {
    drawOrbitTrack(selected.satrec);
    return;
  }
  if (simDriftMs > 60_000 && wallElapsedMs >= 1000) {
    const satPos = selected.modelEntity?.position?.getValue(viewer.clock.currentTime, scratchTrackPos)
      || selected.highlight?.position;
    const camDist = satPos ? Cartesian3.distance(viewer.camera.positionWC, satPos) : Number.POSITIVE_INFINITY;
    if (following || (Number.isFinite(camDist) && camDist < 500_000)) {
      drawOrbitTrack(selected.satrec);
    }
  }
});

// Per-frame smooth motion + live readout for the selected satellite only.
viewer.clock.onTick.addEventListener((clock) => {
  if (!selected) return;
  // The System view hand-ticks this same clock while Earth's loop idles; the
  // Earth selection is invisible then, so don't burn a per-frame propagation on it.
  if (document.hidden || document.body.classList.contains('system-mode') || document.body.classList.contains('moon-mode')) return;
  if (batterySaver && !following && !viewer.trackedEntity && !payload.isFovVisible()) {
    const nowMs = performance.now();
    if (nowMs - lastReadoutTickMs < 1000) return;
    lastReadoutTickMs = nowMs;
  }
  updateSelectedReadoutFromCurrent(JulianDate.toDate(clock.currentTime));
});

// ---------------------------------------------------------------- picking ----

// Satellites are ~2 px GPU points; pick a padded box around the tap so they're
// actually hittable — generously on touch, where a fingertip covers tens of px.
const PICK_PAD = window.matchMedia?.('(pointer: coarse)').matches ? 22 : 8;

const handler = new ScreenSpaceEventHandler(viewer.scene.canvas);
handler.setInputAction((click) => {
  // Placing a ground station: the next globe click drops it instead of selecting.
  if (groundStation.handleGlobeClick(click.position)) return;
  const picked = viewer.scene.pick(click.position, PICK_PAD, PICK_PAD);
  if (defined(picked) && gsNetwork.handlePick(picked.id)) return;
  if (defined(picked) && launches.handlePick(picked.id)) return;
  if (defined(picked) && typeof picked.id === 'number') {
    selectByIndex(picked.id);
  } else if (picked?.id && picked.id === selected?.modelEntity) {
    // clicking the 3D model keeps the selection
  } else if (!leaveShowpiece()) {
    closeAllDetailPanels(null, { restoreEarthView: true });
  }
}, ScreenSpaceEventType.LEFT_CLICK);

handler.setInputAction((click) => {
  const picked = viewer.scene.pick(click.position, PICK_PAD, PICK_PAD);
  if (defined(picked) && typeof picked.id === 'number') {
    selectByIndex(picked.id);
    engageFollow({ smooth: true });
  } else if (picked?.id && picked.id === selected?.modelEntity) {
    engageFollow({ preserveView: true, smooth: false });
  }
}, ScreenSpaceEventType.LEFT_DOUBLE_CLICK);

// ------------------------------------------------------------- info panel ----

function formatEpochAge(epochMs) {
  if (!Number.isFinite(epochMs)) return '—';
  const diffH = (Date.now() - epochMs) / 3_600_000;
  const absH = Math.abs(diffH);
  if (diffH < -1 / 60) {
    if (absH < 1) return `in ${Math.round(absH * 60)} min (predicted)`;
    if (absH < 48) return `in ${absH.toFixed(1)} h (predicted)`;
    return `in ${(absH / 24).toFixed(1)} d (predicted)`;
  }
  if (absH < 1 / 60) return 'just now';
  if (absH < 1) return `${Math.round(absH * 60)} min ago`;
  if (absH < 48) return `${absH.toFixed(1)} h ago`;
  return `${(absH / 24).toFixed(1)} d ago`;
}

const about = initAbout({ $ });
function applyAbout(obj) {
  if (!obj) return;
  satTypes.setAbout(obj);
  setAboutNames(obj);
  catalogBrowser.refresh();
  if (selected) {
    renderInfoName(catalog[selected.index]);
    if ($('info-about').hidden) about.show(catalog[selected.index]);
  }
}

function renderInfoName(sat) {
  if (!sat) return;
  const full = fullNameFor(sat);
  const nameEl = $('info-name');
  if (!full) {
    nameEl.textContent = sat.name;
    return;
  }
  if (full.toUpperCase().includes(sat.name.toUpperCase())) {
    nameEl.textContent = full;
    return;
  }
  const alias = document.createElement('span');
  alias.className = 'info-alias';
  alias.textContent = sat.name;
  nameEl.replaceChildren(document.createTextNode(`${full} `), alias);
}

function fillInfoPanel(sat) {
  const m = sat.meta;
  about.show(sat);   // photo, description, purpose — when about.json has this object
  $('info-regime').textContent = isActiveSat(sat) ? `${sat.regime} · NORAD catalog`
    : sat.kind === 'DEAD' ? `INACTIVE SATELLITE · ${sat.regime}`
      : sat.kind === 'RB' ? `ROCKET BODY · ${sat.regime}`
        : `${m?.type === 'UNK' ? 'UNIDENTIFIED OBJECT' : 'DEBRIS'} · ${sat.regime}`;
  renderInfoName(sat);
  // Shown as active on its launch date alone: too new to be on the list of
  // active satellites the data was sorted with (tools/spacetrack.mjs).
  $('info-presumed').hidden = !(isActiveSat(sat) && m?.presumed);
  $('info-norad').textContent = sat.norad;
  $('info-intl').textContent = m?.intlDes || '—';
  const ownerTxt = decodeOwner(m?.owner);
  $('info-owner').textContent = m?.ownerInferred && ownerTxt !== 'Unknown' ? `${ownerTxt} (est.)` : ownerTxt;
  $('info-launch').textContent = m?.launchDate || '—';
  $('info-site').textContent = decodeSite(m?.launchSite);
  $('info-age').textContent = m?.launchDate ? onOrbitAge(m.launchDate) : '—';
  $('info-period').textContent = m?.period ? `${m.period.toFixed(1)} min` : '—';
  $('info-incl').textContent = m?.inclination != null ? `${m.inclination.toFixed(2)}°` : '—';
  $('info-apsis').textContent = (m?.apogee != null && m?.perigee != null)
    ? `${Math.round(m.apogee).toLocaleString()} × ${Math.round(m.perigee).toLocaleString()} km` : '—';
  $('info-ecc').textContent = m?.eccentricity != null ? m.eccentricity.toFixed(5) : '—';
  $('info-type').textContent = satTypes.labelFor(sat) || (m?.type === 'PAY' ? 'Payload' : m?.type || '—');
  $('info-epoch').textContent = formatEpochAge(m?.epochMs);
  $('info-alt').textContent = '—';
  $('info-speed').textContent = '—';
}

function onOrbitAge(launchDate) {
  const ms = Date.parse(launchDate);
  if (!Number.isFinite(ms)) return '—';
  const days = Math.floor((Date.now() - ms) / 86_400_000);
  if (days <= 0) return 'launched today';
  if (days === 1) return '1 day';
  if (days < 365) return `${days} days`;
  const years = Math.floor(days / 365.25);
  return `${years} yr ${Math.floor(days - years * 365.25)} d`;
}

$('info-close').addEventListener('click', () => {
  clearSelection({ restoreEarthView: true });
  $('infopanel').hidden = true;
});

// Track the model entity itself, and let the camera get close enough to
// actually see the spacecraft.
function engageFollow({ preserveView = false, smooth = true } = {}) {
  if (!selected || following) return;
  following = true;
  autoFollowDisabled = false;
  document.body.classList.add('following');
  if (drawerMq.matches) setDetailCollapsed($('infopanel'), true);   // mobile: collapse the panel off the centred sat
  $('info-track').classList.add('active');
  $('info-track').textContent = 'Stop following';
  cam.followEntity(selected.modelEntity, {
    satrec: selected.satrec,
    preserveView,
    smooth,
  });
  syncEarthRenderMode();
}

function releaseFollow({ levelHorizon = true } = {}) {
  autoFollowDisabled = true;   // don't let the per-tick auto-follow re-lock immediately
  cam.stopTracking({ levelHorizon });
}

$('info-track').addEventListener('click', () => {
  if (!selected) return;
  if (following) releaseFollow();
  else engageFollow();
});

// ------------------------------------------------------ famous-craft close-ups ----
// Select a satellite and fly straight into a tracked close-up of its 3D model —
// the cinematic "see it up close" path (vs. the standoff fly-to).
function inspectSat(i) {
  selectByIndex(i);
  engageFollow({ smooth: true });
}
function inspectByNorad(norad, tries = 0) {
  const i = catalog.findIndex((c) => String(c.norad) === String(norad));
  if (i >= 0) { inspectSat(i); return; }
  if (!catalog.length && !bootSettled) {
    // A welcome-chip tap on a slow cold load: acknowledge it once, then keep
    // waiting for the catalog however long the fetch takes (boot settling — not
    // a fixed try-count — ends the loop; a failed boot shows its own Retry toast).
    if (tries === 0) toast('On it — flying there as soon as the catalog finishes loading…', 6000);
    setTimeout(() => inspectByNorad(norad, tries + 1), 400);
    return;
  }
  if (catalog.length) toast(`That satellite isn’t in today’s catalog (NORAD ${norad}).`, 5000);
}

// Showpieces (JWST, the Voyagers, SOHO…) live in src/showpieces.js: their own
// entities at the Lagrange points / out in deep space, searchable and fly-to-able.
// holdAutoFollow lets inspect() suppress the per-tick auto-follow during its flight.
const holdAutoFollow = (ms) => cam.holdAutoFollow(ms);
const disableAutoFollow = () => { autoFollowDisabled = true; };
const showpieces = initShowpieces({ viewer, clearSelection, toast, holdAutoFollow, camera: cam });
const { inspect: inspectShowpiece, leave: leaveShowpiece } = showpieces;

// ---------------------------------------------------------------- legend ----

const catBoxes = [...document.querySelectorAll('#legend input[data-cat]')];
const allSatsBox = $('toggle-all-sats');

function syncAllCatsCheckbox() {
  if (!allSatsBox || !catBoxes.length) return;
  const checkedCount = catBoxes.filter((b) => b.checked).length;
  allSatsBox.checked = checkedCount === catBoxes.length;
  allSatsBox.indeterminate = checkedCount > 0 && checkedCount < catBoxes.length;
}

function saveLegendPrefs() {
  // Remembered for next time — but not what capture mode switches off for a recording.
  if (!clipMode) { try { localStorage.setItem(PREFS_KEY, prefsToSave(catVisible)); } catch { /* private mode / quota */ } }
}

catBoxes.forEach((box) => {
  box.checked = catVisible[box.dataset.cat];   // the page's own ticks are only the no-script default
  box.addEventListener('change', () => {
    catVisible[box.dataset.cat] = box.checked;
    syncAllCatsCheckbox();
    timeline.refreshVisibility();
    groups.recount();   // the group chips count what is ticked
    satTypes.recount();
    saveLegendPrefs();
  });
});

allSatsBox?.addEventListener('change', () => {
  const on = allSatsBox.checked;
  allSatsBox.indeterminate = false;
  for (const box of catBoxes) {
    box.checked = on;
    catVisible[box.dataset.cat] = on;
  }
  timeline.refreshVisibility();
  groups.recount();
  satTypes.recount();
  saveLegendPrefs();
});

syncAllCatsCheckbox();

// Control panel (#legend): collapsible on desktop via ☰ or ◂, slide-in drawer on phones.
const drawerMq = window.matchMedia('(max-width: 760px), (max-height: 500px) and (pointer: coarse)');
const LEGEND_COLLAPSE_KEY = 'orbital.legendCollapsed';
let desktopCollapsed = false;
try { desktopCollapsed = localStorage.getItem(LEGEND_COLLAPSE_KEY) === '1'; } catch { /* ignore */ }

const setLegendOpen = (open) => {
  if (drawerMq.matches) {
    document.body.classList.remove('legend-collapsed');
    document.body.classList.toggle('legend-open', open);
    $('legend-toggle').setAttribute('aria-expanded', String(open));
    $('legend').inert = !open;
  } else {
    document.body.classList.remove('legend-open');
    desktopCollapsed = !open;
    try { localStorage.setItem(LEGEND_COLLAPSE_KEY, desktopCollapsed ? '1' : '0'); } catch { /* ignore */ }
    document.body.classList.toggle('legend-collapsed', desktopCollapsed);
    $('legend-toggle').setAttribute('aria-expanded', String(open));
    $('legend').inert = desktopCollapsed;
  }
};
$('legend-toggle').addEventListener('click', () => {
  const isOpen = drawerMq.matches
    ? document.body.classList.contains('legend-open')
    : !document.body.classList.contains('legend-collapsed');
  setLegendOpen(!isOpen);
});
$('legend-collapse')?.addEventListener('click', () => setLegendOpen(false));

// Explore ▾ topbar dropdown (System, Moon, Missions, Catalog)
const exploreToggle = $('explore-toggle');
const exploreDropdown = $('explore-dropdown');
const setExploreOpen = (open) => {
  if (!exploreDropdown || !exploreToggle) return;
  exploreDropdown.hidden = !open;
  exploreToggle.setAttribute('aria-expanded', String(open));
};
exploreToggle?.addEventListener('click', (e) => {
  e.stopPropagation();
  setExploreOpen(exploreDropdown.hidden);
});
exploreDropdown?.addEventListener('click', (e) => {
  if (e.target.closest('button')) setExploreOpen(false);
});
document.addEventListener('click', (e) => {
  if (exploreDropdown && !exploreDropdown.hidden && !$('explore-menu')?.contains(e.target)) {
    setExploreOpen(false);
  }
});

// The solar-system legend gets its own mobile drawer (the topbar ☰ is hidden in
// system-mode); it shares the scrim.
const setSysLegendOpen = (open) => {
  document.body.classList.toggle('system-legend-open', open);
  $('system-legend-toggle').setAttribute('aria-expanded', String(open));
  $('system-legend').inert = drawerMq.matches && !open;
};
$('system-legend-toggle').addEventListener('click', () =>
  setSysLegendOpen(!document.body.classList.contains('system-legend-open')));
setLegendOpen(drawerMq.matches ? false : !desktopCollapsed);
setSysLegendOpen(false);   // establish the initial inert/expanded state
drawerMq.addEventListener('change', () => {       // recompute on rotate / resize across the breakpoint
  setLegendOpen(drawerMq.matches ? document.body.classList.contains('legend-open') : !desktopCollapsed);
  setSysLegendOpen(document.body.classList.contains('system-legend-open'));
});
$('legend-scrim').addEventListener('click', () => { setLegendOpen(false); setSysLegendOpen(false); });
$('system-toggle').addEventListener('click', () => { if (drawerMq.matches) setLegendOpen(false); });
$('moon-toggle').addEventListener('click', () => { if (drawerMq.matches) setLegendOpen(false); });
// Pressing ▶ on the launch timeline starts a show that plays on the globe — on a
// phone, close the drawer that would otherwise cover it (milestones flash in the
// #tl-era banner, which sits above the drawer anyway).
$('tl-play').addEventListener('click', () => { if (drawerMq.matches) setLegendOpen(false); });

// Modal focus management for the two aria-modal dialogs: on open, remember where
// focus was and move it into the dialog; keep Tab inside it; on close, restore.
const welcome = $('welcome');
const guide = $('guide');
const missionsEl = $('missions');
const catalogUI = $('catalog');
const imageryModal = $('imagery-modal');
let modalReturn = null;
const focusablesIn = (el) => [...el.querySelectorAll('button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])')]
  .filter((x) => !x.hidden && x.offsetParent !== null);
function openModal(el, focusEl) {
  if (welcome.hidden && guide.hidden && missionsEl.hidden && catalogUI.hidden && (!imageryModal || imageryModal.hidden)) modalReturn = document.activeElement;   // capture only when entering from the app
  el.hidden = false;
  // Focus without the browser's own scroll (which centres the button, and so opens a tall card part-way
  // down with its title cut off): scroll only as far as it takes to have the button on screen.
  const first = focusEl || focusablesIn(el)[0];
  first?.focus({ preventScroll: true });
  first?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
}
function closeModal(el) {
  el.hidden = true;
  if (welcome.hidden && guide.hidden && missionsEl.hidden && catalogUI.hidden && (!imageryModal || imageryModal.hidden)) {   // no dialog left open → hand focus back to the app
    if (modalReturn && modalReturn.focus && modalReturn.isConnected) modalReturn.focus();
    modalReturn = null;
  }
}
// Trap Tab within whichever dialog is open (guide sits above welcome).
document.addEventListener('keydown', (e) => {
  if (e.key !== 'Tab') return;
  const modal = (imageryModal && !imageryModal.hidden)
    ? imageryModal
    : (!catalogUI.hidden ? catalogUI : (!missionsEl.hidden ? missionsEl : (!guide.hidden ? guide : (!welcome.hidden ? welcome : null))));
  if (!modal) return;
  const f = focusablesIn(modal);
  if (!f.length) return;
  const first = f[0], last = f[f.length - 1];
  if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
  else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
});

// First-run welcome / how-to overlay — shown once, re-openable from the ? button.
const markWelcomed = () => { try { localStorage.setItem('orbital.welcomed', '1'); } catch { /* ignore */ } };
const closeWelcome = () => { closeModal(welcome); markWelcomed(); };
$('welcome-go').addEventListener('click', closeWelcome);
$('welcome-tour').addEventListener('click', () => { closeWelcome(); tour.start(); });
welcome.addEventListener('click', (e) => { if (e.target === welcome) closeWelcome(); });   // backdrop tap
$('help-toggle').addEventListener('click', () => openModal(welcome, $('welcome-go')));

// The full guide — its own page, opened from the welcome (or a #guide link),
// floating over whatever view you're in.  It never owns the hash; we only clear
// a stale #guide on close so a reload doesn't reopen it.
const openGuide = () => { openModal(guide, $('guide-close')); welcome.hidden = true; guide.scrollTop = 0; };
const closeGuide = () => {
  closeModal(guide);
  if (location.hash === '#guide') history.replaceState(null, '', location.pathname + location.search);
};
$('welcome-guide').addEventListener('click', () => { closeWelcome(); openGuide(); });
$('guide-close').addEventListener('click', closeGuide);
$('guide-done').addEventListener('click', closeGuide);
guide.addEventListener('click', (e) => { if (e.target === guide) closeGuide(); });   // backdrop tap

// (Esc is handled by the single dispatcher near the search wiring below.)
// First-timers see it — unless they followed a shared deep-link, which lands
// them straight on the thing the sender pointed at (the flag stays unset, so
// they still get the intro on a later visit to the bare page).
// (Capture mode — ?clip — records a clean globe, so it never opens the intro.)
//
// What they see is the starter card (src/starter.js): small, beside the globe
// rather than over it, with three ways in.  The full welcome card above stays
// behind the "?" button.
const starter = initStarter({
  getCount: () => (catalog.length > 500 ? catalog.reduce((n, s) => n + (isActiveSat(s) ? 1 : 0), 0) : 0),
  actions: {
    'starter-iss': () => inspectByNorad('25544'),
    'starter-timeline': () => startTimelineShow(),
    'starter-tour': () => tour.start(),
  },
  onDismiss: markWelcomed,
});
// Any top-bar button (System, Moon, Missions, Catalog, ?, ☰) or a search means
// they are finding their own way.
$('topbar').addEventListener('click', (e) => { if (e.target.closest?.('button')) starter.dismiss(); }, true);
$('topbar').addEventListener('focusin', (e) => { if (e.target.matches?.('input')) starter.dismiss(); });
{
  let firstVisit = true;
  try { firstVisit = !localStorage.getItem('orbital.welcomed'); } catch { /* storage blocked: treat as new */ }
  if (firstVisit && !clipMode && !location.hash) starter.show();
}

// Installable-app (PWA) plumbing.  Register the service worker, and when Chrome
// decides the app is installable, reveal the welcome's "Install" button and use
// the saved prompt.  (iOS has no prompt API — Safari users add it from Share →
// Add to Home Screen; the button simply never appears there.)
if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register(`${import.meta.env.BASE_URL}sw.js`).catch(() => { /* not fatal */ });
    // Hand the worker the list of what this page loaded so it can keep copies:
    // on a first visit it took control too late to see those requests itself
    // (see sw.js).  A few seconds in, so late-loading pieces are on the list.
    navigator.serviceWorker.ready.then((reg) => setTimeout(() => {
      try {
        const own = performance.getEntriesByType('resource').map((r) => r.name).filter((u) => u.startsWith(location.origin));
        reg.active?.postMessage({ type: 'warm', urls: [location.origin + location.pathname, ...new Set(own)] });
      } catch { /* not fatal */ }
    }, 4000)).catch(() => { /* not fatal */ });
  });
}
// Which build this is (foot of the welcome card — the "?" button reopens it),
// and a nudge when a newer one has been deployed under a long-lived session.
// Offered, never forced: a reload would drop whatever the visitor is watching.
$('app-version').textContent = versionLabel;
initUpdateCheck({
  onUpdate: () => {
    if (clipMode) return;
    track('update/offered');
    const el = document.createElement('div');
    el.className = 'toast update';
    el.setAttribute('role', 'status');
    el.innerHTML = '<div class="t-head">Orbital has been updated</div><div>Refresh to get the latest version.</div>';
    const go = document.createElement('button');
    go.type = 'button'; go.className = 'toast-retry'; go.id = 'update-refresh'; go.textContent = 'Refresh';
    go.addEventListener('click', () => location.reload());
    const later = document.createElement('button');
    later.type = 'button'; later.className = 'toast-later'; later.id = 'update-later'; later.textContent = 'Later';
    later.addEventListener('click', () => el.remove());
    el.append(go, later);
    $('toasts').appendChild(el);
  },
});

let deferredInstall = null;
const installBtn = $('welcome-install');
window.addEventListener('beforeinstallprompt', (e) => {
  e.preventDefault();          // we drive the prompt from our own button
  deferredInstall = e;
  if (installBtn) installBtn.hidden = false;
});
installBtn?.addEventListener('click', async () => {
  if (!deferredInstall) return;
  deferredInstall.prompt();
  await deferredInstall.userChoice;
  deferredInstall = null;
  installBtn.hidden = true;
});
window.addEventListener('appinstalled', () => { if (installBtn) installBtn.hidden = true; });

// "Copy link" buttons (in each detail panel): the address bar already tracks
// the view via deeplink.js, so just hand over location.href.
async function copyShareLink() {
  try {
    await navigator.clipboard.writeText(location.href);
    toast('Link copied — paste it to share this view', 3000);
  } catch {
    toast(`Share this link:<br><span class="toast-url">${esc(location.href)}</span>`, 8000);
  }
}
document.querySelectorAll('.copy-link').forEach((b) => b.addEventListener('click', copyShareLink));

// Welcome quick-jump chips: one tap dismisses the intro and flies to a
// showcase destination (and the deep-link write makes that URL shareable too).
function destFromSpec(spec) {
  if (spec === 'luna') return { luna: true };
  if (spec === 'system') return { system: true };
  const [k, v] = spec.split(':');
  if (k === 'sat' || k === 'body' || k === 'moon' || k === 'probe') return { [k]: v };
  return null;
}
document.querySelectorAll('.welcome-chip').forEach((chip) => chip.addEventListener('click', () => {
  closeWelcome();
  const go = chip.dataset.go;
  if (go === 'jwst') { leaveRemoteViews(); inspectShowpiece('jwst'); }
  else if (go.startsWith('sat:')) { leaveRemoteViews(); inspectByNorad(go.slice(4)); }   // fly into the model close-up
  else navigateTo(destFromSpec(go));
}));

// -------------------------------------------------------------- type & group focus ----
const satTypes = initSatTypes({
  getCatalog: () => catalog,
  isShown: (s) => catVisible[catOf(s)],
  onChange: () => {
    timeline.refreshVisibility();
    timeline.refreshCounts();
    groups.recount();
  },
});

// "Focus a group" chips (Starlink, OneWeb, GPS…, or an operator/nation) filter
// the swarm through the same refreshVisibility() pipeline as the regime toggles
// and the launch timeline, so they compose.  When nothing else owns the URL
// hash, an active group is shareable as #group=<id>.
const groups = initGroups({
  getCatalog: () => catalog,
  isShown: (s) => catVisible[catOf(s)] && satTypes.passes(s),   // a chip's number counts the kinds ticked in the legend
  onChange: () => {
    timeline.refreshVisibility();
    timeline.refreshCounts();   // legend numbers follow the focused group
    coverage.refresh();         // …and so does the "in view" overlay
    const m = document.body.classList;
    if (!selected && !m.contains('system-mode') && !m.contains('moon-mode')) {
      writeHash(groups.activeId() ? { group: groups.activeId() } : null);
    }
  },
});

// ------------------------------------------------------------ launch timeline ----
// The launch-history scrubber lives in src/timeline.js.  It owns
// refreshVisibility() — the one place that applies the legend category toggles +
// the timeline year filter + the group focus to the swarm — which the legend
// handler and applyCatalog() call via timeline.refreshVisibility().
const timeline = initTimeline({
  getCatalog: () => catalog,
  getSwarm: () => swarm,
  catVisible, catOf,
  passesGroup: (s) => groups.passes(s),
  passesType: (s) => satTypes.passes(s),
  // Shareable: with nothing else in the address bar, a running timeline is #timeline.
  onToggle: (on) => {
    if (on && !location.hash) writeHash({ timeline: true });
    else if (!on && location.hash === '#timeline') writeHash(null);
  },
  onVisibilityChange: (revealed) => {
    sendVisibilityMask();
    viewer.scene.requestRender();
    if (revealed && !workerBusy) requestPropagateTick();
  },
});
// "Watch 1957 → today": the #timeline link and the first-visit card.  It needs
// the catalog, so on a slow cold load it says so once and starts when it lands.
function startTimelineShow(tries = 0) {
  if (catalog.length) { timeline.startShow(); return; }
  if (bootSettled) return;                    // the catalog failed — boot shows its own Retry toast
  if (tries === 0) toast('Starting as soon as the catalog finishes loading…', 6000);
  setTimeout(() => startTimelineShow(tries + 1), 400);
}

// ------------------------------------------------------- coverage overlay ----
// "<group> in view" heat overlay: for every point on Earth, how many satellites
// of the focused group (default Starlink) are above the group's elevation mask
// right now — line-of-sight density computed from the live propagator buffer,
// NOT service quality (gateways, licensing and capacity aren't modelled).
const coverage = initCoverage({
  viewer,
  getCatalog: () => catalog,
  getLastBuf: () => lastBuf,
  getActiveGroup: () => groups.activeGroup(),
  isEarthActive: () => !document.hidden
    && !document.body.classList.contains('system-mode')
    && !document.body.classList.contains('moon-mode'),
});

$('toggle-orbit').addEventListener('change', () => {
  if (selected?.trackEntity) {
    viewer.entities.remove(selected.trackEntity);
    selected.trackEntity = null;
  }
  if (selected && $('toggle-orbit').checked) drawOrbitTrack(selected.satrec);
  viewer.scene.requestRender();
});

$('toggle-conj')?.addEventListener('change', (e) => {
  if (e.target.checked && !workerBusy) requestPropagateTick();
});
$('toggle-station')?.addEventListener('change', (e) => {
  if (e.target.checked && !workerBusy) requestPropagateTick();
});
$('toggle-coverage')?.addEventListener('change', (e) => {
  if (e.target.checked && !workerBusy) requestPropagateTick();
});

// Optional time controls bar (#timebar) — remembered across visits.
const TIMEBAR_PREF_KEY = 'orbital.showTimebar';
const timebarToggle = $('toggle-timebar');
if (timebarToggle) {
  let showTimebar = true;
  try { showTimebar = localStorage.getItem(TIMEBAR_PREF_KEY) !== '0'; } catch { /* storage blocked */ }
  const applyTimebarPref = (show) => {
    timebarToggle.checked = show;
    document.body.classList.toggle('timebar-hidden', !show);
  };
  applyTimebarPref(showTimebar);
  timebarToggle.addEventListener('change', () => {
    const show = timebarToggle.checked;
    applyTimebarPref(show);
    try { localStorage.setItem(TIMEBAR_PREF_KEY, show ? '1' : '0'); } catch { /* storage blocked */ }
  });
}

// ------------------------------------------------- conjunctions + screening ----
// Live conjunctions, the 24 h forecast, and on-demand catalog screening all
// live in src/conjunctions.js (they share one TCA worker).  main feeds it each
// propagator tick's pairs via conj.render() and the lifecycle hooks below.
const conj = initConjunctions({
  viewer, conjLines, conjMarkers,
  getCatalog: () => catalog,
  getSelected: () => selected,
  getLastBuf: () => lastBuf,
  getGen: () => catalogGen,
  selectByIndex,
  flyToSat,
  holdAutoFollow,
  disableAutoFollow,
  camera: cam,
});

// ------------------------------------------------------ ground station + sky ----
// The station marker, pass scans, the overhead sky chart and visible-pass alerts
// live in src/station.js.  main feeds it each propagator tick via renderSky(),
// routes globe clicks through handleGlobeClick(), and calls onCatalogSwap() /
// onElementsRefresh() from its catalog lifecycle.
const atmosphere = initAtmosphere({
  viewer,
  earthModel,
  getCatalog: () => catalog,
  getLastBuf: () => lastBuf,
  getSelected: () => selected,
  isEarthActive: () => !document.hidden
    && !document.body.classList.contains('system-mode')
    && !document.body.classList.contains('moon-mode'),
});

const groundStation = initStation({
  viewer, stationPoints, stationLabels,
  getCatalog: () => catalog,
  getSelected: () => selected,
  getLastBuf: () => lastBuf,
  getGen: () => catalogGen,
  catVisible, catOf,
  selectByIndex, flyToSat, setRate, setLegendOpen, toast, holdAutoFollow,
  camera: cam,
  atmosphere,
});

// --------------------------------------------- right-hand detail panels ----
function closeAllDetailPanels(exceptId = null, { restoreEarthView = false } = {}) {
  if (exceptId !== 'infopanel') {
    clearSelection({ restoreEarthView });
    $('infopanel').hidden = true;
  }
  if (exceptId !== 'stationpanel') gsNetwork.closePanel();
  if (exceptId !== 'launchpanel') launches.closePanel();
}

function openPanel(id) {
  closeAllDetailPanels(id);
  const el = $(id);
  if (el) {
    el.hidden = false;
    setDetailCollapsed(el, false);
  }
}

document.querySelectorAll('.detail-collapse').forEach((btn) => {
  btn.addEventListener('click', () => {
    const panel = btn.closest('.detail-panel');
    if (!panel) return;
    setDetailCollapsed(panel, !panel.classList.contains('collapsed'));
  });
});

const payload = initPayload({
  viewer,
  onFovChange: () => syncEarthRenderMode(),
});

const imagery = initImagery({
  viewer,
  earthModel,
  getCatalog: () => catalog,
  selectByIndex,
  flyToSat,
  setLegendOpen,
  holdAutoFollow,
  disableAutoFollow,
  camera: cam,
  openModal,
  closeModal,
  toast,
  onOverlayApplied: () => {
    if (drawerMq.matches && !$('infopanel').hidden) setDetailCollapsed($('infopanel'), true);
  },
});

const mapScale = initMapScale({ viewer });

const gsNetwork = initGroundStations({
  viewer,
  getCatalog: () => catalog,
  getLastBuf: () => lastBuf,
  getGen: () => catalogGen,
  selectByIndex,
  flyToSat,
  setRate,
  setLegendOpen,
  holdAutoFollow,
  camera: cam,
  openPanel,
  atmosphere,
});

const launches = initLaunches({
  viewer,
  setLegendOpen,
  holdAutoFollow,
  camera: cam,
  openPanel,
});

// ------------------------------------------------------------ the guided tour ----
// "Take the tour" — twelve narrated stops (src/tour.js) that ride the existing
// navigation.  Every stop begins with tidy(), so stops are order-independent and
// recover from wherever the user wandered mid-tour.
const tour = initTour({
  // strip any state a previous stop armed (never touches the user's own selection)
  tidy: () => {
    dotScale = 1; if (swarm) swarm.scale = 1;
    if (imagery.activeOverlay) imagery.clearGlobeOverlay();
    const cov = $('toggle-coverage');
    if (cov.checked) cov.click();
    const g = groups.activeId();
    if (g) groups.setActive(g);
    const t = satTypes.activeId();
    if (t) satTypes.setActive(t);
    const tl = $('toggle-timeline');
    if (tl.checked) tl.click();
  },
  ensureEarth: () => {
    if (systemView.visible) systemView.hide();
    if (moonView.visible) moonView.hide();
  },
  clearSelection: () => { clearSelection(); $('infopanel').hidden = true; },
  focusGroup: (id) => { if (groups.activeId() !== id) groups.setActive(id); },
  setCoverage: (on) => { const c = $('toggle-coverage'); if (c.checked !== on) c.click(); },
  flyHome: () => cam.flyHome(1.5),
  setDotScale: (k) => { dotScale = k; if (swarm) swarm.scale = k; viewer.scene.requestRender(); },
  flyOut: (km) => cam.flyOut(km, 1.5),
  // a famous geostationary bird if one is up today (GOES weather), else any GEO payload
  findGeo: () => (catalog.find((s) => s.name.startsWith('GOES') && s.regime === 'GEO')
    || catalog.find((s) => s.regime === 'GEO' && isActiveSat(s)))?.norad,
  gotoSat: (n) => navigateTo({ sat: String(n) }),
  playTimeline: () => { const tl = $('toggle-timeline'); if (!tl.checked) tl.click(); $('tl-play').click(); },
  showMoon: () => moonView.show(),
  showSystem: () => systemView.show(),
  gotoBody: (name) => navigateTo({ body: name }),
  inspectByNorad, inspectShowpiece,
  closeDrawer: () => setLegendOpen(false),
  toast,
});

// ------------------------------------------------------------ the missions chapter ----
// "✦ Missions" — the story of spaceflight, Sputnik → this week (src/missions.js).
// Curated milestones + a live tail CI refreshes on a schedule.  Cards whose
// subject exists in the app fly you straight to it.
const missions = initMissions({
  onFly: (spec) => { closeModal(missionsEl); navigateTo(spec); },
});
const openMissions = () => { missions.build(); openModal(missionsEl, $('missions-close')); };
$('missions-toggle').addEventListener('click', () => { setLegendOpen(false); openMissions(); });
$('missions-close').addEventListener('click', () => closeModal(missionsEl));
missionsEl.addEventListener('click', (e) => { if (e.target === missionsEl) closeModal(missionsEl); });   // backdrop tap

// ------------------------------------------------------------ the catalog browser ----
// "▦ Catalog" — a searchable, virtual-scrolled reference of every tracked object
// by name and NORAD ID (src/catalog-browser.js).  Tap a row to fly to it.
const catalogBrowser = initCatalogBrowser({
  getCatalog: () => catalog,
  decodeOwner,
  onPick: (norad) => { closeModal(catalogUI); navigateTo({ sat: String(norad) }); },
});
const openCatalog = () => {
  openModal(catalogUI, $('catalog-close'));   // unhide + trap focus
  catalogBrowser.build();                     // first open builds the list
  catalogBrowser.refresh();                   // re-measure now it's visible / catalog may have hot-swapped
  catalogBrowser.focusSearch();
};
$('catalog-toggle').addEventListener('click', () => { setLegendOpen(false); openCatalog(); });
$('catalog-close').addEventListener('click', () => closeModal(catalogUI));
catalogUI.addEventListener('click', (e) => { if (e.target === catalogUI) closeModal(catalogUI); });   // backdrop tap

// Select (if needed), smoothly zoom into close-up range, and follow the satellite.
function flyToSat(i) {
  if (!catalog[i]) return;
  if (selected?.index !== i) selectByIndex(i);
  engageFollow({ smooth: true });
}

function leaveRemoteViews() {
  if (systemView.visible) systemView.hide({ recenter: false });
  if (moonView.visible) moonView.hide();
}

// Navigate to a view described by a deep-link state object — shared by the
// on-load hash restore (applyDeepLink) and the welcome overlay's quick-jump
// chips.  A #sat= target needs the catalog; if it isn't in yet (a chip tapped
// during boot), retry until it loads.
function navigateTo(s, tries = 0) {
  if (!s) return;
  if (s.sat != null) {
    const i = catalog.findIndex((c) => String(c.norad) === String(s.sat));
    if (i >= 0) { leaveRemoteViews(); selectByIndex(i); flyToSat(i); }
    else if (!catalog.length && tries < 30) setTimeout(() => navigateTo(s, tries + 1), 400);   // give up after ~12 s
    return;
  }
  if (s.guide) { openGuide(); return; }
  if (s.tour) { tour.start(); return; }
  if (s.missions) { openMissions(); return; }
  if (s.catalog) { openCatalog(); return; }
  if (s.timeline) { leaveRemoteViews(); startTimelineShow(); return; }
  if (s.luna) { moonView.show(); return; }
  if (s.show) { leaveRemoteViews(); inspectShowpiece(s.show); return; }
  if (s.system) { systemView.show(); return; }
  if (s.group) { leaveRemoteViews(); if (groups.has(s.group) && groups.activeId() !== s.group) groups.setActive(s.group); return; }
  const name = s.body || s.moon || s.probe;
  if (name) { systemView.show(); systemView.focus(name); }
}

// Restore the view named in the URL hash on first load (see deeplink.js).
function applyDeepLink() { navigateTo(readHash()); }


// ------------------------------------------------------------------ time ----

const RATES = [1, 10, 60, 300, 1800, 7200];
let rateIdx = 0;

function setRate(idx) {
  rateIdx = Math.max(0, Math.min(RATES.length - 1, idx));
  viewer.clock.multiplier = RATES[rateIdx];
  $('time-rate').textContent = `${RATES[rateIdx]}×`;
}
$('time-faster').addEventListener('click', () => setRate(rateIdx + 1));
$('time-slower').addEventListener('click', () => setRate(rateIdx - 1));
$('time-now').addEventListener('click', () => {
  viewer.clock.currentTime = JulianDate.now();
  setRate(0);
});

// The system view's credit is one line on a wide screen and six on a phone.  The time bar and the
// spacecraft timeline sit on top of it, so style.css needs its height (--system-attr-h): 0 while it's hidden.
{
  const attr = $('system-attr');
  const fit = () => document.documentElement.style.setProperty('--system-attr-h', `${attr.offsetHeight}px`);
  if (typeof ResizeObserver === 'function') new ResizeObserver(fit).observe(attr);
  window.addEventListener('resize', fit);
  fit();
}

// The year is in a span of its own so the smallest phones can leave it out (style.css, under 360 px):
// the whole bar doesn't fit across them.
function updateClockUi() {
  if (document.hidden) return;
  const t = JulianDate.toDate(viewer.clock.currentTime).toISOString().replace('T', ' ').slice(0, 19) + ' UTC';
  if (t === lastClockText) return;
  lastClockText = t;
  const cut = t.indexOf('-', 1) + 1;
  $('time-year').textContent = t.slice(0, cut);
  $('time-rest').textContent = t.slice(cut);
}
function restartClockTimer(ms) {
  if (clockUiTimer !== null) clearInterval(clockUiTimer);
  clockUiTimer = setInterval(updateClockUi, ms);
}
updateClockUi();
restartClockTimer(initialPowerProfile.clockUiMs);

function syncEarthRenderMode() {
  const continuous = shouldEarthRenderContinuously({
    batterySaver,
    selected: Boolean(selected),
    following,
    trackingEntity: Boolean(viewer.trackedEntity),
    clipPlaying,
    payloadFov: payload.isFovVisible(),
  });
  viewer.scene.requestRenderMode = !continuous;
  viewer.scene.maximumRenderTimeChange = Infinity;
  viewer.scene.requestRender();
}
viewer.trackedEntityChanged.addEventListener(() => syncEarthRenderMode());

function applyPowerMode(on, { persist = true } = {}) {
  batterySaver = Boolean(on);
  const profile = getPowerProfile(batterySaver);
  if (persist && !clipMode) {
    try { localStorage.setItem(POWER_STORAGE_KEY, batterySaver ? '1' : '0'); } catch { /* storage blocked */ }
  }
  document.body.classList.toggle('battery-saver', batterySaver);
  const cb = $('toggle-battery-saver');
  if (cb) cb.checked = batterySaver;
  const badge = $('battery-saver-badge');
  if (badge) {
    badge.textContent = batterySaver ? 'On' : 'Off';
    badge.classList.toggle('on', batterySaver);
  }
  viewer.targetFrameRate = profile.targetFrameRate;
  viewer.scene.msaaSamples = profile.msaaSamples;
  viewer.scene.globe.maximumScreenSpaceError = profile.maximumScreenSpaceError;
  viewer.resolutionScale = profile.resolutionScale;
  if (viewer.scene.skyAtmosphere) viewer.scene.skyAtmosphere.show = !profile.disableAtmosphere;
  viewer.scene.globe.showGroundAtmosphere = !profile.disableAtmosphere;
  viewer.scene.fog.enabled = false;

  earthModel.setBatterySaver(batterySaver);
  moonView.applyPowerProfile(profile);
  systemView.applyPowerProfile(profile);
  coverage.setRefreshMs(profile.coverageMs);
  restartPropagateTimer(profile.propagateMs);
  restartClockTimer(profile.clockUiMs);
  syncEarthRenderMode();
  viewer.scene.requestRender();
}

$('toggle-battery-saver')?.addEventListener('change', (e) => {
  applyPowerMode(e.target.checked);
  track('use/battery-saver');
});
applyPowerMode(batterySaver, { persist: false });

// The sim clock only advances when something ticks it, and Cesium's tick runs
// inside a view's render loop.  The system view hand-ticks per frame, but the
// Moon and body-globe views idle Earth's loop without ticking — ten minutes on
// the Moon used to return you to a "live" tracker silently running ten minutes
// behind wall time (passes, TCAs and the UTC readout all stale).  This keeper
// guarantees the clock advances in every mode: Clock.tick() advances by the
// wall-clock delta since the previous tick, so overlapping tickers (the system
// view's per-frame tick + this heartbeat) partition time rather than double it.
// (ARC-03)
// It stands down once a view has stopped on an error (recover.js): Cesium turns
// the loop off then too, and ticking on would only re-run whatever broke.
setInterval(() => { if (!viewer.useDefaultRenderLoop && !renderStopped()) viewer.clock.tick(); }, 250);

// ---------------------------------------------------------------- search ----

const searchBox = $('search');
const resultsEl = $('search-results');

// ARIA 1.2 combobox: the input keeps focus, options are navigated with the arrow
// keys via aria-activedescendant, Enter activates the highlighted one.
const options = [];       // { el, go } for the currently-listed results
let activeOpt = -1;

function closeResults() {
  resultsEl.hidden = true;
  searchBox.setAttribute('aria-expanded', 'false');
  searchBox.removeAttribute('aria-activedescendant');
  activeOpt = -1;
}

function setActiveOpt(i) {
  if (!options.length) return;
  activeOpt = (i + options.length) % options.length;
  options.forEach((o, k) => {
    const on = k === activeOpt;
    o.el.classList.toggle('active', on);
    o.el.setAttribute('aria-selected', String(on));
  });
  const el = options[activeOpt].el;
  searchBox.setAttribute('aria-activedescendant', el.id);
  el.scrollIntoView({ block: 'nearest' });
}

// Append one result row wired for both pointer (click) and keyboard (Enter on the
// highlighted option); `action` performs the navigation, then the list is cleared.
function addOption(innerHTML, action) {
  const row = document.createElement('div');
  row.className = 'result-row';
  row.id = `search-opt-${options.length}`;
  row.setAttribute('role', 'option');
  row.setAttribute('aria-selected', 'false');
  row.tabIndex = -1;
  row.innerHTML = innerHTML;
  const go = () => { track('use/search'); action(); closeResults(); searchBox.value = ''; };
  row.addEventListener('click', go);
  resultsEl.appendChild(row);
  options.push({ el: row, go });
}

searchBox.addEventListener('input', () => {
  const q = searchBox.value.trim().toUpperCase();
  options.length = 0;
  activeOpt = -1;
  searchBox.removeAttribute('aria-activedescendant');   // don't leave it pointing at a recycled/removed option
  resultsEl.innerHTML = '';
  if (q.length < 2) { closeResults(); return; }
  // Rank matches so a NORAD-ID query surfaces the right objects: an exact ID
  // first, then IDs that start with the digits (25544 for "255"), then names,
  // then IDs merely containing the digits.  Previously only an EXACT id matched,
  // so partial NORAD searches found nothing.
  const numeric = /^\d+$/.test(q);
  const scored = [];
  for (let i = 0; i < catalog.length; i++) {
    const rank = searchRankFor(catalog[i], q, numeric);
    if (rank >= 0) scored.push({ i, rank, norad: catalog[i].norad, other: isActiveSat(catalog[i]) ? 0 : 1 });
  }
  // Among equally good matches, working satellites come before the dead ones,
  // rocket bodies and debris — with everything in orbit catalogued, "255" would
  // otherwise list a dozen fragments ahead of the ISS (25544).
  scored.sort((a, b) => a.rank - b.rank || a.other - b.other || a.norad - b.norad);
  const hits = scored.slice(0, 12).map((x) => x.i);
  // Showpieces (JWST, Voyager, SOHO…) aren't in the catalog — they don't orbit
  // Earth — so surface any that match and fly out to them, searchable like a sat.
  // Match on word boundaries so "ace" finds ACE without also matching "sp-ACE".
  const qWord = new RegExp('\\b' + q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  for (const sp of showpieces.list) {
    if (!qWord.test(sp.kw) && !qWord.test(sp.name.toUpperCase())) continue;
    const [name, tag] = sp.name.split(' · ');
    addOption(`<span>${name}</span><span class="rid">${tag || ''}</span>`, () => inspectShowpiece(sp.id));
  }
  // Solar-system bodies (the Sun, planets, dwarf planets) — fly out to them in
  // the system view, searchable by name like everything else.
  for (const b of systemView.searchBodies) {
    if (!b.name.toUpperCase().includes(q)) continue;
    addOption(`<span>${b.name}</span><span class="rid">${b.kind}</span>`, () => navigateTo({ body: b.name }));
  }
  for (const i of hits) {
    // (the number stays alone in .rid; what a non-satellite is goes beside the name)
    const sat = catalog[i];
    const what = isActiveSat(sat) ? '' : ` <span class="rkind">${KIND_LABEL[sat.kind] ?? ''}</span>`;
    const full = fullNameFor(sat);
    const labelHtml = full && !full.toUpperCase().includes(sat.name.toUpperCase())
      ? `${esc(full)} <span class="ralias">${esc(sat.name)}</span>`
      : esc(full || sat.name);
    addOption(`<span>${labelHtml}${what}</span><span class="rid">${sat.norad}</span>`, () => { selectByIndex(i); flyToSat(i); });
  }
  const has = options.length > 0;
  resultsEl.hidden = !has;
  searchBox.setAttribute('aria-expanded', String(has));
});

searchBox.addEventListener('keydown', (e) => {
  if (resultsEl.hidden || !options.length) return;
  if (e.key === 'ArrowDown') { e.preventDefault(); setActiveOpt(activeOpt + 1); }
  else if (e.key === 'ArrowUp') { e.preventDefault(); setActiveOpt(activeOpt - 1); }
  else if (e.key === 'Enter' && activeOpt >= 0) { e.preventDefault(); options[activeOpt].go(); }
});
// Close the popup when focus leaves the combobox (tab away / click the scene) so
// it doesn't sit open over the globe with aria-expanded stuck true.  The mousedown
// preventDefault keeps a row click from blurring the input first (which would hide
// the row before its click fired).
resultsEl.addEventListener('mousedown', (e) => e.preventDefault());
searchBox.addEventListener('focusout', (e) => { if (!resultsEl.contains(e.relatedTarget)) closeResults(); });

const isEditable = (el) => !!el && (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName));
const hasOpenModal = () => !welcome.hidden || !guide.hidden || !missionsEl.hidden || !catalogUI.hidden || Boolean(imageryModal && !imageryModal.hidden);

// Single Esc dispatcher — one keypress, one action, in strict priority order.
// (Previously four capture-phase listeners across the view modules all fired on
// the same Esc because stopPropagation doesn't stop siblings on the same node.)
document.addEventListener('keydown', (e) => {
  if (e.key === '/' && !e.ctrlKey && !e.metaKey && !e.altKey
      && document.activeElement !== searchBox
      && !isEditable(document.activeElement)
      && !hasOpenModal()) {
    e.preventDefault(); searchBox.focus(); return;
  }
  if (e.key !== 'Escape') return;
  if (!resultsEl.hidden) { closeResults(); return; }        // an open search dropdown consumes Esc (one key, one action)
  if (exploreDropdown && !exploreDropdown.hidden) { setExploreOpen(false); return; }
  if (atmosphere.dismissTooltip()) return;
  if (imageryModal && !imageryModal.hidden) { closeModal(imageryModal); return; }
  if (!guide.hidden) { closeGuide(); return; }              // modal overlays first
  if (!welcome.hidden) { closeWelcome(); return; }
  if (!missionsEl.hidden) { closeModal(missionsEl); return; }
  if (!catalogUI.hidden) { closeModal(catalogUI); return; }
  if (tour.active) { tour.end(); return; }                 // one press ends the tour, keeps the view
  if (moonView.visible) { moonView.hide(); return; }         // then the open view
  if (systemView.visible) { systemView.stepBack(); return; } // (handles body globe + selections)
  if (!leaveShowpiece()) { closeAllDetailPanels(null, { restoreEarthView: true }); }   // Earth view
}, true);

// Capture mode (?clip): a chrome-free launch-timeline run for screen recording.
const clip = initClip({
  viewer,
  // Not until the live list has had its chance: the saved copy drawn first may
  // be days old, and the clip would label and warn about the wrong data.
  isReady: () => catalog.length > 500 && !!lastBuf && feedSettled,
  dataAgeDays: () => (catalogEpochMs == null ? 0 : (Date.now() - catalogEpochMs) / 86_400_000),
  onStateChange: (state) => {
    clipPlaying = state === 'playing';
    syncEarthRenderMode();
  },
});

// ----------------------------------------------------------------- debug ----

window.__orbital = {
  viewer,
  camera: cam,
  moonView,
  systemView,
  selectByIndex,
  refreshCatalog,
  applyCatalog,   // debug: force a full hot-swap (e.g. to check selection survival)
  get catalog() { return catalog; },
  get swarm() { return swarm; },
  get selected() { return selected; },
  get skyPlotted() { return groundStation.skyPlotted; },   // debug: dots in the overhead chart
  get posTicks() { return posTicks; },                     // debug: applied full-catalog updates
  get lastBuf() { return lastBuf; },                       // debug: latest positions (ECF metres, xyz per satellite)
  get feedSettled() { return feedSettled; },               // debug: this load's attempt at the live list has finished
  loadAbout,                                               // debug: the photos-and-descriptions data (null when the site has none)
  get events() { return trackedEvents(); },                // debug: usage/error events recorded this load (sent or not)
  version: { version: VERSION, build: BUILD },             // debug: which build is running
  clip,                                                     // capture mode's still-frame hook (undefined outside ?clip)
  get engine() { return { alive: worker.alive, restarts: worker.restarts, gaveUp: worker.gaveUp }; },   // debug: position worker health
  checkPassAlerts: () => groundStation.checkPassAlerts(),   // debug: force a visible-pass check
  groups,                                                   // debug: group-focus filter
  satTypes,                                                 // debug: functional satellite-type filter
  gsNetwork,                                                // debug: curated ground-station network
  launches,                                                 // debug: spaceports & upcoming launches
  payload,                                                  // debug: payload specs & 3D FOV/swath
  imagery,                                                  // debug: live & recent satellite imagery
  earthModel,                                               // debug: Earth basemap & lighting switcher
  atmosphere,                                               // debug: Atmosphere, geomagnetic & GNSS readouts
  mapScale,                                                 // debug: dynamic geodesic map scale bar
  tour,                                                     // debug: the guided tour
  starter,                                                  // debug: the first-visit card
  get timelinePlaying() { return timeline.playing; },       // debug: is the launch timeline running
  missions,                                                 // debug: the missions chapter
  catalogBrowser,                                           // debug: the catalog browser
  coverage,                                                 // debug: Starlink coverage overlay
  powerMode: {
    get enabled() { return batterySaver; },
    setEnabled: (on) => applyPowerMode(Boolean(on)),
    get profile() { return getPowerProfile(batterySaver); },
  },
};
