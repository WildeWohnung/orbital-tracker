// sat-names.js — human-readable full names and search aliases for satellites
// whose NORAD catalog names are cryptic abbreviations (e.g. CXO → Chandra
// X-ray Observatory, HST → Hubble Space Telescope, CYGFM01 → CYGNSS 1).
// Pure (no DOM, no Cesium): keeps raw sat.name untouched for downstream
// classifiers while enriching display and search across the UI.

// Curated map by exact NORAD ID — available immediately on boot before
// about.json loads.
export const CURATED_NAMES = new Map([
  [25544, { full: 'International Space Station', aliases: ['ISS', 'Zarya'] }],
  [20580, { full: 'Hubble Space Telescope', aliases: ['HST'] }],
  [25867, { full: 'Chandra X-ray Observatory', aliases: ['CXO'] }],
  [33053, { full: 'Fermi Gamma-ray Space Telescope', aliases: ['FGRST', 'GLAST'] }],
  [48274, { full: 'Tiangong Space Station', aliases: ['CSS', 'Tianhe'] }],
  [28485, { full: 'Neil Gehrels Swift Observatory', aliases: ['Swift'] }],
  [36395, { full: 'Solar Dynamics Observatory', aliases: ['SDO'] }],
  [40376, { full: 'Soil Moisture Active Passive', aliases: ['SMAP'] }],
  [54754, { full: 'Surface Water and Ocean Topography', aliases: ['SWOT'] }],
  [39574, { full: 'Global Precipitation Measurement', aliases: ['GPM', 'GPM-Core'] }],
  [40059, { full: 'Orbiting Carbon Observatory 2', aliases: ['OCO-2', 'OCO 2'] }],
  [43613, { full: 'Ice, Cloud, and Land Elevation Satellite-2', aliases: ['ICESat-2'] }],
  [37849, { full: 'Suomi National Polar-orbiting Partnership', aliases: ['Suomi NPP', 'SNPP'] }],
  [43013, { full: 'NOAA-20 · Joint Polar Satellite System-1', aliases: ['JPSS-1'] }],
  [54234, { full: 'NOAA-21 · Joint Polar Satellite System-2', aliases: ['JPSS-2'] }],
  [43476, { full: 'GRACE Follow-On 1', aliases: ['GRACE-FO 1'] }],
  [43477, { full: 'GRACE Follow-On 2', aliases: ['GRACE-FO 2'] }],
  [46984, { full: 'Sentinel-6 Michael Freilich', aliases: ['Sentinel-6A', 'Jason-CS'] }],
  [66514, { full: 'Sentinel-6B', aliases: ['Jason-CS'] }],
  [42969, { full: 'Sentinel-5 Precursor', aliases: ['Sentinel-5P', 'TROPOMI'] }],
  [27651, { full: 'Solar Radiation and Climate Experiment', aliases: ['SORCE'] }],
  [25560, { full: 'Submillimeter Wave Astronomy Satellite', aliases: ['SWAS'] }],
  [38358, { full: 'Nuclear Spectroscopic Telescope Array', aliases: ['NuSTAR'] }],
  [49954, { full: 'Imaging X-ray Polarimetry Explorer', aliases: ['IXPE'] }],
  [57800, { full: 'X-Ray Imaging and Spectroscopy Mission', aliases: ['XRISM'] }],
  [58928, { full: 'Plankton, Aerosol, Cloud, ocean Ecosystem', aliases: ['PACE'] }],
  [65053, { full: 'NASA-ISRO Synthetic Aperture Radar', aliases: ['NISAR'] }],
  [25989, { full: 'XMM-Newton · X-ray Multi-Mirror Mission', aliases: ['XMM'] }],
  [44874, { full: 'Characterising Exoplanet Satellite', aliases: ['CHEOPS'] }],
  [36036, { full: 'Soil Moisture and Ocean Salinity', aliases: ['SMOS'] }],
  [33492, { full: 'Greenhouse Gases Observing Satellite', aliases: ['GOSAT', 'Ibuki'] }],
  [43672, { full: 'Greenhouse Gases Observing Satellite-2', aliases: ['GOSAT-2', 'Ibuki-2'] }],
  [39197, { full: 'Interface Region Imaging Spectrograph', aliases: ['IRIS'] }],
  [43435, { full: 'Transiting Exoplanet Survey Satellite', aliases: ['TESS'] }],
  [50463, { full: 'James Webb Space Telescope', aliases: ['JWST'] }],
  [29108, { full: 'Cloud-Aerosol Lidar and Infrared Pathfinder Satellite', aliases: ['CALIPSO'] }],
  [33401, { full: 'Interstellar Boundary Explorer', aliases: ['IBEX'] }],
  [38752, { full: 'Van Allen Probe A', aliases: ['RBSP-A'] }],
  [38753, { full: 'Van Allen Probe B', aliases: ['RBSP-B'] }],
  [25338, { full: 'NOAA-15 (POES)', aliases: ['POES'] }],
  [28654, { full: 'NOAA-18 (POES)', aliases: ['POES'] }],
  [33591, { full: 'NOAA-19 (POES)', aliases: ['POES'] }],
]);

// Numbered families with cryptic TLE designators (skipped for DEB / RB).
const CURATED_PATTERNS = [
  [/^CYGFM0?([1-8])$/i, (m) => ({ full: `CYGNSS ${m[1]}`, aliases: ['Cyclone Global Navigation Satellite System'] })],
  [/^MMS\s?([1-4])$/i, (m) => ({ full: `Magnetospheric Multiscale ${m[1]}`, aliases: ['MMS'] })],
  [/^TDRS\s+(\d+)$/i, (m) => ({ full: `Tracking and Data Relay Satellite ${m[1]}`, aliases: [`TDRS-${m[1]}`] })],
  [/^GOES\s+(\d+)$/i, (m) => ({ full: `Geostationary Operational Environmental Satellite ${m[1]}`, aliases: [`GOES-${m[1]}`] })],
  [/^EWS-G\d+\s*\(GOES\s+(\d+)\)$/i, (m) => ({ full: `Geostationary Operational Environmental Satellite ${m[1]}`, aliases: [`GOES-${m[1]}`, `GOES ${m[1]}`] })],
  [/^THEMIS\s+([A-E])$/i, (m) => ({ full: `THEMIS ${m[1]}`, aliases: ['Time History of Events and Macroscale Interactions'] })],
];

const TRAILING_DISAMBIG_RE =
  /\s*\((?:satellite|spacecraft|space telescope|orbiter|mission|observatory|constellation|module|rocket|probe|radar satellite|weather satellite|communications satellite|reconnaissance satellite)\)$/i;

const norm = (s) =>
  String(s ?? '')
    .toUpperCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^A-Z0-9]/g, '');

function isSubsequence(needle, haystack) {
  let j = 0;
  for (let i = 0; i < haystack.length && j < needle.length; i++) {
    if (haystack[i] === needle[j]) j++;
  }
  return j === needle.length;
}

/**
 * Turn an about.json Wikipedia slug into a readable title without trailing
 * generic disambiguators like "(satellite)" or "(space telescope)".
 */
export function cleanWikiTitle(slug) {
  if (!slug || typeof slug !== 'string') return '';
  return slug.replace(/_/g, ' ').replace(TRAILING_DISAMBIG_RE, '').trim();
}

/**
 * Guard against wrong Wikidata matches or trivial re-spellings: only accept a
 * Wikipedia title when it meaningfully expands or refines the TLE name.
 */
export function isWikiExpansionOf(tleName, wikiClean) {
  if (!tleName || !wikiClean) return false;
  if (/^List of\b/i.test(wikiClean)) return false;
  if (/\band\b/i.test(wikiClean) && /(?:satellite|stella)/i.test(wikiClean)) return false;

  const words = wikiClean.split(/\s+/).filter(Boolean);
  if (words.length < 2) return false;
  if (wikiClean.length <= tleName.length + 4) return false;

  const nTle = norm(tleName);
  const nWiki = norm(wikiClean);
  const nWikiNoSat = norm(wikiClean.replace(/\s+satellite$/i, ''));
  if (!nWiki || nWiki === nTle || nWikiNoSat === nTle) return false;
  if (nTle.replace(/^COSMOS/, 'KOSMOS').includes(nWiki)) return false;
  if (nTle.replace(/^EXPRESS/, 'EKSPRESS').includes(nWiki)) return false;

  // Guard 1: leading TLE abbreviation is an acronym of the Wikipedia title.
  const leadLetters = tleName
    .replace(/\([^)]*\)/g, '')
    .trim()
    .split(/[\s-]/)
    .find(Boolean)
    ?.replace(/[^A-Za-z]/g, '')
    .toUpperCase() ?? '';
  const wikiInitials = wikiClean
    .split(/[\s-]+/)
    .map((w) => w[0] || '')
    .join('')
    .toUpperCase();
  const wikiUpper = wikiClean.replace(/[^A-Za-z]/g, '').toUpperCase();

  if (leadLetters.length >= 2 && leadLetters.length <= 7) {
    if (isSubsequence(leadLetters, wikiInitials)) return true;
    if (leadLetters.length >= 4 && isSubsequence(leadLetters, wikiUpper)) {
      let hits = 0;
      for (const ch of leadLetters) {
        if (wikiInitials.includes(ch)) hits++;
      }
      if (hits >= Math.ceil(leadLetters.length * 0.6)) return true;
    }
  }

  // Guard 2: shares a distinctive non-numeric token (>= 4 chars) with TLE name.
  const tleTokens = tleName
    .toUpperCase()
    .split(/[^A-Z0-9]+/)
    .filter((t) => t.length >= 4 && !/^\d+$/.test(t));
  const wikiUpperFull = wikiClean.toUpperCase();
  return tleTokens.some((t) => wikiUpperFull.includes(t));
}

let aboutObjects = null;
let cache = new WeakMap();

/**
 * Supply decoded about.json `objects` map (NORAD -> compact record array) to
 * enable guarded Wikipedia-title fallbacks for satellites not in CURATED_NAMES.
 */
export function setAboutNames(objects) {
  aboutObjects = objects && typeof objects === 'object' ? objects : null;
  cache = new WeakMap();
}

function resolveEntry(sat) {
  if (!sat || sat.kind === 'DEB' || sat.kind === 'RB') return null;
  if (cache.has(sat)) return cache.get(sat);

  let entry = CURATED_NAMES.get(sat.norad) ?? null;
  if (!entry) {
    const rawName = String(sat.name ?? '');
    for (const [re, build] of CURATED_PATTERNS) {
      const m = rawName.match(re);
      if (m) {
        entry = build(m);
        break;
      }
    }
  }
  if (!entry && aboutObjects) {
    const rec = aboutObjects[sat.norad];
    const wiki = Array.isArray(rec) ? rec[5] : rec?.wiki;
    const clean = cleanWikiTitle(wiki);
    if (isWikiExpansionOf(sat.name, clean)) {
      entry = { full: clean };
    }
  }

  cache.set(sat, entry);
  return entry;
}

/**
 * Return the expanded full name if it adds meaningful information beyond
 * `sat.name`, or null when `sat.name` is already clear (or is DEB / RB).
 */
export function fullNameFor(sat) {
  const entry = resolveEntry(sat);
  if (!entry?.full) return null;
  return norm(entry.full) === norm(sat.name) ? null : entry.full;
}

/**
 * Return `"Full Name (TLE)"` when an expansion exists and doesn't already
 * contain `sat.name`, else `full || sat.name`.
 */
export function displayNameFor(sat) {
  const raw = String(sat?.name ?? '');
  const full = fullNameFor(sat);
  if (!full) return raw;
  return full.toUpperCase().includes(raw.toUpperCase()) ? full : `${full} (${raw})`;
}

/**
 * Search rank for `#search` (matches main.js ordering):
 *   0 = exact NORAD ID
 *   1 = numeric NORAD prefix
 *   2 = prefix on sat.name, fullName, or any alias
 *   3 = substring on sat.name, fullName, or any alias
 *   4 = numeric NORAD substring
 *  -1 = no match
 */
export function searchRankFor(sat, queryUpper, numeric = /^\d+$/.test(queryUpper)) {
  if (!sat || !queryUpper) return -1;
  const id = String(sat.norad);
  if (id === queryUpper) return 0;
  if (numeric && id.startsWith(queryUpper)) return 1;

  const entry = resolveEntry(sat);
  const candidates = [String(sat.name ?? '').toUpperCase()];
  if (entry?.full) candidates.push(entry.full.toUpperCase());
  if (entry?.aliases) {
    for (const a of entry.aliases) candidates.push(a.toUpperCase());
  }

  if (candidates.some((c) => c.startsWith(queryUpper))) return 2;
  if (candidates.some((c) => c.includes(queryUpper))) return 3;
  if (numeric && id.includes(queryUpper)) return 4;
  return -1;
}

/**
 * Return true if `sat` matches `queryUpper` by NORAD ID, catalog name,
 * expanded full name, or curated aliases (used by the Catalog browser).
 */
export function matchesQuery(sat, queryUpper) {
  if (!queryUpper) return true;
  if (String(sat?.norad ?? '').includes(queryUpper)) return true;
  return searchRankFor(sat, queryUpper, /^\d+$/.test(queryUpper)) >= 0;
}
