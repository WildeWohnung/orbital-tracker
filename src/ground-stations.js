// ground-stations.js — curated global ground-station network (GPS, ESTRACK,
// NASA DSN/NSN, Starlink gateways, commercial & surveillance sensors).
// Renders subtle category pins on the globe; on selection draws the station's
// horizon circle/azimuth sector, pooled 3D contact lines to live satellites,
// and opens the right-hand detail card with live contacts + 24 h pass schedule.

import {
  Cartesian3, Cartesian2, Color, Material, PolylineCollection,
  PointPrimitiveCollection, LabelCollection, NearFarScalar, JulianDate,
} from 'cesium';
import { DEG2RAD, RE_KM } from './astro.js';
import { tleMeanMotion, tleInclination } from './data.js';
import { altBandOf } from './orbit.js';
import { flySeconds } from './motion.js';
import { esc } from './esc.js';
import { guardWorker } from './worker-guard.js';
import { findStationContacts, buildHorizonPolygon } from './ground-stations-math.js';

const MAX_LINK_LINES = 40;

export function initGroundStations({
  viewer, getCatalog, getLastBuf, getGen,
  selectByIndex, flyToSat, setRate, setLegendOpen, holdAutoFollow, camera, openPanel,
  atmosphere,
}) {
  const $ = (id) => document.getElementById(id);

  const gsPoints = viewer.scene.primitives.add(new PointPrimitiveCollection());
  const gsLabels = viewer.scene.primitives.add(new LabelCollection());
  // Pooled 3D link lines (never call removeAll() on PolylineCollection with Material — toggle .show instead)
  const linkLines = viewer.scene.primitives.add(new PolylineCollection());

  let categories = [];
  let catMap = new Map();
  let stations = [];
  let activeCatFilter = null;
  let pinsVisible = true;
  let selectedStation = null;
  let contactMode = 'relevant'; // 'relevant' | 'all'
  let horizonEntity = null;
  let lastListSig = '';

  // Lazy pass worker for the selected curated station (does not touch src/station.js)
  let gsPasses = null;
  let gsScanId = 0;
  let gsPassWorker = null;
  let gsRescanOnRestart = false;

  function ensurePassWorker() {
    if (gsPassWorker) return gsPassWorker;
    gsPassWorker = guardWorker({
      create: () => new Worker(new URL('./passes.worker.js', import.meta.url), { type: 'module' }),
      onDown: () => {
        gsRescanOnRestart = Boolean(gsPasses?.active && selectedStation);
        if (gsPasses) gsPasses.active = false;
        setPassStatus('pass scan interrupted — restarting…');
      },
      onRestart: () => {
        if (gsRescanOnRestart && selectedStation) startStationPasses(selectedStation);
        gsRescanOnRestart = false;
      },
      onGiveUp: () => {
        gsRescanOnRestart = false;
        $('gs-pass-count').textContent = '—';
        setPassStatus('pass scan failed — reload the page to retry');
      },
      onMessage: (e) => onPassMessage(e),
    });
    return gsPassWorker;
  }

  function setPassStatus(txt) {
    const el = $('gs-pass-status');
    if (!el) return;
    if (!txt) { el.hidden = true; el.textContent = ''; return; }
    el.hidden = false;
    el.textContent = txt;
  }

  function clearHorizon() {
    if (horizonEntity) {
      viewer.entities.remove(horizonEntity);
      horizonEntity = null;
      viewer.scene.requestRender();
    }
  }

  function hideAllLinks() {
    for (let k = 0; k < linkLines.length; k++) linkLines.get(k).show = false;
    viewer.scene.requestRender();
  }

  function clearSelection() {
    selectedStation = null;
    if (gsPasses?.active && gsPassWorker) gsPassWorker.post({ type: 'passes-cancel' });
    gsPasses = null;
    clearHorizon();
    hideAllLinks();
    atmosphere?.clearGnssBudget?.($('gs-gnss-box'));
    lastListSig = '';
    document.querySelectorAll('#gs-list .sub-item-btn.active').forEach((b) => b.classList.remove('active'));
  }

  function closePanel() {
    clearSelection();
    $('stationpanel').hidden = true;
    drawPins();
  }

  function drawPins() {
    gsPoints.removeAll();
    gsLabels.removeAll();
    if (!pinsVisible) return;
    for (const st of stations) {
      if (activeCatFilter && st.category !== activeCatFilter) continue;
      const cat = catMap.get(st.category);
      const col = Color.fromCssColorString(cat?.color || '#5BE0C8');
      const pos = Cartesian3.fromDegrees(st.lon, st.lat, (st.altM || 0) + 1200);
      const isSel = selectedStation?.id === st.id;
      gsPoints.add({
        position: pos,
        pixelSize: isSel ? 9 : 6,
        color: col.withAlpha(isSel ? 1.0 : 0.85),
        outlineColor: Color.fromCssColorString(isSel ? '#FFFFFF' : '#05070C'),
        outlineWidth: isSel ? 2 : 1.5,
        id: { kind: 'gs', id: st.id },
      });
      gsLabels.add({
        position: pos,
        text: st.short || st.name,
        font: '10.5px ui-monospace, monospace',
        fillColor: col.withAlpha(0.92),
        outlineColor: Color.fromCssColorString('#05070C'),
        outlineWidth: 2,
        pixelOffset: new Cartesian2(0, -12),
        scaleByDistance: new NearFarScalar(5e5, 1.0, 1.4e7, 0.0),
      });
    }
    viewer.scene.requestRender();
  }

  function drawHorizonForStation(st) {
    clearHorizon();
    const cat = catMap.get(st.category);
    const col = Color.fromCssColorString(cat?.color || '#5BE0C8');
    const refAltKm = (st.category === 'gps' || st.category === 'galileo' || st.category === 'gnss')
      ? 20200
      : st.category === 'starlink' ? 550 : 900;
    const pts = buildHorizonPolygon(st, refAltKm, 72);
    const flat = [];
    for (const [lon, lat] of pts) flat.push(lon, lat);
    horizonEntity = viewer.entities.add({
      polyline: {
        positions: Cartesian3.fromDegreesArray(flat),
        width: 1.6,
        material: col.withAlpha(0.75),
        clampToGround: true,
      },
    });
  }

  function renderContacts() {
    if (!selectedStation) { hideAllLinks(); return; }
    const catalog = getCatalog();
    const lastBuf = getLastBuf();
    const contacts = findStationContacts(selectedStation, catalog, lastBuf, {
      mode: contactMode,
      maxLinks: MAX_LINK_LINES,
    });

    const cat = catMap.get(selectedStation.category);
    const linkCol = Color.fromCssColorString(cat?.color || '#5BE0C8').withAlpha(0.75);
    const stPos = Cartesian3.fromDegrees(selectedStation.lon, selectedStation.lat, selectedStation.altM || 0);

    while (linkLines.length < contacts.length) {
      linkLines.add({
        positions: [],
        width: 1.4,
        show: false,
        material: Material.fromType('Color', { color: linkCol }),
      });
    }
    for (let k = 0; k < linkLines.length; k++) {
      const line = linkLines.get(k);
      if (k < contacts.length && lastBuf) {
        const idx = contacts[k].index;
        const satPos = new Cartesian3(lastBuf[idx * 3], lastBuf[idx * 3 + 1], lastBuf[idx * 3 + 2]);
        line.positions = [stPos, satPos];
        line.material.uniforms.color = linkCol;
        line.show = true;
      } else {
        line.show = false;
      }
    }
    viewer.scene.requestRender();

    $('gs-live-count').textContent = String(contacts.length);
    const listEl = $('gs-live-list');
    if (listEl.contains(document.activeElement)) return;
    const sig = contacts.map((c) => `${c.sat.norad}:${Math.round(c.el)}`).join('|');
    if (sig === lastListSig) return;
    lastListSig = sig;
    listEl.innerHTML = '';
    if (!contacts.length) {
      const msg = document.createElement('div');
      msg.className = 'pass-status';
      msg.textContent = contactMode === 'relevant'
        ? 'No matching satellites currently in view — switch to "All visible" to inspect all overhead craft.'
        : 'No satellites currently within elevation/range mask.';
      listEl.appendChild(msg);
      return;
    }
    for (const c of contacts) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'conj-row';
      btn.innerHTML = `<div class="conj-main"><span class="cnames">${esc(c.sat.name)}</span><span class="ckm">${c.el.toFixed(0)}° el</span></div>`
        + `<div class="conj-sub">Az ${c.az.toFixed(0)}° · ${Math.round(c.rangeKm).toLocaleString()} km · ${c.sat.regime}</div>`;
      btn.addEventListener('click', () => {
        selectByIndex(c.index);
        flyToSat?.(c.index);
      });
      listEl.appendChild(btn);
    }
  }

  function startStationPasses(st) {
    const catalog = getCatalog();
    if (!catalog.length) { setPassStatus('waiting for catalog…'); return; }
    if (gsPasses?.active && gsPassWorker) gsPassWorker.post({ type: 'passes-cancel' });

    const latAbs = Math.abs(st.lat);
    const minEl = st.minEl ?? 5;
    const cosEl = Math.cos(minEl * DEG2RAD);
    const candidates = [];
    for (let i = 0; i < catalog.length; i++) {
      const sat = catalog[i];
      if (sat.kind === 'DEB') continue;
      const revs = tleMeanMotion(sat.l2);
      if (revs && revs < 1.2) continue;
      const incl = tleInclination(sat.l2) || 0;
      const maxSubLat = incl <= 90 ? incl : 180 - incl;
      const apo = altBandOf(sat)[1];
      const apoKm = Number.isFinite(apo) ? apo : 40000;
      const ratio = (RE_KM / (RE_KM + apoKm)) * cosEl;
      const lam = Math.abs(ratio) <= 1 ? Math.acos(ratio) / DEG2RAD - minEl : 90;
      if (latAbs <= maxSubLat + lam + 5) candidates.push({ i, l1: sat.l1, l2: sat.l2 });
    }

    const scanId = ++gsScanId;
    gsPasses = { passes: [], active: true, scanId };
    $('gs-pass-count').textContent = '…';
    $('gs-pass-list').innerHTML = '';
    setPassStatus(`scanning ${candidates.length.toLocaleString()} satellites…`);

    const worker = ensurePassWorker();
    const sent = worker.post({
      type: 'passes',
      gen: getGen(),
      scanId,
      startMs: JulianDate.toDate(viewer.clock.currentTime).getTime(),
      horizonHours: 24,
      minElevDeg: minEl,
      station: { latRad: st.lat * DEG2RAD, lonRad: st.lon * DEG2RAD, altM: st.altM || 0 },
      candidates,
    });
    if (!sent) {
      gsPasses.active = false;
      gsRescanOnRestart = !worker.gaveUp;
      $('gs-pass-count').textContent = '—';
      setPassStatus(worker.gaveUp ? 'pass scan failed — reload the page to retry' : 'pass scan restarting…');
    }
  }

  function onPassMessage(e) {
    const msg = e.data;
    if (!gsPasses || msg.gen !== getGen() || msg.scanId !== gsPasses.scanId) return;
    if (msg.type === 'passes-progress') {
      gsPasses.passes.push(...msg.passes);
      const pct = msg.total > 0 ? Math.round((msg.done / msg.total) * 100) : 100;
      setPassStatus(`scanning ${msg.total.toLocaleString()} satellites… ${pct}%`);
    } else if (msg.type === 'passes-done') {
      gsPasses.active = false;
      setPassStatus('');
      renderStationPasses();
    }
  }

  function renderStationPasses() {
    const catalog = getCatalog();
    const listEl = $('gs-pass-list');
    if (!gsPasses || !selectedStation) { listEl.innerHTML = ''; return; }
    const nowMs = JulianDate.toDate(viewer.clock.currentTime).getTime();
    const filtered = gsPasses.passes
      .filter((p) => p.setMs > nowMs && (contactMode === 'all' || !selectedStation.match || isSatMatchedByIdx(catalog[p.i])))
      .sort((a, b) => a.riseMs - b.riseMs);
    $('gs-pass-count').textContent = String(filtered.length);
    listEl.innerHTML = '';
    for (const p of filtered.slice(0, 25)) {
      const sat = catalog[p.i];
      if (!sat) continue;
      const dt = p.riseMs - nowMs;
      const when = dt < 0 ? 'in progress' : dt < 3.6e6 ? `in ${Math.round(dt / 60_000)} min` : `in ${(dt / 3.6e6).toFixed(1)} h`;
      const dur = Math.max(1, Math.round((p.setMs - p.riseMs) / 60_000));
      const row = document.createElement('button');
      row.type = 'button';
      row.className = 'conj-row';
      row.innerHTML = `<div class="conj-main"><span class="cnames">${esc(sat.name)}</span><span class="ckm">${Math.round(p.peakEl)}°</span></div>`
        + `<div class="conj-sub">${when} · ${dur} min</div>`;
      row.addEventListener('click', () => {
        viewer.clock.currentTime = JulianDate.fromDate(new Date(p.peakMs));
        setRate(0);
        selectByIndex(p.i);
        flyToSat?.(p.i);
        setLegendOpen(false);
      });
      listEl.appendChild(row);
    }
    if (!filtered.length) {
      const note = document.createElement('div');
      note.className = 'pass-status';
      note.textContent = 'No upcoming passes in the next 24 h for this filter.';
      listEl.appendChild(note);
    }
  }

  function isSatMatchedByIdx(sat) {
    if (!sat || !selectedStation) return false;
    const m = selectedStation.match;
    if (!m) return sat.kind === 'SAT';
    if (sat.kind !== 'SAT') return false;
    const up = sat.name.toUpperCase();
    if (m.names?.some((t) => up.includes(t.toUpperCase()))) return true;
    if (m.owners && sat.meta?.owner && m.owners.includes(sat.meta.owner)) return true;
    return false;
  }

  function updateModeButtons() {
    $('gs-mode-rel').classList.toggle('active', contactMode === 'relevant');
    $('gs-mode-all').classList.toggle('active', contactMode === 'all');
  }

  function selectStation(st, { fly = true } = {}) {
    if (!st) return;
    selectedStation = st;
    const cat = catMap.get(st.category);
    contactMode = cat?.strict ? 'relevant' : 'all';
    updateModeButtons();

    openPanel('stationpanel');
    $('gs-detail-cat').textContent = cat?.label || st.category;
    $('gs-detail-name').textContent = st.name;
    $('gs-detail-op').textContent = `${st.operator} · ${st.country}`;
    $('gs-detail-coords').textContent = `${st.lat.toFixed(2)}°, ${st.lon.toFixed(2)}°`;
    $('gs-detail-minel').textContent = `${st.minEl ?? 5}° – ${st.maxEl ?? 90}°`;
    $('gs-detail-az').textContent = (st.minAz === 0 && st.maxAz === 360) ? '0° – 360° (all-sky)' : `${st.minAz}° – ${st.maxAz}°`;
    $('gs-detail-rng').textContent = `${(st.maxRngKm ?? 45000).toLocaleString()} km`;
    $('gs-detail-band').textContent = st.band || 'RF';

    drawPins();
    drawHorizonForStation(st);
    renderContacts();
    viewer.scene.requestRender();
    atmosphere?.renderGnssBudgetInto?.($('gs-gnss-box'), {
      latDeg: st.lat,
      lonDeg: st.lon,
      altM: st.altM || 0,
    });
    startStationPasses(st);
    renderStationList();

    if (fly) {
      const destination = Cartesian3.fromDegrees(st.lon, st.lat, 5.5e6);
      if (camera) {
        camera.flyTo({ destination, duration: 1.4 });
      } else {
        holdAutoFollow(3000);
        viewer.camera.flyTo({ destination, duration: flySeconds(1.4) });
      }
    }
  }

  function renderCategoryChips() {
    const root = $('gs-cat-filter');
    if (!root) return;
    root.innerHTML = '';
    for (const c of categories) {
      const cnt = stations.filter((s) => s.category === c.id).length;
      const chip = document.createElement('button');
      chip.type = 'button';
      chip.className = 'group-chip gs-cat-chip';
      if (activeCatFilter === c.id) chip.classList.add('active');
      chip.setAttribute('aria-pressed', String(activeCatFilter === c.id));
      chip.innerHTML = `<span class="gs-dot" style="background:${c.color}"></span><span class="g-label">${esc(c.label)}</span><span class="g-count">${cnt}</span>`;
      chip.addEventListener('click', () => {
        activeCatFilter = activeCatFilter === c.id ? null : c.id;
        renderCategoryChips();
        renderStationList();
        drawPins();
      });
      root.appendChild(chip);
    }
  }

  function renderStationList() {
    const root = $('gs-list');
    if (!root) return;
    root.innerHTML = '';
    const filtered = activeCatFilter ? stations.filter((s) => s.category === activeCatFilter) : stations;
    $('gs-count').textContent = String(filtered.length);
    for (const st of filtered) {
      const cat = catMap.get(st.category);
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'sub-item-btn';
      if (selectedStation?.id === st.id) btn.classList.add('active');
      btn.innerHTML = `<div class="sub-item-top"><span class="sub-item-name"><span class="gs-dot" style="background:${cat?.color || '#5BE0C8'}"></span>${esc(st.name)}</span><span class="sub-item-tag">${esc(st.short)}</span></div>`
        + `<div class="sub-item-sub">${esc(st.operator)} · ${esc(st.band)}</div>`;
      btn.addEventListener('click', () => {
        selectStation(st);
        if (window.matchMedia?.('(max-width: 760px)').matches) setLegendOpen(false);
      });
      root.appendChild(btn);
    }
  }

  function handlePick(pickedId) {
    if (pickedId?.kind !== 'gs') return false;
    const st = stations.find((s) => s.id === pickedId.id);
    if (st) selectStation(st);
    return true;
  }

  // DOM wiring
  $('toggle-gs-pins')?.addEventListener('change', (e) => {
    pinsVisible = e.target.checked;
    drawPins();
  });
  $('station-close')?.addEventListener('click', closePanel);
  $('gs-mode-rel')?.addEventListener('click', () => {
    contactMode = 'relevant';
    updateModeButtons();
    lastListSig = '';
    renderContacts();
    renderStationPasses();
  });
  $('gs-mode-all')?.addEventListener('click', () => {
    contactMode = 'all';
    updateModeButtons();
    lastListSig = '';
    renderContacts();
    renderStationPasses();
  });

  // Boot load
  fetch(`${import.meta.env.BASE_URL}data/ground-stations.json`)
    .then((r) => (r.ok ? r.json() : null))
    .then((data) => {
      if (!data?.stations) return;
      categories = data.categories || [];
      catMap = new Map(categories.map((c) => [c.id, c]));
      stations = data.stations;
      renderCategoryChips();
      renderStationList();
      drawPins();
    })
    .catch((err) => console.warn('ground-stations.json unavailable', err));

  return {
    handlePick,
    closePanel,
    onPositionsTick: () => { if (selectedStation) renderContacts(); },
    onCatalogSwap: () => { if (selectedStation) { renderContacts(); startStationPasses(selectedStation); } },
    onElementsRefresh: () => { if (selectedStation) startStationPasses(selectedStation); },
    selectById: (id) => { const st = stations.find((s) => s.id === id); if (st) selectStation(st); },
    get stations() { return stations; },
    get selected() { return selectedStation; },
  };
}
