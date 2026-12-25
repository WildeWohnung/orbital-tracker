// payload.js — satellite payload specifications, true 3D sensor cone /
// frustum volume rendered from exact 3D triangles synchronized on scene.preRender,
// highlighted live ground footprint, and full past-orbit ground swath.

import {
  Cartesian3, Color, Material, PolylineCollection, JulianDate, PolygonHierarchy,
  CallbackProperty, GeometryInstance, PolygonGeometry, PerInstanceColorAppearance,
  ColorGeometryInstanceAttribute, Primitive, Geometry, GeometryAttribute,
  ComponentDatatype, PrimitiveType, BoundingSphere,
} from 'cesium';
import * as satellite from 'satellite.js';
import { esc } from './esc.js';
import {
  swathHalfAngleRad,
  computeFootprintPoints,
  computePastOrbitSwathSegments,
} from './payload-math.js';

const CONE_FACETS = 12;

export function initPayload({ viewer, onFovChange }) {
  const $ = (id) => document.getElementById(id);

  // Pooled 3D sensor rays + swath border lines
  const rayLines = viewer.scene.primitives.add(new PolylineCollection());
  const swathLines = viewer.scene.primitives.add(new PolylineCollection());

  let fovPrimitive = null;
  let swathPrimitive = null;
  let footprintEntity = null;
  let footprintBorderEntity = null;

  // Live geometry cache updated in scene.preRender on the exact render timestamp
  const liveGeom = {
    groundRing: null,     // Cartesian3[] at height 1500m
    borderRing: null,     // closed Cartesian3[] at height 1800m
  };

  let payloadDb = null;
  let compiledFamilies = [];
  let activeSat = null;
  let activeSatrec = null;
  let activeRecord = null;
  let selectedInstIdx = 0;
  let fovVisible = false;
  let customFovEnabled = false;
  let customFovDeg = 25;
  let lastSwathMs = null;
  let lastRenderSimMs = null;
  let lastFovBuildWallMs = 0;
  let swathDebounceTimer = null;

  function removeFovPrimitive() {
    if (fovPrimitive) {
      viewer.scene.primitives.remove(fovPrimitive);
      fovPrimitive = null;
    }
  }

  function removeSwathPrimitive() {
    if (swathPrimitive) {
      viewer.scene.primitives.remove(swathPrimitive);
      swathPrimitive = null;
    }
    for (let k = 0; k < swathLines.length; k++) swathLines.get(k).show = false;
  }

  function removeLiveEntities() {
    if (footprintEntity) { viewer.entities.remove(footprintEntity); footprintEntity = null; }
    if (footprintBorderEntity) { viewer.entities.remove(footprintBorderEntity); footprintBorderEntity = null; }
  }

  function clearSwathDebounce() {
    if (swathDebounceTimer != null) {
      clearTimeout(swathDebounceTimer);
      swathDebounceTimer = null;
    }
  }

  function hideVisuals() {
    clearSwathDebounce();
    liveGeom.groundRing = null;
    liveGeom.borderRing = null;
    for (let k = 0; k < rayLines.length; k++) rayLines.get(k).show = false;
    removeFovPrimitive();
    removeLiveEntities();
    removeSwathPrimitive();
    lastSwathMs = null;
    lastRenderSimMs = null;
    lastFovBuildWallMs = 0;
    viewer.scene.requestRender();
  }

  function clear() {
    const wasVisible = fovVisible;
    fovVisible = false;
    customFovEnabled = false;
    activeSat = null;
    activeSatrec = null;
    activeRecord = null;
    selectedInstIdx = 0;
    hideVisuals();
    if (wasVisible) onFovChange?.(false);
    const box = $('info-payload');
    if (box) { box.hidden = true; box.innerHTML = ''; }
  }

  function matchPayload(sat) {
    if (!payloadDb || !sat) return null;
    const direct = payloadDb.byNorad?.[sat.norad];
    if (direct) return direct;
    const up = String(sat.name ?? '').toUpperCase();
    for (const fam of compiledFamilies) {
      if (fam.re.test(up)) return fam.data;
    }
    return null;
  }

  function currentInstrument() {
    if (activeRecord?.instruments?.length) {
      return activeRecord.instruments[selectedInstIdx] || activeRecord.instruments[0];
    }
    if (customFovEnabled) {
      return {
        name: 'Simulated Nadir Sensor',
        type: 'Custom Simulation',
        geometry: 'cone',
        fovDeg: customFovDeg,
      };
    }
    return null;
  }

  function ensureLiveEntities() {
    if (footprintEntity && footprintBorderEntity) return;
    removeLiveEntities();

    footprintEntity = viewer.entities.add({
      polygon: {
        hierarchy: new CallbackProperty(() => (
          liveGeom.groundRing && liveGeom.groundRing.length >= 3
            ? new PolygonHierarchy(liveGeom.groundRing)
            : undefined
        ), false),
        height: 1500,
        material: Color.fromCssColorString('#FFB454').withAlpha(0.38),
        outline: false,
      },
    });

    footprintBorderEntity = viewer.entities.add({
      polyline: {
        positions: new CallbackProperty(() => (
          liveGeom.borderRing && liveGeom.borderRing.length >= 4
            ? liveGeom.borderRing
            : undefined
        ), false),
        width: 2.5,
        material: Color.fromCssColorString('#FFD166').withAlpha(0.95),
      },
    });
  }

  function buildFovVolumePrimitive(satPosM, triangles) {
    if (!triangles.length) { removeFovPrimitive(); return; }
    const vertexCount = triangles.length * 3;
    const positions = new Float64Array(vertexCount * 3);
    for (let t = 0; t < triangles.length; t++) {
      const tri = triangles[t];
      for (let v = 0; v < 3; v++) {
        const p = tri[v];
        const base = (t * 3 + v) * 3;
        positions[base] = p.x;
        positions[base + 1] = p.y;
        positions[base + 2] = p.z;
      }
    }

    const geometry = new Geometry({
      attributes: {
        position: new GeometryAttribute({
          componentDatatype: ComponentDatatype.DOUBLE,
          componentsPerAttribute: 3,
          values: positions,
        }),
      },
      primitiveType: PrimitiveType.TRIANGLES,
      boundingSphere: BoundingSphere.fromVertices(positions),
    });

    let nextFov = null;
    try {
      nextFov = new Primitive({
        geometryInstances: new GeometryInstance({
          geometry,
          attributes: {
            color: ColorGeometryInstanceAttribute.fromColor(
              Color.fromCssColorString('#5EC8E5').withAlpha(0.22),
            ),
          },
        }),
        appearance: new PerInstanceColorAppearance({
          translucent: true,
          flat: true,
          closed: false,
          renderState: {
            cull: { enabled: false },
            depthTest: { enabled: true },
          },
        }),
        asynchronous: false,
      });
      viewer.scene.primitives.add(nextFov);
    } catch (err) {
      console.warn('fov volume primitive error', err);
      nextFov = null;
    }

    const oldFov = fovPrimitive;
    fovPrimitive = nextFov;
    if (oldFov) viewer.scene.primitives.remove(oldFov);
  }

  function updateSwath(date, halfAngle) {
    if (!activeSatrec || !fovVisible) return;
    const { segments, leftLines, rightLines } = computePastOrbitSwathSegments(
      activeSatrec, date, halfAngle, { steps: 120, segmentSteps: 8 },
    );

    const baseColor = Color.fromCssColorString('#5EC8E5');
    const instances = [];
    for (const seg of segments) {
      const flat = [];
      for (const [lon, lat] of seg.ring) flat.push(lon, lat);
      if (flat.length < 6) continue;
      const alpha = 0.14 + 0.18 * seg.progress;
      instances.push(new GeometryInstance({
        geometry: new PolygonGeometry({
          polygonHierarchy: new PolygonHierarchy(Cartesian3.fromDegreesArray(flat)),
          height: 800,
          vertexFormat: PerInstanceColorAppearance.FLAT_VERTEX_FORMAT,
        }),
        attributes: {
          color: ColorGeometryInstanceAttribute.fromColor(baseColor.withAlpha(alpha)),
        },
      }));
    }

    let nextPrimitive = null;
    if (instances.length) {
      try {
        nextPrimitive = new Primitive({
          geometryInstances: instances,
          appearance: new PerInstanceColorAppearance({
            translucent: true,
            flat: true,
            closed: false,
            renderState: {
              cull: { enabled: false },
              depthTest: { enabled: true },
            },
          }),
          asynchronous: false,
        });
        viewer.scene.primitives.add(nextPrimitive);
      } catch (err) {
        console.warn('swath primitive error', err);
        nextPrimitive = null;
      }
    }

    const oldPrimitive = swathPrimitive;
    swathPrimitive = nextPrimitive;
    if (oldPrimitive) viewer.scene.primitives.remove(oldPrimitive);

    // Draw swath border lines via pooled PolylineCollection
    const allEdges = [...leftLines, ...rightLines];
    const edgeCol = Color.fromCssColorString('#5EC8E5').withAlpha(0.65);
    while (swathLines.length < allEdges.length) {
      swathLines.add({
        positions: [],
        width: 1.4,
        show: false,
        material: Material.fromType('Color', { color: edgeCol }),
      });
    }
    for (let k = 0; k < swathLines.length; k++) {
      const line = swathLines.get(k);
      if (k < allEdges.length) {
        const flatH = [];
        for (const [lon, lat] of allEdges[k]) flatH.push(lon, lat, 1000);
        line.positions = Cartesian3.fromDegreesArrayHeights(flatH);
        line.show = true;
      } else {
        line.show = false;
      }
    }

    lastSwathMs = date.getTime();
  }

  function render3DAt(date, { force = false, skipSwath = false } = {}) {
    if (!fovVisible || !activeSatrec) { hideVisuals(); return; }
    const inst = currentInstrument();
    if (!inst) { hideVisuals(); return; }

    const simMs = date.getTime();
    if (!force && lastRenderSimMs !== null && simMs === lastRenderSimMs) return;
    lastRenderSimMs = simMs;

    const pv = satellite.propagate(activeSatrec, date);
    if (!pv?.position || !pv?.velocity) return;
    const gmst = satellite.gstime(date);
    const pEcf = satellite.eciToEcf(pv.position, gmst);
    const vEcf = satellite.eciToEcf(pv.velocity, gmst);
    const geo = satellite.eciToGeodetic(pv.position, gmst);
    const satPosM = new Cartesian3(pEcf.x * 1000, pEcf.y * 1000, pEcf.z * 1000);

    const halfAngle = swathHalfAngleRad({
      altKm: geo.height,
      swathKm: inst.swathKm,
      fovDeg: inst.fovDeg,
      minElevDeg: inst.minElevDeg,
    });

    const isFrustum = inst.geometry === 'frustum';
    const ring = computeFootprintPoints({
      posEcfM: satPosM,
      velEcfKmS: vEcf,
      halfAngleRad: halfAngle,
      geometry: isFrustum ? 'frustum' : 'cone',
      alongTrackKm: inst.alongTrackKm || 160,
      steps: 48,
    });
    if (ring.length < 4) return;

    const flat = [];
    const flatBorder = [];
    for (const [lon, lat] of ring) {
      flat.push(lon, lat);
      flatBorder.push(lon, lat, 1800);
    }
    flatBorder.push(ring[0][0], ring[0][1], 1800);

    const groundRing = Cartesian3.fromDegreesArray(flat);
    const borderRing = Cartesian3.fromDegreesArrayHeights(flatBorder);

    ensureLiveEntities();
    liveGeom.groundRing = groundRing;
    liveGeom.borderRing = borderRing;

    const camDist = Cartesian3.distance(viewer.camera.positionWC, satPosM);
    const wallNow = performance.now();
    if (force || !fovPrimitive || camDist <= 250_000 || wallNow - lastFovBuildWallMs >= 65) {
      const triangles = [];
      if (isFrustum) {
        // 24-point frustum ring: corners at 0, 6, 12, 18; edge midpoints at 3, 9, 15, 21
        const idxs = [0, 3, 6, 9, 12, 15, 18, 21];
        for (let k = 0; k < idxs.length; k++) {
          const a = borderRing[idxs[k] % groundRing.length];
          const b = borderRing[idxs[(k + 1) % idxs.length] % groundRing.length];
          triangles.push([satPosM, a, b]);
        }
      } else {
        const step = Math.floor(groundRing.length / CONE_FACETS);
        for (let k = 0; k < CONE_FACETS; k++) {
          const a = borderRing[(k * step) % groundRing.length];
          const b = borderRing[((k + 1) * step) % groundRing.length];
          triangles.push([satPosM, a, b]);
        }
      }
      buildFovVolumePrimitive(satPosM, triangles);
      lastFovBuildWallMs = wallNow;
    }

    // Edge/meridian rays in pooled PolylineCollection
    const rayIndices = isFrustum ? [0, 6, 12, 18] : [0, 6, 12, 18, 24, 30, 36, 42];
    const rayCol = Color.fromCssColorString('#9FE7FA').withAlpha(0.8);
    while (rayLines.length < rayIndices.length) {
      rayLines.add({
        positions: [],
        width: 1.5,
        show: false,
        material: Material.fromType('Color', { color: rayCol }),
      });
    }
    for (let k = 0; k < rayLines.length; k++) {
      const line = rayLines.get(k);
      if (k < rayIndices.length) {
        const pt = borderRing[rayIndices[k] % groundRing.length];
        line.positions = [satPosM, pt];
        line.show = true;
      } else {
        line.show = false;
      }
    }

    if (!skipSwath && (lastSwathMs == null || Math.abs(simMs - lastSwathMs) > 15_000)) {
      updateSwath(date, halfAngle);
    }
  }

  // Synchronize directly on scene.preRender so model, FOV triangles, rays, and
  // footprint evaluate at the exact same simulation instant (zero lag).
  viewer.scene.preRender.addEventListener(() => {
    if (!fovVisible || !activeSatrec) return;
    if (document.body.classList.contains('system-mode') || document.body.classList.contains('moon-mode')) return;
    render3DAt(JulianDate.toDate(viewer.clock.currentTime));
  });

  function renderPanel() {
    const box = $('info-payload');
    if (!box || !activeSat) return;
    if (activeSat.kind && activeSat.kind !== 'SAT') {
      box.hidden = true;
      return;
    }

    box.hidden = false;
    box.innerHTML = '';

    const head = document.createElement('div');
    head.className = 'payload-head';
    head.textContent = activeRecord ? `Payload · ${activeRecord.missionFamily}` : 'Payload & Sensor FOV';
    box.appendChild(head);

    if (activeRecord?.instruments?.length) {
      if (activeRecord.instruments.length > 1) {
        const sel = document.createElement('select');
        sel.className = 'payload-select';
        sel.setAttribute('aria-label', 'Select instrument');
        activeRecord.instruments.forEach((inst, idx) => {
          const opt = document.createElement('option');
          opt.value = String(idx);
          opt.textContent = inst.name;
          if (idx === selectedInstIdx) opt.selected = true;
          sel.appendChild(opt);
        });
        sel.addEventListener('change', () => {
          selectedInstIdx = Number(sel.value) || 0;
          clearSwathDebounce();
          lastSwathMs = null;
          lastRenderSimMs = null;
          renderPanel();
          if (fovVisible) render3DAt(JulianDate.toDate(viewer.clock.currentTime), { force: true });
        });
        box.appendChild(sel);
      }

      const inst = currentInstrument();
      const specs = document.createElement('div');
      specs.className = 'payload-specs';
      const rows = [
        ['Instrument', inst.name],
        ['Type', inst.type],
        inst.swathKm ? ['Swath width', `${inst.swathKm.toLocaleString()} km`] : null,
        inst.fovDeg ? ['Field of view', `${inst.fovDeg}°`] : null,
        inst.minElevDeg ? ['Min elevation', `${inst.minElevDeg}°`] : null,
        inst.resolution ? ['Resolution', inst.resolution] : null,
        inst.bands ? ['Spectral / RF', inst.bands] : null,
        activeRecord.source ? ['Source', activeRecord.source] : null,
      ].filter(Boolean);
      specs.innerHTML = rows.map(([k, v]) => `<div><span>${esc(k)}</span><span>${esc(v)}</span></div>`).join('');
      box.appendChild(specs);

      if (inst.notes) {
        const note = document.createElement('p');
        note.className = 'payload-note';
        note.textContent = inst.notes;
        box.appendChild(note);
      }

      const btn = document.createElement('button');
      btn.type = 'button';
      btn.id = 'payload-fov-toggle';
      btn.className = `payload-btn${fovVisible ? ' active' : ''}`;
      btn.textContent = fovVisible ? 'Hide 3D FOV & Swath' : 'Show 3D FOV & Swath';
      btn.addEventListener('click', () => {
        fovVisible = !fovVisible;
        lastSwathMs = null;
        if (fovVisible) render3DAt(JulianDate.toDate(viewer.clock.currentTime), { force: true });
        else hideVisuals();
        onFovChange?.(fovVisible);
        viewer.scene.requestRender();
        renderPanel();
      });
      box.appendChild(btn);
    } else {
      const note = document.createElement('p');
      note.className = 'payload-note';
      note.textContent = 'No verified sensor specifications in catalog for this satellite.';
      box.appendChild(note);

      const simBtn = document.createElement('button');
      simBtn.type = 'button';
      simBtn.className = `payload-btn${customFovEnabled ? ' active' : ''}`;
      simBtn.textContent = customFovEnabled ? 'Hide simulated FOV' : 'Simulate custom FOV';
      simBtn.addEventListener('click', () => {
        customFovEnabled = !customFovEnabled;
        fovVisible = customFovEnabled;
        lastSwathMs = null;
        if (fovVisible) render3DAt(JulianDate.toDate(viewer.clock.currentTime), { force: true });
        else hideVisuals();
        onFovChange?.(fovVisible);
        viewer.scene.requestRender();
        renderPanel();
      });
      box.appendChild(simBtn);

      if (customFovEnabled) {
        const row = document.createElement('label');
        row.className = 'payload-slider-row';
        row.innerHTML = `<span>FOV</span><input type="range" min="5" max="120" step="1" value="${customFovDeg}" aria-label="Simulated sensor FOV degrees" /><span id="payload-sim-deg">${customFovDeg}°</span>`;
        const slider = row.querySelector('input');
        slider.addEventListener('input', () => {
          customFovDeg = Number(slider.value) || 25;
          row.querySelector('#payload-sim-deg').textContent = `${customFovDeg}°`;
          lastSwathMs = null;
          render3DAt(JulianDate.toDate(viewer.clock.currentTime), { force: true, skipSwath: true });
          clearSwathDebounce();
          swathDebounceTimer = setTimeout(() => {
            swathDebounceTimer = null;
            if (fovVisible) render3DAt(JulianDate.toDate(viewer.clock.currentTime), { force: true });
          }, 150);
        });
        slider.addEventListener('change', () => {
          clearSwathDebounce();
          if (fovVisible) render3DAt(JulianDate.toDate(viewer.clock.currentTime), { force: true });
        });
        box.appendChild(row);
      }
    }
  }

  function show(sat, satrec) {
    clear();
    activeSat = sat;
    activeSatrec = satrec;
    activeRecord = matchPayload(sat);
    renderPanel();
  }

  fetch(`${import.meta.env.BASE_URL}data/payloads.json`)
    .then((r) => (r.ok ? r.json() : null))
    .then((data) => {
      if (!data) return;
      payloadDb = data;
      compiledFamilies = (data.families || []).map((f) => ({
        re: new RegExp(f.pattern, 'i'),
        data: f,
      }));
      if (activeSat) {
        activeRecord = matchPayload(activeSat);
        renderPanel();
      }
    })
    .catch((err) => console.warn('payloads.json unavailable', err));

  return {
    show,
    clear,
    onTick: () => {},
    get activeRecord() { return activeRecord; },
    get fovVisible() { return fovVisible; },
    isFovVisible: () => fovVisible,
  };
}
