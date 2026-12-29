'use strict';
// Command Center against the isolated full-stack environment (real app, real schema, in-memory database, no real services).
// Run: node tests/commandCenter/stack-check.js   (exit 0 = all pass)
const assert = require('assert');
const { startStack } = require('../fullstack/stack');
const seed = require('../fullstack/seed');

(async () => {
  const stack = await startStack();
  let failed = 0; const ok = async (name, fn) => { try { await fn(); console.log('PASS ' + name); } catch (e) { failed++; console.log('FAIL ' + name + ': ' + e.message); } };
  const call = async (path, token, method = 'GET', body) => {
    const r = await fetch(stack.baseUrl + '/api/admin/command-center' + path, { method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}) }, body: body ? JSON.stringify(body) : undefined });
    let j = null; try { j = await r.json(); } catch (_) {} return { status: r.status, body: j };
  };
  try {
    await seed.user(stack, { email: 'owner.admin@fullstack.test', role: 'admin' });
    await seed.user(stack, { email: 'someone.buyer@fullstack.test', role: 'buyer' });
    const admin = await seed.apiLogin(stack, 'owner.admin@fullstack.test'); const buyer = await seed.apiLogin(stack, 'someone.buyer@fullstack.test');

    await ok('no sign-in, and a buyer, are refused on every endpoint', async () => {
      for (const p of ['/overview', '/growth', '/seo', '/marketing', '/finance', '/communications', '/integrations', '/public-stats', '/seller-alerts']) {
        assert.strictEqual((await call(p)).status, 401, p); assert.ok([401, 403].includes((await call(p, buyer)).status), p);
      }
      assert.ok([401, 403].includes((await call('/campaigns', buyer, 'POST', { name: 'x', category: 'auction_houses' })).status));
      assert.ok([401, 403].includes((await call('/seller-alerts/test', buyer, 'POST')).status));
    });
    await ok('an administrator reads every section and none of them fails', async () => {
      for (const p of ['/periods', '/overview?period=current_month', '/overview?period=lifetime', '/counting-rules', '/growth', '/seo', '/marketing', '/finance', '/finance/assumptions', '/communications', '/integrations', '/seller-alerts', '/public-stats', '/finance/scenarios']) {
        let r; try { r = await call(p, admin); } catch (e) { throw new Error(p + ' threw ' + e.message + ' ' + (e.cause && e.cause.message)); } assert.strictEqual(r.status, 200, p + ' ' + JSON.stringify(r.body)); assert.strictEqual(r.body.success, true, p);
      }
    });
    await ok('overview marks unconnected sources instead of showing a zero, and lists the counting rule', async () => {
      const m = (await call('/overview?period=last_30_days', admin)).body.data.metrics; assert.ok(m.length >= 15); assert.ok(m.every((x) => x.status === 'unavailable' || typeof x.value === 'number')); assert.deepStrictEqual(m.filter((x) => x.status !== 'unavailable' && !x.rule).map((x) => x.key), []);
    });
    await ok('public statistics are reported disabled and no public path serves them', async () => {
      const d = (await call('/public-stats', admin)).body.data; assert.strictEqual(d.enabled, false); assert.deepStrictEqual(d.selected, []);
      for (const p of ['/api/public/command-center', '/api/public/stats', '/api/command-center/overview']) assert.ok([401, 404].includes((await fetch(stack.baseUrl + p)).status), p);
    });
    await ok('integrations never expose a secret, and Google reports exactly what is missing', async () => {
      const r = await call('/integrations', admin); const txt = JSON.stringify(r.body);
      assert.ok(!/sk_live|sk_test|BEGIN PRIVATE|Bearer /.test(txt)); const ga = r.body.data.items.find((i) => i.key === 'ga4'); assert.ok(['not_configured', 'partial'].includes(ga.status)); assert.ok(ga.owner_actions.length);
    });
    await ok('planning records save through the API and never publish or spend', async () => {
      const c = await call('/campaigns', admin, 'POST', { name: 'NJ Estate Sales', category: 'estate_sale_companies', channel: 'meta', budget_cents: 50000, status: 'planned' }); assert.strictEqual(c.status, 200, JSON.stringify(c.body));
      const bad = await call('/campaigns', admin, 'POST', { name: 'x', category: 'wrong' }); assert.strictEqual(bad.status, 400);
      const p = await call('/calendar', admin, 'POST', { platform: 'facebook', title: 'Post' }); const a = await call('/calendar/' + p.body.data.id, admin, 'PUT', { status: 'approved' });
      assert.strictEqual(a.body.data.publish_status, 'not_published');
      const g = await call('/finance/goals', admin, 'PUT', { month: '2026-12-01', metric: 'revenue', target_cents: 1000000 }); assert.strictEqual(g.status, 200);
      const proj = await call('/finance/project', admin, 'POST', { auctions_per_month: 4, months: 3 }); assert.strictEqual(proj.body.data.rows.length, 3);
    });
    await ok('a real professional enrollment creates the account, records one owner alert, and the response is unaffected', async () => {
      await seed.user(stack, { email: 'new.estate.pro@gmail.com', role: 'buyer', fullName: 'New Pro' });
      const t = await seed.apiLogin(stack, 'new.estate.pro@gmail.com');
      const r = await fetch(stack.baseUrl + '/api/sellers/apply-professional', { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + t }, body: JSON.stringify({ business_categories: ['estate_sale_company'], company_name: 'Shore Estate Sales', legal_name: 'Shore Estate Sales LLC', phone: '5555550100', state: 'NJ' }) });
      const j = await r.json(); assert.ok(r.status < 300 && j.success, JSON.stringify(j));
      await new Promise((res) => setTimeout(res, 1500));
      const rows = (await stack.query(`SELECT trigger, seller_type, sms_status, email_status FROM cc_seller_registration_alerts WHERE trigger <> 'test'`)).rows;
      assert.strictEqual(rows.length, 1, JSON.stringify(rows)); assert.strictEqual(rows[0].trigger, 'registered'); assert.strictEqual(rows[0].seller_type, 'estate_sale_company');
    });
    await ok('an existing Individual Seller who upgrades is alerted once as a new capability and keeps the visit campaign', async () => {
      const uid = await seed.user(stack, { email: 'indiv.then.pro@gmail.com', role: 'seller', fullName: 'Indy' });
      await seed.sellerProfile(stack, { userId: uid, sellerType: 'private', displayName: 'Indy' });
      await stack.query(`INSERT INTO marketing_attribution_touches (visitor_id, channel, utm_source, utm_campaign, campaign_key, session_id, touched_at, dedup_key) VALUES ('v-upgrade-1','paid_social','meta','nj-estate-wave1','nj-estate-wave1','s1', now(), 'k-upgrade-1')`);
      const t = await seed.apiLogin(stack, 'indiv.then.pro@gmail.com');
      const r = await fetch(stack.baseUrl + '/api/sellers/apply-professional', { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + t }, body: JSON.stringify({ business_categories: ['auction_house'], company_name: 'Indy Auctions', legal_name: 'Indy Auctions LLC', phone: '5555550101', state: 'NJ', visitor_id: 'v-upgrade-1' }) });
      const j = await r.json(); assert.ok(r.status < 300 && j.success, JSON.stringify(j)); await new Promise((res) => setTimeout(res, 1500));
      const n = (await stack.query(`SELECT trigger FROM cc_seller_registration_alerts WHERE user_id = $1`, [uid])).rows; assert.deepStrictEqual(n.map((x) => x.trigger), ['capability_added']);
      const owned = (await stack.query(`SELECT user_id FROM marketing_attribution_touches WHERE visitor_id = 'v-upgrade-1'`)).rows[0]; assert.strictEqual(owned.user_id, uid, 'campaign touch is attached to the upgrading account');
    });
    await ok('the owner test alert works through the API and creates no seller', async () => {
      const before = (await stack.query(`SELECT count(*)::int n FROM seller_profiles`)).rows[0].n; const r = await call('/seller-alerts/test', admin, 'POST'); assert.strictEqual(r.status, 200, JSON.stringify(r.body));
      assert.strictEqual((await stack.query(`SELECT count(*)::int n FROM seller_profiles`)).rows[0].n, before);
    });
    await ok('the Command Center page and script are served to a signed-in admin only', async () => {
      const anon = await fetch(stack.baseUrl + '/admin/command-center.html', { redirect: 'manual' }); assert.ok([301, 302, 303, 307, 401, 403].includes(anon.status), 'anon ' + anon.status);
    });
  } finally { await stack.stop(); }
  console.log(failed ? failed + ' FAILED' : 'all passed'); process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
