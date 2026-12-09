// sky-frame.js — turning the galaxy's frame into the solar system's.
//
// The Gaia sky picture and the star file (public/galaxy/) are in galactic
// coordinates: x toward the galactic centre, z toward the galactic north pole.
// The System view is in the ecliptic frame of J2000 (the plane of Earth's
// orbit; src/ephemeris.js).  This is the rotation between the two, and the
// placing of the picture on a sphere.  Pure: no Cesium, no DOM.

const OBLIQUITY = 23.43928 * Math.PI / 180;
// J2000 equatorial → galactic (the IAU definition; rows are the galactic axes in equatorial coordinates)
const EQ_TO_GAL = [[-0.0548755604, -0.8734370902, -0.4838350155], [0.4941094279, -0.4448296300, 0.7469822445], [-0.8676661490, -0.1980763734, 0.4559837762]];
// J2000 equatorial → ecliptic: a turn about +X by the obliquity
const c = Math.cos(OBLIQUITY), s = Math.sin(OBLIQUITY);
const EQ_TO_ECL = [[1, 0, 0], [0, c, s], [0, -s, c]];

const mul = (A, B) => A.map((row) => [0, 1, 2].map((j) => row[0] * B[0][j] + row[1] * B[1][j] + row[2] * B[2][j]));
const transpose = (A) => [0, 1, 2].map((i) => [0, 1, 2].map((j) => A[j][i]));

/** Galactic → ecliptic, as rows. */
export const GAL_TO_ECL = mul(EQ_TO_ECL, transpose(EQ_TO_GAL));

/** Galactic → J2000 equatorial (ICRF), as rows. */
export const GAL_TO_EQ = transpose(EQ_TO_GAL);

/** A galactic vector [x, y, z] → the same vector in the ecliptic frame. */
export function galacticToEcliptic(v) {
  return GAL_TO_ECL.map((row) => row[0] * v[0] + row[1] * v[1] + row[2] * v[2]);
}

/** A galactic vector [x, y, z] → the same vector in the J2000 equatorial frame. */
export function galacticToEquatorial(v) {
  return GAL_TO_EQ.map((row) => row[0] * v[0] + row[1] * v[1] + row[2] * v[2]);
}

/**
 * The matrix that places an all-sky picture in galactic coordinates on a sphere seen from inside.
 *
 * The picture has the galactic centre in the middle and longitude growing to the LEFT, as the sky
 * looks from inside it.  Cesium wraps a texture round a sphere starting at the sphere's +x axis and
 * growing with its longitude (EllipsoidGeometry: s = longitude / 360°), which puts the middle of the
 * picture at longitude 180° and runs it the other way.  So the sphere's longitude is 180° − l: the
 * sphere is mirrored in x first, then turned into the ecliptic frame.
 * Returned as rows; `columnMajor` gives the nine numbers the way Cesium's Matrix3 wants them.
 */
export const SKY_SPHERE = mul(GAL_TO_ECL, [[-1, 0, 0], [0, 1, 0], [0, 0, 1]]);
export const columnMajor = (M) => [M[0][0], M[1][0], M[2][0], M[0][1], M[1][1], M[2][1], M[0][2], M[1][2], M[2][2]];

/** Where a point of the picture is on the sky: u, v in 0…1 from its top-left corner → a unit vector in the ecliptic frame. */
export function pictureToEcliptic(u, v) {
  const l = (0.5 - u) * 2 * Math.PI, b = (0.5 - v) * Math.PI;
  return galacticToEcliptic([Math.cos(b) * Math.cos(l), Math.cos(b) * Math.sin(l), Math.sin(b)]);
}

/**
 * How a star of apparent magnitude m is drawn against the sky, matching the Galaxy view at home:
 * b is its brightness against the faintest star drawn at full strength (magnitude 7.4).
 */
export function starLook(m) {
  const b = 10 ** (-0.4 * (m - 7.4));
  return { size: Math.max(1, Math.min(7, 0.9 * b ** 0.25)), alpha: Math.min(1, b), glow: m < 3 ? 4.2 * b ** 0.25 : 0 };
}
