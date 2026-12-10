'use strict';

/**
 * /api/admin/pricing — internal Pricing & Fees control center. Reads the centralized authoritative
 * pricing; allows a Super Admin to change ONLY the two editable auction rates (professional platform
 * fee + card-processing fee). Platform and processing are ALWAYS kept SEPARATE — there is no combined
 * "7%" setting; the total is derived for display only. Individual buyer premium (18%), Storefront (5% website / 9% marketplace, storefrontChannelService),
 * Estate Sale ($39) and Appraiser ($19.99) are shown read-only here (governed elsewhere / by Stripe).
 *
 * Authorization (existing RBAC, no new authority invented):
 *   • VIEW  → seller_platform_fee.view  (Super Admin + Finance).
 *   • WRITE → seller_platform_fee.manage (Super Admin only in practice).
 * Every change is written to the existing audit_log with old/new value + actor.
 */

const express = require('express');
const router = express.Router();
const auth = require('../middleware/authMiddleware');
const requirePermission = require('../middleware/requirePermission');
const db = require('../db');
const auditService = require('../services/auditService');
const pricingConfig = require('../services/pricingConfigService');

// The ONLY keys an admin may edit through this interface. Everything else is derived or governed elsewhere.
const EDITABLE = {
  'pricing.auction.professional.platform_fee_bps': 'Professional platform/software fee',
  'pricing.auction.processing_fee_bps': 'Professional credit-card/payment-processing fee',
  'pricing.auction.individual.processing_fee_bps': 'Individual seller credit-card/payment-processing fee (0 = Zero Seller Fees)',
};

router.use(auth);

// GET the full current pricing model (components separate; totals derived).
router.get('/', requirePermission('seller_platform_fee.view'), async (req, res, next) => {
  try {
    const pricing = await pricingConfig.getPricing();
    return res.json({ success: true, data: pricing, editable_keys: Object.keys(EDITABLE) });
  } catch (err) { next(err); }
});

// GET Zero Seller Fees economics (read-only): for INDIVIDUAL-seller auctions frozen with a 0 processing rate, gross buyer
// premium revenue vs the ACTUAL Stripe cost recorded on their collected payments, and the net. Stripe costs are captured at
// settlement time, so payments without a recorded fee are counted separately and the figures are shown as incomplete.
router.get('/zero-fee-economics', requirePermission('seller_platform_fee.view'), async (req, res, next) => {
  try {
    const days = Math.min(Math.max(parseInt(req.query.days, 10) || 90, 1), 730);
    const { rows } = await db.query(
      `WITH za AS (
         SELECT a.id FROM auctions a
           JOIN seller_profiles sp ON sp.id = a.seller_id
          WHERE a.pricing_model = 'v2_separated' AND COALESCE(a.processing_fee_bps, 0) = 0
            AND COALESCE(a.processing_fee_basis, 'policy_rate') = 'policy_rate'
            AND sp.seller_type NOT IN ('auction_house','estate_sale_company','professional_liquidator','retail_gallery_studio')
            AND a.pricing_snapshot_at >= now() - ($1::int * interval '1 day'))
       SELECT (SELECT count(*) FROM za)::int AS auctions,
              COALESCE((SELECT sum(buyer_premium_cents) FROM buyer_auction_invoices WHERE auction_id IN (SELECT id FROM za) AND status = 'paid'), 0)::bigint AS buyer_premium_cents,
              COALESCE((SELECT sum(stripe_fee_cents) FROM payments WHERE auction_id IN (SELECT id FROM za) AND status IN ('paid','partially_refunded','refunded')), 0)::bigint AS actual_stripe_cost_cents,
              COALESCE((SELECT count(*) FROM payments WHERE auction_id IN (SELECT id FROM za) AND status IN ('paid','partially_refunded','refunded') AND stripe_fee_cents IS NULL), 0)::int AS payments_without_recorded_fee`,
      [days]);
    const r = rows[0] || {};
    const premium = Number(r.buyer_premium_cents) || 0, cost = Number(r.actual_stripe_cost_cents) || 0;
    return res.json({ success: true, data: {
      window_days: days, auctions: r.auctions || 0,
      gross_buyer_premium_cents: premium, actual_processing_expense_cents: cost,
      net_platform_revenue_cents: premium - cost,
      payments_without_recorded_fee: r.payments_without_recorded_fee || 0,
      complete: !(r.payments_without_recorded_fee > 0),
      note: 'Premium minus actual Stripe cost. Refund-related fee effects and dispute fees are not included here.',
    } });
  } catch (err) { next(err); }
});

// PUT a single editable rate (bps). Super-Admin only (seller_platform_fee.manage). Audited.
router.put('/', requirePermission('seller_platform_fee.manage'), async (req, res, next) => {
  try {
    const key = String((req.body || {}).key || '');
    const bps = (req.body || {}).bps;
    if (!Object.prototype.hasOwnProperty.call(EDITABLE, key)) {
      return res.status(400).json({ success: false, message: 'That pricing value cannot be edited here.' });
    }
    const oldVal = await pricingConfig.getInt(key);           // pre-change value for the audit trail
    const newVal = await pricingConfig.setBps(key, bps, { actor: req.user, source: 'PUT /api/admin/pricing', acknowledgePublicClaims: (req.body || {}).acknowledge_public_claims === true });   // 400 on bad input; 403 unless platform owner; 409 if it would contradict the Zero Seller Fees claims
    await auditService.logEvent(db, {
      eventType: 'pricing.rate_changed', entityType: 'platform_config', entityId: null,
      actorId: req.user.id,
      metadata: { key, label: EDITABLE[key], old_bps: oldVal, new_bps: newVal,
        ...(key === pricingConfig.KEYS.INDIVIDUAL_PROCESSING_BPS ? { zero_seller_fees_active: newVal === 0, public_claims_acknowledged: newVal > 0 } : {}) },
    });
    const pricing = await pricingConfig.getPricing();
    return res.json({ success: true, data: pricing, changed: { key, old_bps: oldVal, new_bps: newVal } });
  } catch (err) {
    if (err && (err.status === 400 || err.status === 403 || err.status === 409)) return res.status(err.status).json({ success: false, message: err.message, code: err.code });
    next(err);
  }
});

module.exports = router;
