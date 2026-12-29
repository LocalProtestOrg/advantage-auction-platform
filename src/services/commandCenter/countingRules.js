'use strict';

/**
 * Command Center counting rules: ONE place that says what counts as a real, production member or record.
 * Every dashboard metric uses these predicates, and docs/architecture/command-center.md lists them for the owner.
 *
 * A metric never silently counts test, demo, validation, staff or other non-production activity.
 */

const { PROFESSIONAL_SELLER_TYPES } = require('../../constants/sellerTypes');

// Addresses that identify test, demo, validation or internal accounts when no flag is set. Matched case-insensitively
// on the sign-in email. The match is on a whole word between separators, so "contest@..." or "attestation@..." do not match.
const NON_PRODUCTION_EMAIL_REGEX = '(^|[+._-])(test|testing|demo|validation|e2e|qa|playwright|seed|sandbox)([0-9+._@-]|$)|@(example\\.(com|org|net)|test\\.invalid|mailinator\\.com)$';

/** SQL predicate: the user row is a real production account. `u` is the users alias. */
function realUserSql(u = 'u') {
  return `(${u}.is_demo IS NOT TRUE AND ${u}.role <> 'admin' AND ${u}.staff_role IS NULL AND ${u}.email !~* '${NON_PRODUCTION_EMAIL_REGEX.replace(/'/g, "''")}')`;
}

/** SQL predicate: the seller profile is a real production seller. `sp` is the seller_profiles alias, `u` the users alias. */
function realSellerSql(sp = 'sp', u = 'u') {
  return `(${sp}.is_demo IS NOT TRUE AND ${realUserSql(u)})`;
}

/** SQL predicate: the auction is a real production auction (not demo, not a pre-launch test). */
function realAuctionSql(a = 'a') {
  return `(${a}.is_demo IS NOT TRUE AND ${a}.pre_launch_test IS NOT TRUE)`;
}

const PRO_LIST_SQL = PROFESSIONAL_SELLER_TYPES.map((t) => `'${t}'`).join(',');

/** The same rule in JavaScript, for code that has the user row in hand (notifications, tests). */
function isNonProductionUser(user) {
  if (!user) return true;
  if (user.is_demo === true) return true;
  if (user.role === 'admin' || user.staff_role) return true;
  return new RegExp(NON_PRODUCTION_EMAIL_REGEX, 'i').test(String(user.email || ''));
}

/** The documented rules, shown in the dashboard next to each figure. Keys match the metric keys. */
const RULES = {
  visitors: 'Distinct first-party visitor ids with a page view on bid.advantage.bid pages that carry the tracker. Admin, widget and token pages are never tracked. Visitors on www.advantage.bid are reported by Google Analytics in the Search & Discovery tab. A visitor who clears cookies counts again.',
  visitors_new: 'A visitor whose first recorded page view ever falls inside the period.',
  visitors_returning: 'Visitors in the period whose first recorded page view was before the period.',
  buyers: 'New accounts with the buyer role. An account that later becomes a seller moves to the seller counts. Excludes demo, staff, admin and test-pattern accounts.',
  sellers_individual: 'Seller profiles of type private, business or other, created in the period. Excludes demo, staff and test accounts.',
  sellers_professional: 'Seller profiles of type auction house, estate sale company, professional liquidator or retail/gallery/studio, created in the period (upgrades from Individual are counted on the day the profile was first created). Excludes demo, staff and test accounts.',
  partners_active: 'Professional sellers whose linked business organization is verified. Point in time (now), not a period figure.',
  auctions_published: 'Publicly visible auctions now: Advantage.Bid auctions plus partner auction events, exactly as the public site counts them (marketplaceVisibility). Demo and test content excluded. Point in time.',
  auctions_published_in_period: 'Advantage.Bid auctions whose published date falls in the period. Demo, pre-launch test content excluded.',
  estate_sales_published: 'Publicly visible estate sale events now, as the public site counts them. Point in time.',
  storefronts_active: 'Published storefronts of non-demo Professional Sellers. Point in time.',
  appraisers_listed: 'Appraisers shown in the public professional directory now, as the public site counts them. Point in time.',
  marketplace_items: 'Active fixed-price marketplace items now, as the public site counts them. Demo items excluded. Point in time.',
  sales_alert_subscribers: 'Buyer enrolments in Sales Near You (account or auction registration), new in the period. Excludes demo, staff and test accounts.',
  newsletter_subscribers: 'First-party newsletter signups (marketing contacts) created in the period. Excludes demo and internal contacts. A signup is a contact with a recorded permission, not a verified deliverable address.',
  completed_transactions: 'Paid buyer auction invoices plus paid storefront orders, by paid date. Demo and pre-launch test auctions and demo orders are excluded.',
  sales_volume: 'Hammer total of paid auction invoices plus item price of paid storefront orders (before refunds), by paid date. Shipping and tax are excluded.',
  platform_revenue: 'Advantage.Bid revenue recorded at auction close from the settlement record (platform fee, plus buyer premium for Individual sellers) and storefront commission on paid orders with no refund. Voided settlements are excluded. Processing fees collected from sellers are shown separately.',
  marketing_spend: 'Provider-reported advertising spend already ingested into the platform plus marketing expenses entered manually in the Command Center (a monthly manual entry is counted in the period that contains the first day of that month). Not an invoice-level accounting figure.',
  profit_actual: 'Recorded platform revenue minus recorded expenses (actual payment processing cost, refunds, marketing, and the software and other expenses entered in the Command Center). Months with no software or other expense recorded are labelled partial.',
  profit_estimated: 'A projection from the period so far or from calculator assumptions. Never presented as an actual.',
};

/** The documented rule for a metric key (a trailing _cents is the same metric in cents). */
function ruleFor(key) { return RULES[key] || RULES[String(key).replace(/_cents$/, '')] || null; }

module.exports = { ruleFor, NON_PRODUCTION_EMAIL_REGEX, realUserSql, realSellerSql, realAuctionSql, isNonProductionUser, RULES, PRO_LIST_SQL, PROFESSIONAL_SELLER_TYPES };
