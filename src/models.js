// models.js — which 3D model a catalog object gets, and how the propagated
// state orients it.  Pure: no viewer, no shared app state — modelFor(sat) maps a
// satellite to a glTF URI + scale, orientationFor(pos, vel) builds its attitude.

import { Cartesian3, Matrix3, Quaternion } from 'cesium';

// Base-relative so model URLs resolve under the GitHub Pages subpath (/orbital/)
// as well as at the dev-server root.
export const MODELS = `${import.meta.env.BASE_URL}models/`;

// Spacecraft with real published models (NASA science.nasa.gov,
// github.com/nasa/NASA-3D-Resources, and NASA/JPL mission portals), keyed by
// NORAD ID — exact IDs because catalog names are full of traps (SAOCOM contains
// "OCO", TERRASAR-X contains "TERRA", POLAR SCOUT YUKON contains "POLAR",
// ELARASAT MMS-1 contains "MMS").  GRACE-FO uses the JPL GRACE-FO model;
// Landsat 9 is a near-copy of Landsat 8; Sentinel-6B matches 6A; NOAA 20/21
// (JPSS-1/2) share the Suomi NPP Ball BCP-2000 bus.
// Scale maps each model's true rendered extent (accessor bounds pushed
// through the node hierarchy — see the audit in tools/import-model.mjs) to the
// spacecraft's real deployed size in meters.  Newly imported models are
// normalized at import time to true meters (scale: 1).
export const REAL_MODELS = new Map([
  [25544, { file: 'iss', scale: 1 }],
  [20580, { file: 'hubble', scale: 1 }],
  [25994, { file: 'terra', scale: 0.00035 }],
  [27424, { file: 'aqua', scale: 0.0385 }],
  [28376, { file: 'aura', scale: 1 }],
  [43613, { file: 'icesat2', scale: 1 }],
  [39084, { file: 'landsat8', scale: 1 }],
  [49260, { file: 'landsat8', scale: 1 }],
  [25682, { file: 'landsat7', scale: 1 }],
  [46984, { file: 'sentinel6', scale: 1 }],
  [66514, { file: 'sentinel6', scale: 1 }],
  [40059, { file: 'oco2', scale: 0.23 }],
  [37849, { file: 'suominpp', scale: 1 }],
  [43013, { file: 'suominpp', scale: 1 }],     // NOAA 20 (JPSS-1)
  [54234, { file: 'suominpp', scale: 1 }],     // NOAA 21 (JPSS-2)
  [28485, { file: 'swift', scale: 0.143 }],
  [33053, { file: 'fermi', scale: 0.24 }],     // FGRST (GLAST)
  [25867, { file: 'chandra', scale: 1 }],      // CXO
  [43476, { file: 'grace', scale: 1 }],
  [43477, { file: 'grace', scale: 1 }],
  [41866, { file: 'goes-r', scale: 1 }],       // GOES 16
  [43226, { file: 'goes-r', scale: 1 }],       // GOES 17
  [51850, { file: 'goes-r', scale: 1 }],       // GOES 18
  [60133, { file: 'goes-r', scale: 1 }],       // GOES 19
  [35491, { file: 'goes', scale: 1 }],         // EWS-G3 (GOES 14)
  [36411, { file: 'goes', scale: 1 }],         // EWS-G2 (GOES 15)
  [40376, { file: 'smap', scale: 1 }],
  [54754, { file: 'swot', scale: 1 }],
  [41240, { file: 'jason3', scale: 1 }],       // Jason-3
  [33105, { file: 'jason3', scale: 1 }],       // OSTM / Jason-2
  [39574, { file: 'gpm', scale: 1 }],          // GPM-CORE
  [41884, { file: 'cygnss', scale: 1 }],       // CYGFM05
  [41885, { file: 'cygnss', scale: 1 }],       // CYGFM04
  [41886, { file: 'cygnss', scale: 1 }],       // CYGFM02
  [41887, { file: 'cygnss', scale: 1 }],       // CYGFM01
  [41888, { file: 'cygnss', scale: 1 }],       // CYGFM08
  [41889, { file: 'cygnss', scale: 1 }],       // CYGFM06
  [41890, { file: 'cygnss', scale: 1 }],       // CYGFM07
  [41891, { file: 'cygnss', scale: 1 }],       // CYGFM03
  [36395, { file: 'sdo', scale: 1 }],
  [40482, { file: 'mms', scale: 1 }],          // MMS 1
  [40483, { file: 'mms', scale: 1 }],          // MMS 2
  [40484, { file: 'mms', scale: 1 }],          // MMS 3
  [40485, { file: 'mms', scale: 1 }],          // MMS 4
  [30580, { file: 'themis', scale: 1 }],       // THEMIS A
  [30581, { file: 'themis', scale: 1 }],       // THEMIS B
  [30582, { file: 'themis', scale: 1 }],       // THEMIS C
  [30797, { file: 'themis', scale: 1 }],       // THEMIS D
  [30798, { file: 'themis', scale: 1 }],       // THEMIS E
  [29479, { file: 'hinode', scale: 1 }],       // Hinode (Solar-B)
  [27651, { file: 'sorce', scale: 1 }],
  [25560, { file: 'swas', scale: 1 }],
  [23802, { file: 'polar', scale: 1 }],
  [29107, { file: 'cloudsat', scale: 1 }],
  [29108, { file: 'calipso', scale: 1 }],
  [25338, { file: 'poes', scale: 1 }],         // NOAA 15
  [28654, { file: 'poes', scale: 1 }],         // NOAA 18
  [33591, { file: 'poes', scale: 1 }],         // NOAA 19
  [33401, { file: 'ibex', scale: 1 }],
  [38752, { file: 'vanallen', scale: 1 }],     // RBSP-A
  [38753, { file: 'vanallen', scale: 1 }],     // RBSP-B
  [43435, { file: 'tess', scale: 0.11 }],      // not in 'active' today
  [50463, { file: 'jwst', scale: 0.74 }],      // not in 'active' today
]);

export function modelFor(sat) {
  const real = REAL_MODELS.get(sat.norad);
  if (real) return { uri: `${MODELS}${real.file}.glb`, scale: real.scale };
  if (/^TDRS \d/.test(sat.name)) return { uri: `${MODELS}tdrs.glb`, scale: 1 };
  if (sat.kind === 'DEB' || /\bDEB\b/.test(sat.name)) return { uri: `${MODELS}debris.glb`, scale: 1 };
  if (sat.kind === 'RB' || /\bR\/B\b/.test(sat.name)) return { uri: `${MODELS}rocketbody.glb`, scale: 1 };
  if (sat.name.startsWith('STARLINK')) return { uri: `${MODELS}starlink.glb`, scale: 1 };
  // Nav constellations (Galileo keyed off the GALILEO token, not GSAT — that
  // also names ISRO's comms birds; GPS BIIx/BIII and NAVSTAR are the same GPS).
  if (/GALILEO|NAVSTAR|GLONASS|BEIDOU/.test(sat.name) || /^GPS\b/.test(sat.name)) {
    return { uri: `${MODELS}navsat.glb`, scale: 1 };
  }
  // Sentinel EO/SAR (1/2/3/5P); Sentinel-6 has a real model and is caught above.
  if (/^SENTINEL-[1235]/.test(sat.name)) return { uri: `${MODELS}sar.glb`, scale: 1 };
  return { uri: `${MODELS}generic-sat.glb`, scale: 1 };
}

// Orientation from the propagated state: +X along velocity, +Z zenith.
const scrX = new Cartesian3(), scrY = new Cartesian3(), scrZ = new Cartesian3();
const scrM = new Matrix3(), scrQ = new Quaternion();
export function orientationFor(posEcf, velEcf) {
  Cartesian3.normalize(Cartesian3.fromElements(velEcf.x, velEcf.y, velEcf.z, scrX), scrX);
  Cartesian3.normalize(posEcf, scrZ);
  Cartesian3.normalize(Cartesian3.cross(scrZ, scrX, scrY), scrY);
  Cartesian3.cross(scrY, scrZ, scrX);
  Matrix3.fromArray([
    scrX.x, scrX.y, scrX.z,
    scrY.x, scrY.y, scrY.z,
    scrZ.x, scrZ.y, scrZ.z,
  ], 0, scrM); // column-major: columns are the model axes in world space
  return Quaternion.fromRotationMatrix(scrM, scrQ);
}
