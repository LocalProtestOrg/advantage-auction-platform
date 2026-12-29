#!/usr/bin/env node
/* staging-migrate-233.js - STAGING-guarded apply of 233_command_center.sql: twelve NEW tables (cc_*) for the Command Center
   (seller registration alert log, daily metric snapshots, integration cache, campaigns, assets, budgets, content calendar,
   goals, manual expenses, scenarios). Additive only: no existing table, column or row is touched.

   --check    READ-ONLY: 232 applied, 233 not recorded, none of the cc_ tables exist.
   --dry-run  applies it inside a transaction, runs every verification, then ROLLS BACK.
   (none)     applies it in one transaction, then verifies; any failure rolls it back.
   Usage: railway run --service advantage-staging node scripts/staging-migrate-233.js [--check | --dry-run]
   STAGING ONLY: refuses any endpoint other than the isolated staging database. */
const fs = require('fs'); const path = require('path');
const FILE = '233_command_center.sql';
const TABLES = ['cc_seller_registration_alerts', 'cc_metric_snapshots', 'cc_integration_state', 'cc_campaigns', 'cc_assets', 'cc_campaign_assets', 'cc_budgets', 'cc_budget_alert_log', 'cc_content_calendar', 'cc_goals', 'cc_expenses', 'cc_scenarios'];
const PROD_EP = 'ep-proud-leaf-an8pzkib'; const STG_EP = 'ep-royal-dawn-anarou3f';
const CHECK = process.argv.includes('--check'); const DRY = process.argv.includes('--dry-run');
(async () => {
  const raw = process.env.DATABASE_URL || '';
  if (!raw) { console.error('REFUSE: DATABASE_URL not set.'); return 2; }
  if (raw.includes(PROD_EP) || !raw.includes(STG_EP)) { console.error('REFUSE: the isolated STAGING endpoint only.'); return 2; }
  const { Client } = require('pg');
  const c = new Client({ connectionString: raw.replace('-pooler', ''), ssl: { rejectUnauthorized: false } });
  await c.connect();
  try {
    const one = async (sql, p) => (await c.query(sql, p || [])).rows[0];
    const has = async (sql, p) => !!(await one(sql, p));
    // Fingerprints of the tables the Command Center reads: identical before and after.
    const fingerprint = async () => ({
      users: (await one(`SELECT count(*)::int n FROM users`)).n, sellers: (await one(`SELECT count(*)::int n FROM seller_profiles`)).n,
      auctions: (await one(`SELECT count(*)::int n FROM auctions`)).n, payouts: (await one(`SELECT count(*)::int n FROM seller_payouts`)).n,
    });
    const existing = async () => (await c.query(`SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' AND table_name = ANY($1)`, [TABLES])).rows.map((r) => r.table_name);
    const pre = {
      migration_232_applied: await has(`SELECT 1 AS x FROM schema_migrations WHERE filename LIKE '232_%'`),
      already_recorded: await has('SELECT 1 AS x FROM schema_migrations WHERE filename = $1', [FILE]),
      cc_tables_present: await existing(), counts: await fingerprint(),
    };
    console.log('Pre-check:', JSON.stringify(pre, null, 2));
    const ok = pre.migration_232_applied && !pre.already_recorded && pre.cc_tables_present.length === 0;
    if (CHECK) { console.log('RESULT: ' + (ok ? 'PASS (safe to apply)' : 'FAIL (see above)')); return ok ? 0 : 1; }
    if (!ok) { console.error('REFUSE: pre-check failed.'); return 1; }
    let checks;
    try {
      await c.query('BEGIN'); await c.query(`SET LOCAL lock_timeout = '10s'`);
      const sql = fs.readFileSync(path.join(__dirname, '..', 'db', 'migrations', FILE), 'utf8').replace(/^\s*BEGIN;\s*$/m, '').replace(/^\s*COMMIT;\s*$/m, '');
      await c.query(sql); await c.query('INSERT INTO schema_migrations (filename) VALUES ($1)', [FILE]);
      const after = await fingerprint(); const made = await existing();
      checks = { recorded: await has('SELECT 1 AS x FROM schema_migrations WHERE filename = $1', [FILE]), all_twelve_tables: made.length === TABLES.length,
        existing_data_unchanged: JSON.stringify(after) === JSON.stringify(pre.counts), new_tables_empty: Number((await one(`SELECT (SELECT count(*) FROM cc_campaigns) + (SELECT count(*) FROM cc_seller_registration_alerts) + (SELECT count(*) FROM cc_goals) AS n`)).n) === 0 };
      const failed = Object.keys(checks).filter((k) => !checks[k]);
      if (DRY || failed.length) { await c.query('ROLLBACK'); console.log(DRY ? 'DRY RUN: applied and verified inside a transaction, then rolled back.' : 'VERIFY FAILED: rolled back.'); }
      else { await c.query('COMMIT'); console.log('APPLIED', FILE); }
    } catch (e) { await c.query('ROLLBACK').catch(() => {}); console.error('APPLY FAILED (rolled back):', e.message); return 1; }
    console.log('Verify:', JSON.stringify(checks, null, 2));
    const failed = Object.keys(checks).filter((k) => !checks[k]);
    console.log('RESULT: ' + (failed.length ? 'FAIL ' + failed.join(', ') : 'PASS'));
    return failed.length ? 1 : 0;
  } finally { await c.end(); }
})().then((code) => process.exit(code || 0), (e) => { console.error(e); process.exit(1); });
