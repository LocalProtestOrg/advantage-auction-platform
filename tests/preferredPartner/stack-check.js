'use strict';
// Preferred Business Partner prospects against the isolated full-stack environment (real app, real schema, in-memory database).
// Run: node tests/preferredPartner/stack-check.js   (exit 0 = all pass). Nothing here can reach a real database or send anything.
const assert = require('assert');
const path = require('path');
const { spawnSync } = require('child_process');
const { startStack } = require('../fullstack/stack');
const seed = require('../fullstack/seed');

(async () => {
  if (!require('fs').existsSync(path.join(__dirname, '..', '..', 'scripts', 'data', 'preferred-partner-prospects.json'))) { console.log('SKIP: the private prospect file is not present on this machine.'); process.exit(0); }
  const stack = await startStack();
  let failed = 0; const ok = async (name, fn) => { try { await fn(); console.log('PASS ' + name); } catch (e) { failed++; console.log('FAIL ' + name + ': ' + (e && e.message)); } };
  const call = async (p, token, method = 'GET', body) => {
    const r = await fetch(stack.baseUrl + '/api/admin/founding-partners' + p, { method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}) }, body: body ? JSON.stringify(body) : undefined });
    let j = null; try { j = await r.json(); } catch (_) {} return { status: r.status, body: j };
  };
  const count = async (t) => Number((await stack.query(`SELECT count(*)::int n FROM ${t}`)).rows[0].n);
  try {
    await seed.user(stack, { email: 'owner.admin@fullstack.test', role: 'admin' });
    await seed.user(stack, { email: 'plain.buyer@fullstack.test', role: 'buyer' });
    const admin = await seed.apiLogin(stack, 'owner.admin@fullstack.test'); const buyer = await seed.apiLogin(stack, 'plain.buyer@fullstack.test');
    // An existing prospect (the Modern Day Auctions record that already exists in production) must be reused, not duplicated.
    await stack.query(`INSERT INTO sales_prospects (company_name, business_phone, normalized_name, normalized_phone, city, state, contact_status)
                       VALUES ('Modern Day Auctions', '(203) 400-6000', 'modern day auctions', '2034006000', 'Norwalk', 'CT', 'new_lead')`);
    const before = { users: await count('users'), sellers: await count('seller_profiles'), orgs: await count('organizations'), alerts: await count('cc_seller_registration_alerts'), audits: await count('audit_log') };

    const runSeed = () => spawnSync(process.execPath, ['--require', path.join(__dirname, '..', 'fullstack', 'pgLocalPreload.js'), path.join(__dirname, '..', '..', 'scripts', 'seed-preferred-partner-prospects.js'), '--apply', '--actor-email', 'owner.admin@fullstack.test'],
      { env: { ...process.env, DATABASE_URL: `postgres://postgres@127.0.0.1:${stack.dbPort}/postgres`, NODE_ENV: 'test' }, encoding: 'utf8' });

    await ok('the seed creates seven private prospect records and reuses the existing Modern Day Auctions prospect', async () => {
      const r = runSeed(); assert.strictEqual(r.status, 0, (r.stderr || '') + (r.stdout || '').slice(-800));
      assert.strictEqual(await count('founding_partners'), 7);
      assert.strictEqual(await count('sales_prospects'), 7);   // 6 created + the 1 that already existed
      const md = (await stack.query(`SELECT count(*)::int n FROM sales_prospects WHERE normalized_phone = '2034006000'`)).rows[0].n; assert.strictEqual(md, 1);
    });
    await ok('re-running the seed creates no duplicates', async () => {
      const r = runSeed(); assert.strictEqual(r.status, 0, r.stderr); assert.strictEqual(await count('founding_partners'), 7); assert.strictEqual(await count('sales_prospects'), 7);
      assert.strictEqual(await count('founding_partner_notes'), 7);
    });
    await ok('no user, seller account or organization was created, and no seller-registration alert fired', async () => {
      assert.strictEqual(await count('users'), before.users); assert.strictEqual(await count('seller_profiles'), before.sellers);
      assert.strictEqual(await count('organizations'), before.orgs); assert.strictEqual(await count('cc_seller_registration_alerts'), before.alerts);
    });
    await ok('every record starts NOT approved, at the first stage, on standard pricing (no fee applied, no active record)', async () => {
      const rows = (await stack.query(`SELECT status, exemption_approved_at, pipeline_stage, fee_applied_at, seller_profile_id, assigned_offer, territory FROM founding_partners`)).rows;
      assert.strictEqual(rows.length, 7);
      for (const r of rows) { assert.strictEqual(r.status, 'prospect'); assert.strictEqual(r.exemption_approved_at, null); assert.strictEqual(r.pipeline_stage, 'prospect_identified'); assert.strictEqual(r.fee_applied_at, null); assert.strictEqual(r.seller_profile_id, null); assert.ok(r.assigned_offer && r.territory); }
    });
    await ok('prospects are invisible to the public: no organization exists and no public listing path mentions them', async () => {
      for (const p of ['/api/public/marketplace/feed', '/api/public/auctions']) { const t = await (await fetch(stack.baseUrl + p)).text(); assert.ok(!/Pink Lady|Recycled Treasures|Brownstone|Greencastle|Diamond Tag|Modern Day|C2C Home/.test(t), p); }
    });
    await ok('only an administrator can read or change them (no sign-in and a buyer are refused)', async () => {
      assert.strictEqual((await call('/')).status, 401);
      assert.ok([401, 403].includes((await call('/', buyer)).status));
      const id = (await stack.query(`SELECT id FROM founding_partners LIMIT 1`)).rows[0].id;
      for (const [m, p, b] of [['POST', `/${id}/approve-exemption`, { note: 'x yes' }], ['PATCH', `/${id}/pipeline`, { pipeline_stage: 'contacted' }], ['POST', `/${id}/notes`, { body: 'hello' }]]) assert.ok([401, 403].includes((await call(p, buyer, m, b)).status), p);
    });
    const one = async () => (await stack.query(`SELECT id FROM founding_partners ORDER BY display_name LIMIT 1`)).rows[0].id;
    await ok('an unapproved business cannot be invited and cannot be activated (existing prospect, unapproved invitation)', async () => {
      const id = await one();
      const inv = await call(`/${id}/invite`, admin, 'POST', {}); assert.strictEqual(inv.status, 409); assert.strictEqual(inv.body.code, 'EXEMPTION_NOT_APPROVED');
      const act = await call(`/${id}/activate`, admin, 'POST', { seller: '00000000-0000-4000-8000-000000000001' }); assert.ok([404, 409].includes(act.status));
      assert.notStrictEqual(act.body && act.body.success, true);
      const stage = await call(`/${id}/pipeline`, admin, 'PATCH', { pipeline_stage: 'invitation_approved' }); assert.strictEqual(stage.status, 409); assert.strictEqual(stage.body.code, 'APPROVAL_REQUIRED');
    });
    await ok('a normal professional registration and an individual registration cannot create or touch a program record, and keep standard pricing', async () => {
      const proUser = await seed.user(stack, { email: 'new.pro@fullstack.test', role: 'buyer' }); const tok = await seed.apiLogin(stack, 'new.pro@fullstack.test');
      const reg = await fetch(stack.baseUrl + '/api/sellers/apply-professional', { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + tok },
        body: JSON.stringify({ seller_type: 'estate_sale_company', display_name: 'Ordinary Estate Sales LLC', phone: '555-010-0100', business_categories: ['estate_sale_company'] }) });
      const regText = await reg.text(); assert.ok([200, 201].includes(reg.status), 'professional registration status ' + reg.status + ' ' + regText.slice(0, 200));
      const sp = (await stack.query(`SELECT id, platform_fee_bps FROM seller_profiles WHERE user_id = $1`, [proUser])).rows[0];
      assert.ok(sp, 'the professional seller account was created');
      assert.ok(sp.platform_fee_bps == null || Number(sp.platform_fee_bps) !== 0, 'professional registration must not produce a 0% fee');
      await new Promise((r) => setTimeout(r, 1500));
      const al = (await stack.query(`SELECT count(*)::int n FROM cc_seller_registration_alerts WHERE seller_profile_id = $1`, [sp.id])).rows[0].n; assert.strictEqual(al, 1, 'exactly one registration alert row for the new seller');
      await fetch(stack.baseUrl + '/api/sellers/apply-professional', { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + tok }, body: JSON.stringify({ seller_type: 'estate_sale_company', display_name: 'Ordinary Estate Sales LLC', phone: '555-010-0100', business_categories: ['estate_sale_company'] }) });
      await new Promise((r) => setTimeout(r, 1000));
      assert.strictEqual((await stack.query(`SELECT count(*)::int n FROM cc_seller_registration_alerts WHERE seller_profile_id = $1`, [sp.id])).rows[0].n, 1, 'a repeat application never alerts twice');
      assert.strictEqual(await count('founding_partners'), 7);
      await seed.user(stack, { email: 'new.individual@fullstack.test', role: 'buyer' }); const t2 = await seed.apiLogin(stack, 'new.individual@fullstack.test');
      await fetch(stack.baseUrl + '/api/sellers/enroll', { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + t2 }, body: JSON.stringify({ seller_type: 'private', display_name: 'Private Seller', phone: '555-010-0101' }) });
      assert.strictEqual(await count('founding_partners'), 7);
      assert.strictEqual(Number((await stack.query(`SELECT count(*)::int n FROM seller_profiles WHERE platform_fee_bps = 0`)).rows[0].n), 0);
    });
    await ok('an ordinary campaign referral (tracked visit with campaign tags) creates and qualifies nothing', async () => {
      const r = await fetch(stack.baseUrl + '/api/analytics/attribution/touch', { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ visitor_id: 'v_testvisitor0001', landing_url: stack.baseUrl + '/become-professional-seller.html?utm_source=meta&utm_campaign=preferred_partner&ref=preferred' }) });
      assert.ok(r.status < 500, 'status ' + r.status);
      assert.strictEqual(await count('founding_partners'), 7);
      assert.strictEqual((await stack.query(`SELECT count(*)::int n FROM founding_partners WHERE exemption_approved_at IS NOT NULL`)).rows[0].n, 0);
    });
    await ok('approving one business approves only that business, is audited, and still changes no fee', async () => {
      const id = await one();
      const bad = await call(`/${id}/approve-exemption`, admin, 'POST', { note: '' }); assert.strictEqual(bad.status, 400);
      const good = await call(`/${id}/approve-exemption`, admin, 'POST', { note: 'Owner approved after the telephone call' }); assert.strictEqual(good.status, 200, JSON.stringify(good.body));
      assert.strictEqual((await stack.query(`SELECT count(*)::int n FROM founding_partners WHERE exemption_approved_at IS NOT NULL`)).rows[0].n, 1);
      assert.strictEqual((await stack.query(`SELECT count(*)::int n FROM seller_profiles WHERE platform_fee_bps = 0`)).rows[0].n, 0);
      assert.ok((await stack.query(`SELECT 1 FROM audit_log WHERE event_type = 'founding_partner.exemption_approved'`)).rowCount === 1);
      const again = await call(`/${id}/approve-exemption`, admin, 'POST', { note: 'Owner approved again' }); assert.strictEqual(again.status, 409);
    });
    await ok('stage, follow-up and notes work; the list returns the pipeline fields', async () => {
      const id = await one();
      assert.strictEqual((await call(`/${id}/pipeline`, admin, 'PATCH', { pipeline_stage: 'interested', follow_up_date: '2027-01-07' })).status, 200);
      assert.strictEqual((await call(`/${id}/notes`, admin, 'POST', { kind: 'call', body: 'Spoke with the owner. Call back Thursday.', outcome: 'interested', follow_up_date: '2027-01-07' })).status, 201);
      const n = await call(`/${id}/notes`, admin); assert.ok(n.body.data.length >= 2); assert.strictEqual(n.body.activity.account_claimed, false);
      const list = await call('/', admin); const rec = list.body.data.find((r) => r.id === id); assert.strictEqual(rec.pipeline_stage, 'interested'); assert.ok(rec.exemption_approved_at);
      assert.strictEqual((await call('/stages', admin)).body.data.length, 12);
    });
    await ok('the admin page serves and contains the pipeline card', async () => {
      const html = require('fs').readFileSync(path.join(__dirname, '..', '..', 'public', 'admin', 'founding-partners.html'), 'utf8');
      assert.ok(html.includes('id="pp-rows"') && html.includes('Approve this business'));
      assert.ok(!/<\/[a-z]/i.test(html.slice(html.lastIndexOf('<script>') + 8, html.lastIndexOf('</script>'))), 'no closing-tag text inside the new inline script');
    });
  } finally { await stack.stop(); }
  console.log(failed ? failed + ' FAILED' : 'ALL PASSED'); process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
