// imagery.js — live & recent satellite imagery browser, per-satellite preview
// panel, 3D globe draping (NASA GIBS WMTS, EUMETSAT WMS, STAC scene footprints),
// floating overlay HUD, and high-res lightbox modal.

import {
  UrlTemplateImageryProvider,
  WebMercatorTilingScheme,
  WebMapServiceImageryProvider,
  SingleTileImageryProvider,
  Rectangle,
  Credit,
  Color,
  Cartesian3,
  JulianDate,
} from 'cesium';
import * as satellite from 'satellite.js';
import { esc } from './esc.js';
import {
  IMAGERY_CATALOG,
  resolveImagerySpec,
  utcDateString,
  defaultGibsDate,
  formatRelativeAge,
  computeSubSatBbox,
  gibsWmtsUrl,
  gibsWmsPreviewUrl,
  eumetsatWmsPreviewUrl,
  noaaStarFullDiskUrl,
  stacEndpointFor,
  normalizeStacItem,
} from './imagery-sources.js';

const CACHE_TTL_MS = 10 * 60_000;

export function initImagery({
  viewer,
  getCatalog,
  selectByIndex,
  flyToSat,
  setLegendOpen,
  holdAutoFollow,
  openModal,
  closeModal,
  toast,
}) {
  const $ = (id) => document.getElementById(id);

  // 10-minute in-memory caches (never bulk-fetch STAC on boot)
  const stacCache = new Map();
  const headAgeCache = new Map();

  // Panel selection state
  let panelToken = 0;
  let activeSat = null;
  let activeSatrec = null;
  let activeSpec = null;
  let panelState = {
    dateMode: 'default',     // 'default' | 'today' | 'yesterday'
    previewScope: 'global',  // 'global' | 'nadir'
    variantIdx: 0,
    scenes: [],
    selectedSceneIdx: 0,
    loading: false,
    error: '',
  };

  // Active 3D globe overlay state (intentionally survives deselecting a sat)
  let overlayToken = 0;
  let activeOverlay = null; // { key, spec, label, sublabel, layer, footprintEntity, opacity, dateMode, variantIdx, scene }
  let overlayOpacity = 0.85;

  // Lightbox context
  let modalContext = null;

  // ------------------------------------------------------- helpers ----

  function currentDateStr(spec, mode) {
    if (spec.useDefaultDate) return 'default';
    if (mode === 'today') return utcDateString(Date.now(), 0);
    if (mode === 'yesterday') return utcDateString(Date.now(), -1);
    return defaultGibsDate(Date.now());
  }

  function effectiveDateMode(spec, mode) {
    if (spec.useDefaultDate) return 'default';
    if (mode === 'today' || mode === 'yesterday') return mode;
    return new Date().getUTCHours() < 14 ? 'yesterday' : 'today';
  }

  function currentVariant(spec, idx = 0) {
    if (!spec?.variants?.length) return null;
    return spec.variants[idx] || spec.variants[0];
  }

  function subSatCoords(satrec) {
    if (!satrec) return null;
    try {
      const date = JulianDate.toDate(viewer.clock.currentTime);
      const pv = satellite.propagate(satrec, date);
      if (!pv?.position) return null;
      const gmst = satellite.gstime(date);
      const geo = satellite.eciToGeodetic(pv.position, gmst);
      return {
        lat: satellite.degreesLat(geo.latitude),
        lon: satellite.degreesLong(geo.longitude),
      };
    } catch {
      return null;
    }
  }

  function previewUrlForSpec(spec, state, size = 'panel') {
    const large = size === 'modal';
    if (spec.kind === 'noaa-goes') {
      return noaaStarFullDiskUrl(spec.noaaCode, large ? 1808 : 678);
    }
    if (spec.kind === 'eumetsat-wms') {
      const v = currentVariant(spec, state.variantIdx);
      const dim = large ? 1200 : 640;
      return eumetsatWmsPreviewUrl(v.layer, spec.bbox, dim, dim);
    }
    if (spec.kind === 'gibs-geo') {
      const v = currentVariant(spec, state.variantIdx);
      const dim = large ? 1024 : 600;
      return gibsWmsPreviewUrl(v.layer, 'default', spec.wmsBbox, dim, dim, v.wmsFormat || 'image/png');
    }
    if (spec.kind === 'gibs-daily') {
      const dateStr = currentDateStr(spec, state.dateMode);
      if (state.previewScope === 'nadir' && activeSatrec) {
        const pos = subSatCoords(activeSatrec);
        if (pos) {
          const bbox = computeSubSatBbox(pos.lat, pos.lon, 35);
          const dim = large ? 1024 : 560;
          return gibsWmsPreviewUrl(spec.gibsLayer, dateStr, bbox, dim, dim, 'image/jpeg');
        }
      }
      return gibsWmsPreviewUrl(
        spec.gibsLayer,
        dateStr,
        [-78, -180, 78, 180],
        large ? 1280 : 640,
        large ? 640 : 320,
        'image/jpeg',
      );
    }
    if (spec.kind === 'stac') {
      const scene = state.scenes[state.selectedSceneIdx];
      return scene ? (large ? scene.fullUrl : scene.previewUrl) : '';
    }
    return '';
  }

  function overlayKeyFor(spec, opts = {}) {
    if (spec.kind === 'stac' && opts.scene) return `${spec.id}:scene:${opts.scene.id}`;
    if (spec.kind === 'stac' && spec.globeOverlay) return `${spec.id}:globe`;
    const vIdx = opts.variantIdx ?? 0;
    return `${spec.id}:v${vIdx}`;
  }

  function isOverlayActive(key) {
    return activeOverlay?.key === key;
  }

  function isSpecGlobed(spec) {
    if (!activeOverlay) return false;
    return activeOverlay.spec.id === spec.id;
  }

  // --------------------------------------------------- network fetches ----

  async function fetchNoaaFreshness(url) {
    const cached = headAgeCache.get(url);
    if (cached && Date.now() - cached.ts < CACHE_TTL_MS) return cached.lastModifiedMs;
    try {
      const res = await fetch(url, { method: 'HEAD', signal: AbortSignal.timeout(8000) });
      if (!res.ok) return null;
      const lm = res.headers.get('last-modified');
      const ms = lm ? Date.parse(lm) : NaN;
      if (!Number.isFinite(ms)) return null;
      headAgeCache.set(url, { ts: Date.now(), lastModifiedMs: ms });
      return ms;
    } catch {
      return null;
    }
  }

  async function queryStac(spec, withCloudFilter) {
    const endpoint = stacEndpointFor(spec.stacProvider);
    if (!endpoint) throw new Error('Unknown STAC provider');

    const body = {
      collections: [spec.collection],
      limit: 4,
      sortby: [{ field: 'properties.datetime', direction: 'desc' }],
    };

    if (spec.stacProvider === 'cdse-s1' || spec.stacProvider === 'cdse-s3') {
      body.filter = { op: '=', args: [{ property: 'platform' }, spec.platform] };
      body['filter-lang'] = 'cql2-json';
    } else {
      const query = { platform: { eq: spec.platform } };
      if (withCloudFilter && Number.isFinite(spec.maxCloud)) {
        query['eo:cloud_cover'] = { lte: spec.maxCloud };
      }
      body.query = query;
    }

    const res = await fetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(12_000),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    const features = Array.isArray(data?.features) ? data.features : [];
    return features.map((f) => normalizeStacItem(f, spec.stacProvider)).filter(Boolean);
  }

  async function fetchRecentScenes(spec, force = false) {
    const key = `${spec.id}:${spec.platform}`;
    const cached = stacCache.get(key);
    if (!force && cached && Date.now() - cached.ts < CACHE_TTL_MS) {
      return cached.items;
    }

    const useCloud = Number.isFinite(spec.maxCloud);
    let items = await queryStac(spec, useCloud);
    if (useCloud && items.length === 0) {
      items = await queryStac(spec, false);
    }
    stacCache.set(key, { ts: Date.now(), items });
    return items;
  }

  // ------------------------------------------------- 3D globe overlays ----

  function clearGlobeOverlay() {
    overlayToken++;
    if (activeOverlay?.layer) {
      try { viewer.imageryLayers.remove(activeOverlay.layer, true); } catch { /* ignore */ }
    }
    if (activeOverlay?.footprintEntity) {
      try { viewer.entities.remove(activeOverlay.footprintEntity); } catch { /* ignore */ }
    }
    activeOverlay = null;
    updateHud();
    syncBrowserActiveButtons();
    if (activeSpec) renderPanel();
  }

  function buildFootprintEntity(bbox) {
    const [west, south, east, north] = bbox;
    const h = 1500;
    return viewer.entities.add({
      polyline: {
        positions: Cartesian3.fromDegreesArrayHeights([
          west, south, h,
          east, south, h,
          east, north, h,
          west, north, h,
          west, south, h,
        ]),
        width: 2.5,
        material: Color.fromCssColorString('#5EC8E5').withAlpha(0.95),
      },
    });
  }

  async function applyGlobeOverlay(spec, opts = {}) {
    const myToken = ++overlayToken;
    const key = overlayKeyFor(spec, opts);
    const variantIdx = opts.variantIdx ?? 0;
    const dateMode = opts.dateMode || effectiveDateMode(spec, 'default');
    const scene = opts.scene || null;

    let provider = null;
    let label = spec.label;
    let sublabel = spec.cadence;
    let footprintEntity = null;

    try {
      if (spec.kind === 'noaa-goes') {
        const url = gibsWmtsUrl(spec.gibsLayer, 'default', spec.matrixSet, spec.ext);
        provider = new UrlTemplateImageryProvider({
          url,
          tilingScheme: new WebMercatorTilingScheme(),
          maximumLevel: spec.maxLevel,
          credit: new Credit(spec.attribution),
        });
        sublabel = `${spec.sensorShort} · Live`;
      } else if (spec.kind === 'gibs-geo') {
        const v = currentVariant(spec, variantIdx);
        const url = gibsWmtsUrl(v.layer, 'default', v.matrixSet, v.ext);
        provider = new UrlTemplateImageryProvider({
          url,
          tilingScheme: new WebMercatorTilingScheme(),
          maximumLevel: v.maxLevel,
          credit: new Credit(spec.attribution),
        });
        sublabel = `${v.label} · Live`;
      } else if (spec.kind === 'gibs-daily') {
        const dateStr = currentDateStr(spec, dateMode);
        const url = gibsWmtsUrl(spec.gibsLayer, dateStr, spec.matrixSet, spec.ext);
        provider = new UrlTemplateImageryProvider({
          url,
          tilingScheme: new WebMercatorTilingScheme(),
          maximumLevel: spec.maxLevel,
          credit: new Credit(spec.attribution),
        });
        sublabel = dateStr === 'default' ? 'Latest Mosaic' : `Mosaic · ${dateStr}`;
      } else if (spec.kind === 'eumetsat-wms') {
        const v = currentVariant(spec, variantIdx);
        provider = new WebMapServiceImageryProvider({
          url: 'https://view.eumetsat.int/geoserver/wms',
          layers: v.layer,
          parameters: {
            transparent: 'true',
            format: 'image/png',
          },
          credit: new Credit(spec.attribution),
        });
        sublabel = `${v.label} · Live`;
      } else if (spec.kind === 'stac' && scene) {
        const [west, south, east, north] = scene.bbox;
        const rect = Rectangle.fromDegrees(west, south, east, north);
        provider = await SingleTileImageryProvider.fromUrl(scene.previewUrl, {
          rectangle: rect,
          credit: new Credit(spec.attribution),
        });
        if (myToken !== overlayToken) return;
        label = `${spec.label}`;
        const dtStr = scene.datetime ? scene.datetime.slice(0, 16).replace('T', ' ') + 'Z' : '';
        sublabel = dtStr ? `Scene · ${dtStr}` : 'Recent Scene';
      } else if (spec.kind === 'stac' && spec.globeOverlay?.type === 'eumetsat-wms') {
        provider = new WebMapServiceImageryProvider({
          url: 'https://view.eumetsat.int/geoserver/wms',
          layers: spec.globeOverlay.layer,
          parameters: {
            transparent: 'true',
            format: 'image/png',
          },
          credit: new Credit(spec.globeOverlay.attribution),
        });
        label = spec.globeOverlay.label || spec.label;
        sublabel = 'Daily Global OLCI';
      } else {
        return;
      }

      if (myToken !== overlayToken) return;

      const nextLayer = viewer.imageryLayers.addImageryProvider(provider);
      nextLayer.alpha = overlayOpacity;

      if (activeOverlay?.layer) {
        try { viewer.imageryLayers.remove(activeOverlay.layer, true); } catch { /* ignore */ }
      }
      if (activeOverlay?.footprintEntity) {
        try { viewer.entities.remove(activeOverlay.footprintEntity); } catch { /* ignore */ }
      }

      if (spec.kind === 'stac' && scene) {
        footprintEntity = buildFootprintEntity(scene.bbox);
        const [west, south, east, north] = scene.bbox;
        const padLon = Math.max(2.0, (east - west) * 1.4);
        const padLat = Math.max(2.0, (north - south) * 1.4);
        const flyRect = Rectangle.fromDegrees(
          Math.max(-180, west - padLon),
          Math.max(-85, south - padLat),
          Math.min(180, east + padLon),
          Math.min(85, north + padLat),
        );
        holdAutoFollow?.(3500);
        viewer.camera.flyTo({ destination: flyRect, duration: 1.4 });
      }

      activeOverlay = {
        key,
        spec,
        label,
        sublabel,
        layer: nextLayer,
        footprintEntity,
        opacity: overlayOpacity,
        dateMode,
        variantIdx,
        scene,
      };
      updateHud();
      syncBrowserActiveButtons();
      if (activeSpec) renderPanel();
    } catch (err) {
      if (myToken === overlayToken) {
        console.warn('imagery overlay failed', err);
        toast?.(`Couldn’t drape ${spec.label} imagery on globe`, 4000);
      }
    }
  }

  function toggleOverlay(spec, opts = {}) {
    const key = overlayKeyFor(spec, opts);
    if (isOverlayActive(key)) {
      clearGlobeOverlay();
    } else {
      applyGlobeOverlay(spec, opts);
    }
  }

  // ---------------------------------------------------------- HUD bar ----

  function updateHud() {
    const hud = $('imagery-hud');
    if (!hud) return;
    if (!activeOverlay) {
      hud.hidden = true;
      hud.innerHTML = '';
      return;
    }

    hud.hidden = false;
    hud.innerHTML = '';

    const info = document.createElement('div');
    info.className = 'im-hud-info';
    const title = document.createElement('span');
    title.className = 'im-hud-title';
    title.textContent = `📷 ${activeOverlay.label}`;
    const sub = document.createElement('span');
    sub.className = 'im-hud-sub';
    sub.textContent = activeOverlay.sublabel;
    info.append(title, sub);
    hud.appendChild(info);

    if (activeOverlay.spec.supportsDateToggle) {
      const dates = document.createElement('div');
      dates.className = 'im-hud-dates';
      for (const m of ['today', 'yesterday']) {
        const b = document.createElement('button');
        b.type = 'button';
        b.className = `im-pill${activeOverlay.dateMode === m ? ' active' : ''}`;
        b.textContent = m === 'today' ? 'Today' : 'Yesterday';
        b.addEventListener('click', () => {
          panelState.dateMode = m;
          applyGlobeOverlay(activeOverlay.spec, { dateMode: m, variantIdx: activeOverlay.variantIdx });
        });
        dates.appendChild(b);
      }
      hud.appendChild(dates);
    }

    const opWrap = document.createElement('label');
    opWrap.className = 'im-hud-opacity';
    opWrap.title = 'Overlay opacity';
    const opLabel = document.createElement('span');
    opLabel.textContent = 'Opacity';
    const slider = document.createElement('input');
    slider.type = 'range';
    slider.min = '0.3';
    slider.max = '1';
    slider.step = '0.05';
    slider.value = String(overlayOpacity);
    slider.setAttribute('aria-label', 'Satellite imagery overlay opacity');
    slider.addEventListener('input', () => {
      overlayOpacity = Number(slider.value) || 0.85;
      if (activeOverlay?.layer) activeOverlay.layer.alpha = overlayOpacity;
      if (activeOverlay) activeOverlay.opacity = overlayOpacity;
    });
    opWrap.append(opLabel, slider);
    hud.appendChild(opWrap);

    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'im-hud-close';
    closeBtn.setAttribute('aria-label', 'Remove satellite imagery overlay');
    closeBtn.textContent = '✕';
    closeBtn.addEventListener('click', clearGlobeOverlay);
    hud.appendChild(closeBtn);
  }

  // ------------------------------------------------------- lightbox modal ----

  function openLightbox() {
    const modal = $('imagery-modal');
    if (!modal || !activeSpec) return;

    const url = previewUrlForSpec(activeSpec, panelState, 'modal');
    if (!url) return;

    modalContext = {
      spec: activeSpec,
      dateMode: panelState.dateMode,
      variantIdx: panelState.variantIdx,
      scene: panelState.scenes[panelState.selectedSceneIdx] || null,
    };

    const titleEl = $('imagery-modal-title');
    const imgEl = $('imagery-modal-img');
    const metaEl = $('imagery-modal-meta');
    const creditEl = $('imagery-modal-credit');
    const linkEl = $('imagery-modal-open');
    const drapeBtn = $('imagery-modal-drape');

    titleEl.textContent = `${activeSpec.label} · ${activeSpec.sensorShort}`;
    imgEl.src = url;
    imgEl.alt = `Most recent satellite picture from ${activeSpec.label}`;

    if (activeSpec.kind === 'stac' && modalContext.scene) {
      const s = modalContext.scene;
      const parts = [
        s.datetime ? s.datetime.replace('T', ' ').slice(0, 19) + ' UTC' : '',
        formatRelativeAge(s.datetime),
        s.cloudCover != null ? `${Math.round(s.cloudCover)}% cloud` : '',
        `${s.centerLat}°, ${s.centerLon}°`,
      ].filter(Boolean);
      metaEl.textContent = parts.join(' · ');
    } else if (activeSpec.kind === 'gibs-daily') {
      const dateStr = currentDateStr(activeSpec, panelState.dateMode);
      metaEl.textContent = `${dateStr === 'default' ? 'Latest global mosaic' : `Mosaic date: ${dateStr}`} · ${panelState.previewScope === 'nadir' ? 'Sub-satellite region' : 'Global view'}`;
    } else {
      const v = currentVariant(activeSpec, panelState.variantIdx);
      metaEl.textContent = `${v ? v.label + ' · ' : ''}${activeSpec.description}`;
    }

    creditEl.textContent = `Source: ${activeSpec.attribution}`;
    linkEl.href = url;

    const key = overlayKeyFor(activeSpec, modalContext);
    const canDrape = activeSpec.kind !== 'stac' || !!modalContext.scene || !!activeSpec.globeOverlay;
    drapeBtn.hidden = !canDrape;
    drapeBtn.textContent = isOverlayActive(key)
      ? 'Remove from 3D Globe'
      : (activeSpec.kind === 'stac' && modalContext.scene ? 'Fly & drape on globe' : 'Drape on 3D Globe');
    drapeBtn.classList.toggle('active', isOverlayActive(key));

    openModal?.(modal, $('imagery-modal-close'));
  }

  $('imagery-modal-close')?.addEventListener('click', () => {
    const modal = $('imagery-modal');
    if (modal) closeModal?.(modal);
  });
  $('imagery-modal')?.addEventListener('click', (e) => {
    const modal = $('imagery-modal');
    if (e.target === modal) closeModal?.(modal);
  });
  $('imagery-modal-drape')?.addEventListener('click', () => {
    if (!modalContext) return;
    const modal = $('imagery-modal');
    const key = overlayKeyFor(modalContext.spec, modalContext);
    const already = isOverlayActive(key);
    toggleOverlay(modalContext.spec, modalContext);
    if (!already && modal) closeModal?.(modal);
  });

  // ------------------------------------------------ per-satellite panel ----

  function clearPanel() {
    panelToken++;
    activeSat = null;
    activeSatrec = null;
    activeSpec = null;
    const box = $('info-imagery');
    if (box) {
      box.hidden = true;
      box.innerHTML = '';
    }
  }

  function renderPreviewBlock(container, spec, url, altText, onRetry) {
    const wrap = document.createElement('div');
    wrap.className = 'imagery-preview-wrap';

    const status = document.createElement('div');
    status.className = 'imagery-preview-status';
    status.textContent = 'Loading latest image…';
    wrap.appendChild(status);

    const img = document.createElement('img');
    img.className = 'imagery-preview';
    img.crossOrigin = 'anonymous';
    img.alt = altText;
    img.loading = 'eager';
    img.addEventListener('load', () => {
      status.hidden = true;
      img.classList.add('loaded');
    });
    img.addEventListener('error', () => {
      status.hidden = false;
      status.innerHTML = '';
      const msg = document.createElement('span');
      msg.textContent = 'Preview unavailable right now.';
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'imagery-retry-btn';
      btn.textContent = 'Retry';
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        onRetry?.();
      });
      status.append(msg, btn);
    });
    img.addEventListener('click', () => {
      if (img.naturalWidth > 0) openLightbox();
    });
    img.src = url;
    wrap.appendChild(img);

    const hint = document.createElement('span');
    hint.className = 'imagery-zoom-hint';
    hint.textContent = '⤢';
    hint.setAttribute('aria-hidden', 'true');
    wrap.appendChild(hint);

    container.appendChild(wrap);
  }

  function renderPanel() {
    const box = $('info-imagery');
    if (!box || !activeSpec) return;

    box.hidden = false;
    box.innerHTML = '';

    const spec = activeSpec;
    const header = document.createElement('div');
    header.className = 'imagery-head';

    const title = document.createElement('span');
    title.textContent = `Latest Imagery · ${spec.sensorShort}`;

    const pill = document.createElement('span');
    pill.id = 'imagery-fresh-pill';
    pill.className = 'imagery-pill';
    pill.textContent = spec.cadence;
    header.append(title, pill);
    box.appendChild(header);

    // Variant pills (Himawari Visible/IR, Meteosat GeoColor/TrueColor)
    if (spec.variants?.length > 1) {
      const row = document.createElement('div');
      row.className = 'imagery-pills';
      spec.variants.forEach((v, idx) => {
        const b = document.createElement('button');
        b.type = 'button';
        b.className = `im-pill${panelState.variantIdx === idx ? ' active' : ''}`;
        b.textContent = v.label;
        b.addEventListener('click', () => {
          panelState.variantIdx = idx;
          if (isSpecGlobed(spec)) {
            applyGlobeOverlay(spec, { variantIdx: idx, dateMode: panelState.dateMode });
          } else {
            renderPanel();
          }
        });
        row.appendChild(b);
      });
      box.appendChild(row);
    }

    // Daily mosaic date & preview scope pills
    if (spec.kind === 'gibs-daily') {
      const controls = document.createElement('div');
      controls.className = 'imagery-pills';

      if (spec.supportsDateToggle) {
        const effMode = effectiveDateMode(spec, panelState.dateMode);
        for (const m of ['today', 'yesterday']) {
          const b = document.createElement('button');
          b.type = 'button';
          b.className = `im-pill${effMode === m ? ' active' : ''}`;
          b.textContent = m === 'today' ? 'Today' : 'Yesterday';
          b.addEventListener('click', () => {
            panelState.dateMode = m;
            if (isSpecGlobed(spec)) {
              applyGlobeOverlay(spec, { dateMode: m });
            } else {
              renderPanel();
            }
          });
          controls.appendChild(b);
        }
      }

      for (const sc of ['global', 'nadir']) {
        const b = document.createElement('button');
        b.type = 'button';
        b.className = `im-pill${panelState.previewScope === sc ? ' active' : ''}`;
        b.textContent = sc === 'global' ? 'Global' : 'Under sat';
        b.addEventListener('click', () => {
          panelState.previewScope = sc;
          renderPanel();
        });
        controls.appendChild(b);
      }
      box.appendChild(controls);

      const dStr = currentDateStr(spec, panelState.dateMode);
      pill.textContent = dStr === 'default' ? 'Latest' : dStr;
    }

    // Mode-specific preview & actions
    if (spec.kind === 'stac') {
      if (panelState.loading) {
        const loading = document.createElement('div');
        loading.className = 'imagery-note';
        loading.textContent = 'Fetching latest scene captures…';
        box.appendChild(loading);
      } else if (panelState.error) {
        const errBox = document.createElement('div');
        errBox.className = 'imagery-error';
        errBox.textContent = `Could not reach ${spec.attribution} (${panelState.error}). `;
        const retry = document.createElement('button');
        retry.type = 'button';
        retry.className = 'imagery-retry-btn';
        retry.textContent = 'Retry';
        retry.addEventListener('click', () => loadStacForPanel(true));
        errBox.appendChild(retry);
        box.appendChild(errBox);
      } else if (!panelState.scenes.length) {
        const empty = document.createElement('div');
        empty.className = 'imagery-note';
        empty.textContent = 'No recent scene previews returned right now.';
        box.appendChild(empty);
      } else {
        const scene = panelState.scenes[panelState.selectedSceneIdx] || panelState.scenes[0];
        const age = formatRelativeAge(scene.datetime);
        if (age) pill.textContent = age;

        renderPreviewBlock(
          box,
          spec,
          scene.previewUrl,
          `Recent capture from ${spec.label}`,
          () => loadStacForPanel(true),
        );

        const meta = document.createElement('div');
        meta.className = 'imagery-scene-meta';
        const dt = scene.datetime ? `${scene.datetime.slice(0, 16).replace('T', ' ')} UTC` : 'Recent';
        const cloud = scene.cloudCover != null ? ` · ${Math.round(scene.cloudCover)}% cloud` : '';
        meta.textContent = `${dt}${cloud} · ${scene.centerLat}°, ${scene.centerLon}°`;
        box.appendChild(meta);

        if (panelState.scenes.length > 1) {
          const strip = document.createElement('div');
          strip.className = 'imagery-thumbs';
          panelState.scenes.forEach((sc, idx) => {
            const btn = document.createElement('button');
            btn.type = 'button';
            btn.className = `imagery-thumb-btn${idx === panelState.selectedSceneIdx ? ' active' : ''}`;
            btn.title = `${sc.datetime.slice(0, 16).replace('T', ' ')} UTC`;
            const im = document.createElement('img');
            im.crossOrigin = 'anonymous';
            im.src = sc.previewUrl;
            im.alt = `Scene ${idx + 1}`;
            im.loading = 'lazy';
            btn.appendChild(im);
            btn.addEventListener('click', () => {
              panelState.selectedSceneIdx = idx;
              renderPanel();
            });
            strip.appendChild(btn);
          });
          box.appendChild(strip);
        }

        const actions = document.createElement('div');
        actions.className = 'imagery-actions';

        const sceneKey = overlayKeyFor(spec, { scene });
        const drapeBtn = document.createElement('button');
        drapeBtn.type = 'button';
        drapeBtn.className = `payload-btn imagery-drape-btn${isOverlayActive(sceneKey) ? ' active' : ''}`;
        drapeBtn.textContent = isOverlayActive(sceneKey) ? 'Remove from Globe' : 'Fly & drape on globe';
        drapeBtn.addEventListener('click', () => toggleOverlay(spec, { scene }));

        const fullBtn = document.createElement('button');
        fullBtn.type = 'button';
        fullBtn.className = 'imagery-full-btn';
        fullBtn.textContent = 'Full ⤢';
        fullBtn.title = 'Open full-resolution preview';
        fullBtn.addEventListener('click', openLightbox);

        actions.append(drapeBtn, fullBtn);
        box.appendChild(actions);
      }

      if (spec.globeOverlay) {
        const gKey = `${spec.id}:globe`;
        const olciBtn = document.createElement('button');
        olciBtn.type = 'button';
        olciBtn.className = `payload-btn imagery-secondary-btn${isOverlayActive(gKey) ? ' active' : ''}`;
        olciBtn.textContent = isOverlayActive(gKey) ? 'Remove Daily OLCI Globe' : 'Drape Daily OLCI Globe';
        olciBtn.addEventListener('click', () => toggleOverlay(spec, {}));
        box.appendChild(olciBtn);
      }
    } else {
      const url = previewUrlForSpec(spec, panelState, 'panel');
      renderPreviewBlock(
        box,
        spec,
        url,
        `Most recent picture from ${spec.label}`,
        () => renderPanel(),
      );

      if (spec.kind === 'noaa-goes') {
        const tokenSnapshot = panelToken;
        fetchNoaaFreshness(url).then((ms) => {
          if (tokenSnapshot !== panelToken || !ms) return;
          const p = $('imagery-fresh-pill');
          const rel = formatRelativeAge(ms);
          if (p && rel) p.textContent = `Live · ${rel}`;
        });
      }

      const actions = document.createElement('div');
      actions.className = 'imagery-actions';

      const opts = {
        dateMode: effectiveDateMode(spec, panelState.dateMode),
        variantIdx: panelState.variantIdx,
      };
      const key = overlayKeyFor(spec, opts);
      const drapeBtn = document.createElement('button');
      drapeBtn.type = 'button';
      drapeBtn.className = `payload-btn imagery-drape-btn${isOverlayActive(key) ? ' active' : ''}`;
      drapeBtn.textContent = isOverlayActive(key) ? 'Remove from 3D Globe' : 'Drape on 3D Globe';
      drapeBtn.addEventListener('click', () => toggleOverlay(spec, opts));

      const fullBtn = document.createElement('button');
      fullBtn.type = 'button';
      fullBtn.className = 'imagery-full-btn';
      fullBtn.textContent = 'Full ⤢';
      fullBtn.title = 'Open full-resolution view';
      fullBtn.addEventListener('click', openLightbox);

      actions.append(drapeBtn, fullBtn);
      box.appendChild(actions);
    }

    const credit = document.createElement('div');
    credit.className = 'imagery-credit';
    credit.textContent = `${spec.description} Source: ${spec.attribution}.`;
    box.appendChild(credit);
  }

  async function loadStacForPanel(force = false) {
    if (!activeSpec || activeSpec.kind !== 'stac') return;
    const myToken = panelToken;
    panelState.loading = true;
    panelState.error = '';
    renderPanel();
    try {
      const items = await fetchRecentScenes(activeSpec, force);
      if (myToken !== panelToken) return;
      panelState.loading = false;
      panelState.scenes = items;
      panelState.selectedSceneIdx = 0;
      renderPanel();
    } catch (err) {
      if (myToken !== panelToken) return;
      panelState.loading = false;
      panelState.error = err?.message || 'network error';
      renderPanel();
    }
  }

  function show(sat, satrec) {
    clearPanel();
    const spec = resolveImagerySpec(sat);
    if (!spec) return;

    activeSat = sat;
    activeSatrec = satrec;
    activeSpec = spec;
    panelState = {
      dateMode: effectiveDateMode(spec, 'default'),
      previewScope: 'global',
      variantIdx: activeOverlay?.spec.id === spec.id ? (activeOverlay.variantIdx ?? 0) : 0,
      scenes: [],
      selectedSceneIdx: 0,
      loading: false,
      error: '',
    };

    if (spec.kind === 'stac') {
      loadStacForPanel(false);
    } else {
      renderPanel();
    }
  }

  // ----------------------------------------- left panel imagery browser ----

  const browserGlobeButtons = new Map();

  function syncBrowserActiveButtons() {
    for (const [specId, btn] of browserGlobeButtons) {
      const active = activeOverlay?.spec.id === specId;
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-pressed', String(active));
    }
  }

  function findCatalogMatch(spec, catalog) {
    for (const n of spec.norads) {
      const idx = catalog.findIndex((s) => Number(s.norad) === Number(n) && s.kind !== 'RB' && s.kind !== 'DEB');
      if (idx >= 0) return idx;
    }
    const re = new RegExp(spec.pattern, 'i');
    return catalog.findIndex((s) => s.kind !== 'RB' && s.kind !== 'DEB' && re.test(String(s.name || '')));
  }

  function refreshList() {
    const listEl = $('imagery-list');
    const countEl = $('imagery-count');
    if (!listEl) return;

    const catalog = getCatalog?.() || [];
    listEl.innerHTML = '';
    browserGlobeButtons.clear();

    const groups = [
      { title: 'Live Weather · ~10 min', items: IMAGERY_CATALOG.geo },
      { title: 'Daily Global · MODIS / VIIRS', items: IMAGERY_CATALOG.daily },
      { title: 'High-Res Scenes · Sentinel / Landsat', items: IMAGERY_CATALOG.scenes },
    ];

    let availableCount = 0;
    for (const grp of groups) {
      const matched = grp.items
        .map((spec) => ({ spec, idx: findCatalogMatch(spec, catalog) }))
        .filter((x) => x.idx >= 0);

      if (!matched.length) continue;
      availableCount += matched.length;

      const subhead = document.createElement('div');
      subhead.className = 'imagery-subhead';
      subhead.textContent = grp.title;
      listEl.appendChild(subhead);

      for (const { spec, idx } of matched) {
        const sat = catalog[idx];
        const row = document.createElement('div');
        row.className = 'imagery-browser-row';

        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'sub-item-btn imagery-sat-btn';
        btn.innerHTML = `<span class="im-row-name">${esc(spec.label)}</span><span class="im-row-tag">${esc(spec.cadence)}</span>`;
        btn.title = `Select ${sat.name} (NORAD ${sat.norad}) and view latest imagery`;
        btn.addEventListener('click', () => {
          selectByIndex?.(idx);
          flyToSat?.(idx);
          if (window.matchMedia?.('(max-width: 760px)').matches) {
            setLegendOpen?.(false);
          }
        });
        row.appendChild(btn);

        if (spec.kind !== 'stac' || spec.globeOverlay) {
          const globeBtn = document.createElement('button');
          globeBtn.type = 'button';
          globeBtn.className = 'im-globe-btn';
          globeBtn.textContent = '🌍';
          globeBtn.title = `Toggle ${spec.label} imagery on 3D globe`;
          globeBtn.setAttribute('aria-label', `Toggle ${spec.label} imagery on 3D globe`);
          const isOn = activeOverlay?.spec.id === spec.id;
          globeBtn.classList.toggle('active', isOn);
          globeBtn.setAttribute('aria-pressed', String(isOn));
          globeBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            if (activeOverlay?.spec.id === spec.id) {
              clearGlobeOverlay();
            } else {
              applyGlobeOverlay(spec, { dateMode: effectiveDateMode(spec, 'default'), variantIdx: 0 });
            }
          });
          browserGlobeButtons.set(spec.id, globeBtn);
          row.appendChild(globeBtn);
        }

        listEl.appendChild(row);
      }
    }

    if (countEl) countEl.textContent = availableCount ? String(availableCount) : '—';
  }

  function onCatalogSwap() {
    refreshList();
  }

  refreshList();

  return {
    show,
    clearPanel,
    onCatalogSwap,
    clearGlobeOverlay,
    toggleOverlay,
    get activeOverlay() { return activeOverlay; },
    get activeSpec() { return activeSpec; },
  };
}
