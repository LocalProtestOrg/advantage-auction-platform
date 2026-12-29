'use strict';

/**
 * Command Center executive metrics. Reads the platform database (the source of truth) with the documented counting
 * rules in countingRules.js. A metric that cannot be read returns { status: 'unavailable', reason } and is displayed as
 * its connection status, never as a misleading zero.
 *
 * Read-only: this service issues SELECT statements only.
 */

const db = require('../../db');
const periods = require('./periods');
const rules = require('./countingRules');
const { canonicalCounts } = require('../../lib/marketplaceVisibility');

const U = rules.realUserSql('u');
const SP = rules.realSellerSql('sp', 'u');
const A = rules.realAuctionSql('a');
const PRO = rules.PRO_LIST_SQL;

/** Metric definitions. kind 'period' = flow inside the range; 'point' = state now (no comparison). */
const DEFS = [
  { key: 'visitors', label: 'Website visitors', group: 'Traffic', kind: 'period', unit: 'count', source: 'First-party analytics (bid.advantage.bid)',
    sql: `SELECT count(DISTINCT visitor_id)::numeric v FROM analytics_events WHERE event_type = 'page_view' AND visitor_id IS NOT NULL AND received_at >= $1 AND received_at < $2` },
  { key: 'visitors_new', label: 'New visitors', group: 'Traffic', kind: 'period', unit: 'count', source: 'First-party analytics (bid.advantage.bid)',
    sql: `SELECT count(*)::numeric v FROM (SELECT visitor_id FROM analytics_events WHERE event_type = 'page_view' AND visitor_id IS NOT NULL
            GROUP BY visitor_id HAVING min(received_at) >= $1 AND min(received_at) < $2) x` },
  { key: 'buyers', label: 'Registered buyers', group: 'Members', kind: 'period', unit: 'count', source: 'Platform users',
    sql: `SELECT count(*)::numeric v FROM users u WHERE u.role = 'buyer' AND ${U} AND u.created_at >= $1 AND u.created_at < $2` },
  { key: 'sellers_individual', label: 'Registered individual sellers', group: 'Members', kind: 'period', unit: 'count', source: 'Platform seller profiles',
    sql: `SELECT count(*)::numeric v FROM seller_profiles sp JOIN users u ON u.id = sp.user_id WHERE sp.seller_type NOT IN (${PRO}) AND ${SP} AND sp.created_at >= $1 AND sp.created_at < $2` },
  { key: 'sellers_professional', label: 'Registered professional sellers', group: 'Members', kind: 'period', unit: 'count', source: 'Platform seller profiles',
    sql: `SELECT count(*)::numeric v FROM seller_profiles sp JOIN users u ON u.id = sp.user_id WHERE sp.seller_type IN (${PRO}) AND ${SP} AND sp.created_at >= $1 AND sp.created_at < $2` },
  { key: 'partners_active', label: 'Active business partners', group: 'Members', kind: 'point', unit: 'count', source: 'Verified professional organizations',
    sql: `SELECT count(DISTINCT o.id)::numeric v FROM organizations o JOIN seller_profiles sp ON sp.id = o.linked_seller_profile_id JOIN users u ON u.id = sp.user_id
           WHERE sp.seller_type IN (${PRO}) AND ${SP} AND o.verification_status = 'verified'` },
  { key: 'auctions_published_in_period', label: 'Auctions published in period', group: 'Inventory', kind: 'period', unit: 'count', source: 'Platform auctions',
    sql: `SELECT count(*)::numeric v FROM auctions a WHERE ${A} AND a.published_at >= $1 AND a.published_at < $2` },
  { key: 'storefronts_active', label: 'Active storefronts', group: 'Inventory', kind: 'point', unit: 'count', source: 'Published professional storefronts',
    sql: `SELECT count(*)::numeric v FROM seller_profiles sp JOIN users u ON u.id = sp.user_id WHERE sp.storefront_published = true AND sp.seller_type IN (${PRO}) AND ${SP}` },
  { key: 'sales_alert_subscribers', label: 'Sales-alert subscribers', group: 'Audience', kind: 'period', unit: 'count', source: 'Sales Near You enrolments',
    sql: `SELECT count(DISTINCT e.user_id)::numeric v FROM buyer_sales_near_you_enrollments e JOIN users u ON u.id = e.user_id WHERE ${U} AND e.created_at >= $1 AND e.created_at < $2` },
  { key: 'newsletter_subscribers', label: 'Newsletter subscribers', group: 'Audience', kind: 'period', unit: 'count', source: 'Marketing contacts (newsletter signup)',
    sql: `SELECT count(DISTINCT s.contact_id)::numeric v FROM marketing_contact_sources s JOIN marketing_contacts mc ON mc.id = s.contact_id
           WHERE s.source_type = 'newsletter_signup' AND mc.is_demo = false AND mc.is_internal = false AND s.created_at >= $1 AND s.created_at < $2` },
  { key: 'completed_transactions', label: 'Completed transactions', group: 'Sales', kind: 'period', unit: 'count', source: 'Paid invoices and orders',
    sql: `SELECT ((SELECT count(*) FROM buyer_auction_invoices i JOIN auctions a ON a.id = i.auction_id WHERE i.status = 'paid' AND ${A} AND i.paid_at >= $1 AND i.paid_at < $2)
                + (SELECT count(*) FROM marketplace_orders o WHERE o.payment_status = 'paid' AND o.is_demo IS NOT TRUE AND o.paid_at >= $1 AND o.paid_at < $2))::numeric v` },
  { key: 'sales_volume_cents', label: 'Total sales volume', group: 'Sales', kind: 'period', unit: 'cents', source: 'Paid invoices and orders',
    sql: `SELECT ((SELECT COALESCE(sum(i.hammer_cents),0) FROM buyer_auction_invoices i JOIN auctions a ON a.id = i.auction_id WHERE i.status = 'paid' AND ${A} AND i.paid_at >= $1 AND i.paid_at < $2)
                + (SELECT COALESCE(sum(o.item_price_cents),0) FROM marketplace_orders o WHERE o.payment_status = 'paid' AND o.is_demo IS NOT TRUE AND o.paid_at >= $1 AND o.paid_at < $2))::numeric v` },
];

// Point-in-time public counts come from the canonical visibility rules (the same numbers the public site uses).
async function canonicalPoint(runner) {
  const c = await canonicalCounts(runner);
  return [
    { key: 'auctions_published', label: 'Published auctions', group: 'Inventory', value: c.native_auctions + c.events.auction, parts: { advantage_bid_auctions: c.native_auctions, partner_auction_events: c.events.auction }, source: 'Canonical public visibility rules' },
    { key: 'estate_sales_published', label: 'Published estate sales', group: 'Inventory', value: c.events.estate_sale, source: 'Canonical public visibility rules' },
    { key: 'marketplace_items', label: 'Published marketplace items', group: 'Inventory', value: c.families.marketplace, source: 'Canonical public visibility rules' },
    { key: 'appraisers_listed', label: 'Appraisers listed', group: 'Members', value: c.professionals.appraisers, source: 'Canonical public directory rules' },
  ];
}

async function one(runner, sql, params) {
  const r = await runner.query(sql, params);
  const v = r.rows[0] && r.rows[0].v;
  return v == null ? 0 : Number(v);
}
const reasonOf = (e) => String((e && e.message) || e || 'unknown error').slice(0, 160);

/** Revenue recorded for a range: auction settlement at close plus storefront commission. Returns cents. */
async function revenueFor(runner, start, end) {
  const auction = (await runner.query(
    `SELECT COALESCE(sum(sp2.platform_fee_cents),0)::bigint AS platform_fee,
            COALESCE(sum(CASE WHEN s.seller_type IN (${PRO}) THEN 0 ELSE sp2.buyer_premium_cents END),0)::bigint AS individual_premium,
            COALESCE(sum(sp2.processing_fee_cents),0)::bigint AS processing_collected,
            COALESCE(sum(sp2.gross_revenue_cents),0)::bigint AS hammer,
            count(*)::int AS settlements
       FROM seller_payouts sp2
       JOIN auctions a ON a.id = sp2.auction_id
       LEFT JOIN seller_profiles s ON s.id = a.seller_id
      WHERE sp2.voided_at IS NULL AND ${A} AND sp2.created_at >= $1 AND sp2.created_at < $2`, [start, end])).rows[0];
  const store = (await runner.query(
    `SELECT COALESCE(sum(o.platform_fee_cents),0)::bigint AS commission, COALESCE(sum(o.item_price_cents),0)::bigint AS volume, count(*)::int AS orders
       FROM marketplace_orders o
      WHERE o.payment_status = 'paid' AND o.is_demo IS NOT TRUE AND COALESCE(o.refunded_amount_cents,0) = 0 AND o.paid_at >= $1 AND o.paid_at < $2`, [start, end])).rows[0];
  const n = (x) => Number(x || 0);
  return {
    auction_platform_fee_cents: n(auction.platform_fee), auction_buyer_premium_cents: n(auction.individual_premium),
    auction_hammer_cents: n(auction.hammer), auction_settlements: auction.settlements, processing_collected_cents: n(auction.processing_collected),
    storefront_commission_cents: n(store.commission), storefront_volume_cents: n(store.volume), storefront_orders: store.orders,
    platform_revenue_cents: n(auction.platform_fee) + n(auction.individual_premium) + n(store.commission),
  };
}

async function readMetric(runner, def, range) {
  try { return { value: await one(runner, def.sql, def.sql.includes('$1') ? [range.start, range.end] : []) }; }
  catch (e) { return { status: 'unavailable', reason: reasonOf(e) }; }
}

/**
 * Build the executive overview for a period. Returns metrics with current, comparison and growth, plus the period
 * descriptions so the screen can say exactly what is being compared.
 */
async function overview({ period = 'last_30_days', from = null, to = null, now = new Date(), runner = db } = {}) {
  const p = periods.resolvePeriod(period, { from, to, now });
  const cmp = p.comparison;
  const metrics = [];

  for (const def of DEFS) {
    const cur = await readMetric(runner, def, p);
    const m = { key: def.key, label: def.label, group: def.group, unit: def.unit, kind: def.kind, source: def.source, rule: rules.ruleFor(def.key) };
    if (cur.status) { m.status = 'unavailable'; m.reason = cur.reason; metrics.push(m); continue; }
    m.value = cur.value;
    if (def.kind === 'period' && cmp) {
      const prev = await readMetric(runner, def, cmp);
      if (!prev.status) { m.previous = prev.value; m.growth_pct = periods.growthPct(cur.value, prev.value); }
    }
    metrics.push(m);
  }

  // Derived: returning visitors.
  const vis = metrics.find((m) => m.key === 'visitors'); const nvis = metrics.find((m) => m.key === 'visitors_new');
  if (vis && nvis && vis.value != null && nvis.value != null) {
    const prevRet = vis.previous != null && nvis.previous != null ? Math.max(0, vis.previous - nvis.previous) : null;
    const value = Math.max(0, vis.value - nvis.value);
    metrics.push({ key: 'visitors_returning', label: 'Returning visitors', group: 'Traffic', unit: 'count', kind: 'period', source: 'First-party analytics (bid.advantage.bid)', rule: rules.RULES.visitors_returning, value, previous: prevRet, growth_pct: periods.growthPct(value, prevRet) });
  }

  // Point-in-time public counts.
  try {
    for (const c of await canonicalPoint(runner)) metrics.push({ ...c, unit: 'count', kind: 'point', rule: rules.ruleFor(c.key) });
  } catch (e) {
    metrics.push({ key: 'public_counts', label: 'Published inventory counts', group: 'Inventory', status: 'unavailable', reason: reasonOf(e), source: 'Canonical public visibility rules' });
  }

  // Revenue and expenses, actual.
  let finance = null;
  try {
    const cur = await revenueFor(runner, p.start, p.end);
    const prev = cmp ? await revenueFor(runner, cmp.start, cmp.end) : null;
    finance = { current: cur, previous: prev, growth_pct: prev ? periods.growthPct(cur.platform_revenue_cents, prev.platform_revenue_cents) : null };
    metrics.push({ key: 'platform_revenue_cents', label: 'Platform revenue (recorded)', group: 'Sales', unit: 'cents', kind: 'period', source: 'Settlement records and storefront orders',
      rule: rules.RULES.platform_revenue, value: cur.platform_revenue_cents, previous: prev ? prev.platform_revenue_cents : undefined, growth_pct: finance.growth_pct });
  } catch (e) {
    metrics.push({ key: 'platform_revenue_cents', label: 'Platform revenue (recorded)', group: 'Sales', status: 'unavailable', reason: reasonOf(e), source: 'Settlement records and storefront orders' });
  }
  try {
    const spend = await marketingSpendFor(runner, p.start, p.end);
    const prevSpend = cmp ? await marketingSpendFor(runner, cmp.start, cmp.end) : null;
    metrics.push({ key: 'marketing_spend_cents', label: 'Marketing expenditure', group: 'Marketing', unit: 'cents', kind: 'period', source: 'Ingested provider spend plus manual entries',
      rule: rules.RULES.marketing_spend, value: spend.total_cents, previous: prevSpend ? prevSpend.total_cents : undefined, growth_pct: prevSpend ? periods.growthPct(spend.total_cents, prevSpend.total_cents) : null, parts: spend });
  } catch (e) {
    metrics.push({ key: 'marketing_spend_cents', label: 'Marketing expenditure', group: 'Marketing', status: 'unavailable', reason: reasonOf(e), source: 'Ingested provider spend plus manual entries' });
  }

  return {
    period: { key: p.key, label: p.label, description: p.description, partial: p.partial, start: p.start.toISOString(), end: p.end.toISOString(), days: p.days },
    comparison: cmp ? { description: cmp.description, basis: cmp.basis, partial_comparison: cmp.partialComparison } : null,
    metrics, finance, generated_at: new Date().toISOString(),
  };
}

async function marketingSpendFor(runner, start, end) {
  const prov = await runner.query(
    `SELECT provider, COALESCE(sum(spend_cents),0)::bigint AS c FROM marketing_paid_cost_facts WHERE fact_date >= ($1 AT TIME ZONE 'America/New_York')::date AND fact_date < ($2 AT TIME ZONE 'America/New_York')::date GROUP BY provider`, [start, end]);
  const manual = await runner.query(
    `SELECT COALESCE(sum(amount_cents),0)::bigint AS c FROM cc_expenses WHERE category = 'marketing' AND month >= ($1 AT TIME ZONE 'America/New_York')::date AND month < ($2 AT TIME ZONE 'America/New_York')::date`, [start, end]);   // a monthly entry counts in the period that contains the first day of its month
  const byProvider = {}; let providerTotal = 0;
  for (const r of prov.rows) { byProvider[r.provider] = Number(r.c); providerTotal += Number(r.c); }
  const manualTotal = Number((manual.rows[0] || {}).c || 0);
  return { provider_cents: providerTotal, by_provider: byProvider, manual_cents: manualTotal, total_cents: providerTotal + manualTotal };
}

module.exports = { DEFS, overview, revenueFor, marketingSpendFor, canonicalPoint };
