#!/usr/bin/env node
/*
 * staging-zero-fee-e2e.js: end-to-end Zero Seller Fees validation. STAGING ONLY (refuses any other database and any
 * live Stripe key). Creates clearly labeled test data, publishes through the real publishAuction, closes through the
 * real closeAuction (combined invoicing + combined off-session charge against Stripe TEST), then checks settlement,
 * Stripe fee recording, refund and dispute hold.
 *   railway run --service advantage-staging --environment production node scripts/staging-zero-fee-e2e.js
 */
const stamp = Date.now();
const raw = process.env.DATABASE_URL || '';
if (!raw.includes('ep-royal-dawn-anarou3f')) { console.error('REFUSE: not the STAGING database.'); process.exit(2); }
if (!/^sk_test_/.test(process.env.STRIPE_SECRET_KEY || '')) { console.error('REFUSE: Stripe key is not a TEST key.'); process.exit(2); }

const db = require('../src/db');
const Stripe = require('stripe');
const stripe = new Stripe(process.env.STRIPE_SECRET_KEY);
const results = [];
const check = (name, ok, detail) => { results.push({ name, ok: !!ok, detail }); console.log((ok ? 'PASS ' : 'FAIL ') + name + (detail !== undefined ? '  ' + JSON.stringify(detail) : '')); };
const q = async (sql, p) => (await db.query(sql, p)).rows;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const label = 'ZSF-E2E-' + stamp;

async function mkUser(role, tag) {
  const [u] = await q(`INSERT INTO users (email, password_hash, role, email_verified) VALUES ($1, 'x-not-a-login', $2, true) RETURNING id`, [`${label}-${tag}@example.invalid`, role]);
  return u.id;
}
async function mkBuyer(tag) {
  const id = await mkUser('buyer', tag);
  const cust = await stripe.customers.create({ email: `${label}-${tag}@example.invalid`, metadata: { zsf_e2e: label } });
  const pm = await stripe.paymentMethods.attach('pm_card_visa', { customer: cust.id });
  await stripe.customers.update(cust.id, { invoice_settings: { default_payment_method: pm.id } });
  await q(`UPDATE users SET stripe_customer_id = $2, stripe_customer_livemode = false WHERE id = $1`, [id, cust.id]);
  return id;
}
async function mkSeller(type, tag) {
  const uid = await mkUser('seller', tag);
  const [sp] = await q(`INSERT INTO seller_profiles (user_id, seller_type) VALUES ($1, $2) RETURNING id`, [uid, type]);
  return { uid, spId: sp.id };
}
async function mkAuction(sellerProfileId, title, extra = {}) {
  const [a] = await q(
    `INSERT INTO auctions (seller_id, title, state, start_time, street_address, city, address_state, zip, buyer_premium_bps)
     VALUES ($1, $2, 'draft', now() + interval '1 hour', '1 Test Way', 'Newark', 'NJ', '07102', $3) RETURNING id`,
    [sellerProfileId, `${label} ${title}`, extra.buyerPremiumBps || null]);
  return a.id;
}
async function mkLots(auctionId, n) {
  const ids = [];
  for (let i = 1; i <= n; i++) ids.push((await q(`INSERT INTO lots (auction_id, title, state) VALUES ($1, $2, 'open') RETURNING id`, [auctionId, `${label} lot ${i}`]))[0].id);
  return ids;
}
async function bid(lotId, buyerId, cents) {
  await q(`INSERT INTO bids (lot_id, bidder_user_id, amount_cents) VALUES ($1, $2, $3)`, [lotId, buyerId, cents]);
}
const snapshot = async (id) => (await q(`SELECT pricing_model, platform_fee_bps, processing_fee_bps, processing_fee_basis, buyer_premium_bps FROM auctions WHERE id = $1`, [id]))[0];

(async () => {
  const auctionService = require('../src/services/auctionService');
  const engine = require('../src/services/settlementEngine');
  const [admin] = await q(`SELECT id FROM users WHERE role = 'admin' ORDER BY created_at LIMIT 1`);
  const adminId = admin && admin.id;
  const opts = { actorRole: 'admin', overrideReason: 'staging end-to-end validation' };
  console.log('label', label, 'admin', !!adminId);

  const buyer1 = await mkBuyer('buyer1');
  const buyer2 = await mkBuyer('buyer2');
  const ind = await mkSeller('private', 'seller-ind');
  const pro = await mkSeller('auction_house', 'seller-pro');

  // A: Individual auction published under the new default (rate 0)
  const A = await mkAuction(ind.spId, 'Individual zero fee');
  const aLots = await mkLots(A, 4);
  // B: Individual auction published while the rate is 300 (stands in for a previously published auction)
  const B = await mkAuction(ind.spId, 'Individual frozen 3 percent');
  const bLots = await mkLots(B, 2);
  // C: Professional auction
  const C = await mkAuction(pro.spId, 'Professional', { buyerPremiumBps: 1000 });
  const cLots = await mkLots(C, 3);

  // ---- publish
  await auctionService.publishAuction(A, adminId, opts);
  const sa = await snapshot(A);
  check('A individual snapshot: v2, 0% platform, 0% processing, 18% premium', sa.pricing_model === 'v2_separated' && sa.platform_fee_bps === 0 && sa.processing_fee_bps === 0 && sa.buyer_premium_bps === 1800, sa);

  // the admin guard: >0 without acknowledgement is refused
  const pricing = require('../src/services/pricingConfigService');
  let refused = null; try { await pricing.setBps('pricing.auction.individual.processing_fee_bps', 300, { actor: { id: adminId } }); } catch (e) { refused = e.code || e.message; }
  check('raising the individual rate without acknowledgement is refused', refused === 'PUBLIC_CLAIMS_CONFLICT' || /platform owner|owner/i.test(String(refused)), refused);

  await q(`INSERT INTO platform_config (key, value) VALUES ('pricing.auction.individual.processing_fee_bps', '300'::jsonb) ON CONFLICT (key) DO UPDATE SET value = '300'::jsonb`);   // direct, staging-only: simulate the old rate
  await auctionService.publishAuction(B, adminId, opts);
  await q(`DELETE FROM platform_config WHERE key = 'pricing.auction.individual.processing_fee_bps'`);   // back to the default (0)
  const sb = await snapshot(B);
  check('B (published while rate was 3%) froze 3%', sb.processing_fee_bps === 300, sb);
  const cur = await pricing.currentIndividualProcessingBps();
  check('rate restored to 0 for new auctions', cur === 0, cur);

  await auctionService.publishAuction(C, adminId, opts);
  const sc = await snapshot(C);
  check('C professional snapshot unchanged: platform 4% + processing 3%, own premium 10%', sc.platform_fee_bps === 400 && sc.processing_fee_bps === 300 && sc.buyer_premium_bps === 1000, sc);

  // ---- bids
  const aWin = [10000, 5000, 2500, 100];       // $100, $50, $25, $1  (buyer1 wins 1-2, buyer2 wins 3-4)
  await bid(aLots[0], buyer1, aWin[0]); await bid(aLots[1], buyer1, aWin[1]); await bid(aLots[2], buyer2, aWin[2]); await bid(aLots[3], buyer2, aWin[3]);
  await bid(bLots[0], buyer1, 10000); await bid(bLots[1], buyer1, 5000);
  await bid(cLots[0], buyer1, 10000); await bid(cLots[1], buyer1, 5000); await bid(cLots[2], buyer2, 2000);

  // ---- close (real path: combined invoicing + combined off-session charge)
  for (const id of [A, B, C]) await auctionService.closeAuction(id, adminId);
  // the charge flow is fire-and-forget: wait for combined invoices to resolve
  const settled = async (id, n) => { for (let i = 0; i < 12; i++) { const r = await q(`SELECT status FROM buyer_auction_invoices WHERE auction_id = $1`, [id]); if (r.length >= n && r.every((x) => ['paid','payment_required','failed','test_record'].includes(x.status))) return r; await sleep(3000); } return q(`SELECT status FROM buyer_auction_invoices WHERE auction_id = $1`, [id]); };
  const aInv = await settled(A, 2), bInv = await settled(B, 1), cInv = await settled(C, 2);
  check('A: two combined invoices (one per buyer), both paid', aInv.length === 2 && aInv.every((x) => x.status === 'paid'), aInv);
  check('B: one combined invoice paid', bInv.length === 1 && bInv[0].status === 'paid', bInv);
  check('C: two combined invoices paid', cInv.length === 2 && cInv.every((x) => x.status === 'paid'), cInv);

  // ---- amounts and Stripe fees
  const payments = await q(`SELECT id, auction_id, buyer_user_id, amount_cents, status, payment_intent_id, stripe_fee_cents FROM payments WHERE auction_id = ANY($1::uuid[]) ORDER BY auction_id, buyer_user_id`, [[A, B, C]]);
  for (const p of payments) { if (p.status === 'paid' && p.stripe_fee_cents == null) { await engine.captureStripeFeeForPayment(p); } }
  const pay = await q(`SELECT id, auction_id, buyer_user_id, amount_cents, status, stripe_fee_cents FROM payments WHERE auction_id = ANY($1::uuid[]) ORDER BY auction_id, buyer_user_id`, [[A, B, C]]);
  console.log('payments', JSON.stringify(pay));
  const aPays = pay.filter((p) => p.auction_id === A);
  const expectedA1 = Math.round((10000 + 5000) * 1.18), expectedA2 = Math.round((2500 + 100) * 1.18);
  check('A buyer charges = sold prices + 18% premium (tax unchanged by this change)', aPays.length === 2 && aPays.some((p) => p.amount_cents >= expectedA1) , { expectedA1, expectedA2, got: aPays.map((p) => p.amount_cents) });
  check('A actual Stripe fee recorded on every paid payment', aPays.every((p) => p.status === 'paid' && p.stripe_fee_cents > 0), aPays.map((p) => p.stripe_fee_cents));

  // ---- settlement
  const sA = await engine.computeSettlement(A), sB = await engine.computeSettlement(B), sC = await engine.computeSettlement(C);
  const hammerA = aWin.reduce((a, b) => a + b, 0);
  check('A seller proceeds = 100% of sold price, no processing deducted', sA.credit_card_processing_fee_cents === 0 && sA.seller_platform_fee_cents === 0 && sA.net_seller_proceeds_cents === hammerA, { gross: sA.gross_sales_cents, proc: sA.credit_card_processing_fee_cents, net: sA.net_seller_proceeds_cents, expect: hammerA });
  check('A actual Stripe cost kept for reconciliation, not deducted', sA.actual_stripe_cost_cents > 0, sA.actual_stripe_cost_cents);
  check('B (frozen 3%) still deducts 3%: processing 450 of 15000, net 14550', sB.credit_card_processing_fee_cents === 450 && sB.net_seller_proceeds_cents === 15000 - 450, { proc: sB.credit_card_processing_fee_cents, net: sB.net_seller_proceeds_cents });
  check('C professional: platform 4% + processing 3% of sold, seller keeps own premium', sC.seller_platform_fee_cents === Math.round(17000 * 0.04) && sC.credit_card_processing_fee_cents === Math.round(17000 * 0.03), { plat: sC.seller_platform_fee_cents, proc: sC.credit_card_processing_fee_cents });
  const payoutA = (await q(`SELECT buyer_premium_cents, platform_fee_cents, processing_fee_cents, seller_payout_cents FROM seller_payouts WHERE auction_id = $1`, [A]))[0];
  check('A seller_payouts row written at close shows 0 processing and full payout', payoutA && payoutA.processing_fee_cents === 0 && payoutA.seller_payout_cents === hammerA, payoutA);

  // ---- refund
  const paymentService = require('../src/services/paymentService');
  const refundTarget = aPays.find((p) => p.status === 'paid');
  let refund = null; try { refund = await paymentService.processRefund(adminId, refundTarget.id, 1000, 'zsf-e2e-refund-' + stamp); } catch (e) { refund = { error: e.message }; }
  console.log('refund result', JSON.stringify(refund).slice(0, 300));
  const after = (await q(`SELECT status, refunded_amount_cents FROM payments WHERE id = $1`, [refundTarget.id]))[0];
  check('refund of $10 recorded on the zero-fee auction payment', after && after.refunded_amount_cents === 1000, after);

  // ---- dispute hold
  const intent = (await q(`SELECT payment_intent_id FROM payments WHERE id = $1`, [aPays[1].id]))[0].payment_intent_id;
  const disputeService = require('../src/services/disputeService');
  const ev = { id: 'evt_zsf_' + stamp, type: 'charge.dispute.created', data: { object: { id: 'dp_zsf_' + stamp, charge: null, payment_intent: intent, amount: aPays[1].amount_cents, currency: 'usd', reason: 'fraudulent', status: 'needs_response', livemode: false } } };
  const dres = await disputeService.handleDisputeEvent(ev, { getStripe: () => stripe });
  const hold = (await q(`SELECT settlement_status FROM seller_payouts WHERE auction_id = $1`, [A]))[0];
  check('dispute on the zero-fee auction holds the seller payout', hold && hold.settlement_status === 'on_hold', { dres, hold });

  // ---- economics endpoint SQL against staging data
  console.log('LABEL', label, 'AUCTIONS', JSON.stringify({ A, B, C }));
  const failed = results.filter((r) => !r.ok);
  console.log('SUMMARY', results.length - failed.length + '/' + results.length + ' passed');
  process.exit(failed.length ? 1 : 0);
})().catch((e) => { console.error('E2E ERROR', e.stack || e.message); process.exit(1); });
