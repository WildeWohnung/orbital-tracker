// galaxy-data.js — the star file for the Galaxy view, and the words that go with it.
//
// The pure part: packing and unpacking public/galaxy/stars.bin, the stops you
// can fly to, and the captions.  The view itself is src/galaxy.js; the file is
// built by tools/galaxy/build-galaxy.mjs.
//
// stars.bin — little-endian:
//   bytes 0-3    "OGX1"
//   bytes 4-7    uint32   number of stars
//   bytes 8-11   float32  ln of the farthest distance, in parsecs
//   bytes 12-15  (unused)
//   then 8 bytes a star:
//     uint16  galactic longitude   0…65535  →  0…360°
//     uint16  galactic latitude    0…65535  →  −90…+90°
//     uint16  distance             0 = at the Sun; 1…65535 → ln(parsecs) from 0 to the value above
//     uint8   absolute magnitude   (M + 12) × 6       (−12 … +30.5, a sixth of a magnitude a step)
//     uint8   colour index B−V     (ci + 0.5) × 100   (−0.5 … +2.05)
//
// Eight bytes instead of sixteen halves the download (3.3 MB for 416,000 stars).
// The cost is precision: a star's direction is good to 20 arcseconds and its
// distance to one part in 7,000 — about 0.02 parsecs at the Pleiades, far finer
// than anything the view can show.  Positions are in the galactic frame: x toward
// the galactic centre, z toward the galactic north pole, the Sun at the origin.

export const LY_PER_PC = 3.26156;
const MAGIC = 'OGX1', HEADER = 16, PER_STAR = 8;
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

/** stars: [{ p: [x, y, z] parsecs, M: absolute magnitude, ci: B−V }] → ArrayBuffer */
export function encodeStars(stars) {
  let far = 1;
  for (const s of stars) far = Math.max(far, Math.hypot(s.p[0], s.p[1], s.p[2]));
  const lnMax = Math.log(far * 1.001);
  const buf = new ArrayBuffer(HEADER + stars.length * PER_STAR), dv = new DataView(buf);
  for (let k = 0; k < 4; k++) dv.setUint8(k, MAGIC.charCodeAt(k));
  dv.setUint32(4, stars.length, true);
  dv.setFloat32(8, lnMax, true);
  const scale = dv.getFloat32(8, true);                       // as the reader will see it
  stars.forEach((s, i) => {
    const o = HEADER + i * PER_STAR, d = Math.hypot(s.p[0], s.p[1], s.p[2]);
    let lon = 0, lat = 32768, dist = 0;
    if (d > 0) {
      lon = Math.round((((Math.atan2(s.p[1], s.p[0]) / (2 * Math.PI)) % 1) + 1) % 1 * 65536) % 65536;
      lat = clamp(Math.round((Math.asin(clamp(s.p[2] / d, -1, 1)) / Math.PI + 0.5) * 65535), 0, 65535);
      dist = clamp(Math.round(Math.log(Math.max(d, 1)) / scale * 65535), 1, 65535);   // nothing but the Sun is nearer than a parsec
    }
    dv.setUint16(o, lon, true); dv.setUint16(o + 2, lat, true); dv.setUint16(o + 4, dist, true);
    dv.setUint8(o + 6, clamp(Math.round((s.M + 12) * 6), 0, 255));
    dv.setUint8(o + 7, clamp(Math.round((s.ci + 0.5) * 100), 0, 255));
  });
  return buf;
}

/** ArrayBuffer → { count, pos: Float32Array(3n) parsecs, mag: Float32Array(n), ci: Float32Array(n) }.  Throws on a file that is not one. */
export function decodeStars(buf) {
  const dv = new DataView(buf);
  if (buf.byteLength < HEADER || [0, 1, 2, 3].some((k) => dv.getUint8(k) !== MAGIC.charCodeAt(k))) throw new Error('not a star file');
  const count = dv.getUint32(4, true), scale = dv.getFloat32(8, true);
  if (buf.byteLength !== HEADER + count * PER_STAR) throw new Error('the star file is cut short');
  const pos = new Float32Array(count * 3), mag = new Float32Array(count), ci = new Float32Array(count);
  for (let i = 0; i < count; i++) {
    const o = HEADER + i * PER_STAR, dist = dv.getUint16(o + 4, true);
    if (dist) {
      const lon = dv.getUint16(o, true) / 65536 * 2 * Math.PI, lat = (dv.getUint16(o + 2, true) / 65535 - 0.5) * Math.PI;
      const d = Math.exp(dist / 65535 * scale), c = Math.cos(lat);
      pos[3 * i] = d * c * Math.cos(lon); pos[3 * i + 1] = d * c * Math.sin(lon); pos[3 * i + 2] = d * Math.sin(lat);
    }
    mag[i] = dv.getUint8(o + 6) / 6 - 12;
    ci[i] = dv.getUint8(o + 7) / 100 - 0.5;
  }
  return { count, pos, mag, ci };
}

/** A B−V colour index → [r, g, b] 0…1, a little more saturated than the eye would give. */
export function tint(ci) {
  const t = 4600 * (1 / (0.92 * ci + 1.7) + 1 / (0.92 * ci + 0.62)), k = clamp(t, 1000, 40000) / 100;   // Ballesteros' formula, then a black-body tint
  let r, g, b;
  if (k <= 66) { r = 255; g = 99.47 * Math.log(k) - 161.12; b = k <= 19 ? 0 : 138.52 * Math.log(k - 10) - 305.04; }
  else { r = 329.7 * (k - 60) ** -0.1332; g = 288.12 * (k - 60) ** -0.0755; b = 255; }
  const c = [r, g, b].map((v) => clamp(v, 0, 255) / 255), m = Math.max(...c);
  return c.map((v) => 0.25 + 0.75 * (v / m) ** 1.6);
}

// ---- the stops ----
// `at` names what to fly to: a star by its name in galaxy.json, a place, or a black hole.
// `range` is how far off the camera stops, in parsecs.
export const STOPS = [
  { id: 'sun', label: 'The Sun', at: { star: 'Sun' }, range: 14 / LY_PER_PC },
  { id: 'alpha-centauri', label: 'Alpha Centauri', at: { star: 'Rigil Kentaurus' }, range: 1.1,
    caption: 'Alpha Centauri is the nearest star system. Its faint companion, Proxima, is the closest star of all.' },
  { id: 'sirius', label: 'Sirius', at: { star: 'Sirius' }, range: 1.6,
    caption: 'Sirius is the brightest star in Earth’s night sky. It’s twice the Sun’s mass and practically next door.' },
  { id: 'vega', label: 'Vega', at: { star: 'Vega' }, range: 3,
    caption: 'Vega is the star astronomers used for years as the zero point of the brightness scale.' },
  { id: 'pleiades', label: 'The Pleiades', at: { place: 'Pleiades' }, range: 28,
    caption: 'The Pleiades are a cluster of hot blue stars that formed together about 100 million years ago.' },
  { id: 'betelgeuse', label: 'Betelgeuse', at: { star: 'Betelgeuse' }, range: 30,
    caption: 'Betelgeuse is a red supergiant in Orion’s shoulder. It’s near the end of its life and will go supernova.' },
  { id: 'black-hole', label: 'Nearest black hole', at: { hole: 0 }, range: 1.2 },
];
export const stopById = (id) => STOPS.find((s) => s.id === String(id).toLowerCase()) || null;

/** The words for a black hole: h = { n, m (solar masses), days } from galaxy.json. */
export function holeCaption(h, nearest) {
  return `${h.n} is ${nearest ? 'the nearest black hole in Gaia’s new list' : 'one of the black holes in Gaia’s new list'}. It’s about ${Math.round(h.m)} times the Sun’s mass and gives off no light, so you can’t see it. Gaia found it by the wobble of the star that circles it every ${Math.round(h.days).toLocaleString('en-US')} days.`;
}

/** The caption while the view is centred on the Sun, by how far out the camera is (light-years). */
export function sunCaption(ly) {
  return ly < 1.5 ? 'That’s the Sun from out past the planets. Everything we’ve ever launched is inside that one point of light.'
    : ly < 9 ? 'These are the Sun’s nearest neighbors. Alpha Centauri is 4.3 light-years away, so the light you’d see from it left over four years ago.'
    : ly < 40 ? 'This is the local neighborhood. Sirius, Procyon, Altair and Vega are all within 25 light-years.'
    : ly < 110 ? 'You’d need a telescope to see the Sun from about 60 light-years away. Look for the ring that marks it.'
    : ly < 300 ? 'Our earliest radio broadcasts have only made it about 120 light-years. Nothing past here has heard from us yet.'
    : ly < 900 ? 'Most of the bright stars in Earth’s sky, including the Pleiades and Betelgeuse, are 300 to 900 light-years out.'
    : ly < 4500 ? 'You’re only seeing the galaxy’s brightest stars out here. The faint ones aren’t in this map.'
    : 'This patch of mapped stars is about 25,000 light-years wide. The whole galaxy is four times that.';
}

/** A distance in light-years, for reading: 0.012 · 4.3 · 446 · 12,000 */
export function fmtLy(ly) {
  const v = ly < 0.1 ? ly.toFixed(3) : ly < 10 ? ly.toFixed(1) : ly < 1000 ? Math.round(ly) : Math.round(ly / 10) * 10;
  return Number(v).toLocaleString('en-US', { minimumFractionDigits: ly < 0.1 ? 3 : ly < 10 ? 1 : 0 });
}

/** A speed in multiples of light speed, for reading; '' when too slow to be worth saying. */
export function fmtSpeed(timesC) {
  if (!(timesC > 50)) return '';
  const n = timesC >= 1e9 ? `${(timesC / 1e9).toFixed(1)} billion` : timesC >= 1e6 ? `${(timesC / 1e6).toFixed(1)} million` : Math.round(timesC).toLocaleString('en-US');
  return `moving at ${n} times the speed of light`;
}
