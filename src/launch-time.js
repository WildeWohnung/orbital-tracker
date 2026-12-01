// launch-time.js — pure formatting and classification helpers for Launch Library 2 timestamps.

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

function isDayPrecision(launch) {
  const prec = String(launch?.netPrecision || '').toUpperCase();
  const precName = String(launch?.netPrecisionName || '');
  return prec === 'DAY' || prec === 'D' || /\bday\b/i.test(precName);
}

/**
 * Return true when a launch only has a coarse month/quarter/half-year/year placeholder
 * timestamp (e.g. LL2 ending a TBD window at 2026-12-31T00:00:00Z).
 */
export function isCoarseTbdLaunch(launch) {
  if (!launch) return false;
  const prec = String(launch.netPrecision || '').toUpperCase();
  const precName = String(launch.netPrecisionName || '');
  if (/^(M|MONTH|Q[1-4]|QUARTER|HY[12]|HALF|Y|YEAR)$/.test(prec)) return true;
  if (/\b(month|quarter|half|year)\b/i.test(precName)) return true;

  if (!prec && !precName && String(launch.status || '').toUpperCase() === 'TBD'
      && typeof launch.net === 'string' && launch.net.endsWith('T00:00:00Z')) {
    const t = Date.parse(launch.net);
    if (Number.isFinite(t)) {
      const d = new Date(t);
      const lastDay = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate();
      if (d.getUTCDate() === lastDay) return true;
    }
  }
  return false;
}

/** Return true when a launch has already happened based on outcome status or NET timestamp. */
export function isPastLaunch(launch, nowMs = Date.now()) {
  if (!launch) return false;
  const st = `${launch.statusName || ''} ${launch.status || ''}`;
  if (/\bsuccess\b|\bfailure\b|\bpartial\b/i.test(st)) return true;
  const t = Date.parse(launch.net);
  if (!Number.isFinite(t)) return false;

  if (isCoarseTbdLaunch(launch)) {
    const ld = new Date(t);
    const nd = new Date(nowMs);
    const ly = ld.getUTCFullYear();
    const ny = nd.getUTCFullYear();
    if (ly !== ny) return ly < ny;
    return ld.getUTCMonth() < nd.getUTCMonth();
  }
  return t < nowMs - 60_000;
}

/** Format an exact launch NET timestamp as a live T− / T+ countdown clock. */
export function formatCountdown(isoNet, nowMs = Date.now()) {
  if (!isoNet) return '';
  const target = Date.parse(isoNet);
  if (!Number.isFinite(target)) return '';
  const diff = target - nowMs;
  const abs = Math.abs(diff);
  const d = Math.floor(abs / 86_400_000);
  const h = Math.floor((abs % 86_400_000) / 3_600_000);
  const m = Math.floor((abs % 3_600_000) / 60_000);
  const s = Math.floor((abs % 60_000) / 1000);
  const pad = (n) => String(n).padStart(2, '0');
  const clock = d > 0 ? `${d}d ${pad(h)}:${pad(m)}:${pad(s)}` : `${pad(h)}:${pad(m)}:${pad(s)}`;
  return diff >= 0 ? `T− ${clock}` : `T+ ${clock}`;
}

/** Format a compact date/countdown badge suitable for launch list rows. */
export function formatLaunchTag(launch, nowMs = Date.now()) {
  if (!launch) return '';
  const t = Date.parse(launch.net);
  if (!Number.isFinite(t)) return launch.status || '';

  const d = new Date(t);
  const year = d.getUTCFullYear();
  const month = d.getUTCMonth();
  const day = d.getUTCDate();
  const prec = String(launch.netPrecision || '').toUpperCase();
  const precName = String(launch.netPrecisionName || '');

  if (isCoarseTbdLaunch(launch)) {
    if (/^Q[1-4]$/.test(prec)) return `NET ${prec} ${year}`;
    const qMatch = precName.match(/quarter\s*([1-4])/i);
    if (prec === 'QUARTER' || qMatch) {
      const q = qMatch ? qMatch[1] : Math.floor(month / 3) + 1;
      return `NET Q${q} ${year}`;
    }
    if (/^HY[12]$/.test(prec)) return `NET H${prec[2]} ${year}`;
    if (prec === 'HALF' || /\bhalf\b/i.test(precName)) {
      return `NET H${month < 6 ? 1 : 2} ${year}`;
    }
    if (prec === 'Y' || prec === 'YEAR' || /\byear\b/i.test(precName)) {
      return `NET ${year}`;
    }
    return `NET ${MONTHS[month]} ${year}`;
  }

  if (isDayPrecision(launch)) {
    return `NET ${MONTHS[month]} ${day}, ${year}`;
  }

  return formatCountdown(launch.net, nowMs) || launch.status || '';
}

/** Format the detail-panel countdown/NET banner for a selected launch. */
export function formatLaunchBanner(launch, nowMs = Date.now()) {
  if (!launch?.net) return '';
  const t = Date.parse(launch.net);
  if (!Number.isFinite(t)) return '';

  if (isCoarseTbdLaunch(launch)) {
    return `${formatLaunchTag(launch, nowMs)} · TBD (no exact launch date yet)`;
  }
  if (isDayPrecision(launch)) {
    return `${formatLaunchTag(launch, nowMs)} · Exact launch time TBD`;
  }
  const cd = formatCountdown(launch.net, nowMs);
  return cd ? `${cd} · ${new Date(t).toUTCString().replace('GMT', 'UTC')}` : '';
}
