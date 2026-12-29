'use strict';

/**
 * Daily aggregate snapshots, so history is preserved even if source rows later change. Stores only counts and totals, one
 * row per (date, metric, scope). Safe to run repeatedly: a day is written once and left alone unless force is set.
 */

const db = require('../../db');
const metrics = require('./metricsService');
const periods = require('./periods');

const KEYS_SKIP = new Set();

async function captureDay({ now = new Date(), force = false, runner = db } = {}) {
  const t = periods.etParts(now);
  const date = `${t.y}-${String(t.m).padStart(2, '0')}-${String(t.d).padStart(2, '0')}`;
  const have = (await runner.query(`SELECT count(*)::int n FROM cc_metric_snapshots WHERE snapshot_date = $1`, [date])).rows[0].n;
  if (have && !force) return { date, skipped: 'already captured', written: 0 };
  const o = await metrics.overview({ period: 'lifetime', now, runner });
  let written = 0;
  for (const m of (o.metrics || [])) {
    const key = m && m.key;
    if (!key || KEYS_SKIP.has(key) || !m || m.status === 'unavailable' || typeof m.value !== 'number') continue;
    await runner.query(`INSERT INTO cc_metric_snapshots (snapshot_date, metric_key, scope, value_numeric, meta) VALUES ($1,$2,'lifetime',$3,'{}'::jsonb)
      ON CONFLICT (snapshot_date, metric_key, scope) DO UPDATE SET value_numeric = EXCLUDED.value_numeric, captured_at = now()`, [date, key, m.value]);
    written++;
  }
  return { date, written };
}

async function history({ key, days = 90, runner = db } = {}) {
  const n = Math.min(730, Math.max(1, Number(days) || 90));
  return (await runner.query(`SELECT snapshot_date AS date, value_numeric AS value FROM cc_metric_snapshots WHERE metric_key = $1 AND scope = 'lifetime' AND snapshot_date >= (now() - ($2 || ' days')::interval)::date ORDER BY snapshot_date`, [key, String(n)])).rows;
}

module.exports = { captureDay, history };
