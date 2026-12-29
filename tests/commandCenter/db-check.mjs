// Command Center checks against the real production schema on an in-memory database (PGlite). Never connects to any real
// database. Run: node tests/commandCenter/db-check.mjs   (exit code 0 = all pass)
// Safety: any code path that reaches for the shared connection (audit log writes) must hit a dead local address, never a real database.
process.env.DATABASE_URL = 'postgres://nobody:nopass@127.0.0.1:1/none';
import assert from 'assert';
import { PGlite } from '@electric-sql/pglite';
import { pgcrypto } from '@electric-sql/pglite/contrib/pgcrypto';
import { pg_trgm } from '@electric-sql/pglite/contrib/pg_trgm';
import { createRequire } from 'module';
import { applyAll } from '../fullstack/schema.mjs';
const require = createRequire(import.meta.url);
const db = await PGlite.create({ extensions: { pgcrypto, pg_trgm } });
await applyAll(db);
const runner = { query: (s, p) => db.query(s, p) };
const svc = (n) => require('../../src/services/commandCenter/' + n);
const metrics = svc('metricsService'), alerts = svc('sellerRegistrationAlertService'), planning = svc('planningService'), finance = svc('financeService'), snap = svc('snapshotService');
let passed = 0; const ok = (name, fn) => fn().then(() => { passed++; console.log('PASS ' + name); }).catch((e) => { console.log('FAIL ' + name + ': ' + e.message); process.exitCode = 1; });

const user = async (email, role, extra = '') => (await db.query(`INSERT INTO users (email, password_hash, role, full_name) VALUES ($1,'x',$2,$3) RETURNING id`, [email, role, 'Name ' + email.split('@')[0]])).rows[0].id;
const seller = async (uid, type, name, demo = false) => (await db.query(`INSERT INTO seller_profiles (user_id, seller_type, display_name, is_demo) VALUES ($1,$2,$3,$4) RETURNING id`, [uid, type, name, demo])).rows[0].id;
const buyer = await user('real.buyer@gmail.com', 'buyer');
await user('test.buyer@gmail.com', 'buyer'); await user('someone@example.com', 'buyer');
const demoU = await user('demo.person@gmail.com', 'buyer'); await db.query(`UPDATE users SET is_demo = true WHERE id = $1`, [demoU]);
await user('contest.winner@gmail.com', 'buyer');                       // "contest" must NOT be treated as test
const indU = await user('jane.seller@gmail.com', 'seller'); const indS = await seller(indU, 'private', 'Jane');
const proU = await user('pro@estatesales.com', 'seller'); const proS = await seller(proU, 'estate_sale_company', 'Garden State Estate Sales');
const testU = await user('qa+seller1@gmail.com', 'seller'); const testS = await seller(testU, 'private', 'QA Seller');
const lifetime = async () => Object.fromEntries((await metrics.overview({ period: 'lifetime', runner })).metrics.map((m) => [m.key, m]));

await ok('counting rules exclude test, demo and example accounts but keep "contest"', async () => {
  const m = await lifetime();
  assert.strictEqual(m.buyers.value, 2);              // real.buyer + contest.winner
  assert.strictEqual(m.sellers_individual.value, 1);  // Jane (QA excluded)
  assert.strictEqual(m.sellers_professional.value, 1);
});
await ok('an unreadable source reports status, not zero', async () => {
  const bad = { query: async (s, p) => { if (/analytics_events/.test(s)) throw new Error('boom'); return runner.query(s, p); } };
  const m = (await metrics.overview({ period: 'last_30_days', runner: bad })).metrics.find((x) => x.key === 'visitors');
  assert.strictEqual(m.status, 'unavailable'); assert.ok(!('value' in m) || m.value == null);
});

// seller registration alerts
const sent = { sms: [], email: [] };
const mkDeps = (over = {}) => ({ runner,
  digest: { resolveDestinations: async () => ({ email: [{ to: 'owner@example.org', hint: 'ow***@example.org' }], email_problem: null, sms: [{ to: '+15550000001', hint: 'phone ending 0001' }], sms_not_verified: [], sms_problem: null }) },
  smsService: { isConfigured: () => true, sendSMS: async (x) => { if (over.smsFail) throw new Error('twilio down'); sent.sms.push(x); return { sid: 'x' }; } },
  emailService: { sendEmail: async (x) => { if (over.emailFail) throw new Error('smtp down'); sent.email.push(x); return { ok: true }; } } });
await ok('a new professional seller sends one text and one email, with the expected content', async () => {
  const r = await alerts.notifySellerRegistered({ sellerProfileId: proS, trigger: 'registered', deps: mkDeps() });
  assert.strictEqual(r.sms_status, 'sent'); assert.strictEqual(r.email_status, 'sent');
  assert.strictEqual(sent.sms.length, 1); assert.strictEqual(sent.email.length, 1);
  assert.match(sent.sms[0].message, /Estate sale company/); assert.match(sent.sms[0].message, /\/admin\/member\.html\?id=/);
  assert.ok(!/@/.test(sent.sms[0].message), 'text carries no email address'); assert.ok(sent.sms[0].message.length < 320);
  assert.match(sent.email[0].subject, /Estate sale company/);
});
await ok('a repeat call never sends a second alert (duplicate prevention)', async () => {
  const r = await alerts.notifySellerRegistered({ sellerProfileId: proS, trigger: 'registered', deps: mkDeps() });
  assert.strictEqual(r.duplicate, true); assert.strictEqual(sent.sms.length, 1); assert.strictEqual(sent.email.length, 1);
});
await ok('a capability upgrade is its own alert once', async () => {
  await alerts.notifySellerRegistered({ sellerProfileId: proS, trigger: 'capability_added', deps: mkDeps() });
  await alerts.notifySellerRegistered({ sellerProfileId: proS, trigger: 'capability_added', deps: mkDeps() });
  assert.strictEqual(sent.sms.length, 2);
});
await ok('test, demo and validation accounts never alert', async () => {
  const before = sent.sms.length + sent.email.length;
  const r = await alerts.notifySellerRegistered({ sellerProfileId: testS, trigger: 'registered', deps: mkDeps() });
  assert.strictEqual(r.skipped, 'non_production'); assert.strictEqual(sent.sms.length + sent.email.length, before);
});
await ok('a delivery failure never throws, is recorded, and is retried up to the limit', async () => {
  const r = await alerts.notifySellerRegistered({ sellerProfileId: indS, trigger: 'registered', deps: mkDeps({ smsFail: true, emailFail: true }) });
  assert.strictEqual(r.ok, true); assert.strictEqual(r.sms_status, 'failed');
  for (let i = 0; i < 5; i++) { await db.query(`UPDATE cc_seller_registration_alerts SET updated_at = now() - interval '10 minutes' WHERE seller_profile_id = $1`, [indS]); await alerts.retryFailed({ deps: mkDeps({ smsFail: true, emailFail: true }) }); }
  const row = (await db.query(`SELECT sms_attempts, sms_status FROM cc_seller_registration_alerts WHERE seller_profile_id = $1`, [indS])).rows[0];
  assert.strictEqual(row.sms_attempts, alerts.MAX_ATTEMPTS); assert.strictEqual(row.sms_status, 'failed');
});
await ok('a recovered channel is sent on retry, and only that channel', async () => {
  await db.query(`UPDATE cc_seller_registration_alerts SET sms_attempts = 1, email_attempts = 1, sms_status = 'failed', email_status = 'sent', updated_at = now() - interval '10 minutes' WHERE seller_profile_id = $1`, [indS]);
  const n = sent.email.length; await alerts.retryFailed({ deps: mkDeps() });
  assert.strictEqual((await db.query(`SELECT sms_status FROM cc_seller_registration_alerts WHERE seller_profile_id = $1`, [indS])).rows[0].sms_status, 'sent'); assert.strictEqual(sent.email.length, n);
});
await ok('sms and email switches are independent', async () => {
  await alerts.setPrefs({ sms_enabled: false }, runner);
  const u2 = await user('second.pro@gallery.com', 'seller'); const s2 = await seller(u2, 'retail_gallery_studio', 'Second Gallery');
  const a = sent.sms.length; const b = sent.email.length;
  const r = await alerts.notifySellerRegistered({ sellerProfileId: s2, trigger: 'registered', deps: mkDeps() });
  assert.strictEqual(r.sms_status, 'disabled'); assert.strictEqual(r.email_status, 'sent'); assert.strictEqual(sent.sms.length, a); assert.strictEqual(sent.email.length, b + 1);
  await alerts.setPrefs({ sms_enabled: true }, runner);
});
await ok('no verified destination is skipped, not failed', async () => {
  const u3 = await user('third.pro@auction.com', 'seller'); const s3 = await seller(u3, 'auction_house', 'Third Auctions');
  const deps = mkDeps(); deps.digest = { resolveDestinations: async () => ({ email: [], email_problem: 'none', sms: [], sms_not_verified: [], sms_problem: 'none' }) };
  const r = await alerts.notifySellerRegistered({ sellerProfileId: s3, trigger: 'registered', deps });
  assert.strictEqual(r.sms_status, 'skipped'); assert.strictEqual(r.email_status, 'skipped');
});
await ok('the owner test alert is labelled and creates no seller', async () => {
  const before = (await db.query(`SELECT count(*)::int n FROM seller_profiles`)).rows[0].n; const t = await alerts.sendTest({ userId: null, deps: mkDeps() });
  assert.strictEqual(t.sms, 'sent'); assert.match(sent.sms[sent.sms.length - 1].message, /TEST/);
  assert.strictEqual((await db.query(`SELECT count(*)::int n FROM seller_profiles`)).rows[0].n, before);
});
await ok('a broken database never throws into the account flow', async () => {
  const r = await alerts.notifySellerRegistered({ sellerProfileId: proS, trigger: 'registered', deps: { runner: { query: async () => { throw new Error('db down'); } } } });
  assert.strictEqual(r.ok, false);
});

// planning and budget safeguards
await ok('budget alerts fire once per level and nothing spends money', async () => {
  const calls = []; const notifier = { notify: async (x) => { calls.push(x); } };
  const m = '2026-12-01';
  await planning.upsertBudget({ month: m, platform: 'meta', planned_cents: 100000, actual_cents: 85000 }, null, runner, notifier);
  await planning.upsertBudget({ month: m, platform: 'meta', planned_cents: 100000, actual_cents: 86000 }, null, runner, notifier);
  assert.strictEqual(calls.length, 1);
  await planning.upsertBudget({ month: m, platform: 'meta', planned_cents: 100000, actual_cents: 105000 }, null, runner, notifier);
  assert.strictEqual(calls.length, 2);
  assert.ok(!Object.keys(planning).some((k) => /purchase|launch|buy|spend|publish/i.test(k)), 'no spend or publish function exists');
});
await ok('calendar approval records approval and never publishes', async () => {
  const p = await planning.createPost({ platform: 'facebook', title: 'Hello' }, null, runner); assert.strictEqual(p.publish_status, 'not_published');
  const a = await planning.updatePost(p.id, { status: 'approved' }, null, runner); assert.strictEqual(a.status, 'approved'); assert.strictEqual(a.publish_status, 'not_published');
});
await ok('invalid planning input is rejected', async () => {
  await assert.rejects(() => planning.createCampaign({ name: 'x', category: 'nope' }, null, runner), /Category/);
  await assert.rejects(() => planning.upsertBudget({ month: '2026-12-15', platform: 'meta' }, null, runner), /first day/);
});

// finance
await ok('calculator uses current approved pricing and changes nothing', async () => {
  const px = finance.pricingBasis(); assert.strictEqual(px.professional_platform_fee_bps, 400); assert.strictEqual(px.storefront_website_bps, 500); assert.strictEqual(px.storefront_marketplace_bps, 900);
  const before = (await db.query(`SELECT count(*)::int n FROM platform_config`)).rows[0].n;
  const r = finance.projectScenario({ auctions_per_month: 10, avg_hammer_per_auction_cents: 1000000, professional_share_pct: 100, months: 1 });
  assert.strictEqual(r.rows[0].parts.auction_platform_cents, 10 * 40000);      // 4% of $10,000 per auction
  assert.strictEqual((await db.query(`SELECT count(*)::int n FROM platform_config`)).rows[0].n, before);
});
await ok('actual profit is labelled partial until software and other expenses are recorded', async () => {
  const a = await finance.actual({ period: 'lifetime', runner }); assert.strictEqual(a.profit_status, 'partial'); assert.ok(a.gaps.length >= 2);
});
await ok('daily snapshot is written once per day', async () => {
  const a = await snap.captureDay({ runner }); const b = await snap.captureDay({ runner });
  assert.ok(a.written > 0); assert.ok(b.skipped);
});
await ok('no public statistics configuration is enabled', async () => {
  assert.strictEqual((await db.query(`SELECT count(*)::int n FROM platform_config WHERE key = 'command_center.public_stats'`)).rows[0].n, 0);
});
console.log(`${passed} passed`);
await db.close(); process.exit(process.exitCode || 0);
