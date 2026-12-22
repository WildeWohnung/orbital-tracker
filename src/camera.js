// camera.js — centralized Earth-viewer camera controller.
// All Earth-scene flights, tracking locks/releases, and Cesium input handler
// cleanup flow through here so trackedEntity transforms and camera flights
// never fight each other.

import {
  Cartesian3,
  Cartographic,
  ConstantProperty,
  JulianDate,
  Matrix4,
  Rectangle,
  ScreenSpaceEventType,
  TrackingReferenceFrame,
  Transforms,
  Math as CesiumMath,
} from 'cesium';
import * as satellite from 'satellite.js';
import { flySeconds } from './motion.js';
import {
  MIN_ZOOM_GROUND_M,
  MIN_ZOOM_FOLLOW_M,
  EARTH_MAX_ZOOM_M,
  EARTH_OVERVIEW_ALT_M,
  SAT_FOLLOW_DEFAULT_OFFSET,
  computeSatStandoffRange,
  computeEarthReturnCoords,
  predictFlightArrivalMs,
} from './camera-math.js';

const NADIR_ORIENTATION = { heading: 0, pitch: -Math.PI / 2, roll: 0 };

export function initCameraController({ viewer, onReleaseFollow } = {}) {
  // Remove Cesium's built-in click/double-click entity-tracking handlers so
  // Cesium never mutates viewer.trackedEntity behind the app's state machine.
  viewer.cesiumWidget.screenSpaceEventHandler.removeInputAction(ScreenSpaceEventType.LEFT_DOUBLE_CLICK);
  viewer.cesiumWidget.screenSpaceEventHandler.removeInputAction(ScreenSpaceEventType.LEFT_CLICK);

  const ctrl = viewer.scene.screenSpaceCameraController;
  ctrl.minimumZoomDistance = MIN_ZOOM_GROUND_M;
  ctrl.maximumZoomDistance = EARTH_MAX_ZOOM_M;
  // Tall mobile viewports feel sluggish at Cesium's default zoomFactor (5.0),
  // because pinch delta is normalized against canvas height.
  const isTouchPrimary = typeof window !== 'undefined' && Boolean(window.matchMedia?.('(pointer: coarse)').matches);
  ctrl.zoomFactor = isTouchPrimary ? 9.0 : 5.0;
  ctrl.inertiaZoom = isTouchPrimary ? 0.85 : 0.8;

  let flightToken = 0;
  let autoFollowHoldUntil = 0;
  let approachingFollow = false;

  function holdAutoFollow(ms) {
    autoFollowHoldUntil = Math.max(autoFollowHoldUntil, Date.now() + ms);
  }

  function isAutoFollowHeld() {
    return Date.now() < autoFollowHoldUntil;
  }

  function propagateEcfAt(satrec, date) {
    if (!satrec) return null;
    const pv = satellite.propagate(satrec, date);
    if (!pv?.position) return null;
    const ecf = satellite.eciToEcf(pv.position, satellite.gstime(date));
    return new Cartesian3(ecf.x * 1000, ecf.y * 1000, ecf.z * 1000);
  }

  function computeLocalEnuOffset(entity) {
    const pos = entity?.position?.getValue?.(viewer.clock.currentTime);
    if (!pos) return new Cartesian3(...SAT_FOLLOW_DEFAULT_OFFSET);
    const enu = Transforms.eastNorthUpToFixedFrame(pos);
    const invEnu = Matrix4.inverseTransformation(enu, new Matrix4());
    const local = Matrix4.multiplyByPoint(invEnu, viewer.camera.positionWC, new Cartesian3());
    const dist = Cartesian3.magnitude(local);
    if (Number.isFinite(dist) && dist >= MIN_ZOOM_FOLLOW_M && dist <= 500_000) {
      return local;
    }
    return new Cartesian3(...SAT_FOLLOW_DEFAULT_OFFSET);
  }

  function stopTracking({ levelHorizon = false, notify = true } = {}) {
    const wasFollowing = !!viewer.trackedEntity || approachingFollow;
    approachingFollow = false;
    flightToken++;
    viewer.camera.cancelFlight();

    const camPosBefore = Cartesian3.clone(viewer.camera.positionWC, new Cartesian3());

    if (viewer.trackedEntity) {
      viewer.trackedEntity = undefined;
    }
    viewer.camera.lookAtTransform(Matrix4.IDENTITY);
    ctrl.minimumZoomDistance = MIN_ZOOM_GROUND_M;
    ctrl.maximumZoomDistance = EARTH_MAX_ZOOM_M;

    if (notify) onReleaseFollow?.();

    if (levelHorizon && wasFollowing) {
      const carto = Cartographic.fromCartesian(camPosBefore);
      const target = carto
        ? computeEarthReturnCoords(
          CesiumMath.toDegrees(carto.longitude),
          CesiumMath.toDegrees(carto.latitude),
          EARTH_OVERVIEW_ALT_M,
        )
        : computeEarthReturnCoords(0, 0, EARTH_OVERVIEW_ALT_M);
      const dest = Cartesian3.fromDegrees(target.lon, target.lat, target.altM);
      const myToken = ++flightToken;
      const dur = flySeconds(0.9);
      holdAutoFollow(2500);
      viewer.camera.flyTo({
        destination: dest,
        orientation: NADIR_ORIENTATION,
        duration: dur,
        endTransform: Matrix4.IDENTITY,
        complete: () => { if (myToken === flightToken) { /* settled */ } },
      });
    }
  }

  function flyTo({ destination, orientation, duration = 1.4, holdMs, complete, cancel } = {}) {
    if (!destination) return;
    stopTracking({ levelHorizon: false, notify: true });
    const myToken = ++flightToken;
    const dur = flySeconds(duration);
    holdAutoFollow(holdMs ?? Math.max(3000, dur * 1000 + 1500));
    viewer.camera.flyTo({
      destination,
      orientation: orientation ?? NADIR_ORIENTATION,
      duration: dur,
      endTransform: Matrix4.IDENTITY,
      complete: () => { if (myToken === flightToken) complete?.(); },
      cancel: () => { if (myToken === flightToken) cancel?.(); },
    });
  }

  function flyHome(duration = 1.2) {
    stopTracking({ levelHorizon: false, notify: true });
    flightToken++;
    const dur = flySeconds(duration);
    holdAutoFollow(Math.max(2500, dur * 1000 + 1000));
    viewer.camera.flyHome(dur);
  }

  function flyOut(km, duration = 1.5) {
    const from = viewer.camera.positionWC;
    const dir = Cartesian3.magnitude(from) > 1
      ? Cartesian3.normalize(from, new Cartesian3())
      : new Cartesian3(1, 0, 0);
    const dest = Cartesian3.multiplyByScalar(dir, km * 1000, new Cartesian3());
    flyTo({
      destination: dest,
      duration,
      holdMs: Math.max(2500, flySeconds(duration) * 1000 + 1000),
    });
  }

  function flyToRectangle(box, { duration = 1.4, holdMs = 5000 } = {}) {
    if (!box) return;
    const rect = Rectangle.fromDegrees(box.west, box.south, box.east, box.north);
    flyTo({
      destination: rect,
      orientation: NADIR_ORIENTATION,
      duration,
      holdMs,
    });
  }

  function flyToSatellite(satrec, { duration = 1.4 } = {}) {
    if (!satrec) return;
    const dur = flySeconds(duration);
    const nowMs = JulianDate.toDate(viewer.clock.currentTime).getTime();
    const arrivalMs = predictFlightArrivalMs(
      nowMs,
      dur,
      viewer.clock.multiplier,
      viewer.clock.shouldAnimate,
    );
    const pos = propagateEcfAt(satrec, new Date(arrivalMs)) ?? propagateEcfAt(satrec, new Date(nowMs));
    if (!pos) return;
    const mag = Cartesian3.magnitude(pos);
    const range = computeSatStandoffRange(mag);
    const dest = Cartesian3.multiplyByScalar(
      Cartesian3.normalize(pos, new Cartesian3()),
      mag + range,
      new Cartesian3(),
    );
    flyTo({
      destination: dest,
      orientation: NADIR_ORIENTATION,
      duration,
      holdMs: Math.max(3000, dur * 1000 + 1500),
    });
  }

  function followEntity(entity, { satrec = null, preserveView = false, smooth = true, isShowpiece = false } = {}) {
    if (!entity) return;

    if (isShowpiece) {
      stopTracking({ levelHorizon: false, notify: true });
      ctrl.maximumZoomDistance = Number.POSITIVE_INFINITY;
      holdAutoFollow(8000);
      viewer.trackedEntity = entity;
      return;
    }

    const preservedOffset = preserveView ? computeLocalEnuOffset(entity) : null;
    stopTracking({ levelHorizon: false, notify: false });
    entity.trackingReferenceFrame = TrackingReferenceFrame.ENU;

    const lockNow = (offsetVec) => {
      entity.viewFrom = new ConstantProperty(offsetVec);
      ctrl.minimumZoomDistance = MIN_ZOOM_FOLLOW_M;
      ctrl.maximumZoomDistance = EARTH_MAX_ZOOM_M;
      viewer.trackedEntity = entity;
    };

    if (preserveView) {
      lockNow(preservedOffset ?? new Cartesian3(...SAT_FOLLOW_DEFAULT_OFFSET));
      return;
    }

    const nowMs = JulianDate.toDate(viewer.clock.currentTime).getTime();
    const curPos = entity.position?.getValue?.(viewer.clock.currentTime);
    const dur = flySeconds(1.2);
    const canSmooth = smooth && satrec && dur > 0 && Math.abs(viewer.clock.multiplier) <= 60;

    if (canSmooth && (!curPos || Cartesian3.distance(viewer.camera.positionWC, curPos) > 15_000)) {
      const arrivalMs = predictFlightArrivalMs(
        nowMs,
        dur,
        viewer.clock.multiplier,
        viewer.clock.shouldAnimate,
      );
      const targetPos = propagateEcfAt(satrec, new Date(arrivalMs)) ?? curPos;
      if (targetPos) {
        const defaultOff = new Cartesian3(...SAT_FOLLOW_DEFAULT_OFFSET);
        const enu = Transforms.eastNorthUpToFixedFrame(targetPos);
        const dest = Matrix4.multiplyByPoint(enu, defaultOff, new Cartesian3());
        const dir = Cartesian3.normalize(Cartesian3.subtract(targetPos, dest, new Cartesian3()), new Cartesian3());
        const zenith = Cartesian3.normalize(targetPos, new Cartesian3());
        const right = Cartesian3.normalize(Cartesian3.cross(dir, zenith, new Cartesian3()), new Cartesian3());
        const up = Cartesian3.normalize(Cartesian3.cross(right, dir, new Cartesian3()), new Cartesian3());

        const myToken = ++flightToken;
        approachingFollow = true;
        holdAutoFollow(dur * 1000 + 2500);
        viewer.camera.flyTo({
          destination: dest,
          orientation: { direction: dir, up },
          duration: dur,
          endTransform: Matrix4.IDENTITY,
          complete: () => {
            if (myToken === flightToken) {
              approachingFollow = false;
              lockNow(defaultOff);
            }
          },
          cancel: () => {
            if (myToken === flightToken) {
              approachingFollow = false;
              onReleaseFollow?.();
            }
          },
        });
        return;
      }
    }

    const off = (curPos && Cartesian3.distance(viewer.camera.positionWC, curPos) <= 15_000)
      ? computeLocalEnuOffset(entity)
      : new Cartesian3(...SAT_FOLLOW_DEFAULT_OFFSET);
    lockNow(off);
  }

  return {
    stopTracking,
    flyTo,
    flyHome,
    flyOut,
    flyToRectangle,
    flyToSatellite,
    followEntity,
    holdAutoFollow,
    isAutoFollowHeld,
    get isTracking() { return !!viewer.trackedEntity; },
    // Export CesiumMath ref check avoided if unused; keep module tidy.
    _deg: CesiumMath.toDegrees,
  };
}
