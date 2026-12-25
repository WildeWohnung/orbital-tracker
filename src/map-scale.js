// map-scale.js — Google-Maps-style dynamic geodesic map scale bar (#map-scale)
// that updates cleanly from Cesium's camera ellipsoid picks and toggles metric/imperial on click.

import { Cartesian2, Cartographic, EllipsoidGeodesic } from 'cesium';
import { pickNiceScale } from './map-scale-math.js';

const STORAGE_KEY = 'orbital.scaleUnit';
const SAMPLE_SPAN_PX = 100;
const THROTTLE_MS = 100;

export function initMapScale({ viewer }) {
  const el = document.getElementById('map-scale');
  const labelEl = document.getElementById('map-scale-label');
  const barEl = document.getElementById('map-scale-bar');

  let unit = 'metric';
  try {
    const saved = localStorage.getItem(STORAGE_KEY);
    if (saved === 'imperial' || saved === 'metric') unit = saved;
  } catch { /* ignore */ }

  let lastUpdateMs = 0;
  let lastLabel = '';
  let lastWidth = -1;
  let lastHidden = true;
  let lastCamX = NaN;
  let lastCamY = NaN;
  let lastCamZ = NaN;
  let lastDirX = NaN;
  let lastDirY = NaN;
  let lastDirZ = NaN;

  const ptLeft = new Cartesian2();
  const ptRight = new Cartesian2();
  const geodesic = new EllipsoidGeodesic();

  function setHidden(hide) {
    if (!el || lastHidden === hide) return;
    el.hidden = hide;
    lastHidden = hide;
  }

  function sampleMetersPerPixel() {
    const canvas = viewer.scene.canvas;
    const w = canvas.clientWidth;
    const h = canvas.clientHeight;
    if (w < 160 || h < 160) return null;

    const ellipsoid = viewer.scene.globe.ellipsoid;
    const half = SAMPLE_SPAN_PX / 2;

    for (const yFrac of [0.5, 0.72]) {
      const y = h * yFrac;
      ptLeft.x = w / 2 - half;
      ptLeft.y = y;
      ptRight.x = w / 2 + half;
      ptRight.y = y;

      const p1 = viewer.camera.pickEllipsoid(ptLeft, ellipsoid);
      const p2 = viewer.camera.pickEllipsoid(ptRight, ellipsoid);
      if (!p1 || !p2) continue;

      const c1 = Cartographic.fromCartesian(p1);
      const c2 = Cartographic.fromCartesian(p2);
      geodesic.setEndPoints(c1, c2);
      const dist = geodesic.surfaceDistance;
      if (Number.isFinite(dist) && dist > 0) return dist / SAMPLE_SPAN_PX;
    }
    return null;
  }

  function update(force = false) {
    if (!el || !labelEl || !barEl) return;
    const cls = document.body.classList;
    if (
      cls.contains('system-mode')
      || cls.contains('moon-mode')
      || cls.contains('body-mode')
      || cls.contains('clip-mode')
    ) {
      setHidden(true);
      return;
    }

    const now = performance.now();
    if (!force && now - lastUpdateMs < THROTTLE_MS) return;

    const pos = viewer.camera.positionWC;
    const dir = viewer.camera.directionWC;
    if (
      !force
      && Math.abs(pos.x - lastCamX) < 1e-6
      && Math.abs(pos.y - lastCamY) < 1e-6
      && Math.abs(pos.z - lastCamZ) < 1e-6
      && Math.abs(dir.x - lastDirX) < 1e-6
      && Math.abs(dir.y - lastDirY) < 1e-6
      && Math.abs(dir.z - lastDirZ) < 1e-6
    ) {
      return;
    }
    lastUpdateMs = now;
    lastCamX = pos.x; lastCamY = pos.y; lastCamZ = pos.z;
    lastDirX = dir.x; lastDirY = dir.y; lastDirZ = dir.z;

    const mpp = sampleMetersPerPixel();
    const nice = mpp ? pickNiceScale(mpp, { unit }) : null;
    if (!nice) {
      setHidden(true);
      return;
    }

    setHidden(false);
    if (nice.label !== lastLabel) {
      labelEl.textContent = nice.label;
      lastLabel = nice.label;
    }
    if (nice.widthPx !== lastWidth) {
      barEl.style.width = `${nice.widthPx}px`;
      lastWidth = nice.widthPx;
    }
  }

  function toggleUnit() {
    unit = unit === 'metric' ? 'imperial' : 'metric';
    try { localStorage.setItem(STORAGE_KEY, unit); } catch { /* ignore */ }
    lastLabel = '';
    lastWidth = -1;
    update(true);
  }

  el?.addEventListener('click', toggleUnit);
  viewer.scene.postRender.addEventListener(() => update(false));

  return {
    get unit() { return unit; },
    toggleUnit,
    update,
  };
}
