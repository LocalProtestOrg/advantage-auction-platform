'use strict';

/**
 * Growth and customer analytics for the Command Center: member breakdowns, the seller activation funnel, buyer
 * activation and retention, acquisition channels, geography and stalled onboarding. Read-only (SELECT only), built on
 * the same counting rules as the executive overview, and it reuses the seller activation state the platform already
 * keeps (seller_activation_state) instead of re-deriving it.
 *
 * A figure that cannot be read comes back as { status: 'unavailable', reason }, never as a zero.
 */

const db = require('../../db');
const periods = require('./periods');
const rules = require('./countingRules');

const U = rules.realUserSql('u');
const SP = rules.realSellerSql('sp', 'u');
const A = rules.realAuctionSql('a');
const PRO = rules.PRO_LIST_SQL;
const reasonOf = (e) => String((e && e.message) || e || 'unknown error').slice(0, 160);
const num = (x) => Number(x || 0);

async function safe(fn) { try { return await fn(); } catch (e) { return { status: 'unavailable', reason: reasonOf(e) }; } }

/** Segments of members. A professional business can describe itself with several categories, so segment counts may overlap. */
const SEGMENTS = [
  { key: 'individual_sellers', label: 'Individual sellers', where: `sp.seller_type NOT IN (${PRO})` },
  { key: 'estate_sale_companies', label: 'Estate sale companies', where: `(sp.seller_type = 'estate_sale_company' OR 'estate_sale_company' = ANY(sp.business_categories))` },
  { key: 'auction_houses', label: 'Auction houses', where: `(sp.seller_type = 'auction_house' OR 'auction_house' = ANY(sp.business_categories))` },
  { key: 'storefront_sellers', label: 'Storefront sellers', where: `(sp.storefront_published = true AND sp.seller_type IN (${PRO}))` },
  { key: 'retailers', label: 'Retailers', where: `'retail_resale' = ANY(sp.business_categories)` },
  { key: 'artists_galleries', label: 'Artists and galleries', where: `('gallery_studio' = ANY(sp.business_categories) OR sp.seller_type = 'retail_gallery_studio')` },
  { key: 'other_professional', label: 'Other professional members', where: `(sp.seller_type = 'professional_liquidator' OR 'other_professional' = ANY(sp.business_categories) OR 'professional_liquidator' = ANY(sp.business_categories))` },
];

async function breakdown(runner, p) {
  const out = [];
  out.push(await safe(async () => {
    const r = await runner.query(
      `SELECT count(*)::int AS total, count(*) FILTER (WHERE u.created_at >= $1 AND u.created_at < $2)::int AS in_period
         FROM users u WHERE u.role = 'buyer' AND ${U}`, [p.start, p.end]);
    return { key: 'buyers', label: 'Buyers', total: r.rows[0].total, in_period: r.rows[0].in_period };
  }));
  for (const s of SEGMENTS) {
    out.push(await safe(async () => {
      const r = await runner.query(
        `SELECT count(*)::int AS total, count(*) FILTER (WHERE sp.created_at >= $1 AND sp.created_at < $2)::int AS in_period
           FROM seller_profiles sp JOIN users u ON u.id = sp.user_id WHERE ${SP} AND ${s.where}`, [p.start, p.end]);
      return { key: s.key, label: s.label, total: r.rows[0].total, in_period: r.rows[0].in_period };
    }));
  }
  out.push(await safe(async () => {
    const r = await runner.query(
      `SELECT count(DISTINCT o.id)::int AS total, count(DISTINCT o.id) FILTER (WHERE o.created_at >= $1 AND o.created_at < $2)::int AS in_period
         FROM organizations o JOIN organization_capabilities c ON c.organization_id = o.id AND c.capability = 'appraiser' AND c.enabled = true
        WHERE o.is_platform_tenant IS NOT TRUE`, [p.start, p.end]);
    return { key: 'appraisers', label: 'Appraisers', total: r.rows[0].total, in_period: r.rows[0].in_period };
  }));
  return out;
}

/** Active members versus registered: who acted in the last 90 days. */
async function activeMembers(runner) {
  return safe(async () => {
    const r = await runner.query(
      `SELECT
         (SELECT count(*) FROM users u WHERE u.role = 'buyer' AND ${U})::int AS buyers_registered,
         (SELECT count(DISTINCT b.bidder_user_id) FROM bids b JOIN users u ON u.id = b.bidder_user_id
           WHERE ${U} AND b.created_at > now() - interval '90 days')::int AS buyers_active_90d,
         (SELECT count(*) FROM seller_profiles sp JOIN users u ON u.id = sp.user_id WHERE ${SP})::int AS sellers_registered,
         (SELECT count(DISTINCT sp.id) FROM seller_profiles sp JOIN users u ON u.id = sp.user_id
           WHERE ${SP} AND (EXISTS (SELECT 1 FROM auctions a WHERE a.seller_id = sp.id AND a.state IN ('submitted','published','active','closed') AND ${A} AND COALESCE(a.submitted_at, a.published_at, a.created_at) > now() - interval '90 days')
                         OR EXISTS (SELECT 1 FROM marketplace_items mi WHERE mi.seller_id = sp.id AND mi.status IN ('active','sold') AND mi.created_at > now() - interval '90 days')))::int AS sellers_active_90d`);
    const x = r.rows[0];
    return { buyers_registered: x.buyers_registered, buyers_active_90d: x.buyers_active_90d, sellers_registered: x.sellers_registered, sellers_active_90d: x.sellers_active_90d,
      rule: 'Active buyer = placed a bid in the last 90 days. Active seller = submitted or published an auction, or listed a marketplace item, in the last 90 days.' };
  });
}

/** The seller activation funnel for sellers who registered in the period (a cohort), plus visits to seller landing pages. */
async function sellerFunnel(runner, p) {
  return safe(async () => {
    const visits = await safe(async () => num((await runner.query(
      `SELECT count(DISTINCT visitor_id)::int AS v FROM analytics_events
        WHERE event_type = 'page_view' AND visitor_id IS NOT NULL AND received_at >= $1 AND received_at < $2
          AND (page_url ILIKE '%/partners/%' OR page_url ILIKE '%become-professional-seller%' OR page_url ILIKE '%professional-sellers%' OR page_url ILIKE '%/sell-online%')`, [p.start, p.end])).rows[0].v));
    const r = (await runner.query(
      `WITH cohort AS (
         SELECT sp.id, sp.user_id, sp.seller_type FROM seller_profiles sp JOIN users u ON u.id = sp.user_id
          WHERE ${SP} AND sp.created_at >= $1 AND sp.created_at < $2)
       SELECT
         (SELECT count(*) FROM cohort)::int AS registered,
         (SELECT count(*) FROM cohort c WHERE EXISTS (SELECT 1 FROM agreements g WHERE g.seller_profile_id = c.id AND g.sent_at IS NOT NULL))::int AS onboarding_started,
         (SELECT count(*) FROM cohort c WHERE EXISTS (SELECT 1 FROM agreements g WHERE g.seller_profile_id = c.id AND g.status IN ('signed','countersigned')))::int AS agreement_signed,
         (SELECT count(*) FROM cohort c WHERE EXISTS (SELECT 1 FROM organizations o WHERE o.linked_seller_profile_id = c.id AND o.verification_status = 'verified'))::int AS verified,
         (SELECT count(*) FROM cohort c WHERE EXISTS (SELECT 1 FROM auctions a WHERE a.seller_id = c.id AND a.state IN ('published','active','closed') AND ${A})
                                           OR EXISTS (SELECT 1 FROM marketplace_items mi WHERE mi.seller_id = c.id AND mi.status IN ('active','sold') AND mi.is_demo IS NOT TRUE)
                                           OR EXISTS (SELECT 1 FROM events e JOIN organizations o ON o.id = e.organization_id WHERE o.linked_seller_profile_id = c.id AND e.status = 'published'))::int AS first_listing,
         (SELECT count(*) FROM cohort c WHERE EXISTS (SELECT 1 FROM seller_payouts s JOIN auctions a ON a.id = s.auction_id WHERE a.seller_id = c.id AND s.voided_at IS NULL AND ${A})
                                           OR EXISTS (SELECT 1 FROM marketplace_orders mo WHERE mo.seller_id = c.id AND mo.payment_status = 'paid' AND mo.is_demo IS NOT TRUE))::int AS first_sale,
         (SELECT count(*) FROM cohort c WHERE (SELECT count(*) FROM seller_payouts s JOIN auctions a ON a.id = s.auction_id WHERE a.seller_id = c.id AND s.voided_at IS NULL AND ${A})
                                           + (SELECT count(*) FROM marketplace_orders mo WHERE mo.seller_id = c.id AND mo.payment_status = 'paid' AND mo.is_demo IS NOT TRUE) >= 2)::int AS repeat_activity`, [p.start, p.end])).rows[0];
    const stages = [
      { key: 'landing_visit', label: 'Landing page visit', value: visits.status ? null : visits, cohort: false, note: 'Distinct visitors to seller landing pages in the period. Not part of the cohort below.' , ...(visits.status ? { status: 'unavailable', reason: visits.reason } : {}) },
      { key: 'registered', label: 'Account registration', value: r.registered, cohort: true },
      { key: 'onboarding', label: 'Onboarding started (agreement sent)', value: r.onboarding_started, cohort: true },
      { key: 'agreement', label: 'Agreement signed', value: r.agreement_signed, cohort: true },
      { key: 'verified', label: 'Business verified', value: r.verified, cohort: true, note: 'Applies to Professional Sellers; Individual Sellers are not verified as businesses.' },
      { key: 'first_listing', label: 'First published listing, auction or event', value: r.first_listing, cohort: true },
      { key: 'first_sale', label: 'First completed sale', value: r.first_sale, cohort: true },
      { key: 'repeat', label: 'Repeat activity (two or more sales)', value: r.repeat_activity, cohort: true },
    ];
    return { stages, cohort_size: r.registered, rule: 'Cohort = sellers who registered in the period; each later stage counts how many of them have reached it by now.' };
  });
}

/** Buyer acquisition, activation and retention for buyers registered in the period. */
async function buyerFunnel(runner, p) {
  return safe(async () => {
    const r = (await runner.query(
      `WITH cohort AS (SELECT u.id FROM users u WHERE u.role = 'buyer' AND ${U} AND u.created_at >= $1 AND u.created_at < $2)
       SELECT (SELECT count(*) FROM cohort)::int AS registered,
              (SELECT count(*) FROM cohort c WHERE EXISTS (SELECT 1 FROM watchlists w WHERE w.user_id = c.id))::int AS watched,
              (SELECT count(*) FROM cohort c WHERE EXISTS (SELECT 1 FROM auction_buyers ab WHERE ab.user_id = c.id))::int AS registered_for_auction,
              (SELECT count(*) FROM cohort c WHERE EXISTS (SELECT 1 FROM bids b WHERE b.bidder_user_id = c.id))::int AS bid,
              (SELECT count(*) FROM cohort c WHERE EXISTS (SELECT 1 FROM lots l WHERE l.winning_buyer_user_id = c.id))::int AS won,
              (SELECT count(*) FROM cohort c WHERE (SELECT count(DISTINCT b.auction_id) FROM bids b WHERE b.bidder_user_id = c.id) >= 2)::int AS repeat_bidders`, [p.start, p.end])).rows[0];
    return { stages: [
      { key: 'registered', label: 'Registered', value: r.registered }, { key: 'watched', label: 'Watched a lot', value: r.watched },
      { key: 'auction_reg', label: 'Registered for an auction', value: r.registered_for_auction }, { key: 'bid', label: 'Placed a bid', value: r.bid },
      { key: 'won', label: 'Won a lot', value: r.won }, { key: 'repeat', label: 'Bid in two or more auctions', value: r.repeat_bidders } ],
      rule: 'Cohort = buyers who registered in the period; each later stage counts how many have reached it by now.' };
  });
}

/** New members in the period by first-touch acquisition channel and campaign. Unattributed members are shown, not hidden. */
async function acquisition(runner, p) {
  return safe(async () => {
    const rows = (await runner.query(
      `WITH new_members AS (
         SELECT u.id AS user_id, CASE WHEN sp.id IS NULL THEN 'buyer' WHEN sp.seller_type IN (${PRO}) THEN 'professional_seller' ELSE 'individual_seller' END AS member_type
           FROM users u LEFT JOIN seller_profiles sp ON sp.user_id = u.id AND sp.is_demo IS NOT TRUE
          WHERE ${U} AND u.created_at >= $1 AND u.created_at < $2)
       SELECT n.member_type, COALESCE(NULLIF(t.utm_source,''), NULLIF(t.channel,''), 'unattributed') AS source,
              COALESCE(NULLIF(t.utm_campaign,''), '(none)') AS campaign, count(*)::int AS members
         FROM new_members n
         LEFT JOIN marketing_attribution_profiles ap ON ap.user_id = n.user_id
         LEFT JOIN marketing_attribution_touches t ON t.id = ap.first_touch_id
        GROUP BY 1, 2, 3 ORDER BY members DESC LIMIT 200`, [p.start, p.end])).rows;
    const attributed = rows.filter((x) => x.source !== 'unattributed').reduce((s, x) => s + x.members, 0);
    const total = rows.reduce((s, x) => s + x.members, 0);
    return { rows, total_members: total, attributed_members: attributed,
      rule: 'First-touch attribution recorded by the platform when the visitor later registered. Members who registered before tracking, or without a recorded touch, show as unattributed.' };
  });
}

async function geography(runner, p) {
  return safe(async () => {
    const sellers = (await runner.query(
      `SELECT COALESCE(NULLIF(upper(o.state),''), NULLIF(upper(sp.default_pickup_state),''), 'unknown') AS state, count(*)::int AS sellers
         FROM seller_profiles sp JOIN users u ON u.id = sp.user_id LEFT JOIN organizations o ON o.linked_seller_profile_id = sp.id
        WHERE ${SP} AND sp.created_at >= $1 AND sp.created_at < $2 GROUP BY 1 ORDER BY sellers DESC LIMIT 25`, [p.start, p.end])).rows;
    const visitors = (await runner.query(
      `SELECT COALESCE(NULLIF(state_code,''), 'unknown') AS state, count(DISTINCT visitor_id)::int AS visitors FROM analytics_events
        WHERE event_type = 'page_view' AND visitor_id IS NOT NULL AND received_at >= $1 AND received_at < $2 GROUP BY 1 ORDER BY visitors DESC LIMIT 25`, [p.start, p.end])).rows;
    return { sellers, visitors, note: 'Buyer registration location is not stored, so buyers are not broken out by state. Seller state comes from the business organization, else the default pickup state.' };
  });
}

/** Sellers whose onboarding has stalled, from the existing seller activation tracking. */
async function stalledOnboarding(runner, { staleDays = 7, limit = 25 } = {}) {
  return safe(async () => {
    const by = (await runner.query(
      `SELECT s.stage, count(*)::int AS sellers, count(*) FILTER (WHERE s.needs_staff_attention)::int AS needs_attention
         FROM seller_activation_state s JOIN seller_profiles sp ON sp.id = s.seller_profile_id JOIN users u ON u.id = sp.user_id
        WHERE ${SP} AND s.stage <> 'excluded' AND s.opted_out_at IS NULL GROUP BY s.stage ORDER BY s.stage`)).rows;
    const stalled = (await runner.query(
      `SELECT sp.id AS seller_profile_id, sp.user_id, sp.display_name, sp.seller_type, s.stage, s.blocker, s.next_owner, s.needs_staff_attention,
              GREATEST(0, floor(extract(epoch FROM (now() - COALESCE(s.last_progress_at, sp.created_at))) / 86400))::int AS days_stalled
         FROM seller_activation_state s JOIN seller_profiles sp ON sp.id = s.seller_profile_id JOIN users u ON u.id = sp.user_id
        WHERE ${SP} AND s.stage IN ('onboarding_incomplete','ready_no_auction','draft_started') AND s.opted_out_at IS NULL
          AND COALESCE(s.last_progress_at, sp.created_at) < now() - ($1::int * interval '1 day')
        ORDER BY days_stalled DESC LIMIT $2`, [staleDays, limit])).rows;
    return { by_stage: by, stalled, stale_after_days: staleDays, note: 'Read from the existing seller activation tracking. Engagement messages are sent only by that system, under its own rules; nothing is sent from here.' };
  });
}

async function analytics({ period = 'last_30_days', from = null, to = null, now = new Date(), runner = db } = {}) {
  const p = periods.resolvePeriod(period, { from, to, now });
  // One section at a time: these are heavier cohort queries, and a dashboard load should not take several connections at once.
  const bk = await breakdown(runner, p); const active = await activeMembers(runner); const sf = await sellerFunnel(runner, p); const bf = await buyerFunnel(runner, p);
  const acq = await acquisition(runner, p); const geo = await geography(runner, p); const stalled = await stalledOnboarding(runner);
  return { period: { key: p.key, description: p.description, partial: p.partial }, breakdown: bk, active_vs_registered: active, seller_funnel: sf, buyer_funnel: bf, acquisition: acq, geography: geo, stalled_onboarding: stalled };
}

module.exports = { analytics, breakdown, sellerFunnel, buyerFunnel, acquisition, geography, stalledOnboarding, activeMembers, SEGMENTS };
