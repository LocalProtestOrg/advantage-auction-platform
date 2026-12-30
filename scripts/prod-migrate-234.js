#!/usr/bin/env node
/* prod-migrate-234.js - PRODUCTION-guarded apply of 234_preferred_partner_pipeline.sql: nine new columns on founding_partners
   (individual exemption approval, pipeline stage, follow-up, category, territory, offer, last activity), a NOT VALID check that an
   active record needs approval, and one new table (founding_partner_notes). Additive: no row, price, fee or seller is changed.

   --check    READ-ONLY: 233 applied, 234 not recorded, columns and table absent.
   --dry-run  applies it inside a transaction, runs every verification, then ROLLS BACK.
   (none)     applies it in one transaction, then verifies; any failure rolls it back.
   Usage: railway run node scripts/prod-migrate-234.js [--check | --dry-run]
   OWNER-GATED: do not run against production without the owner's approval. */
const fs = require('fs'); const path = require('path');
const FILE = '234_preferred_partner_pipeline.sql';
const COLS = ['exemption_approved_at', 'exemption_approved_by', 'exemption_approval_note', 'pipeline_stage', 'follow_up_date', 'seller_category', 'territory', 'assigned_offer', 'last_activity_at'];
const PROD_EP = 'ep-proud-leaf-an8pzkib'; const STG_EP = 'ep-royal-dawn-anarou3f';
const CHECK = process.argv.includes('--check'); const DRY = process.argv.includes('--dry-run');
(async () => {
  const raw = process.env.DATABASE_URL || '';
  if (!raw) { console.error('REFUSE: DATABASE_URL not set.'); return 2; }
  if (raw.includes(STG_EP) || !raw.includes(PROD_EP)) { console.error('REFUSE: PRODUCTION endpoint only.'); return 2; }
  const { Client } = require('pg');
  const c = new Client({ connectionString: raw.replace('-pooler', ''), ssl: { rejectUnauthorized: false } });
  await c.connect();
  try {
    const one = async (sql, p) => (await c.query(sql, p || [])).rows[0];
    const has = async (sql, p) => !!(await one(sql, p));
    const cols = async () => (await c.query(`SELECT column_name FROM information_schema.columns WHERE table_name = 'founding_partners' AND column_name = ANY($1)`, [COLS])).rows.map((r) => r.column_name);
    const fingerprint = async () => ({
      founding_partners: (await one(`SELECT count(*)::int n FROM founding_partners`)).n, users: (await one(`SELECT count(*)::int n FROM users`)).n,
      sellers: (await one(`SELECT count(*)::int n FROM seller_profiles`)).n, fee_applied: (await one(`SELECT count(*)::int n FROM founding_partners WHERE fee_applied_at IS NOT NULL`)).n,
      zero_fee_sellers: (await one(`SELECT count(*)::int n FROM seller_profiles WHERE platform_fee_bps = 0`)).n,
    });
    const pre = {
      migration_233_applied: await has(`SELECT 1 AS x FROM schema_migrations WHERE filename LIKE '233_%'`),
      already_recorded: await has('SELECT 1 AS x FROM schema_migrations WHERE filename = $1', [FILE]),
      columns_present: await cols(), notes_table_present: await has(`SELECT 1 AS x FROM information_schema.tables WHERE table_name = 'founding_partner_notes'`),
      active_records: (await one(`SELECT count(*)::int n FROM founding_partners WHERE status = 'active'`)).n, counts: await fingerprint(),
    };
    console.log('Pre-check:', JSON.stringify(pre, null, 2));
    const ok = pre.migration_233_applied && !pre.already_recorded && pre.columns_present.length === 0 && !pre.notes_table_present;
    if (CHECK) { console.log('RESULT: ' + (ok ? 'PASS (safe to apply)' : 'FAIL (see above)')); return ok ? 0 : 1; }
    if (!ok) { console.error('REFUSE: pre-check failed.'); return 1; }
    let checks;
    try {
      await c.query('BEGIN'); await c.query(`SET LOCAL lock_timeout = '10s'`); await c.query(`SET LOCAL statement_timeout = '60s'`);
      const sql = fs.readFileSync(path.join(__dirname, '..', 'db', 'migrations', FILE), 'utf8').replace(/^\s*BEGIN;\s*$/m, '').replace(/^\s*COMMIT;\s*$/m, '');
      await c.query(sql); await c.query('INSERT INTO schema_migrations (filename) VALUES ($1)', [FILE]);
      const after = await fingerprint();
      checks = {
        recorded: await has('SELECT 1 AS x FROM schema_migrations WHERE filename = $1', [FILE]),
        all_nine_columns: (await cols()).length === COLS.length,
        notes_table_empty: Number((await one('SELECT count(*)::int n FROM founding_partner_notes')).n) === 0,
        existing_data_unchanged: JSON.stringify(after) === JSON.stringify(pre.counts),
        nobody_pre_approved: Number((await one('SELECT count(*)::int n FROM founding_partners WHERE exemption_approved_at IS NOT NULL')).n) === 0,
        all_at_first_stage: Number((await one(`SELECT count(*)::int n FROM founding_partners WHERE pipeline_stage <> 'prospect_identified'`)).n) === 0,
        approval_check_present: await has(`SELECT 1 AS x FROM pg_constraint WHERE conname = 'chk_fp_active_needs_exemption_approval'`),
      };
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
