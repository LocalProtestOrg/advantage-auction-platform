#!/usr/bin/env node
/*
 * staging-zero-fee-connect-dispute.js: STAGING ONLY, Stripe TEST only.
 * (1) Direct Deposit: a zero-fee individual auction paid with an immediately available test card, a TEST connected
 *     account, and a real Stripe transfer for exactly the calculated net (100% of the sold price).
 * (2) Dispute: a charge made with Stripe's dispute test card produces a Stripe-originated dispute; that real
 *     Stripe dispute object runs through the platform handler, holds the payout, and blocks the transfer.
 *   railway run --service advantage-staging --environment production node scripts/staging-zero-fee-connect-dispute.js
 */
const stamp = Date.now();
if (!(process.env.DATABASE_URL || '').includes('ep-royal-dawn-anarou3f')) { console.error('REFUSE: not the STAGING database.'); process.exit(2); }
if (!/^sk_test_/.test(process.env.STRIPE_SECRET_KEY || '')) { console.error('REFUSE: Stripe key is not a TEST key.'); process.exit(2); }
process.env.COMBINED_INVOICING_ENABLED = 'true';

const db = require('../src/db');
const Stripe = require('stripe');
const stripe = new Stripe(process.env.STRIPE_SECRET_KEY);
const results = [];
const check = (name, ok, detail) => { results.push(ok); console.log((ok ? 'PASS ' : 'FAIL ') + name + (detail !== undefined ? '  ' + JSON.stringify(detail) : '')); };
const q = async (sql, p) => (await db.query(sql, p)).rows;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const label = 'ZSF-CD-' + stamp;

async function mkUser(role, tag) {
  return (await q(`INSERT INTO users (email, password_hash, role, email_verified) VALUES ($1, 'x-not-a-login', $2, true) RETURNING id`, [`${label}-${tag}@example.invalid`, role]))[0].id;
}
async function mkBuyer(tag, card) {
  const id = await mkUser('buyer', tag);
  const cust = await stripe.customers.create({ email: `${label}-${tag}@example.invalid`, metadata: { zsf: label } });
  const pm = await stripe.paymentMethods.attach(card, { customer: cust.id });
  await stripe.customers.update(cust.id, { invoice_settings: { default_payment_method: pm.id } });
  await q(`UPDATE users SET stripe_customer_id = $2, stripe_customer_livemode = false WHERE id = $1`, [id, cust.id]);
  return id;
}
async function mkAuctionWithWin(sellerProfileId, buyerId, cents, title) {
  const a = (await q(`INSERT INTO auctions (seller_id, title, state, start_time, street_address, city, address_state, zip) VALUES ($1,$2,'draft', now() + interval '1 hour','1 Test Way','Newark','NJ','07102') RETURNING id`, [sellerProfileId, `${label} ${title}`]))[0].id;
  const lot = (await q(`INSERT INTO lots (auction_id, title, state) VALUES ($1,$2,'open') RETURNING id`, [a, `${label} lot`]))[0].id;
  return { a, lot, bid: () => q(`INSERT INTO bids (lot_id, bidder_user_id, amount_cents) VALUES ($1,$2,$3)`, [lot, buyerId, cents]) };
}
async function waitPaid(auctionId) {
  for (let i = 0; i < 14; i++) {
    const r = await q(`SELECT status FROM buyer_auction_invoices WHERE auction_id = $1`, [auctionId]);
    if (r.length && ['paid', 'payment_required', 'failed'].includes(r[0].status)) return r[0].status;
    await sleep(3000);
  }
  return 'timeout';
}

(async () => {
  const auctionService = require('../src/services/auctionService');
  const engine = require('../src/services/settlementEngine');
  const disputeService = require('../src/services/disputeService');
  const admin = (await q(`SELECT id FROM users WHERE role='admin' AND is_active ORDER BY created_at LIMIT 1`))[0].id;
  const opts = { actorRole: 'admin', overrideReason: 'staging end-to-end validation' };

  const sellerUid = await mkUser('seller', 'seller');
  const sp = (await q(`INSERT INTO seller_profiles (user_id, seller_type) VALUES ($1,'private') RETURNING id`, [sellerUid]))[0].id;

  // ---------- Part 1: Direct Deposit transfer
  const payer = await mkBuyer('payer', 'pm_card_bypassPending');
  const A = await mkAuctionWithWin(sp, payer, 20000, 'connect payout');
  await auctionService.publishAuction(A.a, admin, opts);
  await A.bid();
  await auctionService.closeAuction(A.a, admin);
  check('buyer combined invoice paid with available-funds test card', (await waitPaid(A.a)) === 'paid');
  for (const p of await q(`SELECT * FROM payments WHERE auction_id = $1 AND status = 'paid' AND stripe_fee_cents IS NULL`, [A.a])) await engine.captureStripeFeeForPayment(p);

  // A fully test-onboarded recipient account, created the same way as the platform's own (Accounts v2, transfers capability).
  const acct = await stripe.v2.core.accounts.create({
    contact_email: label + '-connect@example.invalid', dashboard: 'none', display_name: label,
    identity: { country: 'us', entity_type: 'individual', individual: { given_name: 'Test', surname: 'Seller', email: label + '-connect@example.invalid', phone: '0000000000',
      date_of_birth: { day: 1, month: 1, year: 1990 }, address: { line1: 'address_full_match', city: 'Newark', state: 'NJ', postal_code: '07102', country: 'us' },
      id_numbers: [{ type: 'us_ssn_last_4', value: '0000' }] }, attestations: { terms_of_service: { account: { date: new Date().toISOString(), ip: '127.0.0.1' } } } },
    defaults: { profile: { business_url: 'https://accessible.stripe.com' }, responsibilities: { fees_collector: 'application', losses_collector: 'application' }, currency: 'usd' },
    include: ['configuration.recipient'], configuration: { recipient: { capabilities: { stripe_balance: { stripe_transfers: { requested: true } } } } }, metadata: { zsf: label } });
  await stripe.accounts.createExternalAccount(acct.id, { external_account: 'btok_us' });
  await sleep(4000);
  await q(`INSERT INTO seller_payout_preferences (seller_user_id, payout_method, stripe_account_id, stripe_account_livemode, connect_status) VALUES ($1,'ach',$2,false,'onboarding')`, [sellerUid, acct.id]);
  let mapped = null;
  for (let i = 0; i < 12; i++) { mapped = await require('../src/services/stripeConnectService').syncAccountById(acct.id); if (mapped && mapped.connect_payouts_enabled) break; await sleep(5000); }
  const prefNow = await require('../src/services/payoutPreferenceService').getSellerPayoutPreference(sellerUid);
  check('platform status sync reads the test account as payout-ready', engine.connectPayoutReady(prefNow), { status: mapped && mapped.connect_status, transfers: mapped && mapped.connect_transfers_active, payouts: mapped && mapped.connect_payouts_enabled });

  const totals = await engine.computeSettlement(A.a);
  check('settlement net = 100% of the $200.00 sold price', totals.net_seller_proceeds_cents === 20000 && totals.credit_card_processing_fee_cents === 0 && totals.seller_platform_fee_cents === 0, { net: totals.net_seller_proceeds_cents });
  let paid = null, err = null;
  try { paid = await engine.paySellerViaTransfer(A.a, { actorId: admin, confirmedCompleted: true, finalAmountCents: totals.net_seller_proceeds_cents }); } catch (e) { err = e.message; }
  console.log('transfer result', JSON.stringify(paid || err).slice(0, 300));
  const sp1 = (await q(`SELECT settlement_status, stripe_transfer_id, final_amount_paid_cents, processing_fee_cents FROM seller_payouts WHERE auction_id = $1`, [A.a]))[0];
  check('seller payout paid through Stripe Connect for the full 20000', sp1 && sp1.settlement_status === 'paid' && sp1.final_amount_paid_cents === 20000 && !!sp1.stripe_transfer_id, sp1 || err);
  if (sp1 && sp1.stripe_transfer_id) {
    const tr = await stripe.transfers.retrieve(sp1.stripe_transfer_id);
    check('Stripe transfer exists for exactly 20000 to the connected account', tr.amount === 20000 && tr.destination === acct.id, { id: tr.id, amount: tr.amount });
  }

  // ---------- Part 2: Stripe-originated dispute
  const disputer = await mkBuyer('disputer', 'pm_card_createDispute');
  const D = await mkAuctionWithWin(sp, disputer, 10000, 'dispute');
  await auctionService.publishAuction(D.a, admin, opts);
  await D.bid();
  await auctionService.closeAuction(D.a, admin);
  check('dispute-card buyer charge succeeds (the dispute follows)', (await waitPaid(D.a)) === 'paid');
  const intent = (await q(`SELECT payment_intent_id FROM payments WHERE auction_id = $1 AND status = 'paid'`, [D.a]))[0].payment_intent_id;
  let dispute = null;
  for (let i = 0; i < 20 && !dispute; i++) { const l = await stripe.disputes.list({ payment_intent: intent, limit: 1 }); dispute = l.data[0]; if (!dispute) await sleep(3000); }
  check('Stripe itself created a dispute for the test charge', !!dispute, dispute && { id: dispute.id, reason: dispute.reason, status: dispute.status });
  if (dispute) {
    let row = null;
    for (let i = 0; i < 30 && !row; i++) { row = (await q(`SELECT id, status FROM payment_disputes WHERE stripe_dispute_id = $1`, [dispute.id]))[0]; if (!row) await sleep(3000); }
    const viaWebhook = !!row;
    check('dispute recorded by a SIGNED Stripe webhook delivery to the staging endpoint (handler not invoked by this script)', viaWebhook, row);
    if (!row) { await disputeService.handleDisputeEvent({ id: 'evt_zsf_' + stamp, type: 'charge.dispute.created', data: { object: dispute } }, { getStripe: () => stripe }); row = (await q(`SELECT id, status FROM payment_disputes WHERE stripe_dispute_id = $1`, [dispute.id]))[0]; check('fallback: handler invoked directly with the real Stripe object', !!row, row); }
    const ev = (await q(`SELECT event_type, status FROM stripe_webhook_events WHERE event_type LIKE 'charge.dispute.%' ORDER BY received_at DESC LIMIT 3`));
    console.log('webhook events seen', JSON.stringify(ev));
    // idempotency: the same dispute event again must not create a second record
    await disputeService.handleDisputeEvent({ id: 'evt_zsf_replay_' + stamp, type: 'charge.dispute.created', data: { object: dispute } }, { getStripe: () => stripe });
    const cnt = (await q(`SELECT count(*)::int n FROM payment_disputes WHERE stripe_dispute_id = $1`, [dispute.id]))[0].n;
    check('replaying the same dispute event is idempotent (one record)', cnt === 1, cnt);
    // security: an unsigned or wrongly signed POST to the webhook endpoint is rejected
    const bad = await fetch('https://advantage-staging-production.up.railway.app/api/payments/webhook', { method: 'POST', headers: { 'Content-Type': 'application/json', 'Stripe-Signature': 't=1,v1=deadbeef' }, body: JSON.stringify({ id: 'evt_fake', type: 'charge.dispute.created', data: { object: { id: 'dp_fake' } } }) });
    check('unsigned/forged webhook is rejected (4xx)', bad.status >= 400 && bad.status < 500, bad.status);
    check('forged dispute created no record', (await q(`SELECT count(*)::int n FROM payment_disputes WHERE stripe_dispute_id = 'dp_fake'`))[0].n === 0);
    const hold = (await q(`SELECT settlement_status FROM seller_payouts WHERE auction_id = $1`, [D.a]))[0];
    check('seller payout on hold for the disputed auction', hold && hold.settlement_status === 'on_hold', hold);
    const t2 = await engine.computeSettlement(D.a);
    let blocked = null; try { await engine.paySellerViaTransfer(D.a, { actorId: admin, confirmedCompleted: true, finalAmountCents: t2.net_seller_proceeds_cents }); } catch (e) { blocked = e.message; }
    check('transfer is refused while the dispute is open', !!blocked, blocked);
  }
  console.log('SUMMARY', results.filter(Boolean).length + '/' + results.length + ' passed');
  process.exit(results.every(Boolean) ? 0 : 1);
})().catch((e) => { console.error('ERROR', e.stack || e.message); process.exit(1); });
