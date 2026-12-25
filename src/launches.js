// launches.js — global active spaceports + upcoming launches from Launch Library 2.
// Clicking a spaceport marker or spaceport row opens the spaceport's own
// detail view (photo, pads, vehicles, description, reference corridor +
// upcoming launches list). Clicking a launch opens that launch's detail view
// (countdown, rocket, mission, target orbit, livestream links, estimated launch
// azimuth corridor) with a one-click button back to the spaceport.

import {
  Cartesian3, Cartesian2, Color, PolylineGlowMaterialProperty,
  PointPrimitiveCollection, LabelCollection, NearFarScalar,
} from 'cesium';
import { flySeconds } from './motion.js';
import { esc } from './esc.js';
import { commonsImageUrl, commonsPageUrl } from './about-format.js';
import { computeLaunchAzimuth, buildLaunchCorridorArc } from './launch-azimuth.js';
import { isCoarseTbdLaunch, isPastLaunch, formatLaunchTag, formatLaunchBanner } from './launch-time.js';

export function initLaunches({ viewer, setLegendOpen, holdAutoFollow, camera, openPanel }) {
  const $ = (id) => document.getElementById(id);

  const sitePoints = viewer.scene.primitives.add(new PointPrimitiveCollection());
  const siteLabels = viewer.scene.primitives.add(new LabelCollection());

  let sites = [];
  let launches = [];
  let sitesVisible = true;
  let showTbdPlaceholders = false;
  let selectedSiteId = null;
  let selectedLaunchId = null;
  let corridorEntities = [];
  let activeLaunchForCountdown = null;

  function clearCorridor() {
    for (const e of corridorEntities) viewer.entities.remove(e);
    corridorEntities = [];
    viewer.scene.requestRender();
  }

  function clearSelection() {
    selectedSiteId = null;
    selectedLaunchId = null;
    activeLaunchForCountdown = null;
    clearCorridor();
    document.querySelectorAll('#launch-list .sub-item-btn.active, #site-list .sub-item-btn.active')
      .forEach((b) => b.classList.remove('active'));
  }

  function closePanel() {
    clearSelection();
    $('launchpanel').hidden = true;
    drawSites();
  }

  function launchesForSite(siteId) {
    return launches.filter((l) => l.siteId === siteId);
  }

  function visibleLaunches() {
    if (showTbdPlaceholders) return launches;
    const exact = launches.filter((l) => !isCoarseTbdLaunch(l));
    return exact.length ? exact : launches;
  }

  function drawSites() {
    sitePoints.removeAll();
    siteLabels.removeAll();
    if (!sitesVisible) return;
    for (const s of sites) {
      const hasUpcoming = launchesForSite(s.id).length > 0;
      const isSel = selectedSiteId === s.id;
      const color = isSel
        ? Color.fromCssColorString('#FFFFFF')
        : hasUpcoming
          ? Color.fromCssColorString('#FFB454')
          : Color.fromCssColorString('#7FA3C9');
      const pos = Cartesian3.fromDegrees(s.lon, s.lat, 1800);
      sitePoints.add({
        position: pos,
        pixelSize: isSel ? 10 : hasUpcoming ? 8 : 5.5,
        color: color.withAlpha(hasUpcoming || isSel ? 0.96 : 0.72),
        outlineColor: Color.fromCssColorString('#05070C'),
        outlineWidth: 1.5,
        id: { kind: 'launch-site', id: s.id },
      });
      siteLabels.add({
        position: pos,
        text: hasUpcoming ? `🚀 ${s.shortName}` : s.shortName,
        font: '10.5px ui-monospace, monospace',
        fillColor: hasUpcoming ? Color.fromCssColorString('#FFD9A0') : Color.fromCssColorString('#9FB2C9'),
        outlineColor: Color.fromCssColorString('#05070C'),
        outlineWidth: 2,
        pixelOffset: new Cartesian2(0, -13),
        scaleByDistance: new NearFarScalar(5e5, 1.0, 1.5e7, 0.0),
      });
    }
    viewer.scene.requestRender();
  }

  function drawCorridor({ lat, lon, azimuthDeg, labelText }) {
    clearCorridor();
    const centerPts = buildLaunchCorridorArc(lat, lon, azimuthDeg, { distanceKm: 2300, maxAltKm: 220, steps: 48 });
    const leftPts = buildLaunchCorridorArc(lat, lon, azimuthDeg - 4, { distanceKm: 2200, maxAltKm: 205, steps: 32 });
    const rightPts = buildLaunchCorridorArc(lat, lon, azimuthDeg + 4, { distanceKm: 2200, maxAltKm: 205, steps: 32 });

    const toC3 = (arr) => arr.map(([lo, la, al]) => Cartesian3.fromDegrees(lo, la, al));

    corridorEntities.push(viewer.entities.add({
      polyline: {
        positions: toC3(centerPts),
        width: 3.5,
        material: new PolylineGlowMaterialProperty({
          glowPower: 0.25,
          color: Color.fromCssColorString('#FFB454'),
        }),
      },
    }));
    for (const edge of [leftPts, rightPts]) {
      corridorEntities.push(viewer.entities.add({
        polyline: {
          positions: toC3(edge),
          width: 1.2,
          material: Color.fromCssColorString('#FFB454').withAlpha(0.38),
        },
      }));
    }
    const mid = centerPts[Math.floor(centerPts.length * 0.58)];
    corridorEntities.push(viewer.entities.add({
      position: Cartesian3.fromDegrees(mid[0], mid[1], mid[2] + 20_000),
      label: {
        text: labelText || `Est. launch azimuth ~${Math.round(azimuthDeg)}° (approx.)`,
        font: '11px ui-monospace, monospace',
        fillColor: Color.fromCssColorString('#FFD9A0'),
        outlineColor: Color.fromCssColorString('#05070C'),
        outlineWidth: 2,
        pixelOffset: new Cartesian2(0, -10),
      },
    }));
    viewer.scene.requestRender();
  }

  function renderStreams(launch) {
    const el = $('lp-streams');
    el.innerHTML = '';
    for (const st of launch?.livestreams || []) {
      if (typeof st.url !== 'string' || !st.url.startsWith('https://')) continue;
      const a = document.createElement('a');
      a.className = 'lp-stream-link';
      a.href = st.url;
      a.target = '_blank';
      a.rel = 'noopener noreferrer';
      a.textContent = `▶ ${st.title || 'Watch Livestream'}`;
      el.appendChild(a);
    }
  }

  function renderReadout(rows) {
    const dl = $('lp-readout');
    dl.innerHTML = rows.map(([k, v]) => `<div><dt>${esc(k)}</dt><dd>${esc(v || '—')}</dd></div>`).join('');
  }

  function setPhoto({ commonsFile, credit, directUrl, alt }) {
    const wrap = $('lp-photo-wrap');
    const link = $('lp-photo-link');
    const img = $('lp-photo');
    const creditEl = $('lp-photo-credit');
    creditEl.textContent = '';
    img.onerror = () => { wrap.hidden = true; };

    if (commonsFile && credit) {
      img.alt = alt;
      img.src = commonsImageUrl(commonsFile, 640);
      link.href = commonsPageUrl(commonsFile);
      const a = document.createElement('a');
      a.href = commonsPageUrl(commonsFile);
      a.target = '_blank';
      a.rel = 'noopener';
      a.textContent = 'Wikimedia Commons';
      creditEl.append(`Photo: ${credit} · `, a);
      wrap.hidden = false;
    } else if (directUrl && directUrl.startsWith('https://')) {
      img.alt = alt;
      img.src = directUrl;
      link.href = directUrl;
      creditEl.textContent = 'Mission image · Launch Library 2';
      wrap.hidden = false;
    } else {
      img.removeAttribute('src');
      wrap.hidden = true;
    }
  }

  function renderSiteLaunchesList(siteId, site) {
    const siteLaunches = siteId
      ? [...launchesForSite(siteId)].sort((a, b) => Number(isCoarseTbdLaunch(a)) - Number(isCoarseTbdLaunch(b)))
      : [];
    const wrap = $('lp-site-launches-wrap');
    const headEl = wrap?.querySelector('.sub-panel-head');
    const listEl = $('lp-site-launches');
    listEl.innerHTML = '';
    if (!siteLaunches.length) {
      wrap.hidden = true;
      return;
    }
    if (headEl) {
      const hasPast = siteLaunches.some(isPastLaunch);
      const hasFuture = siteLaunches.some((l) => !isPastLaunch(l));
      headEl.textContent = hasPast && !hasFuture
        ? 'Recent launches at this spaceport'
        : hasPast
          ? 'Recent & upcoming launches'
          : 'Upcoming at this spaceport';
    }
    wrap.hidden = false;
    for (const item of siteLaunches) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'conj-row';
      if (selectedLaunchId === item.id) btn.classList.add('active');
      const tag = formatLaunchTag(item);
      btn.innerHTML = `<div class="conj-main"><span class="cnames">${esc(item.name)}</span><span class="ckm">${esc(item.status)}</span></div>`
        + `<div class="conj-sub">${esc(tag || item.net || '')} · ${esc(item.orbitAbbrev || 'LEO')}</div>`;
      btn.addEventListener('click', () => showLaunchDetail(item, site, { fly: false }));
      listEl.appendChild(btn);
    }
  }

  function updateCountdownDisplay() {
    const el = $('lp-countdown');
    if (!el || $('launchpanel').hidden || !activeLaunchForCountdown?.net) {
      if (el) el.hidden = true;
      return;
    }
    const text = formatLaunchBanner(activeLaunchForCountdown);
    el.hidden = !text;
    el.textContent = text;
  }

  /** Primary view when clicking a spaceport marker or spaceport list row. */
  function showSiteDetail(site, { fly = true } = {}) {
    if (!site) return;
    selectedSiteId = site.id;
    selectedLaunchId = null;
    activeLaunchForCountdown = null;

    openPanel('launchpanel');

    const refInc = Math.abs(site.lat) > 32 ? 97.6 : Math.max(Math.abs(site.lat) + 1.5, 43);
    const az = computeLaunchAzimuth(site.lat, refInc, site.preferredAzRange || null);
    const siteLaunches = launchesForSite(site.id);
    const tbdCount = siteLaunches.filter(isCoarseTbdLaunch).length;
    const confirmedCount = siteLaunches.length - tbdCount;
    const upcomingSummary = !siteLaunches.length
      ? 'None listed'
      : tbdCount > 0 && confirmedCount > 0
        ? `${confirmedCount} scheduled, ${tbdCount} TBD`
        : tbdCount > 0
          ? `${tbdCount} TBD`
          : `${siteLaunches.length} scheduled`;

    $('lp-eyebrow').textContent = `SPACEPORT · ${site.country.toUpperCase()}`;
    $('lp-title').textContent = site.name;
    $('lp-countdown').hidden = true;

    const switchBtn = $('lp-switch-btn');
    if (siteLaunches.length) {
      const nextFuture = siteLaunches.find((l) => !isPastLaunch(l) && !isCoarseTbdLaunch(l))
        || siteLaunches.find((l) => !isPastLaunch(l))
        || siteLaunches[0];
      const past = isPastLaunch(nextFuture);
      switchBtn.hidden = false;
      switchBtn.textContent = past
        ? `🚀 View recent launch: ${nextFuture.name}`
        : `🚀 View next launch: ${nextFuture.name}`;
      switchBtn.onclick = () => showLaunchDetail(nextFuture, site, { fly: false });
    } else {
      switchBtn.hidden = true;
    }

    setPhoto({
      commonsFile: site.image,
      credit: site.imageCredit,
      alt: `Photo of ${site.name}`,
    });

    renderReadout([
      ['Operator', site.operator],
      ['Country', site.country],
      ['Coordinates', `${site.lat.toFixed(3)}°, ${site.lon.toFixed(3)}°`],
      ['Active pads', site.pads || '—'],
      ['Vehicles', site.vehicles || '—'],
      ['Typical azimuth', Array.isArray(site.preferredAzRange) ? `${site.preferredAzRange[0]}° – ${site.preferredAzRange[1]}°` : `~${az.azimuthDeg.toFixed(0)}°`],
      ['Upcoming', upcomingSummary],
    ]);

    $('lp-desc').textContent = site.description || '';
    $('lp-streams').innerHTML = '';
    $('lp-az-note').textContent = `Showing typical launch corridor (~${az.azimuthDeg.toFixed(0)}°) from ${site.shortName}. Select an upcoming launch below for its mission-specific azimuth and livestream.`;

    renderSiteLaunchesList(site.id, site);
    drawSites();
    drawCorridor({
      lat: site.lat,
      lon: site.lon,
      azimuthDeg: az.azimuthDeg,
      labelText: `${site.shortName} typical corridor ~${Math.round(az.azimuthDeg)}°`,
    });
    renderLists();

    if (fly) {
      const destination = Cartesian3.fromDegrees(site.lon, site.lat, 4.2e6);
      if (camera) {
        camera.flyTo({ destination, duration: 1.4 });
      } else {
        holdAutoFollow(3000);
        viewer.camera.flyTo({ destination, duration: flySeconds(1.4) });
      }
    }
  }

  /** View when clicking an upcoming launch in the list (or switching from a spaceport). */
  function showLaunchDetail(launch, site = null, { fly = true } = {}) {
    if (!launch) {
      if (site) showSiteDetail(site, { fly });
      return;
    }
    const lat = launch.padLat ?? site?.lat;
    const lon = launch.padLon ?? site?.lon;
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) return;

    selectedLaunchId = launch.id;
    selectedSiteId = site?.id || launch.siteId || null;
    activeLaunchForCountdown = launch;

    const targetInc = launch.targetInclination ?? (Math.abs(lat) > 32 ? 97.6 : Math.max(Math.abs(lat) + 1.5, 43));
    const az = computeLaunchAzimuth(lat, targetInc, site?.preferredAzRange || null);

    openPanel('launchpanel');

    const past = isPastLaunch(launch);
    $('lp-eyebrow').textContent = `${past ? 'LAST LAUNCH' : 'UPCOMING LAUNCH'} · ${launch.status || (past ? 'COMPLETED' : 'SCHEDULED')}`;
    $('lp-title').textContent = launch.name || launch.mission || 'Scheduled Launch';
    updateCountdownDisplay();

    const switchBtn = $('lp-switch-btn');
    const resolvedSite = site || sites.find((s) => s.id === launch.siteId) || null;
    if (resolvedSite) {
      switchBtn.hidden = false;
      switchBtn.textContent = `← Spaceport info: ${resolvedSite.shortName}`;
      switchBtn.onclick = () => showSiteDetail(resolvedSite, { fly: false });
    } else {
      switchBtn.hidden = true;
    }

    setPhoto({
      directUrl: launch.image,
      commonsFile: !launch.image ? resolvedSite?.image : null,
      credit: !launch.image ? resolvedSite?.imageCredit : null,
      alt: launch.name,
    });

    const winMs = launch.windowStart ? Date.parse(launch.windowStart) : NaN;
    const win = isCoarseTbdLaunch(launch)
      ? 'TBD'
      : Number.isFinite(winMs)
        ? `${new Date(winMs).toISOString().slice(11, 16)} UTC`
        : '—';
    renderReadout([
      ['Rocket', launch.rocket],
      ['Provider', launch.provider],
      ['Status', launch.statusName || launch.status],
      ['Target orbit', launch.orbitName || launch.orbitAbbrev || 'LEO (est.)'],
      ['Est. inclination', `~${targetInc.toFixed(1)}°`],
      ['Est. launch azimuth', `~${az.azimuthDeg.toFixed(1)}°${az.clamped ? ' (dogleg)' : ''}`],
      ['Pad / Spaceport', launch.padName ? `${launch.padName} (${launch.locationName})` : (resolvedSite?.name || launch.locationName)],
      ['Launch window', win],
    ]);

    $('lp-desc').textContent = launch.missionDesc || '';
    renderStreams(launch);
    $('lp-az-note').textContent = `Estimated launch corridor (~${az.azimuthDeg.toFixed(0)}°) computed from pad latitude (${lat.toFixed(1)}°) and target inclination (~${targetInc.toFixed(1)}°). Actual flight profile and NOTAMs may differ.`;

    renderSiteLaunchesList(selectedSiteId, resolvedSite);
    drawSites();
    drawCorridor({ lat, lon, azimuthDeg: az.azimuthDeg });
    renderLists();

    if (fly) {
      const destination = Cartesian3.fromDegrees(lon, lat, 4.2e6);
      if (camera) {
        camera.flyTo({ destination, duration: 1.4 });
      } else {
        holdAutoFollow(3000);
        viewer.camera.flyTo({ destination, duration: flySeconds(1.4) });
      }
    }
  }

  function renderLists() {
    const launchEl = $('launch-list');
    const siteEl = $('site-list');
    const tbdTotal = launches.filter(isCoarseTbdLaunch).length;
    if ($('tbd-count')) $('tbd-count').textContent = String(tbdTotal);

    if (launchEl) {
      launchEl.innerHTML = '';
      const list = visibleLaunches();
      $('launch-count').textContent = String(list.length);
      if (!list.length) {
        const note = document.createElement('div');
        note.className = 'pass-status';
        note.textContent = 'No upcoming launches cached yet (run npm run data:fetch).';
        launchEl.appendChild(note);
      }
      for (const l of list) {
        const site = sites.find((s) => s.id === l.siteId) || null;
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'sub-item-btn';
        btn.dataset.launchId = l.id;
        if (selectedLaunchId === l.id) btn.classList.add('active');
        const tag = formatLaunchTag(l);
        btn.innerHTML = `<div class="sub-item-top"><span class="sub-item-name">${esc(l.name)}</span><span class="sub-item-tag">${esc(tag || l.status)}</span></div>`
          + `<div class="sub-item-sub">${esc(l.provider)} · ${esc(l.orbitAbbrev || 'LEO')} · ${esc(site?.shortName || l.locationName)}</div>`;
        btn.addEventListener('click', () => {
          showLaunchDetail(l, site);
          if (window.matchMedia?.('(max-width: 760px)').matches) setLegendOpen(false);
        });
        launchEl.appendChild(btn);
      }
    }

    if (siteEl) {
      siteEl.innerHTML = '';
      $('site-count').textContent = String(sites.length);
      for (const s of sites) {
        const count = launchesForSite(s.id).length;
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'sub-item-btn';
        if (selectedSiteId === s.id && !selectedLaunchId) btn.classList.add('active');
        btn.innerHTML = `<div class="sub-item-top"><span class="sub-item-name">${esc(s.shortName)}</span><span class="sub-item-tag">${count ? `${count} next` : esc(s.country)}</span></div>`
          + `<div class="sub-item-sub">${esc(s.name)}</div>`;
        btn.addEventListener('click', () => {
          showSiteDetail(s);
          if (window.matchMedia?.('(max-width: 760px)').matches) setLegendOpen(false);
        });
        siteEl.appendChild(btn);
      }
    }
  }

  function handlePick(pickedId) {
    if (pickedId?.kind !== 'launch-site') return false;
    const site = sites.find((s) => s.id === pickedId.id);
    if (!site) return false;
    showSiteDetail(site);
    return true;
  }

  $('toggle-launch-sites')?.addEventListener('change', (e) => {
    sitesVisible = e.target.checked;
    drawSites();
  });
  $('toggle-tbd-launches')?.addEventListener('change', (e) => {
    showTbdPlaceholders = e.target.checked;
    renderLists();
  });
  $('launch-close')?.addEventListener('click', closePanel);

  setInterval(() => {
    if (document.hidden || document.body.classList.contains('system-mode') || document.body.classList.contains('moon-mode')) return;
    updateCountdownDisplay();
    const listEl = $('launch-list');
    if (listEl && !listEl.contains(document.activeElement) && launches.length) {
      listEl.querySelectorAll('.sub-item-btn[data-launch-id]').forEach((btn) => {
        const l = launches.find((x) => x.id === btn.dataset.launchId);
        const tagEl = btn.querySelector('.sub-item-tag');
        if (l && tagEl) tagEl.textContent = formatLaunchTag(l) || l.status;
      });
    }
  }, 1000);

  Promise.all([
    fetch(`${import.meta.env.BASE_URL}data/launch-sites.json`).then((r) => (r.ok ? r.json() : null)).catch(() => null),
    fetch(`${import.meta.env.BASE_URL}data/launches.json`).then((r) => (r.ok ? r.json() : null)).catch(() => null),
  ]).then(([siteData, launchData]) => {
    sites = siteData?.sites || [];
    launches = launchData?.launches || [];
    renderLists();
    drawSites();
  });

  return {
    handlePick,
    closePanel,
    selectSite: (id) => {
      const site = sites.find((s) => s.id === id);
      if (site) showSiteDetail(site);
    },
    get sites() { return sites; },
    get launches() { return launches; },
  };
}
