#!/usr/bin/env node
/*
 * staging-agreement-v5-rehearsal.js: STAGING ONLY. Rehearses activating the proposed Seller Agreement version 5
 * (docs/legal/seller-agreement-v5-proposed.md) exactly as scripts/prod-publish-seller-agreement-version.js would publish
 * it, then checks acceptance by new and existing individual sellers, professional and storefront sellers, version
 * tracking, timestamps and audit, Auction Partner addendum isolation, and that no published auction's frozen pricing
 * changes. Emails and PDF uploads are stubbed in this process (nothing is sent). Never run against production.
 *   railway run --service advantage-staging --environment production node scripts/staging-agreement-v5-rehearsal.js
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
if (!(process.env.DATABASE_URL || '').includes('ep-royal-dawn-anarou3f')) { console.error('REFUSE: STAGING database only.'); process.exit(2); }
if (!/^sk_test_/.test(process.env.STRIPE_SECRET_KEY || '')) { console.error('REFUSE: Stripe key is not a TEST key.'); process.exit(2); }

// Stub outbound side effects BEFORE agreementService captures them.
const emailService = require('../src/services/emailService');
emailService.sendEmail = async () => ({ stubbed: true });
const pdfService = require('../src/services/agreementPdfService');
pdfService.generateAndStore = async () => ({ public_id: 'rehearsal-stub', sha256: 'rehearsal-stub', buffer: Buffer.from('') });

const db = require('../src/db');
const agreements = require('../src/services/agreementService');
const auctionService = require('../src/services/auctionService');
const TEMPLATE = 'ab000000-0000-4000-8000-000000000001';
const ADDENDUM = 'a9000000-0000-4000-8000-0000000000a1';
const stamp = Date.now(); const label = 'ZSF-V5-' + stamp;
const q = async (s, p) => (await db.query(s, p)).rows;
const sha = (s) => crypto.createHash('sha256').update(String(s || '')).digest('hex');
const results = []; const check = (n, ok, d) => { results.push(!!ok); console.log((ok ? 'PASS ' : 'FAIL ') + n + (d !== undefined ? '  ' + JSON.stringify(d) : '')); };

function v5Body() {
  return fs.readFileSync(path.join(__dirname, '..', 'docs', 'legal', 'seller-agreement-v5-proposed.md'), 'utf8')
    .replace(/\r\n/g, '\n').replace(/^<!--[\s\S]*?-->\s*/, '').trim();
}
async function mkSeller(type, tag) {
  const uid = (await q(`INSERT INTO users (email, password_hash, role, email_verified, full_name) VALUES ($1,'x-not-a-login','seller',true,$2) RETURNING id`, [`${label}-${tag}@example.invalid`, 'Rehearsal ' + tag]))[0].id;
  const sp = (await q(`INSERT INTO seller_profiles (user_id, seller_type, display_name) VALUES ($1,$2,$3) RETURNING id`, [uid, type, 'Rehearsal ' + tag]))[0].id;
  return { uid, sp };
}
async function sign(agreementId, uid) {
  const a = (await q(`SELECT rendered_body FROM agreements WHERE id = $1`, [agreementId]))[0];
  return agreements.signAgreement(agreementId, { userId: uid, typedName: 'Rehearsal Signer', consent: true, intent: true, reviewed: true,
    ip: '127.0.0.1', userAgent: 'rehearsal', displayedSha256: sha(a.rendered_body) });
}
async function acceptCurrent(s) {
  const r = await agreements.ensureCurrentAgreement(s.sp, null);
  if (!r.agreement_id) return r;
  await sign(r.agreement_id, s.uid);
  return r;
}
const pricingHash = async () => (await q(`SELECT md5(coalesce(string_agg(id::text||':'||coalesce(pricing_model,'-')||':'||coalesce(platform_fee_bps::text,'-')||':'||coalesce(processing_fee_bps::text,'-')||':'||coalesce(buyer_premium_bps::text,'-'), ',' ORDER BY id),'')) h, count(*)::int n FROM auctions WHERE state IN ('published','active','closed')`))[0];
const agreementsHash = async () => (await q(`SELECT md5(coalesce(string_agg(id::text||':'||status||':'||template_version_id||':'||md5(coalesce(rendered_body,'')), ',' ORDER BY id),'')) h, count(*)::int n FROM agreements`))[0];
const sigHash = async () => (await q(`SELECT md5(coalesce(string_agg(id::text||':'||content_sha256||':'||signed_at::text, ',' ORDER BY id),'')) h, count(*)::int n FROM agreement_signatures`))[0];

(async () => {
  const admin = (await q(`SELECT id FROM users WHERE role='admin' AND is_active ORDER BY created_at LIMIT 1`))[0].id;
  const tpl = (await q(`SELECT t.current_version_id, v.version_int, v.variable_schema, v.effective_terms_defaults FROM agreement_templates t JOIN agreement_template_versions v ON v.id = t.current_version_id WHERE t.id = $1`, [TEMPLATE]))[0];
  if (!tpl) throw new Error('Seller Agreement template not found on staging');
  console.log('current staging version', tpl.version_int);

  // ---- before v5: an existing individual seller, signed on the current version, with a published auction frozen at 0%
  const existingInd = await mkSeller('private', 'existing-ind');
  await acceptCurrent(existingInd);
  const existingPro = await mkSeller('auction_house', 'existing-pro');
  await acceptCurrent(existingPro);
  const a = (await q(`INSERT INTO auctions (seller_id, title, state, start_time, street_address, city, address_state, zip) VALUES ($1,$2,'draft', now() + interval '1 hour','1 Test Way','Newark','NJ','07102') RETURNING id`, [existingInd.sp, label + ' pre-v5 auction']))[0].id;
  await q(`INSERT INTO lots (auction_id, title, state) VALUES ($1,$2,'open')`, [a, label + ' lot']);
  await auctionService.publishAuction(a, admin, { actorRole: 'admin', overrideReason: 'agreement rehearsal' });
  const frozenBefore = (await q(`SELECT pricing_model, platform_fee_bps, processing_fee_bps, buyer_premium_bps FROM auctions WHERE id = $1`, [a]))[0];
  const st0 = await agreements.currentAgreementStatus(existingInd.sp);
  check('before v5: existing individual seller has signed the current version', st0.ok && st0.reason === 'signed_current', st0);

  const before = { pricing: await pricingHash(), agreements: await agreementsHash(), sigs: await sigHash(),
    addendum: (await q(`SELECT md5(coalesce(string_agg(a.id::text||a.status, ',' ORDER BY a.id),'')) h FROM agreements a JOIN agreement_template_versions v ON v.id=a.template_version_id WHERE v.template_id = $1`, [ADDENDUM]))[0].h };

  // ---- publish v5 on staging (same steps as the production publish script)
  const body = v5Body();
  const next = (await q(`SELECT COALESCE(MAX(version_int),0)+1 n FROM agreement_template_versions WHERE template_id = $1`, [TEMPLATE]))[0].n;
  const c = await db.connect();
  let v5Id;
  try {
    await c.query('BEGIN');
    v5Id = (await c.query(`INSERT INTO agreement_template_versions (template_id, version_int, body_markdown, variable_schema, effective_terms_defaults) VALUES ($1,$2,$3,$4::jsonb,$5::jsonb) RETURNING id`,
      [TEMPLATE, next, body, JSON.stringify(tpl.variable_schema), JSON.stringify(tpl.effective_terms_defaults)])).rows[0].id;
    await c.query(`UPDATE agreement_templates SET current_version_id = $1, updated_at = now() WHERE id = $2`, [v5Id, TEMPLATE]);
    await c.query(`INSERT INTO audit_log (event_type, entity_type, entity_id, metadata) VALUES ('agreement_template_version_published','agreement_template',$1,$2::jsonb)`,
      [TEMPLATE, JSON.stringify({ version_int: next, version_id: v5Id, previous_version_int: tpl.version_int, via: 'staging-agreement-v5-rehearsal' })]);
    await c.query('COMMIT');
  } catch (e) { await c.query('ROLLBACK'); throw e; } finally { c.release(); }
  const v5 = (await q(`SELECT version_int, storefront_fee_schedule, md5(body_markdown) h FROM agreement_template_versions WHERE id = $1`, [v5Id]))[0];
  check('v5 published as the new current version; storefront terms marked', v5.version_int === next && !!v5.storefront_fee_schedule, v5);
  check('v5 names ADVANTAGE.BID LLC as the party, has Zero Seller Fees and New Jersey law; the former name appears only in the 18.3 transition clause',
    /ADVANTAGE\.BID LLC\*\*, a New Jersey limited liability company/.test(body) && /6\.1 \*\*Zero Seller Fees\.\*\*/.test(body)
    && /laws of the State of New Jersey/.test(body) && !/"AAC"/.test(body)
    && body.split('\n').filter((l) => /Advantage Auction Company/.test(l)).every((l) => l.startsWith('18.3 ')));
  check('previous versions, issued agreements and signatures unchanged by publication',
    (await agreementsHash()).h === before.agreements.h && (await sigHash()).h === before.sigs.h);

  // ---- existing individual seller
  const st1 = await agreements.currentAgreementStatus(existingInd.sp);
  check('existing individual seller now needs to accept v5', !st1.ok && st1.reason === 'agreement_update_required' && st1.current_version_int === next, st1);
  let blocked = null; try { await agreements.assertCurrentAgreementForPublish(existingInd.sp, { actorUserId: existingInd.uid, actorRole: 'seller' }); } catch (e) { blocked = e.code; }
  check('a new listing by that seller is held until v5 is accepted (409 AGREEMENT_REQUIRED)', blocked === 'AGREEMENT_REQUIRED', blocked);
  const ov = await agreements.assertCurrentAgreementForPublish(existingInd.sp, { actorUserId: admin, actorRole: 'admin' });
  check('admin override still available (audited)', ov && ov.overridden === true);
  const priorAgreements = await q(`SELECT id, status, template_version_id, md5(rendered_body) h FROM agreements WHERE seller_profile_id = $1 ORDER BY created_at`, [existingInd.sp]);
  const acc = await acceptCurrent(existingInd);
  const st2 = await agreements.currentAgreementStatus(existingInd.sp);
  check('existing individual seller accepts v5', st2.ok && st2.reason === 'signed_current' && st2.signed_version_int === next, st2);
  const sigRow = (await q(`SELECT s.signed_at, s.reviewed_acknowledged_at, s.content_sha256, a.template_version_id, a.signed_at a_signed FROM agreement_signatures s JOIN agreements a ON a.id = s.agreement_id WHERE a.id = $1`, [acc.agreement_id]))[0];
  check('acceptance pinned to v5 with timestamps and content hash', sigRow && sigRow.template_version_id === v5Id && sigRow.signed_at && sigRow.reviewed_acknowledged_at && sigRow.a_signed && /^[0-9a-f]{64}$/.test(sigRow.content_sha256));
  const audit = await q(`SELECT event_type FROM audit_log WHERE entity_id::text = $1 ORDER BY created_at`, [acc.agreement_id]);
  check('audit trail records issue and signature', audit.some((r) => r.event_type === 'agreement_signed') && audit.some((r) => /issued/.test(r.event_type)), audit.map((r) => r.event_type));
  const priorAfter = await q(`SELECT id, status, template_version_id, md5(rendered_body) h FROM agreements WHERE id = ANY($1::uuid[]) ORDER BY created_at`, [priorAgreements.map((r) => r.id)]);
  check('the seller\'s earlier signed agreement is unchanged', JSON.stringify(priorAfter) === JSON.stringify(priorAgreements));
  const frozenAfter = (await q(`SELECT pricing_model, platform_fee_bps, processing_fee_bps, buyer_premium_bps FROM auctions WHERE id = $1`, [a]))[0];
  check('accepting v5 does not change the frozen pricing of the seller\'s published auction', JSON.stringify(frozenAfter) === JSON.stringify(frozenBefore), frozenAfter);
  check('no published, active or closed auction pricing changed anywhere on staging', (await pricingHash()).h === before.pricing.h);

  // ---- new individual seller
  const newInd = await mkSeller('private', 'new-ind');
  const n0 = await agreements.currentAgreementStatus(newInd.sp);
  check('new individual seller must accept before a first listing', !n0.ok && n0.reason === 'agreement_required', n0);
  const nAcc = await acceptCurrent(newInd);
  const n1 = await agreements.currentAgreementStatus(newInd.sp);
  const nv = (await q(`SELECT template_version_id FROM agreements WHERE id = $1`, [nAcc.agreement_id]))[0];
  check('new individual seller signs v5 directly', n1.ok && nv.template_version_id === v5Id, n1);

  // ---- professional and storefront
  const p1 = await agreements.currentAgreementStatus(existingPro.sp);
  check('existing professional seller is asked to accept v5 the same way', !p1.ok && p1.reason === 'agreement_update_required', p1);
  const sfBefore = await agreements.storefrontAgreementStatus(existingPro.sp);
  console.log('INFO storefront status before v5 (staging current version predates storefront terms, so this may be update_required):', JSON.stringify(sfBefore));
  await acceptCurrent(existingPro);
  const p2 = await agreements.currentAgreementStatus(existingPro.sp);
  const sfAfter = await agreements.storefrontAgreementStatus(existingPro.sp);
  check('professional seller accepts v5; storefront status stays OK', p2.ok && sfAfter.ok, { p2, sfAfter });

  // ---- Auction Partner addendum isolation
  const addAfter = (await q(`SELECT md5(coalesce(string_agg(a.id::text||a.status, ',' ORDER BY a.id),'')) h FROM agreements a JOIN agreement_template_versions v ON v.id=a.template_version_id WHERE v.template_id = $1`, [ADDENDUM]))[0].h;
  check('Auction Partner addendum agreements untouched', addAfter === before.addendum);

  console.log('LABEL', label, 'v5 version_int', next);
  console.log('SUMMARY', results.filter(Boolean).length + '/' + results.length + ' passed');
  process.exit(results.every(Boolean) ? 0 : 1);
})().catch((e) => { console.error('ERROR', e.stack || e.message); process.exit(1); });
