// groups.js — focus the swarm on a single "group": a constellation (matched by
// name) or an operator / nation (matched by SATCAT owner code).  It plugs into
// the same refreshVisibility() pipeline as the orbit-regime toggles and the
// launch timeline, so a group composes with them (Starlink + LEO-only, etc.).

// Constellations by name prefix/token.  Names are upper-cased catalog names.
// `elev` is the elevation mask the coverage overlay uses for "in view": the
// navigation constellations are usable down to a ~10° receiver mask, while the
// comms constellations serve user terminals above ~25°.
const CONSTELLATIONS = [
  { id: 'starlink', label: 'Starlink', test: (n) => n.startsWith('STARLINK') },
  { id: 'oneweb', label: 'OneWeb', test: (n) => n.startsWith('ONEWEB') },
  { id: 'iridium', label: 'Iridium', test: (n) => n.startsWith('IRIDIUM') },
  { id: 'planet', label: 'Planet', test: (n) => n.startsWith('FLOCK') || n.startsWith('SKYSAT') },
  { id: 'spire', label: 'Spire', test: (n) => n.startsWith('LEMUR') },
  { id: 'gps', label: 'GPS', elev: 10, test: (n) => /\bNAVSTAR\b/.test(n) || /^GPS\b/.test(n) },
  { id: 'galileo', label: 'Galileo', elev: 10, test: (n) => /\bGALILEO\b/.test(n) },
  { id: 'glonass', label: 'GLONASS', elev: 10, test: (n) => /\bGLONASS\b/.test(n) },
  { id: 'beidou', label: 'BeiDou', elev: 10, test: (n) => /\bBEIDOU\b/.test(n) },
];

// Operators / nations by SATCAT owner code (sat.meta.owner).  A few are unions
// (ESA member states; India's ISRO vs IND).
const OWNERS = [
  { id: 'us', label: '🇺🇸 USA', codes: ['US'] },
  { id: 'prc', label: '🇨🇳 China', codes: ['PRC'] },
  { id: 'cis', label: '🇷🇺 Russia', codes: ['CIS'] },
  { id: 'esa', label: '🇪🇺 Europe', codes: ['ESA', 'FR', 'GER', 'IT', 'SPN', 'UK', 'FIN', 'EUME', 'EUTE', 'LUXE', 'NETH', 'BEL', 'NOR', 'SWED'] },
  { id: 'ind', label: '🇮🇳 India', codes: ['IND', 'ISRO'] },
  { id: 'jpn', label: '🇯🇵 Japan', codes: ['JPN'] },
];

// Recently launched: anything whose SATCAT launch date is within the last RECENT_DAYS.
// Freshly catalogued objects with no SATCAT entry yet have no date and are not counted.
export const RECENT_DAYS = 30;
const DAY_MS = 86_400_000;
export const recentCutoff = (now = Date.now()) => new Date(now - RECENT_DAYS * DAY_MS).toISOString().slice(0, 10);
let recentSince = recentCutoff();   // renewed by every tally, so a long-open tab keeps up
const isRecent = (s) => { const d = s.meta?.launchDate; return !!d && d >= recentSince; };

const GROUPS = [
  ...CONSTELLATIONS.map((g) => ({ ...g, kind: 'con', match: (s) => g.test(s.name.toUpperCase()) })),
  ...OWNERS.map((g) => { const set = new Set(g.codes); return { ...g, kind: 'own', match: (s) => set.has(s.meta?.owner) }; }),
  { id: 'recent', label: `Last ${RECENT_DAYS} days`, kind: 'new', match: isRecent },
];

/**
 * How many objects each group has: `all` in the whole catalog, and `shown`
 * among the kinds ticked in the legend.  The chip's number is `shown`, so it
 * matches the dots that appear when the chip is clicked (with only working
 * satellites ticked, "USA" does not count American debris).  `all` decides
 * whether the chip is offered at all.  `now` fixes the clock for the
 * "recently launched" window (tests).
 */
export function tallyGroups(catalog, isShown = () => true, now = Date.now()) {
  recentSince = recentCutoff(now);
  const all = Object.fromEntries(GROUPS.map((g) => [g.id, 0]));
  const shown = { ...all };
  for (const s of catalog) {
    const on = isShown(s);
    for (const g of GROUPS) if (g.match(s)) { all[g.id]++; if (on) shown[g.id]++; }
  }
  return { all, shown };
}

export function initGroups({ getCatalog, onChange, isShown }) {
  const $ = (id) => document.getElementById(id);
  const byId = Object.fromEntries(GROUPS.map((g) => [g.id, g]));
  let active = null;

  const passes = (sat) => !active || (byId[active] ? byId[active].match(sat) : true);

  const root = $('group-filter');
  let counts = {};     // every member in the catalog, whatever the legend shows
  const chipEls = {};

  function build() {
    root.innerHTML = '';
    const section = (title, items) => {
      const h = document.createElement('div');
      h.className = 'group-sub'; h.textContent = title;
      root.appendChild(h);
      const row = document.createElement('div');
      row.className = 'group-row';
      for (const g of items) {
        const chip = document.createElement('button');
        chip.type = 'button'; chip.className = 'group-chip'; chip.dataset.id = g.id;
        chip.setAttribute('aria-pressed', 'false');
        chip.innerHTML = `<span class="g-label"></span><span class="g-count"></span>`;
        chip.querySelector('.g-label').textContent = g.label;
        chip.addEventListener('click', () => setActive(g.id));
        row.appendChild(chip);
        chipEls[g.id] = chip;
      }
      root.appendChild(row);
    };
    section('Constellations', GROUPS.filter((g) => g.kind === 'con'));
    section('Operators', GROUPS.filter((g) => g.kind === 'own'));
    section('Recently launched', GROUPS.filter((g) => g.kind === 'new'));
  }

  function setActive(id) {
    active = active === id ? null : id;
    for (const g of GROUPS) {
      const on = g.id === active;
      chipEls[g.id].classList.toggle('active', on);
      chipEls[g.id].setAttribute('aria-pressed', String(on));
    }
    onChange();
  }

  // Tally each group's membership (33k × ~15 tests) when the catalog changes or
  // a legend row is ticked, and hide chips for groups with nothing in today's
  // catalog so the panel stays honest.
  function recount() {
    const tally = tallyGroups(getCatalog(), isShown);
    counts = tally.all;
    for (const g of GROUPS) {
      const el = chipEls[g.id]; if (!el) continue;
      el.querySelector('.g-count').textContent = counts[g.id] ? tally.shown[g.id].toLocaleString() : '';
      el.hidden = counts[g.id] === 0;
    }
    // If the active group vanished from the catalog, drop the filter.
    if (active && !counts[active]) setActive(active);
  }

  build();
  return {
    passes, setActive, recount,
    activeId: () => active,
    activeGroup: () => (active ? byId[active] : null),   // { id, label, match, elev? } for the coverage overlay
    has: (id) => !!byId[id],
  };
}
