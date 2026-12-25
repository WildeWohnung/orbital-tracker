// power-mode.js — pure Battery Saver configuration and gating helpers (no Cesium imports).

export const POWER_STORAGE_KEY = 'orbital.batterySaver';

export const POWER_PROFILES = {
  normal: {
    propagateMs: 600,
    coverageMs: 3000,
    clockUiMs: 500,
    targetFrameRate: undefined,
    msaaSamples: 2,
    maximumScreenSpaceError: 2,
    resolutionScale: 1,
    disableBlur: false,
    disableAtmosphere: false,
    beltMinSimDays: 0.05,
    beltWallThrottleMs: 120,
  },
  saver: {
    propagateMs: 2500,
    coverageMs: 10000,
    clockUiMs: 1000,
    targetFrameRate: 30,
    msaaSamples: 1,
    maximumScreenSpaceError: 3.5,
    resolutionScale: 0.85,
    disableBlur: true,
    disableAtmosphere: true,
    beltMinSimDays: 0.25,
    beltWallThrottleMs: 500,
  },
};

/** Parse a persisted localStorage preference for Battery Saver mode. */
export function parseBatterySaverPref(raw) {
  return raw === '1' || raw === 'true';
}

/** Return the active power profile settings for the given Battery Saver state. */
export function getPowerProfile(batterySaver) {
  return batterySaver ? POWER_PROFILES.saver : POWER_PROFILES.normal;
}

/** Return true when the Earth viewer should render every animation frame continuously. */
export function shouldEarthRenderContinuously({
  batterySaver,
  selected,
  following,
  trackingEntity,
  clipPlaying,
  payloadFov,
} = {}) {
  return Boolean(
    clipPlaying
    || following
    || trackingEntity
    || payloadFov
    || (selected && !batterySaver),
  );
}

/** Return true when a propagator tick needs positions for the entire catalog (not just visible dots). */
export function shouldPropagateFullCatalog({
  conjunctionsOn,
  coverageOn,
  groundStationSelected,
  skyChartVisible,
} = {}) {
  return Boolean(
    conjunctionsOn
    || coverageOn
    || groundStationSelected
    || skyChartVisible,
  );
}

/** Return true when a heliocentric Kepler point-cloud should recompute its positions. */
export function shouldRecomputeKeplerBelt({
  force,
  lastWallMs,
  nowMs,
  lastSimDays,
  simDays,
  wallThrottleMs,
  minSimDays,
} = {}) {
  if (force || lastWallMs < 0 || lastSimDays == null) return true;
  return (nowMs - lastWallMs >= wallThrottleMs) && (Math.abs(simDays - lastSimDays) >= minSimDays);
}
