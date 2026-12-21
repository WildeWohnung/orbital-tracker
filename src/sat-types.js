// sat-types.js — functional satellite type filter based on GCAT purpose codes
// (about.json) with clean name-pattern fallbacks for recent launches or objects
// missing from GCAT.

export const SAT_TYPES = [
  { id: 'eo', label: 'Earth Observation', short: 'EO' },
  { id: 'comms', label: 'Communications', short: 'Comms' },
  { id: 'nav', label: 'Navigation', short: 'Nav' },
  { id: 'weather', label: 'Weather', short: 'Weather' },
  { id: 'science', label: 'Science / Stations', short: 'Science' },
  { id: 'tech', label: 'Tech / Defense', short: 'Tech/Def' },
];

const GCAT_MAP = {
  IMG: 'eo', 'IMG-R': 'eo', EOSCI: 'eo', GEOD: 'eo', CAL: 'eo',
  COM: 'comms',
  NAV: 'nav',
  MET: 'weather', 'MET-RO': 'weather',
  AST: 'science', BIO: 'science', MGRAV: 'science', PLAN: 'science', SCI: 'science', SS: 'science', EDU: 'science',
  TECH: 'tech', EW: 'tech', SIG: 'tech', TARG: 'tech', WEAPON: 'tech', INF: 'tech', RV: 'tech', MISC: 'tech',
};

const NAME_RULES = [
  [/\b(GPS|NAVSTAR|GALILEO|GLONASS|BEIDOU|QZS|MICHIBIKI|IRNSS|NAVIC)\b/, 'nav'],
  [/\b(GOES|METEOSAT|MSG-|MTG-|HIMAWARI|NOAA[- ]|METOP|FENGYUN|METEOR[- ]|ELEKTRO|SUOMI NPP|JPSS)\b/, 'weather'],
  [/\b(SENTINEL|LANDSAT|TERRA|AQUA|ICESAT|GRACE|SMAP|SWOT|NISAR|RADARSAT|TERRASAR|TANDEM|COSMO-SKYMED|FLOCK|DOVE|SKYSAT|PLEIADES|SPOT|GAOFEN|ZIYUAN|CARTOSAT|ICEYE|CAPELLA|UMBRA|BLACKSKY|WORLDVIEW|GEOEYE|KOMPSAT|ALOS|ENMAP|PRISMA)\b/, 'eo'],
  [/\b(STARLINK|ONEWEB|IRIDIUM|INTELSAT|EUTELSAT|SES-|ASTRA|INMARSAT|GLOBALSTAR|ORBCOMM|O3B|VIASAT|KUIPER|QIANFAN|GUOWANG|TDRS|YAMAL|EXPRESS|CHINASAT|JCSAT|TELSTAR|GALAXY)\b/, 'comms'],
  [/\b(ISS|TIANGONG|HUBBLE|HST|CHANDRA|FERMI|SWIFT|TESS|IXPE|XRISM|EUCLID|XMM|INTEGRAL|CHEOPS|CYGNUS|DRAGON|SOYUZ|PROGRESS|SHENZHOU|TIANZHOU|LEMUR)\b/, 'science'],
  [/\b(USA[- ]?\d+|NROL|COSMOS \d+|YAOGAN|SHIYAN|SHIJIAN|SBIRS|DSP|AEHF|WGS|MUOS|GSSAP|MENTOR|ORION|LACROSSE|SAR-LUPE|HELIOS|CSO|OPTICAL|TECH)\b/, 'tech'],
];

/**
 * Classify a satellite into one of the 6 functional type IDs ('eo', 'comms',
 * 'nav', 'weather', 'science', 'tech'), or null for debris/rocket bodies/unknown.
 */
export function classifySatType(sat, aboutRec = null) {
  if (!sat || sat.kind === 'RB' || sat.kind === 'DEB') return null;
  const purpose = Array.isArray(aboutRec) ? aboutRec[1] : (aboutRec?.purpose ?? '');
  if (typeof purpose === 'string' && purpose) {
    for (const token of purpose.split('/')) {
      const clean = token.replace(/[?*]/g, '').trim();
      if (GCAT_MAP[clean]) return GCAT_MAP[clean];
    }
  }
  const upper = String(sat.name ?? '').toUpperCase();
  for (const [re, typeId] of NAME_RULES) {
    if (re.test(upper)) return typeId;
  }
  return null;
}

export function initSatTypes({ getCatalog, isShown = () => true, onChange }) {
  const root = document.getElementById('type-filter');
  let aboutObjects = null;
  let active = null;
  const satTypeCache = new WeakMap();
  const chipEls = {};
  const counts = {};
  const shownCounts = {};

  function typeOf(sat) {
    if (satTypeCache.has(sat)) return satTypeCache.get(sat);
    const t = classifySatType(sat, aboutObjects?.[sat.norad]);
    satTypeCache.set(sat, t);
    return t;
  }

  const passes = (sat) => !active || typeOf(sat) === active;

  function build() {
    if (!root) return;
    root.innerHTML = '';
    const row = document.createElement('div');
    row.className = 'group-row';
    for (const t of SAT_TYPES) {
      const chip = document.createElement('button');
      chip.type = 'button';
      chip.className = 'group-chip type-chip';
      chip.dataset.type = t.id;
      chip.setAttribute('aria-pressed', 'false');
      chip.title = t.label;
      chip.innerHTML = `<span class="g-label"></span><span class="g-count"></span>`;
      chip.querySelector('.g-label').textContent = t.short;
      chip.addEventListener('click', () => setActive(t.id));
      row.appendChild(chip);
      chipEls[t.id] = chip;
    }
    root.appendChild(row);
  }

  function setActive(id) {
    active = active === id ? null : id;
    for (const t of SAT_TYPES) {
      const el = chipEls[t.id];
      if (!el) continue;
      const on = t.id === active;
      el.classList.toggle('active', on);
      el.setAttribute('aria-pressed', String(on));
    }
    onChange?.();
  }

  function clearCache() {
    for (const s of getCatalog()) satTypeCache.delete(s);
  }

  function recount() {
    const catalog = getCatalog();
    for (const t of SAT_TYPES) { counts[t.id] = 0; shownCounts[t.id] = 0; }
    for (const s of catalog) {
      const t = typeOf(s);
      if (t) {
        counts[t]++;
        if (isShown(s)) shownCounts[t]++;
      }
    }
    for (const t of SAT_TYPES) {
      const el = chipEls[t.id];
      if (!el) continue;
      el.querySelector('.g-count').textContent = counts[t.id] ? shownCounts[t.id].toLocaleString() : '';
      el.hidden = catalog.length > 0 && counts[t.id] === 0;
    }
    if (active && catalog.length > 0 && !counts[active]) setActive(active);
  }

  function setAbout(objects) {
    aboutObjects = objects && typeof objects === 'object' ? objects : null;
    clearCache();
    recount();
    if (active) onChange?.();
  }

  function labelFor(sat) {
    const id = typeOf(sat);
    return SAT_TYPES.find((t) => t.id === id)?.label || '';
  }

  build();
  return {
    passes,
    recount,
    setAbout,
    setActive,
    typeOf,
    labelFor,
    activeId: () => active,
  };
}
