'use strict';

/**
 * Financial performance and the Growth Calculator.
 *
 *   ACTUAL     recorded revenue (settlement records and storefront orders) minus recorded expenses. Read-only.
 *   PROJECTED  scenarios and straight-line projections. Labelled as projections, never mixed with actuals.
 *
 * The calculator uses today's approved pricing by calling the same settlement function the platform settles with
 * (billingTermsService.settlement) and the storefront rates from storefrontChannelService. It holds no percentage of
 * its own, so a later pricing change flows in automatically, and it never writes to pricing, accounting, payments or
 * settlement. Saving a scenario writes only to the Command Center's own scenario table.
 */

const db = require('../../db');
const periods = require('./periods');
const rules = require('./countingRules');
const metrics = require('./metricsService');
const billing = require('../billingTermsService');
const { FEE_BPS } = require('../storefrontChannelService');

const A = rules.realAuctionSql('a');
const reasonOf = (e) => String((e && e.message) || e || 'unknown error').slice(0, 160);
const n = (x) => Number(x || 0);
const round = (x) => Math.round(x);
const clampNum = (v, lo, hi, d) => { const x = Number(v); return Number.isFinite(x) ? Math.min(hi, Math.max(lo, x)) : d; };

// ── actuals ────────────────────────────────────────────────────────────────────────────────────

async function actual({ period = 'current_month', from = null, to = null, now = new Date(), runner = db } = {}) {
  const p = periods.resolvePeriod(period, { from, to, now });
  const lines = []; const unavailable = [];
  const add = (key, label, cents, extra = {}) => lines.push({ key, label, cents, ...extra });
  const guard = async (key, label, fn) => { try { return await fn(); } catch (e) { unavailable.push({ key, label, reason: reasonOf(e) }); return null; } };

  const rev = await guard('revenue', 'Platform revenue', () => metrics.revenueFor(runner, p.start, p.end));
  if (rev) {
    add('auction_platform_fee', 'Auction platform fees (Professional Sellers)', rev.auction_platform_fee_cents, { kind: 'revenue' });
    add('auction_buyer_premium', 'Buyer premium retained (Individual Sellers)', rev.auction_buyer_premium_cents, { kind: 'revenue' });
    add('storefront_commission', 'Storefront commissions', rev.storefront_commission_cents, { kind: 'revenue' });
  }
  const processing = await guard('processing', 'Payment processing expense', async () => {
    const r = await runner.query(
      `SELECT COALESCE(sum(pay.stripe_fee_cents),0)::bigint AS fee, count(*) FILTER (WHERE pay.stripe_fee_cents IS NULL)::int AS missing
         FROM payments pay JOIN auctions a ON a.id = pay.auction_id
        WHERE pay.status = 'paid' AND ${A} AND pay.charged_at >= $1 AND pay.charged_at < $2`, [p.start, p.end]);
    return { cents: n(r.rows[0].fee), missing: r.rows[0].missing };
  });
  if (processing) add('processing_expense', 'Payment processing (actual, auction payments)', processing.cents, { kind: 'expense', note: processing.missing ? `${processing.missing} paid payment(s) have no recorded processor fee yet` : 'Storefront order processing cost is not recorded per order, so it is not included.' });
  const spend = await guard('marketing', 'Marketing expense', () => metrics.marketingSpendFor(runner, p.start, p.end));
  if (spend) add('marketing_expense', 'Marketing', spend.total_cents, { kind: 'expense', parts: spend });
  const manual = await guard('expenses', 'Software and other expenses', async () => (await runner.query(
    `SELECT category, COALESCE(sum(amount_cents),0)::bigint AS c, count(*)::int AS entries FROM cc_expenses
      WHERE category IN ('software','other') AND month >= ($1 AT TIME ZONE 'America/New_York')::date AND month < ($2 AT TIME ZONE 'America/New_York')::date GROUP BY category`, [p.start, p.end])).rows);
  let softwareRecorded = false; let otherRecorded = false;
  if (manual) {
    const by = Object.fromEntries(manual.map((r) => [r.category, r]));
    softwareRecorded = !!(by.software && by.software.entries); otherRecorded = !!(by.other && by.other.entries);
    add('software_expense', 'Software', n(by.software && by.software.c), { kind: 'expense', recorded: softwareRecorded });
    add('other_expense', 'Other operating', n(by.other && by.other.c), { kind: 'expense', recorded: otherRecorded });
  }

  const refunds = await guard('refunds', 'Refunds', async () => {
    const a = (await runner.query(`SELECT COALESCE(sum(pay.refunded_amount_cents),0)::bigint AS c, count(*) FILTER (WHERE pay.refunded_amount_cents > 0)::int AS k
        FROM payments pay JOIN auctions a ON a.id = pay.auction_id WHERE ${A} AND pay.refunded_at >= $1 AND pay.refunded_at < $2`, [p.start, p.end])).rows[0];
    const o = (await runner.query(`SELECT COALESCE(sum(refunded_amount_cents),0)::bigint AS c, count(*) FILTER (WHERE refunded_amount_cents > 0)::int AS k
        FROM marketplace_orders WHERE is_demo IS NOT TRUE AND refunded_at >= $1 AND refunded_at < $2`, [p.start, p.end])).rows[0];
    return { cents: n(a.c) + n(o.c), count: a.k + o.k };
  });
  const disputes = await guard('disputes', 'Disputes', async () => {
    const r = (await runner.query(`SELECT count(*)::int AS k, COALESCE(sum(amount_cents),0)::bigint AS c, count(*) FILTER (WHERE closed_at IS NULL)::int AS open FROM payment_disputes WHERE opened_at >= $1 AND opened_at < $2`, [p.start, p.end])).rows[0];
    return { count: r.k, cents: n(r.c), open: r.open };
  });

  const revenueCents = lines.filter((l) => l.kind === 'revenue').reduce((s, l) => s + l.cents, 0);
  const expenseCents = lines.filter((l) => l.kind === 'expense').reduce((s, l) => s + l.cents, 0);
  const complete = !unavailable.length && softwareRecorded && otherRecorded && !!processing;
  const gaps = [];
  if (!softwareRecorded) gaps.push('No software expense is recorded for this period.');
  if (!otherRecorded) gaps.push('No other operating expense is recorded for this period.');
  if (unavailable.length) gaps.push(`${unavailable.length} source(s) could not be read.`);
  const profit = (rev && processing && spend) ? revenueCents - expenseCents : null;

  return {
    period: { key: p.key, description: p.description, partial: p.partial, start: p.start.toISOString(), end: p.end.toISOString() },
    basis: 'ACTUAL (recorded)', lines, unavailable,
    revenue_cents: rev ? revenueCents : null, expense_cents: expenseCents, profit_cents: profit,
    profit_status: profit == null ? 'unavailable' : complete ? 'actual' : 'partial', gaps,
    info: { refunds, disputes, processing_collected_from_sellers_cents: rev ? rev.processing_collected_cents : null,
      auction_hammer_cents: rev ? rev.auction_hammer_cents : null, storefront_volume_cents: rev ? rev.storefront_volume_cents : null,
      auctions_settled: rev ? rev.auction_settlements : null, storefront_orders: rev ? rev.storefront_orders : null,
      note: 'Refunds and disputes are reported for visibility and are not netted into the profit line, except that storefront orders with any refund are left out of recorded commission.' },
  };
}

/** Straight-line month-end estimate from the month so far. Labelled ESTIMATE. */
async function monthEstimate({ now = new Date(), runner = db } = {}) {
  const a = await actual({ period: 'current_month', now, runner });
  const t = periods.etParts(now);
  const dim = new Date(Date.UTC(t.y, t.m, 0)).getUTCDate();
  const elapsed = Math.max(1, t.d);
  const scale = dim / elapsed;
  const variable = a.lines.filter((l) => l.key !== 'software_expense' && l.key !== 'other_expense');
  const fixed = a.lines.filter((l) => l.key === 'software_expense' || l.key === 'other_expense');
  const estRevenue = a.revenue_cents == null ? null : round(variable.filter((l) => l.kind === 'revenue').reduce((s, l) => s + l.cents, 0) * scale);
  const estVariable = round(variable.filter((l) => l.kind === 'expense').reduce((s, l) => s + l.cents, 0) * scale);
  const estFixed = fixed.reduce((s, l) => s + l.cents, 0);
  return { basis: 'ESTIMATE (straight-line projection of the month so far)', month_day: elapsed, days_in_month: dim,
    estimated_revenue_cents: estRevenue, estimated_expense_cents: estVariable + estFixed,
    estimated_profit_cents: estRevenue == null ? null : estRevenue - estVariable - estFixed,
    caveat: 'Early in a month, or in a month with lumpy auction closes, this swings widely. It is not a forecast of any single auction.' };
}

// ── goals ──────────────────────────────────────────────────────────────────────────────────────

const monthStart = (d) => `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-01`;
function validMonth(s) { return /^\d{4}-\d{2}-01$/.test(String(s || '')) ? s : null; }

async function getGoals({ month = null, now = new Date(), runner = db } = {}) {
  const t = periods.etParts(now);
  const m = validMonth(month) || `${t.y}-${String(t.m).padStart(2, '0')}-01`;
  const rows = (await runner.query(`SELECT metric, target_cents FROM cc_goals WHERE month = $1`, [m])).rows;
  const goals = Object.fromEntries(rows.map((r) => [r.metric, n(r.target_cents)]));
  const a = await actual({ period: 'current_month', now, runner });
  const est = await monthEstimate({ now, runner });
  const prog = (target, value) => (target > 0 && value != null ? Math.min(999, Math.round((value / target) * 1000) / 10) : null);
  return { month: m,
    revenue: { target_cents: goals.revenue ?? null, actual_cents: a.revenue_cents, progress_pct: prog(goals.revenue, a.revenue_cents), estimated_month_end_cents: est.estimated_revenue_cents },
    profit: { target_cents: goals.profit ?? null, actual_cents: a.profit_cents, actual_status: a.profit_status, progress_pct: prog(goals.profit, a.profit_cents), estimated_month_end_cents: est.estimated_profit_cents },
    note: 'Progress compares recorded actuals with the goal. The estimate column is a projection.' };
}

async function setGoal({ month, metric, target_cents, userId = null, runner = db }) {
  const m = validMonth(month);
  if (!m) { const e = new Error('Month must be the first day of a month (YYYY-MM-01).'); e.status = 400; throw e; }
  if (!['revenue', 'profit'].includes(metric)) { const e = new Error('Goal metric must be revenue or profit.'); e.status = 400; throw e; }
  const cents = Number(target_cents);
  if (!Number.isInteger(cents) || cents < 0) { const e = new Error('Goal must be a whole number of cents, zero or more.'); e.status = 400; throw e; }
  await runner.query(
    `INSERT INTO cc_goals (month, metric, target_cents, updated_by) VALUES ($1,$2,$3,$4)
     ON CONFLICT (month, metric) DO UPDATE SET target_cents = EXCLUDED.target_cents, updated_by = EXCLUDED.updated_by, updated_at = now()`, [m, metric, cents, userId]);
  return { month: m, metric, target_cents: cents };
}

// ── expenses (manual) ──────────────────────────────────────────────────────────────────────────

async function addExpense({ month, category, label, amount_cents, userId = null, runner = db }) {
  const m = validMonth(month);
  if (!m) { const e = new Error('Month must be the first day of a month (YYYY-MM-01).'); e.status = 400; throw e; }
  if (!['software', 'marketing', 'other'].includes(category)) { const e = new Error('Expense category must be software, marketing or other.'); e.status = 400; throw e; }
  const cents = Number(amount_cents);
  if (!Number.isInteger(cents) || cents < 0) { const e = new Error('Amount must be a whole number of cents, zero or more.'); e.status = 400; throw e; }
  const text = String(label || '').trim().slice(0, 120);
  if (!text) { const e = new Error('Describe the expense.'); e.status = 400; throw e; }
  const r = await runner.query(`INSERT INTO cc_expenses (month, category, label, amount_cents, created_by) VALUES ($1,$2,$3,$4,$5) RETURNING id, month, category, label, amount_cents`, [m, category, text, cents, userId]);
  return r.rows[0];
}
async function listExpenses({ month = null, runner = db } = {}) {
  const r = await runner.query(`SELECT id, month, category, label, amount_cents, created_at FROM cc_expenses ${month ? 'WHERE month = $1' : ''} ORDER BY month DESC, created_at DESC LIMIT 200`, month ? [month] : []);
  return r.rows;
}
async function deleteExpense(id, runner = db) { return (await runner.query(`DELETE FROM cc_expenses WHERE id = $1`, [id])).rowCount; }

// ── growth calculator ──────────────────────────────────────────────────────────────────────────

/** Current approved economics, from the platform's own functions and constants (never copied numbers). */
function pricingBasis() {
  const proSample = billing.settlement({ sellerType: 'auction_house', hammerCents: 1000000, buyerPremiumCents: 0, platformFeeBps: null, processingFeeBps: null, pricingModel: 'v2_separated' });
  const indSample = billing.settlement({ sellerType: 'private', hammerCents: 1000000, buyerPremiumCents: Math.round(1000000 * billing.DEFAULT_BUYER_PREMIUM_BPS / 10000), platformFeeBps: null, processingFeeBps: null, pricingModel: 'v2_separated' });
  return {
    professional_platform_fee_bps: proSample.platform_fee_bps, processing_fee_bps: billing.DEFAULT_PROCESSING_FEE_BPS,
    individual_buyer_premium_bps: billing.DEFAULT_BUYER_PREMIUM_BPS, individual_platform_fee_bps: indSample.platform_fee_bps,
    storefront_website_bps: FEE_BPS.seller_website, storefront_marketplace_bps: FEE_BPS.marketplace,
    source: 'billingTermsService.settlement and storefrontChannelService (current approved pricing)',
  };
}

/** Recorded economics to seed the calculator. Every field is null when it cannot be read. */
async function assumptions({ runner = db } = {}) {
  const out = { pricing: pricingBasis(), recorded: {}, unavailable: [] };
  const g = async (key, fn) => { try { out.recorded[key] = await fn(); } catch (e) { out.recorded[key] = null; out.unavailable.push({ key, reason: reasonOf(e) }); } };
  await g('auctions_per_month_90d', async () => {
    const r = (await runner.query(`SELECT count(*)::numeric c FROM seller_payouts s JOIN auctions a ON a.id = s.auction_id WHERE s.voided_at IS NULL AND ${A} AND s.created_at > now() - interval '90 days'`)).rows[0];
    return Math.round((n(r.c) / 3) * 10) / 10;
  });
  await g('avg_hammer_per_auction_cents', async () => {
    const r = (await runner.query(`SELECT avg(s.gross_revenue_cents)::numeric v FROM seller_payouts s JOIN auctions a ON a.id = s.auction_id WHERE s.voided_at IS NULL AND ${A} AND s.gross_revenue_cents > 0`)).rows[0];
    return r.v == null ? null : round(n(r.v));
  });
  await g('professional_share_of_auctions', async () => {
    const r = (await runner.query(`SELECT count(*) FILTER (WHERE sp.seller_type IN (${rules.PRO_LIST_SQL}))::numeric pro, count(*)::numeric tot FROM seller_payouts s JOIN auctions a ON a.id = s.auction_id LEFT JOIN seller_profiles sp ON sp.id = a.seller_id WHERE s.voided_at IS NULL AND ${A}`)).rows[0];
    return n(r.tot) ? Math.round((n(r.pro) / n(r.tot)) * 1000) / 10 : null;
  });
  await g('processor_effective_rate_bps', async () => {
    const r = (await runner.query(`SELECT sum(stripe_fee_cents)::numeric fee, sum(amount_cents)::numeric amt FROM payments WHERE status = 'paid' AND stripe_fee_cents IS NOT NULL AND charged_at > now() - interval '180 days'`)).rows[0];
    return n(r.amt) ? round((n(r.fee) / n(r.amt)) * 10000) : null;
  });
  await g('storefront_monthly_volume_cents_90d', async () => {
    const r = (await runner.query(`SELECT COALESCE(sum(item_price_cents),0)::numeric v FROM marketplace_orders WHERE payment_status = 'paid' AND is_demo IS NOT TRUE AND paid_at > now() - interval '90 days'`)).rows[0];
    return round(n(r.v) / 3);
  });
  return out;
}

/**
 * Project a scenario month by month. Pure given its inputs; the pricing comes from the platform's own settlement
 * function. Inputs are clamped so a bad number cannot produce nonsense or an unbounded loop.
 */
function projectScenario(raw = {}) {
  const px = pricingBasis();
  const i = {
    months: Math.round(clampNum(raw.months, 1, 36, 12)),
    auctions_per_month: clampNum(raw.auctions_per_month, 0, 100000, 4),
    avg_hammer_per_auction_cents: round(clampNum(raw.avg_hammer_per_auction_cents, 0, 1e10, 2500000)),
    lots_per_auction: clampNum(raw.lots_per_auction, 1, 5000, 80),
    professional_share_pct: clampNum(raw.professional_share_pct, 0, 100, 60),
    storefront_monthly_volume_cents: round(clampNum(raw.storefront_monthly_volume_cents, 0, 1e11, 0)),
    storefront_website_share_pct: clampNum(raw.storefront_website_share_pct, 0, 100, 0),
    monthly_growth_pct: clampNum(raw.monthly_growth_pct, -50, 200, 0),
    processor_rate_bps: clampNum(raw.processor_rate_bps, 0, 1000, 290),
    processor_fixed_cents: clampNum(raw.processor_fixed_cents, 0, 200, 30),
    payments_per_auction: clampNum(raw.payments_per_auction, 0, 5000, 25),
    refund_pct: clampNum(raw.refund_pct, 0, 50, 1),
    marketing_monthly_cents: round(clampNum(raw.marketing_monthly_cents, 0, 1e10, 0)),
    software_monthly_cents: round(clampNum(raw.software_monthly_cents, 0, 1e10, 0)),
    other_monthly_cents: round(clampNum(raw.other_monthly_cents, 0, 1e10, 0)),
  };
  const proFrac = i.professional_share_pct / 100;
  const rows = []; let breakEven = null;
  const totals = { revenue: 0, expenses: 0, profit: 0, sales_volume: 0 };
  for (let m = 1; m <= i.months; m++) {
    const g = Math.pow(1 + i.monthly_growth_pct / 100, m - 1);
    const auctions = i.auctions_per_month * g;
    const proA = auctions * proFrac; const indA = auctions - proA;
    const hammer = i.avg_hammer_per_auction_cents;
    const perLotHammer = Math.round(hammer / i.lots_per_auction);
    const lotBp = billing.lotBuyerPremiumCents(perLotHammer, billing.DEFAULT_BUYER_PREMIUM_BPS);
    const pro = billing.settlement({ sellerType: 'auction_house', hammerCents: hammer, buyerPremiumCents: 0, platformFeeBps: null, processingFeeBps: null, pricingModel: 'v2_separated' });
    const ind = billing.settlement({ sellerType: 'private', hammerCents: hammer, buyerPremiumCents: lotBp * i.lots_per_auction, platformFeeBps: null, processingFeeBps: null, pricingModel: 'v2_separated' });
    const auctionPlatform = proA * pro.platform_fee_cents + indA * (ind.advantage_revenue_cents - ind.processing_fee_cents);
    const processingCollected = proA * pro.processing_fee_cents + indA * ind.processing_fee_cents;
    const storeVol = i.storefront_monthly_volume_cents * g;
    const storeRev = storeVol * ((i.storefront_website_share_pct / 100) * px.storefront_website_bps + (1 - i.storefront_website_share_pct / 100) * px.storefront_marketplace_bps) / 10000;
    const buyerCharged = proA * (hammer + 0) + indA * (hammer + ind.buyer_premium_cents);
    const processorCost = (buyerCharged * i.processor_rate_bps) / 10000 + auctions * i.payments_per_auction * i.processor_fixed_cents + storeVol * i.processor_rate_bps / 10000;
    const revenue = auctionPlatform + processingCollected + storeRev;
    const expenses = processorCost + i.marketing_monthly_cents + i.software_monthly_cents + i.other_monthly_cents;
    const profit = revenue - expenses;
    if (breakEven == null && profit >= 0) breakEven = m;
    rows.push({ month: m, auctions: Math.round(auctions * 10) / 10, sales_volume_cents: round(auctions * hammer + storeVol), revenue_cents: round(revenue), expense_cents: round(expenses), profit_cents: round(profit),
      parts: { auction_platform_cents: round(auctionPlatform), processing_collected_cents: round(processingCollected), storefront_commission_cents: round(storeRev), processor_cost_cents: round(processorCost), refunds_value_at_risk_cents: round(((auctions * hammer + storeVol) * i.refund_pct) / 100) } });
    totals.revenue += revenue; totals.expenses += expenses; totals.profit += profit; totals.sales_volume += auctions * hammer + storeVol;
  }
  return { basis: 'PROJECTION (hypothetical; changes nothing)', inputs: i, pricing: px, rows, break_even_month: breakEven,
    totals: { revenue_cents: round(totals.revenue), expense_cents: round(totals.expenses), profit_cents: round(totals.profit), sales_volume_cents: round(totals.sales_volume) },
    notes: ['Platform revenue uses the current approved pricing through the platform settlement function.',
      'Processing fees collected from sellers are counted as revenue and the processor cost as an expense. The processor rate is an assumption you set, seeded from recorded payments when available.',
      'Refunds are reported as value at risk, not netted, because a refund reverses a sale rather than a fee Advantage kept.'] };
}

async function saveScenario({ name, inputs, userId = null, runner = db }) {
  const nm = String(name || '').trim().slice(0, 80);
  if (!nm) { const e = new Error('Name the scenario.'); e.status = 400; throw e; }
  const projected = projectScenario(inputs);
  const r = await runner.query(`INSERT INTO cc_scenarios (name, inputs, created_by) VALUES ($1,$2::jsonb,$3) RETURNING id, name, created_at`, [nm, JSON.stringify(projected.inputs), userId]);
  return r.rows[0];
}
async function listScenarios(runner = db) { return (await runner.query(`SELECT id, name, inputs, created_at FROM cc_scenarios ORDER BY created_at DESC LIMIT 50`)).rows; }
async function deleteScenario(id, runner = db) { return (await runner.query(`DELETE FROM cc_scenarios WHERE id = $1`, [id])).rowCount; }

module.exports = { actual, monthEstimate, getGoals, setGoal, addExpense, listExpenses, deleteExpense, pricingBasis, assumptions, projectScenario, saveScenario, listScenarios, deleteScenario, monthStart };
