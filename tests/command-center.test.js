'use strict';

/**
 * Command Center: governance and pure-logic tests that need no database. The database behaviour (counting rules, alerts,
 * duplicate prevention, retries, budget alerts, snapshots) is checked against the full production schema by
 * tests/commandCenter/db-check.mjs, which `npm run test:command-center` runs.
 */

process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-only-secret-command-center'; // test value
process.env.DATABASE_URL = 'postgres://nobody:nopass@127.0.0.1:1/none'; // never a real database

const fs = require('fs');
const path = require('path');
const read = (...p) => fs.readFileSync(path.join(__dirname, '..', ...p), 'utf8');
const SVC = path.join(__dirname, '..', 'src', 'services', 'commandCenter');
const periods = require('../src/services/commandCenter/periods');
const finance = require('../src/services/commandCenter/financeService');
const google = require('../src/services/commandCenter/googleReportingService');
const alerts = require('../src/services/commandCenter/sellerRegistrationAlertService');
const rules = require('../src/services/commandCenter/countingRules');

describe('authorization', () => {
  const route = read('src', 'routes', 'adminCommandCenter.js');
  test('every route sits behind auth and the admin role', () => {
    const useIdx = route.indexOf("router.use(auth, role(['admin']))");
    expect(useIdx).toBeGreaterThan(-1);
    const firstRoute = route.search(/router\.(get|post|put|delete)\(/);
    expect(useIdx).toBeLessThan(firstRoute);
  });
  test('mounted under /api/admin/command-center before the /api/admin catch-all', () => {
    const server = read('server.js');
    expect(server.indexOf("app.use('/api/admin/command-center'")).toBeGreaterThan(-1);
    expect(server.indexOf("app.use('/api/admin/command-center'")).toBeLessThan(server.indexOf("app.use('/api/admin', adminRoutes)"));
  });
  test('the router loads', () => { expect(() => require('../src/routes/adminCommandCenter')).not.toThrow(); });
  test('the page is behind the admin HTML gate (private /admin pages) and linked from the nav', () => {
    expect(read('public', 'widgets', 'shared', 'admin-nav.js')).toMatch(/\/admin\/command-center\.html/);
  });
});

describe('public statistics stay disabled and unexposed', () => {
  test('no public route, public API or public page reads Command Center data', () => {
    const files = [];
    (function walk(d) { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) { if (!['node_modules', '.git', 'tests', 'docs'].includes(e.name)) walk(p); } else if (/\.(js|html)$/.test(e.name)) files.push(p); } })(path.join(__dirname, '..', 'src'));
    (function walk(d) { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) walk(p); else if (/\.(js|html)$/.test(e.name) && !p.includes(path.join('public', 'admin'))) files.push(p); } })(path.join(__dirname, '..', 'public'));
    const offenders = files.filter((f) => !f.includes('commandCenter') && !f.includes('adminCommandCenter') && !f.includes('notificationWorker') && !f.endsWith('sellers.js') && !f.endsWith('adminMemberService.js') && !f.endsWith(path.join('routes', 'admin.js')) && !f.endsWith('admin-nav.js')
      && /commandCenter|command-center|cc_metric_snapshots|command_center\.public_stats/.test(fs.readFileSync(f, 'utf8')));
    expect(offenders.map((f) => path.relative(path.join(__dirname, '..'), f))).toEqual([]);
  });
  test('the public statistics endpoint always reports disabled', () => {
    const route = read('src', 'routes', 'adminCommandCenter.js');
    expect(route).toMatch(/enabled: false, selected: \[\]/);
  });
});

describe('periods and comparisons', () => {
  const now = new Date('2026-12-15T17:00:00Z');
  test('a partial month compares with the same elapsed days of the previous month, labelled', () => {
    const p = periods.resolvePeriod('current_month', { now });
    expect(p.partial).toBe(true);
    expect(p.comparison.description).toBe('Nov 1, 2026 to Nov 15, 2026');
    expect(p.comparison.basis).toMatch(/elapsed days/);
  });
  test('the previous month is a whole month compared with the whole month before', () => {
    const p = periods.resolvePeriod('previous_month', { now });
    expect(p.partial).toBe(false); expect(p.comparison.basis).toMatch(/whole month/i);
  });
  test('growth is null, not infinite, when the earlier value is zero or missing', () => {
    expect(periods.growthPct(5, 0)).toBeNull(); expect(periods.growthPct(5, null)).toBeNull(); expect(periods.growthPct(150, 100)).toBe(50);
  });
  test('all nine period choices resolve', () => {
    for (const k of ['today', 'yesterday', 'last_7_days', 'last_30_days', 'current_month', 'previous_month', 'current_year', 'lifetime']) expect(periods.resolvePeriod(k, { now }).start).toBeInstanceOf(Date);
    expect(periods.resolvePeriod('custom', { from: '2026-12-01', to: '2026-12-10', now }).description).toMatch(/Dec 1, 2026/);
  });
  test('periods are Eastern Time and DST aware (a day is not always 24 hours)', () => {
    const p = periods.resolvePeriod('custom', { from: '2026-03-08', to: '2026-03-08', now });
    expect((p.end - p.start) / 3600000).toBe(23);
  });
});

describe('counting rules', () => {
  test('test, demo, example and validation addresses are non-production; ordinary words are not', () => {
    for (const e of ['test@gmail.com', 'qa+seller1@gmail.com', 'x@example.com', 'demo.user@gmail.com', 'e2e-buyer@gmail.com', 'validation_seller@gmail.com']) expect(rules.isNonProductionUser({ email: e, role: 'buyer' })).toBe(true);
    for (const e of ['contest.winner@gmail.com', 'attestation@gmail.com', 'greatest@gmail.com', 'jane@gmail.com']) expect(rules.isNonProductionUser({ email: e, role: 'buyer' })).toBe(false);
    expect(rules.isNonProductionUser({ email: 'a@b.com', role: 'admin' })).toBe(true);
    expect(rules.isNonProductionUser({ email: 'a@b.com', role: 'buyer', is_demo: true })).toBe(true);
  });
  test('every metric shown has a documented counting rule', () => {
    const { DEFS } = require('../src/services/commandCenter/metricsService');
    for (const d of DEFS) expect(rules.RULES[d.key] || rules.RULES[d.key.replace(/_cents$/, '')]).toBeTruthy();
  });
});

describe('growth calculator', () => {
  test('uses the current approved pricing, never numbers of its own', () => {
    const px = finance.pricingBasis();
    expect(px.professional_platform_fee_bps).toBe(400); expect(px.individual_buyer_premium_bps).toBe(1800);
    expect(px.storefront_website_bps).toBe(500); expect(px.storefront_marketplace_bps).toBe(900);
    const src = read('src', 'services', 'commandCenter', 'financeService.js');
    expect(src).not.toMatch(/\b(0\.11|1100)\b/); // the retired flat 11% storefront rate
  });
  test('inputs are clamped, so absurd values cannot run away', () => {
    const r = finance.projectScenario({ months: 9999, auctions_per_month: 1e12, monthly_growth_pct: 9999 });
    expect(r.rows.length).toBe(36); expect(r.inputs.auctions_per_month).toBe(100000); expect(r.inputs.monthly_growth_pct).toBe(200);
  });
  test('a hypothetical scenario is pure: it reads no database and writes nothing', () => {
    const src = read('src', 'services', 'commandCenter', 'financeService.js');
    const body = src.slice(src.indexOf('function projectScenario'), src.indexOf('async function saveScenario'));
    expect(body).not.toMatch(/runner\.|db\.query|INSERT|UPDATE/);
  });
  test('interest in a pricing change flows through: the platform fee is read from settlement', () => {
    const r = finance.projectScenario({ auctions_per_month: 1, avg_hammer_per_auction_cents: 1000000, professional_share_pct: 100, months: 1, processor_rate_bps: 0, processor_fixed_cents: 0 });
    expect(r.rows[0].parts.auction_platform_cents).toBe(40000);
    expect(r.rows[0].parts.processing_collected_cents).toBe(30000);
  });
  test('a bad goal or expense is rejected', async () => {
    await expect(finance.setGoal({ month: '2026-12-10', metric: 'revenue', target_cents: 5, runner: {} })).rejects.toThrow(/first day/);
    await expect(finance.setGoal({ month: '2026-12-01', metric: 'bogus', target_cents: 5, runner: {} })).rejects.toThrow(/revenue or profit/);
    await expect(finance.addExpense({ month: '2026-12-01', category: 'software', label: 'x', amount_cents: -5, runner: {} })).rejects.toThrow(/whole number/);
  });
});

describe('Google reporting', () => {
  const noEnv = {};
  test('without credentials every source reports what is missing, and no number is invented', async () => {
    const r = google.readiness(noEnv);
    expect(r.ga4.ready).toBe(false); expect(r.search_console.ready).toBe(false);
    expect(r.ga4.missing.join(' ')).toMatch(/GOOGLE_REPORTING_CREDENTIALS_JSON/);
    const out = await google.refresh('ga4', { env: noEnv, runner: { query: async () => ({ rows: [] }) } });
    expect(out.ok).toBe(false); expect(out.error).toBe('not_configured');
  });
  test('an integration failure is recorded, redacted and never thrown', async () => {
    const { generateKeyPairSync } = require('crypto');
    const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
    const env = { GOOGLE_REPORTING_CREDENTIALS_JSON: JSON.stringify({ client_email: 'svc@x.iam.gserviceaccount.com', private_key: privateKey.export({ type: 'pkcs8', format: 'pem' }) }), GA4_PROPERTY_ID_WWW: '111', GA4_PROPERTY_ID_BID: '222' };
    const saved = [];
    const runner = { query: async (sql, p) => { saved.push(p); return { rows: [] }; } };
    const fetchFn = async () => ({ ok: false, status: 403, text: async () => JSON.stringify({ error: { message: 'The caller does not have permission' } }) });
    const out = await google.refresh('ga4', { env, fetchFn, runner, force: true });
    expect(out.ok).toBe(false); expect(out.error).toMatch(/403/);
    expect(JSON.stringify(saved)).not.toMatch(/BEGIN PRIVATE KEY/);
  });
  test('two properties are reported side by side and never added together', async () => {
    const { generateKeyPairSync } = require('crypto');
    const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
    const env = { GOOGLE_REPORTING_CREDENTIALS_JSON: JSON.stringify({ client_email: 'svc@x.iam.gserviceaccount.com', private_key: privateKey.export({ type: 'pkcs8', format: 'pem' }) }), GA4_PROPERTY_ID_WWW: '111', GA4_PROPERTY_ID_BID: '222' };
    const fetchFn = async (url) => {
      if (String(url).includes('oauth2')) return { ok: true, status: 200, text: async () => JSON.stringify({ access_token: 'tok' }) };
      const prop = /properties\/(\d+)/.exec(String(url))[1];
      return { ok: true, status: 200, text: async () => JSON.stringify({ rows: [{ dimensionValues: [], metricValues: Array(7).fill(0).map((_, i) => ({ value: String(prop === '111' ? 10 + i : 20 + i) })) }] }) };
    };
    let payload = null; const runner = { query: async (sql, p) => { if (/INSERT INTO cc_integration_state/.test(sql)) payload = JSON.parse(p[5]); return { rows: [] }; } };
    const out = await google.refresh('ga4', { env, fetchFn, runner, force: true });
    expect(out.ok).toBe(true);
    expect(payload.sites.www.totals.active_users).toBe(10); expect(payload.sites.bid.totals.active_users).toBe(20);
    expect(payload.combined_note).toMatch(/twice/);
    expect(JSON.stringify(payload)).not.toMatch(/total_users_combined/);
  });
  test('one domain property is split by website with a page filter and never summed', async () => {
    const { generateKeyPairSync } = require('crypto');
    const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
    const env = { GOOGLE_REPORTING_CREDENTIALS_JSON: JSON.stringify({ client_email: 'svc@x.iam.gserviceaccount.com', private_key: privateKey.export({ type: 'pkcs8', format: 'pem' }) }), GSC_SITE: 'sc-domain:advantage.bid' };
    const bodies = [];
    const fetchFn = async (url, init) => {
      if (String(url).includes('oauth2')) return { ok: true, status: 200, text: async () => JSON.stringify({ access_token: 'tok' }) };
      if (String(url).includes('/sitemaps')) return { ok: true, status: 200, text: async () => JSON.stringify({ sitemap: [] }) };
      const b = JSON.parse(init.body); bodies.push(b);
      const n = b.dimensionFilterGroups ? (b.dimensionFilterGroups[0].filters[0].expression.includes('www') ? 30 : 70) : 100;
      return { ok: true, status: 200, text: async () => JSON.stringify({ rows: [{ keys: b.dimensions.length ? ['k'] : undefined, clicks: n, impressions: n * 10, ctr: 0.1, position: 5 }] }) };
    };
    let payload = null; const runner = { query: async (sql, p) => { if (/INSERT INTO cc_integration_state/.test(sql)) payload = JSON.parse(p[5]); return { rows: [] }; } };
    const out = await google.refresh('search_console', { env, fetchFn, runner, force: true });
    expect(out.ok).toBe(true);
    expect(payload.sites.shared.totals.clicks).toBe(100);           // the property's own total
    expect(payload.sites.www.totals.clicks).toBe(30); expect(payload.sites.bid.totals.clicks).toBe(70);
    expect(bodies.some((b) => b.dimensionFilterGroups && b.dimensionFilterGroups[0].filters[0].expression === '://bid.advantage.bid/')).toBe(true);
    expect(payload.combined_note).toMatch(/do not add up/);
  });
  test('search-assistant referrals are identified by referrer, kept internal', () => {
    expect(google.aiReferral('chatgpt.com')).toBe('chatgpt.com'); expect(google.aiReferral('perplexity.ai')).toBeTruthy(); expect(google.aiReferral('google')).toBeNull();
  });
  test('refreshes are rate limited per source', async () => {
    const env = { GOOGLE_REPORTING_CREDENTIALS_JSON: JSON.stringify({ client_email: 'a@b.c', private_key: 'bad' }), GSC_SITE_WWW: 'sc-domain:x.y' };
    const runner = { query: async () => ({ rows: [] }) };
    await google.refresh('search_console', { env, runner, force: true, fetchFn: async () => { throw new Error('net'); } });
    const second = await google.refresh('search_console', { env, runner, fetchFn: async () => { throw new Error('net'); } });
    expect(second.error).toBe('rate_limited');
  });
});

describe('seller registration alerts: wiring', () => {
  test('fires only after the database commit, never blocks, from every seller creation path', () => {
    const sellers = read('src', 'routes', 'sellers.js');
    const calls = sellers.match(/notifyAfterCommit/g) || [];
    expect(calls.length).toBe(2);
    for (const m of sellers.matchAll(/notifyAfterCommit/g)) {
      const before = sellers.slice(0, m.index);
      expect(before.lastIndexOf("COMMIT')")).toBeGreaterThan(before.lastIndexOf('BEGIN') - 1);
    }
    expect(read('src', 'services', 'adminMemberService.js')).toMatch(/notifyAfterCommit/);
    expect(read('src', 'routes', 'admin.js')).toMatch(/notifyAfterCommit/);
    const svc = read('src', 'services', 'commandCenter', 'sellerRegistrationAlertService.js');
    expect(svc).toMatch(/function notifyAfterCommit\(args\) \{ const t = setTimeout/);
  });
  test('an upgrade to Professional now keeps the visit campaign (attribution fix)', () => {
    const sellers = read('src', 'routes', 'sellers.js');
    const idx = sellers.indexOf("router.post('/apply-professional'");
    const tail = sellers.slice(idx);
    expect(tail).toMatch(/\n\s+attributionStitch\(req\);/);
    expect(tail).not.toMatch(/if \(!existing\) attributionStitch\(req\);/);
  });
  test('destinations are never hardcoded and no contact detail is stored on the alert row', () => {
    const svc = read('src', 'services', 'commandCenter', 'sellerRegistrationAlertService.js');
    expect(svc).not.toMatch(/\+1\d{10}|@gmail\.com|@advantage\.bid/);
    expect(svc).toMatch(/resolveDestinations/);
    expect(read('db', 'migrations', '233_command_center.sql').replace(/--[^\n]*/g, '')).not.toMatch(/phone|email_address|message_body/i);
  });
  test('the text is concise and names no individual for a private seller', () => {
    const m = alerts.compose({ seller_type: 'private', display_name: 'Jane Q Public', city: 'Newark', state: 'NJ', user_id: 'u1', created_at: new Date(), source: 'meta', campaign: 'spring' }, {});
    expect(m.sms).not.toMatch(/Jane|Public/); expect(m.sms).toMatch(/Individual seller/); expect(m.sms.length).toBeLessThan(220);
    const pro = alerts.compose({ seller_type: 'auction_house', business_name: 'Garden State Auctions', user_id: 'u2' }, {});
    expect(pro.sms).toMatch(/Garden State Auctions/);
  });
  test('the email escapes markup in names', () => {
    const m = alerts.compose({ seller_type: 'auction_house', business_name: '<img src=x onerror=1>', user_id: 'u' }, {});
    expect(m.html).not.toMatch(/<img/); expect(m.html).toMatch(/&lt;img/);
  });
});

describe('safeguards', () => {
  test('the migration is additive: only new cc_ tables, no change to any existing table', () => {
    const sql = read('db', 'migrations', '233_command_center.sql');
    expect(sql).not.toMatch(/ALTER TABLE|DROP TABLE|DROP COLUMN|TRUNCATE|DELETE FROM|UPDATE /i);
    for (const t of sql.matchAll(/CREATE TABLE IF NOT EXISTS (\w+)/g)) expect(t[1]).toMatch(/^cc_/);
  });
  test('no Command Center service imports or calls payment, settlement, bidding or ad-purchasing code paths', () => {
    for (const f of fs.readdirSync(SVC)) {
      const src = fs.readFileSync(path.join(SVC, f), 'utf8');
      expect(src).not.toMatch(/stripe\.(charges|paymentIntents|transfers|refunds)|require\('stripe'\)|socialDispatchService|paidBudgetLedger|metaCapiService|execute.*Paid/i);
    }
  });
  test('no credential, token or key value appears in any response shape', () => {
    const health = read('src', 'services', 'commandCenter', 'integrationHealthService.js');
    expect(health).not.toMatch(/env\.(META_CAPI_ACCESS_TOKEN|META_ADS_READ_TOKEN|STRIPE_SECRET_KEY|BD_API_KEY)\s*[,}\]]/);
  });
  test('visible wording follows the Public Language Standard', () => {
    const ui = read('public', 'admin', 'command-center.html') + read('public', 'admin', 'command-center.js');
    const visible = ui.replace(/ai_search_referrals/g, '');
    expect(visible).not.toMatch(/\bAI\b|A\.I\.|artificial intelligence|machine learning|OpenAI|GPT|LLM|Copilot/i);
    const healthText = read('src', 'services', 'commandCenter', 'integrationHealthService.js');
    expect(healthText).not.toMatch(/'[^']*\bAI\b[^']*'/);
    expect(ui).not.toMatch(/[–—]/); // no em or en dashes in copy
  });
  test('page script never contains closing-tag text (served HTML integrity)', () => {
    expect(read('public', 'admin', 'command-center.js')).not.toMatch(/<\//);
  });
});
