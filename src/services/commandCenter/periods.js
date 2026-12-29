'use strict';

/**
 * Command Center reporting periods (America/New_York calendar days).
 *
 * Every period is a half-open interval [start, end) of UTC instants, built from Eastern calendar days so "Today" and
 * "Current Month" mean the owner's business day. Each period carries a comparison period of the same LENGTH, and the
 * comparison states what it is: an incomplete month is never compared with a whole previous month. Instead the
 * comparison covers the same number of elapsed days of the previous month ("Dec 1 to Dec 15 against Nov 1 to Nov 15").
 *
 * Pure functions: `now` is always injectable so the rules are testable.
 */

const TZ = 'America/New_York';
const PRESETS = ['today', 'yesterday', 'last_7_days', 'last_30_days', 'current_month', 'previous_month', 'current_year', 'lifetime', 'custom'];
const LABELS = {
  today: 'Today', yesterday: 'Yesterday', last_7_days: 'Last 7 days', last_30_days: 'Last 30 days',
  current_month: 'Current month', previous_month: 'Previous month', current_year: 'Current year', lifetime: 'Lifetime', custom: 'Custom range',
};
const DAY_MS = 86400000;

const pad = (n) => String(n).padStart(2, '0');
const ymd = (y, m, d) => `${y}-${pad(m)}-${pad(d)}`;

/** Eastern calendar parts of an instant. */
function etParts(date) {
  const p = new Intl.DateTimeFormat('en-US', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' })
    .formatToParts(date).reduce((m, x) => { m[x.type] = x.value; return m; }, {});
  return { y: +p.year, m: +p.month, d: +p.day, hh: +p.hour, mm: +p.minute, ss: +p.second };
}

/** The UTC instant at which the Eastern calendar day y-m-d begins (DST-aware). Month/day overflow rolls over. */
function etMidnight(y, m, d) {
  const norm = new Date(Date.UTC(y, m - 1, d));          // normalise overflow (month 13, day 0 ...)
  const Y = norm.getUTCFullYear(); const M = norm.getUTCMonth() + 1; const D = norm.getUTCDate();
  for (const off of [4, 5]) {                            // EDT = UTC-4, EST = UTC-5
    const t = new Date(Date.UTC(Y, M - 1, D, off));
    const p = etParts(t);
    if (p.y === Y && p.m === M && p.d === D && p.hh === 0) return t;
  }
  return new Date(Date.UTC(Y, M - 1, D, 5));
}

const fmtDay = (date) => { const p = etParts(date); return ymd(p.y, p.m, p.d); };
function parseDay(s) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(s || ''));
  if (!m) return null;
  const y = +m[1]; const mo = +m[2]; const d = +m[3];
  const chk = new Date(Date.UTC(y, mo - 1, d));
  if (chk.getUTCFullYear() !== y || chk.getUTCMonth() !== mo - 1 || chk.getUTCDate() !== d) return null;
  return { y, m: mo, d };
}
const human = (date) => new Intl.DateTimeFormat('en-US', { timeZone: TZ, month: 'short', day: 'numeric', year: 'numeric' }).format(date);

function describe(start, end, partial) {
  // `end` is exclusive: the label shows the last included day.
  const last = new Date(end.getTime() - 1);
  const a = human(start); const b = human(last);
  return (a === b ? a : `${a} to ${b}`) + (partial ? ' (so far)' : '');
}

/** Build one period. Returns { key, label, start, end, days, partial, description, comparison }. Throws a tagged Error for bad input. */
function resolvePeriod(key = 'last_30_days', { from = null, to = null, now = new Date() } = {}) {
  if (!PRESETS.includes(key)) { const e = new Error('Unknown period: ' + key); e.code = 'BAD_PERIOD'; throw e; }
  const t = etParts(now);
  const todayStart = etMidnight(t.y, t.m, t.d);
  const tomorrowStart = etMidnight(t.y, t.m, t.d + 1);
  let start; let end; let partial = false; let comparison = null;

  if (key === 'today') {
    start = todayStart; end = new Date(Math.min(now.getTime() + 1, tomorrowStart.getTime())); partial = true;
    const yStart = etMidnight(t.y, t.m, t.d - 1);
    const elapsed = end.getTime() - start.getTime();
    comparison = { start: yStart, end: new Date(Math.min(yStart.getTime() + elapsed, todayStart.getTime())), basis: 'Yesterday up to the same time of day' };
  } else if (key === 'yesterday') {
    start = etMidnight(t.y, t.m, t.d - 1); end = todayStart;
    comparison = { start: etMidnight(t.y, t.m, t.d - 2), end: start, basis: 'The day before' };
  } else if (key === 'last_7_days' || key === 'last_30_days') {
    const n = key === 'last_7_days' ? 7 : 30;
    start = etMidnight(t.y, t.m, t.d - (n - 1)); end = tomorrowStart; partial = true;
    comparison = { start: etMidnight(t.y, t.m, t.d - (2 * n - 1)), end: start, basis: `The ${n} days before` };
  } else if (key === 'current_month') {
    start = etMidnight(t.y, t.m, 1); end = tomorrowStart; partial = true;
    const elapsedDays = t.d;
    const ps = etMidnight(t.y, t.m - 1, 1);
    const pmDays = Math.round((start.getTime() - ps.getTime()) / DAY_MS);
    const cmpDays = Math.min(elapsedDays, pmDays);
    comparison = { start: ps, end: etMidnight(t.y, t.m - 1, 1 + cmpDays), basis: `The same ${cmpDays} elapsed day${cmpDays === 1 ? '' : 's'} of the previous month`, partialComparison: cmpDays < elapsedDays };
  } else if (key === 'previous_month') {
    start = etMidnight(t.y, t.m - 1, 1); end = etMidnight(t.y, t.m, 1);
    comparison = { start: etMidnight(t.y, t.m - 2, 1), end: start, basis: 'The whole month before' };
  } else if (key === 'current_year') {
    start = etMidnight(t.y, 1, 1); end = tomorrowStart; partial = true;
    const dayOfYear = Math.round((todayStart.getTime() - start.getTime()) / DAY_MS) + 1;
    const ps = etMidnight(t.y - 1, 1, 1);
    comparison = { start: ps, end: etMidnight(t.y - 1, 1, 1 + dayOfYear), basis: `The same ${dayOfYear} elapsed days of last year` };
  } else if (key === 'lifetime') {
    start = new Date(Date.UTC(2020, 0, 1)); end = tomorrowStart; partial = true; comparison = null;
  } else {   // custom
    const a = parseDay(from); const b = parseDay(to);
    if (!a || !b) { const e = new Error('A custom range needs valid from and to dates (YYYY-MM-DD).'); e.code = 'BAD_RANGE'; throw e; }
    start = etMidnight(a.y, a.m, a.d); end = etMidnight(b.y, b.m, b.d + 1);
    if (end <= start) { const e = new Error('The end date must not be before the start date.'); e.code = 'BAD_RANGE'; throw e; }
    if (end > tomorrowStart) { end = tomorrowStart; partial = true; }
    const len = end.getTime() - start.getTime();
    comparison = { start: new Date(start.getTime() - len), end: start, basis: 'The period of the same length immediately before' };
  }

  const days = Math.max(1, Math.round((end.getTime() - start.getTime()) / DAY_MS));
  const out = { key, label: LABELS[key], start, end, days, partial, description: describe(start, end, partial), comparison: null };
  if (comparison) {
    out.comparison = { start: comparison.start, end: comparison.end, basis: comparison.basis, description: describe(comparison.start, comparison.end, false), partialComparison: !!comparison.partialComparison };
  }
  return out;
}

/** Percentage change, or null when it cannot be stated honestly (no previous value, or either side unavailable). */
function growthPct(current, previous) {
  if (current == null || previous == null) return null;
  const c = Number(current); const p = Number(previous);
  if (!Number.isFinite(c) || !Number.isFinite(p) || p === 0) return null;
  return Math.round(((c - p) / Math.abs(p)) * 1000) / 10;
}

module.exports = { PRESETS, LABELS, TZ, resolvePeriod, growthPct, etMidnight, etParts, fmtDay, parseDay };
