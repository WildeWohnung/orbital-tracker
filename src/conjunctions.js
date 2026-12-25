// conjunctions.js — the close-approach features that ride the propagator's
// per-tick output plus a dedicated TCA worker:
//   • live conjunctions — the pairs the propagator flags each tick, drawn as
//     connector lines + markers with a top-10 list;
//   • forecast — for the listed pairs, the TCA worker searches 24 h ahead for
//     the time + distance of closest approach, cached per pair;
//   • screening — on demand for the selected satellite, prefilter the catalog by
//     altitude band then sweep the survivors for 24 h close approaches.
// The forecast and screening share one tca.worker.  Built with initConjunctions
// (deps below); returns the hooks main wires into its render loop + lifecycle.

import { Cartesian3, Material, JulianDate } from 'cesium';
import { CONJ_COLOR } from './palette.js';
import { esc } from './esc.js';
import { KIND_LABEL } from './catalog-parse.js';
import { altBandOf } from './orbit.js';
import { flySeconds } from './motion.js';
import { guardWorker } from './worker-guard.js';
import { track } from './analytics.js';

const SCREEN_REPORT_KM = 25;
const SCREEN_BAND_MARGIN_KM = 75;

export function initConjunctions({
  viewer, conjLines, conjMarkers,
  getCatalog, getSelected, getLastBuf, getGen,
  selectByIndex, flyToSat, holdAutoFollow, disableAutoFollow, camera,
}) {
  const $ = (id) => document.getElementById(id);
  const bufPos = (i) => { const b = getLastBuf(); return new Cartesian3(b[i * 3], b[i * 3 + 1], b[i * 3 + 2]); };

  const tcaCache = new Map();    // "i:j" → { tcaMs, missM } (missM null = no result)
  const tcaPending = new Set();  // keys requested but not yet answered
  let screening = null;          // { targetIndex, found: [{i, tcaMs, missM}], done, active }
  let lastRowsSig = '';          // signature of the rendered rows, to skip no-op rebuilds

  // The worker is stateless (every request carries its own elements), so a
  // replacement needs nothing re-sent: the rows simply ask again.
  const tcaWorker = guardWorker({
    create: () => new Worker(new URL('./tca.worker.js', import.meta.url), { type: 'module' }),
    onDown: (err) => {
      console.error('tca worker error', err);
      track('error/worker-tca');
      tcaPending.clear();          // let the rows re-request instead of "computing…" forever
      // A screen that was running died with the worker — put its button back so
      // it can be pressed again, rather than stuck at "Screening… NN%".
      if (screening?.active) { screening = null; resetScreenUi(); }
    },
    onMessage: (e) => onTcaMessage(e),
  });

  function onTcaMessage(e) {
    const msg = e.data;
    if (msg.gen !== getGen()) return;   // stale: keys index the previous catalog
    if (msg.type === 'tca-results') {
      for (const r of msg.results) {
        tcaPending.delete(r.key);
        tcaCache.set(r.key, r);
      }
      // The next worker tick (≤ 600 ms) re-renders the list with the new data.
      return;
    }
    if (msg.type === 'screen-progress' && screening) {
      screening.done = msg.done;
      screening.found.push(...msg.found);
      const pct = msg.total > 0 ? Math.round((msg.done / msg.total) * 100) : 100;
      $('info-screen').textContent = `Screening ${msg.total.toLocaleString()} candidates… ${pct}%`;
      if (msg.found.length) renderScreenResults();
      return;
    }
    if (msg.type === 'screen-done' && screening) {
      screening.active = false;
      $('info-screen').textContent =
        `${screening.found.length} within ${SCREEN_REPORT_KM} km · screen again`;
      $('info-screen').classList.remove('active');
      renderScreenResults();
    }
  }

  function requestTca(pairs) {
    const catalog = getCatalog();
    const nowMs = JulianDate.toDate(viewer.clock.currentTime).getTime();
    const batch = [];
    for (const [i, j] of pairs) {
      const key = `${i}:${j}`;
      const cached = tcaCache.get(key);
      if (cached && cached.tcaMs !== null && cached.tcaMs < nowMs - 60_000) {
        tcaCache.delete(key);          // TCA has passed — recompute
      } else if (cached || tcaPending.has(key)) {
        continue;
      }
      tcaPending.add(key);
      batch.push({
        key,
        l1a: catalog[i].l1, l2a: catalog[i].l2,
        l1b: catalog[j].l1, l2b: catalog[j].l2,
      });
    }
    if (tcaCache.size > 500) {   // evict oldest (Map insertion order), keeping the pairs on screen
      const keep = new Set(pairs.map(([i, j]) => `${i}:${j}`));
      for (const k of tcaCache.keys()) {
        if (tcaCache.size <= 250) break;
        if (!keep.has(k)) tcaCache.delete(k);
      }
    }
    if (batch.length) {
      const sent = tcaWorker.post({
        type: 'tca',
        gen: getGen(),
        startIso: JulianDate.toIso8601(viewer.clock.currentTime),
        horizonHours: 24,
        pairs: batch,
      });
      // Worker down (restarting, or given up): don't leave these rows saying
      // "computing…" for an answer nobody is working on.
      if (!sent) for (const b of batch) tcaPending.delete(b.key);
    }
  }

  function fmtTca(key, nowMs) {
    if (tcaPending.has(key)) return 'computing closest approach…';
    const c = tcaCache.get(key);
    if (!c || c.tcaMs === null) return '';
    const dt = c.tcaMs - nowMs;
    if (dt < -60_000) return '';
    const km = (c.missM / 1000).toFixed(2);
    if (dt < 90_000) return `closest approach ≈ now · ${km} km`;
    const when = dt < 3.6e6
      ? `${Math.round(dt / 60_000)} min`
      : `${(dt / 3.6e6).toFixed(1)} h`;
    return `min ${km} km in ${when}`;
  }

  // Update the conjunction overlays and legend list from one worker tick's
  // pairs.  Positions come from the same buffer the swarm just drew, so the
  // markers sit exactly on their dots.
  function render(pairs) {
    const catalog = getCatalog();
    const lastBuf = getLastBuf();
    const n = pairs.length;
    while (conjLines.length < n) {
      conjLines.add({
        positions: [], width: 2, show: false,
        material: Material.fromType('Color', { color: CONJ_COLOR.withAlpha(0.8) }),
      });
    }
    while (conjMarkers.length < n * 2) {
      conjMarkers.add({ pixelSize: 5, color: CONJ_COLOR, show: false });
    }
    for (let k = 0; k < conjLines.length; k++) {
      const line = conjLines.get(k);
      if (k < n && lastBuf) {
        const [i, j] = pairs[k];
        line.positions = [bufPos(i), bufPos(j)];
        line.show = true;
        const ma = conjMarkers.get(k * 2), mb = conjMarkers.get(k * 2 + 1);
        ma.position = bufPos(i); ma.id = i; ma.show = true;
        mb.position = bufPos(j); mb.id = j; mb.show = true;
      } else {
        line.show = false;
        conjMarkers.get(k * 2).show = false;
        conjMarkers.get(k * 2 + 1).show = false;
      }
    }
    viewer.scene.requestRender();

    const listEl = $('conj-list');
    $('conj-count').textContent = $('toggle-conj').checked ? String(n) : '—';
    const top = pairs.slice(0, 10);
    if (top.length) requestTca(top);
    // Don't tear the rows out from under a keyboard user mid-interaction — this
    // list rebuilds every ~600 ms tick and would otherwise drop their focus.
    if (listEl.contains(document.activeElement)) return;
    const nowMs = JulianDate.toDate(viewer.clock.currentTime).getTime();
    // Skip the DOM churn when nothing the rows show has changed (same pairs,
    // same rounded distances, same forecast sublines — the common idle tick).
    const sig = getGen() + '|' + top.map(([i, j, m]) => `${i}:${j}:${(m / 1000).toFixed(1)}:${fmtTca(`${i}:${j}`, nowMs)}`).join('|');
    if (sig === lastRowsSig) return;
    lastRowsSig = sig;
    listEl.innerHTML = '';
    for (const [i, j, meters] of top) {
      const row = document.createElement('button');
      row.type = 'button';
      row.className = 'conj-row';
      const sub = fmtTca(`${i}:${j}`, nowMs);
      row.innerHTML =
        `<div class="conj-main">` +
        `<span class="cnames">${esc(catalog[i].name)} × ${esc(catalog[j].name)}</span>` +
        `<span class="ckm">${(meters / 1000).toFixed(1)} km</span></div>` +
        (sub ? `<div class="conj-sub">${sub}</div>` : '');
      row.addEventListener('click', () => flyToPair(i, j));
      listEl.appendChild(row);
    }
  }

  function flyToPair(i, j) {
    const lastBuf = getLastBuf();
    if (!lastBuf) return;
    const a = bufPos(i), b = bufPos(j);
    const mid = Cartesian3.midpoint(a, b, new Cartesian3());
    const range = Math.max(Cartesian3.distance(a, b) * 6, 160_000);
    const destination = Cartesian3.multiplyByScalar(
      Cartesian3.normalize(mid, new Cartesian3()),
      Cartesian3.magnitude(mid) + range,
      new Cartesian3(),
    );
    selectByIndex(i);
    disableAutoFollow?.();
    if (camera) {
      camera.flyTo({ destination, duration: 1.6, holdMs: 5000 });
    } else {
      holdAutoFollow(5000);   // don't let auto-follow cancel the flight
      viewer.camera.flyTo({ destination, duration: flySeconds(1.6) });
    }
  }

  // ---- catalog screening (selected satellite → 24 h close-approach sweep) ----
  function startScreening() {
    const selected = getSelected();
    if (!selected) return;
    cancelScreening();
    const catalog = getCatalog();
    const target = catalog[selected.index];
    const [tPer, tApo] = altBandOf(target);
    const candidates = [];
    for (let i = 0; i < catalog.length; i++) {
      if (i === selected.index) continue;
      const [per, apo] = altBandOf(catalog[i]);
      if (per > tApo + SCREEN_BAND_MARGIN_KM || apo < tPer - SCREEN_BAND_MARGIN_KM) continue;
      candidates.push({ i, l1: catalog[i].l1, l2: catalog[i].l2 });
    }
    screening = { targetIndex: selected.index, found: [], done: 0, active: true };
    $('info-screen').textContent = `Screening ${candidates.length.toLocaleString()} candidates… 0%`;
    $('info-screen').classList.add('active');
    $('screen-results').innerHTML = '';
    const sent = tcaWorker.post({
      type: 'screen',
      gen: getGen(),
      targetL1: target.l1, targetL2: target.l2,
      candidates,
      startIso: JulianDate.toIso8601(viewer.clock.currentTime),
      horizonHours: 24,
      reportKm: SCREEN_REPORT_KM,
    });
    if (!sent) {
      screening = null;
      resetScreenUi();
      $('info-screen').textContent = 'Screening is unavailable right now · try again';
    }
  }

  function cancelScreening() {
    if (!screening) return;
    if (screening.active) tcaWorker.post({ type: 'screen-cancel' });
    screening = null;
  }

  function resetScreenUi() {
    $('info-screen').textContent = 'Screen close approaches · 24 h';
    $('info-screen').classList.remove('active');
    $('screen-results').innerHTML = '';
  }

  function renderScreenResults() {
    if (!screening) return;
    const catalog = getCatalog();
    const listEl = $('screen-results');
    listEl.innerHTML = '';
    if (screening.found.length === 0) return;
    screening.found.sort((a, b) => a.missM - b.missM);
    const head = document.createElement('div');
    head.className = 'screen-head';
    head.textContent = `closest approaches · next 24 h`;
    listEl.appendChild(head);
    const nowMs = JulianDate.toDate(viewer.clock.currentTime).getTime();
    for (const r of screening.found.slice(0, 20)) {
      const sat = catalog[r.i];
      const dt = r.tcaMs - nowMs;
      const when = dt < 90_000 ? 'now'
        : dt < 3.6e6 ? `in ${Math.round(dt / 60_000)} min`
        : `in ${(dt / 3.6e6).toFixed(1)} h`;
      const row = document.createElement('button');
      row.type = 'button';
      row.className = 'conj-row';
      row.innerHTML =
        `<div class="conj-main">` +
        `<span class="cnames">${esc(sat.name)}</span>` +
        `<span class="ckm">${(r.missM / 1000).toFixed(2)} km</span></div>` +
        `<div class="conj-sub">${when}${sat.kind !== 'SAT' && KIND_LABEL[sat.kind] ? ` · ${KIND_LABEL[sat.kind]}` : ''}</div>`;
      row.addEventListener('click', () => { selectByIndex(r.i); flyToSat?.(r.i); });
      listEl.appendChild(row);
    }
  }

  // ---- DOM wiring ----
  // The distance selector only means something while the feature is on — leaving
  // it interactive when unchecked is a silent no-op that reads as broken.
  $('conj-range').disabled = !$('toggle-conj').checked;
  $('toggle-conj').addEventListener('change', () => {
    $('conj-range').disabled = !$('toggle-conj').checked;
    $('conj-note').hidden = !$('toggle-conj').checked;   // public elements are not collision-warning grade — say so where the list is
    if (!$('toggle-conj').checked) {
      render([]);
      viewer.scene.requestRender();
    }
    // turning it on: the next worker tick (≤ 600 ms) delivers pairs
  });
  $('info-screen').addEventListener('click', () => {
    if (screening?.active) { cancelScreening(); resetScreenUi(); return; }
    startScreening();
  });

  // Drop cached forecasts/pending when the catalog is hot-swapped (indices moved).
  function onCatalogSwap() { tcaCache.clear(); tcaPending.clear(); viewer.scene.requestRender(); }
  // An in-place element refresh keeps indices valid, but a running screen was
  // computed on the old elements — reset it (its progress would otherwise stick
  // at "Screening… NN%" forever, since onCatalogSwap only clears the TCA cache).
  function onElementsRefresh() { tcaCache.clear(); tcaPending.clear(); if (screening) { cancelScreening(); resetScreenUi(); } }

  return { render, onCatalogSwap, onElementsRefresh, cancelScreening, resetScreenUi };
}
