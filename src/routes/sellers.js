const express = require('express');
const jwt = require('jsonwebtoken');
const router = express.Router();
const auth = require('../middleware/authMiddleware');
const requireSellerAgreement = require('../middleware/requireSellerAgreement');
const db = require('../db');
const { brandedColSql, isProfessional } = require('../lib/sellerBranding');
const agreementService = require('../services/agreementService');
const organizationsService = require('../services/organizationsService');
const verificationService = require('../services/verificationService');
const sellerWelcomeEmails = require('../services/sellerWelcomeEmailService');
const { PROFESSIONAL_SELLER_TYPES } = require('../constants/sellerTypes');
const businessCategories = require('../constants/businessCategories');
const widgetService = require('../services/widgetService');
const { isDemoUser } = require('../middleware/demoGuard');
const { shippingAllowed } = require('../services/sellerTypeRules');

// Self-service seller enablement (the individual /enroll path) is restricted to non-professional
// seller types. Professional types (auction_house, estate_sale_company, professional_liquidator) are
// enrolled through the SEPARATE /apply-professional path below, which sets the professional type but
// keeps publication gated behind admin business verification (never self-claimed as trusted).
const SELF_SERVE_SELLER_TYPES = ['private', 'business', 'other'];

// GET /api/sellers/me
// Returns the seller profile for the authenticated user. seller_type is
// included so the lot studio frontend can client-side gate fields that are
// only appropriate for business sellers (e.g., reserve pricing). This is a
// stopgap until full capability-based gating lands; private/other sellers
// must not see fields they cannot actually use.
router.get('/me', auth, async (req, res, next) => {
  try {
    const result = await db.query(
      'SELECT id, user_id, seller_type, show_branding_to_buyers, capabilities, business_categories FROM seller_profiles WHERE user_id = $1',
      [req.user.id]
    );
    if (!result.rows[0]) {
      return res.status(404).json({ success: false, message: 'Seller profile not found' });
    }
    const row = result.rows[0];
    // Whether the "Display company branding to buyers" preference is eligible for this seller.
    // Only professional/business types can ever brand to buyers; private/other/unknown never can.
    row.branding_eligible = isProfessional(row.seller_type);
    // The categories describing a Professional Seller's business (stored, or from its type before migration 229).
    row.business_categories = PROFESSIONAL_SELLER_TYPES.includes(row.seller_type) ? businessCategories.categoriesFor(row) : [];
    // Shipping (owner policy 2026-10-12): server-computed so the seller UI can hide the shipping
    // toggles. Professionals choose; Individuals only when an admin enabled it. The raw
    // capabilities map is not returned.
    row.shipping_allowed = shippingAllowed({ role: req.user.role, sellerType: row.seller_type, capabilities: row.capabilities });
    delete row.capabilities;
    return res.json({ success: true, data: row });
  } catch (err) {
    next(err);
  }
});

// PATCH /api/sellers/me/branding — professional sellers set the "Display company branding to buyers"
// preference. Server-authoritative: private/other/unknown types can never enable branding (403), so
// the preference can never expose an anonymous seller's identity.
router.patch('/me/branding', auth, async (req, res, next) => {
  try {
    const sp = (await db.query('SELECT id, seller_type FROM seller_profiles WHERE user_id = $1', [req.user.id])).rows[0];
    if (!sp) return res.status(404).json({ success: false, message: 'Seller profile not found' });
    if (!isProfessional(sp.seller_type)) {
      return res.status(403).json({ success: false, code: 'BRANDING_NOT_ELIGIBLE',
        message: 'Company branding is available only to professional seller accounts. Private sellers always remain anonymous to buyers.' });
    }
    const enabled = req.body && req.body.show_branding_to_buyers === true;
    const upd = await db.query(
      'UPDATE seller_profiles SET show_branding_to_buyers = $2 WHERE id = $1 RETURNING id, seller_type, show_branding_to_buyers',
      [sp.id, enabled]
    );
    return res.json({ success: true, data: upd.rows[0] });
  } catch (err) { next(err); }
});

// Campaign attribution (baseline audit 2026-11-06): the registration forms send the first-party visitor id, so the seller
// conversions join the campaign touches (UTM, click ids) recorded when that visitor arrived, as buyer registration does.
function visitorIdFrom(req) {
  const v = (req.body || {}).visitor_id;
  return typeof v === 'string' && v.trim() ? v.trim().slice(0, 64) : null;
}
// Links the visitor's earlier campaign touches to the new seller's account (same as the sign-in link). Best-effort.
function attributionStitch(req) {
  const visitorId = visitorIdFrom(req);
  if (visitorId) require('../services/attributionService').stitch({ visitorId, userId: req.user.id, source: 'seller_registration' }).catch(() => {});
}

// POST /api/sellers/enroll
// Self-service buyer → seller enablement. The simplest possible flow:
//   Buyer account → complete seller profile → (sign agreement next) → dashboard.
// There is NO application, NO approval queue, NO waiting period, and NO identity
// verification here. Identity verification is an admin-only capability triggered
// later for risk indicators — never a gate on onboarding.
//
// This endpoint:
//   1. Creates the seller_profile for the authenticated user (idempotent — a
//      user who already has one just gets their current status back).
//   2. Promotes the user's role buyer → seller so the seller dashboard tooling
//      (lot studio AI, marketing, payout prefs) works. Buyers retain purchasing
//      ability (charge-lot now allows 'seller').
//   3. Auto-sends the current seller agreement so the very next step is signing.
//   4. Returns a fresh JWT carrying role='seller' so the client can use seller
//      features immediately without forcing a re-login.
// The seller DASHBOARD remains gated by requireSellerAgreement until the agreement
// is signed — so "enabled immediately" means immediately after acceptance.
router.post('/enroll', auth, async (req, res, next) => {
  const client = await db.connect();
  try {
    // The JWT is valid, but confirm the user still exists. A stale token for a removed
    // account would otherwise fail deeper (FK violation) as a confusing generic 500.
    const userRow = (await client.query('SELECT id, role FROM users WHERE id = $1', [req.user.id])).rows[0];
    if (!userRow) {
      return res.status(401).json({ success: false, message: 'Your session is no longer valid. Please sign in again.' });
    }

    const body = req.body || {};
    const displayName = (body.display_name || body.legal_name || body.full_name || '').toString().trim() || null;
    const phone       = (body.phone || '').toString().trim() || null;
    let sellerType    = (body.seller_type || 'private').toString().trim().toLowerCase();
    if (!SELF_SERVE_SELLER_TYPES.includes(sellerType)) sellerType = 'private';

    // The seller_profile create + role promotion happen atomically: either the seller
    // is fully enabled, or nothing is written (no partial/duplicate records).
    await client.query('BEGIN');

    // Idempotent: reuse an existing profile; never create a duplicate.
    const existing = (await client.query('SELECT id FROM seller_profiles WHERE user_id = $1', [req.user.id])).rows[0];

    // Phone is required + must be valid for NEW enrollments (idempotent re-enroll skips this).
    if (!existing) {
      if (!phone) {
        await client.query('ROLLBACK');
        return res.status(400).json({ success: false, message: 'A phone number is required to enable selling.' });
      }
      if (phone.replace(/\D/g, '').length < 10) {
        await client.query('ROLLBACK');
        return res.status(400).json({ success: false, message: 'Please enter a valid phone number.' });
      }
    }

    let sellerProfileId;
    if (existing) {
      sellerProfileId = existing.id;
    } else {
      sellerProfileId = (await client.query(
        `INSERT INTO seller_profiles (user_id, seller_type, display_name) VALUES ($1, $2, $3) RETURNING id`,
        [req.user.id, sellerType, displayName]
      )).rows[0].id;
    }

    // Promote buyer → seller (admins keep their role). Backfill contact fields only
    // when currently empty — never overwrite existing account information.
    await client.query(
      `UPDATE users
          SET role = CASE WHEN role = 'buyer' THEN 'seller' ELSE role END,
              full_name = COALESCE(full_name, $2),
              phone     = COALESCE(phone, $3)
        WHERE id = $1`,
      [req.user.id, displayName, phone]
    );
    const newRole = (await client.query('SELECT role FROM users WHERE id = $1', [req.user.id])).rows[0].role;
    await client.query('COMMIT');

    // Post-commit side effects are best-effort: the seller is already enabled, so a
    // hiccup here must not surface as a failure. Always return a fresh seller JWT.
    const token = require('../lib/sessionTokens').issueToken({ id: req.user.id, role: newRole }, { sid: req.session && req.session.sid, sv: req.session && req.session.sv }); // same sign-in, new role
    let onboarding = null;
    try {
      await agreementService.autoSendAgreement(sellerProfileId, req.user.id);
      onboarding = await agreementService.getOnboardingStatus(req.user.id);
    } catch (_) { /* enablement already committed; agreement send / status is best-effort */ }

    // Individual and Professional sellers are two different funnels with different creative,
    // different landing pages and different economics, so the conversion has to say which one it
    // was. Carried on subject_type rather than as a second conversion key, so the seller is counted
    // exactly once.
    // Owner alert (Command Center): a new seller account exists. After COMMIT, best-effort, never awaited.
    if (!existing) require('../services/commandCenter/sellerRegistrationAlertService').notifyAfterCommit({ sellerProfileId, trigger: 'registered' });
    if (!existing) attributionStitch(req);
    if (!existing) require('../services/conversionService').emit('seller_registered', { ...require('../services/conversionService').ctxFromReq(req), userId: req.user.id, visitorId: visitorIdFrom(req), subjectType: isProfessional(sellerType) ? 'professional_seller_profile' : 'individual_seller_profile', subjectId: sellerProfileId });
    return res.status(existing ? 200 : 201).json({
      success: true,
      token,
      data: { seller_profile_id: sellerProfileId, role: newRole, onboarding },
    });
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    next(err);
  } finally {
    client.release();
  }
});

// POST /api/sellers/apply-professional
// Self-service PROFESSIONAL Seller enrollment. Unlike /enroll (individual), this accepts a professional
// seller_type (auction_house | estate_sale_company | professional_liquidator) and sets it on the profile,
// BUT it never grants trust: it immediately engages the SAME publication gate used everywhere
// (verification_required_before_publication) so the first sale cannot go live until Advantage.Bid verifies
// the business. It also creates/links the seller's own Railway organization (never claims another company's
// imported directory shell by name — that is the separate claim flow). Dashboard access still requires the
// signed agreement; payouts still require Stripe Connect. Fully idempotent + resumable.
router.post('/apply-professional', auth, async (req, res, next) => {
  const client = await db.connect();
  try {
    const userRow = (await client.query('SELECT id, role, email, full_name, phone FROM users WHERE id = $1', [req.user.id])).rows[0];
    if (!userRow) {
      return res.status(401).json({ success: false, message: 'Your session is no longer valid. Please sign in again.' });
    }

    const body = req.body || {};
    // Business categories (owner 2026-11-10, migration 229): "Professional Seller" is the umbrella; the seller selects every
    // category that describes the business. They describe it and never limit which professional tools it can use. A
    // caller that still sends only the legacy seller_type is described by that type.
    let categories;
    if (body.business_categories !== undefined) {
      const n = businessCategories.normalizeCategories(body.business_categories);
      if (!n.ok) {
        return res.status(400).json({ success: false, code: 'INVALID_BUSINESS_CATEGORIES',
          message: n.invalid.length ? 'One of the business types selected is not recognised. Please choose from the list.'
            : 'Please select at least one type of business you operate.' });
      }
      categories = n.categories;
    } else {
      categories = businessCategories.categoriesFor({ seller_type: (body.seller_type || '').toString().trim().toLowerCase() });
    }
    let sellerType = businessCategories.primarySellerTypeFor(categories);
    // Server-authoritative: only real professional types are recorded here (never silently downgraded).
    if (!PROFESSIONAL_SELLER_TYPES.includes(sellerType)) {
      return res.status(400).json({ success: false, code: 'INVALID_BUSINESS_CATEGORIES',
        message: 'Please select at least one type of business you operate.' });
    }
    const companyName = (body.company_name || body.display_name || '').toString().trim();
    const legalName   = (body.legal_name || body.full_name || '').toString().trim() || null;
    const phone       = (body.phone || '').toString().trim() || null;
    const state       = (body.state || '').toString().trim().toUpperCase().slice(0, 8) || null;
    if (!companyName) {
      return res.status(400).json({ success: false, code: 'COMPANY_REQUIRED', message: 'A company or business name is required.' });
    }

    await client.query('BEGIN');
    const existing = (await client.query('SELECT id, seller_type FROM seller_profiles WHERE user_id = $1', [req.user.id])).rows[0];
    if (!existing) {
      if (!phone) { await client.query('ROLLBACK'); return res.status(400).json({ success: false, message: 'A phone number is required to enroll.' }); }
      if (phone.replace(/\D/g, '').length < 10) { await client.query('ROLLBACK'); return res.status(400).json({ success: false, message: 'Please enter a valid phone number.' }); }
    }

    // An Individual Seller with an auction past draft cannot self-upgrade: Professional controls (editing after
    // submission, reserves, starting bids, increments, premium) would otherwise reopen an auction that final submission
    // locked. Advantage.Bid changes the seller type for them (security audit 2026-10-15).
    if (existing && req.user.role !== 'admin') {
      const prof = (await client.query(`SELECT seller_type FROM seller_profiles WHERE id = $1`, [existing.id])).rows[0];
      const pastDraft = (await client.query(`SELECT 1 FROM auctions WHERE seller_id = $1 AND state <> 'draft' LIMIT 1`, [existing.id])).rowCount;
      if (pastDraft && !PROFESSIONAL_SELLER_TYPES.includes(prof && prof.seller_type)) {
        await client.query('ROLLBACK');
        return res.status(409).json({ success: false, code: 'CONTACT_ADVANTAGE',
          message: 'You already have a submitted auction as an Individual Seller. Please contact Advantage.Bid to change your seller type.' });
      }
    }

    let sellerProfileId;
    if (existing) {
      sellerProfileId = existing.id;
      // Upgrade an existing (e.g. individual) profile to the professional type. An Individual Seller becoming
      // Professional takes the company name entered here as the business name buyers see (owner 2026-11-10: the
      // individual enrollment had stored the person's own name); an existing Professional resubmitting keeps its name.
      // (seller_profiles has no updated_at column: writing it failed every upgrade with a 500 until 2026-11-05.)
      // An existing Professional keeps its classification (seller_type): describing the business differently never
      // reclassifies the account; only the categories change.
      const upgrading = !PROFESSIONAL_SELLER_TYPES.includes(existing.seller_type);
      await client.query(
        `UPDATE seller_profiles SET seller_type = CASE WHEN $4::boolean THEN $2 ELSE seller_type END,
                business_categories = $5::text[],
                display_name = CASE WHEN $4::boolean THEN $3 ELSE COALESCE(NULLIF(display_name, ''), $3) END
          WHERE id = $1`, [sellerProfileId, sellerType, companyName, upgrading, categories]);
      if (!upgrading) sellerType = existing.seller_type;
    } else {
      sellerProfileId = (await client.query(
        `INSERT INTO seller_profiles (user_id, seller_type, display_name, business_categories) VALUES ($1, $2, $3, $4::text[]) RETURNING id`,
        [req.user.id, sellerType, companyName, categories])).rows[0].id;
    }

    // SAFETY GATE (non-negotiable): a professional's first sale cannot publish until an admin verifies the
    // business. Selecting "Auction House" on a form therefore grants NO privileged publish capability.
    await verificationService.requireVerificationForProfessional(sellerProfileId, sellerType, req.user.id, client);

    // Promote buyer → seller (admins keep their role); backfill contact fields only when empty.
    await client.query(
      `UPDATE users SET role = CASE WHEN role = 'buyer' THEN 'seller' ELSE role END,
              full_name = COALESCE(full_name, $2), phone = COALESCE(phone, $3) WHERE id = $1`,
      [req.user.id, legalName, phone]);
    const newRole = (await client.query('SELECT role FROM users WHERE id = $1', [req.user.id])).rows[0].role;
    // Welcome email (migration 221): queued in this transaction only when the seller BECOMES a Professional Seller here
    // (a new profile, or an Individual Seller upgrading). An existing Professional resubmitting the form gets nothing,
    // and the outbox's UNIQUE seller key makes a second welcome impossible.
    const becameProfessional = !existing || !PROFESSIONAL_SELLER_TYPES.includes(existing.seller_type);
    const welcomeId = becameProfessional ? await sellerWelcomeEmails.enqueue(client, { sellerProfileId, userId: req.user.id }) : null;
    await client.query('COMMIT');

    // Post-commit side effects are best-effort (enrollment already committed).
    const token = require('../lib/sessionTokens').issueToken({ id: req.user.id, role: newRole }, { sid: req.session && req.session.sid, sv: req.session && req.session.sv }); // same sign-in, new role
    let organizationId = null, organizationLinked = false;
    try {
      // One org per user: reuse the seller's existing org, else create THEIR OWN org (source 'onboarding').
      // We deliberately do NOT match/claim an imported BD directory shell by name — that would let someone
      // take over a business just by typing its name. Associating an imported listing is the separate,
      // ownership-verified claim flow.
      let org = await organizationsService.getPrimaryOrgForUser(req.user.id);
      if (!org) {
        org = await organizationsService.onboardOrganization(req.user.id, {
          name: companyName, type: sellerType, contactEmail: userRow.email || undefined,
          contactPhone: phone || undefined, state: state || undefined,
        });
      }
      if (org) {
        organizationId = org.id;
        // Link org ↔ seller_profile, honoring the one-org-per-seller_profile unique index.
        const linkRes = await db.query(
          `UPDATE organizations SET linked_seller_profile_id = $2, linked_seller_at = COALESCE(linked_seller_at, now())
            WHERE id = $1 AND NOT EXISTS (SELECT 1 FROM organizations WHERE linked_seller_profile_id = $2 AND id <> $1)
            RETURNING id`, [org.id, sellerProfileId]);
        organizationLinked = linkRes.rowCount > 0;
      }
    } catch (e) { console.error('[apply-professional] org link best-effort failed:', e.message); }

    let onboarding = null;
    try {
      await agreementService.autoSendAgreement(sellerProfileId, req.user.id);
      onboarding = await agreementService.getOnboardingStatus(req.user.id);
    } catch (_) { /* best-effort */ }

    // The storefront link, made from the business name (owner 2026-11-10). Assigned once; an existing link is kept.
    try { await require('../lib/storefrontLink').ensureStorefrontSlug(db, sellerProfileId, companyName); }
    catch (e) { console.error('[apply-professional] storefront link not assigned yet:', e.message); }

    sellerWelcomeEmails.deliverSoon(welcomeId, res);   // one attempt once the response is sent; the sender retries a temporary failure

    // Owner alert (Command Center): a new seller account, or an existing account that just became a Professional Seller. After COMMIT, never awaited.
    if (!existing || becameProfessional) require('../services/commandCenter/sellerRegistrationAlertService').notifyAfterCommit({ sellerProfileId, trigger: existing ? 'capability_added' : 'registered' });
    // An existing Individual Seller or buyer who upgrades must keep this visit's campaign too. Stitch only claims touches no one
    // has claimed yet, so it is safe to run on every professional application (previously skipped when a profile existed).
    if (!existing) attributionStitch(req);
    if (!existing) require('../services/conversionService').emit('seller_inquiry', { ...require('../services/conversionService').ctxFromReq(req), userId: req.user.id, visitorId: visitorIdFrom(req), subjectType: 'seller_profile', subjectId: sellerProfileId });
    // Funnel visibility (R-1): a NEW professional seller profile is a seller registration, exactly like /enroll records one.
    // An upgrade of an existing profile was already counted when that profile was created.
    if (!existing) require('../services/conversionService').emit('seller_registered', { ...require('../services/conversionService').ctxFromReq(req), userId: req.user.id, visitorId: visitorIdFrom(req), subjectType: 'professional_seller_profile', subjectId: sellerProfileId });
    return res.status(existing ? 200 : 201).json({
      success: true,
      token,
      data: {
        seller_profile_id: sellerProfileId,
        seller_type: sellerType,
        business_categories: categories,
        role: newRole,
        verification_required: true,           // publication gated until admin business verification
        organization_id: organizationId,
        organization_linked: organizationLinked,
        onboarding,
      },
    });
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    // Nothing was saved (the enrollment is one transaction). Say so, with a safe message, instead of a generic error.
    console.error('[apply-professional] enrollment failed and was rolled back:', err && err.code, err && err.message);
    const known = { '23514': 'Some of the business details could not be accepted. Please check them and try again.',
      '23505': 'This business is already enrolled on another account. Please sign in with that account, or call Advantage.Bid.' };
    return res.status(err && known[err.code] ? 409 : 500).json({ success: false, code: 'ENROLLMENT_NOT_SAVED',
      message: (err && known[err.code]) || 'We could not finish enrolling your business, and nothing was changed. Please try again in a minute, or call Advantage.Bid and we will help you finish.' });
  } finally {
    client.release();
  }
});

// PUT /api/sellers/me/business-categories: a Professional Seller updates the categories describing its business. Never
// changes the account's classification (seller_type) or which tools it can use.
router.put('/me/business-categories', auth, async (req, res, next) => {
  try {
    const sp = (await db.query('SELECT id, seller_type, business_categories FROM seller_profiles WHERE user_id = $1', [req.user.id])).rows[0];
    if (!sp) return res.status(404).json({ success: false, message: 'Seller profile not found' });
    if (!PROFESSIONAL_SELLER_TYPES.includes(sp.seller_type)) {   // canonical Professional list (the branding helper also counts 'business')
      return res.status(403).json({ success: false, code: 'NOT_PROFESSIONAL', message: 'Business types are for Professional Sellers.' });
    }
    const n = businessCategories.normalizeCategories((req.body || {}).business_categories);
    if (!n.ok) {
      return res.status(400).json({ success: false, code: 'INVALID_BUSINESS_CATEGORIES',
        message: n.invalid.length ? 'One of the business types selected is not recognised. Please choose from the list.' : 'Please select at least one type of business you operate.' });
    }
    const before = businessCategories.categoriesFor(sp);
    await db.query('UPDATE seller_profiles SET business_categories = $2::text[] WHERE id = $1', [sp.id, n.categories]);
    require('../lib/auditLog').writeAuditLog({ event_type: 'seller_business_categories_changed', entity_type: 'seller_profile', entity_id: sp.id,
      actor_id: req.user.id, metadata: { before, after: n.categories } }).catch(() => {});
    return res.json({ success: true, data: { business_categories: n.categories, labels: businessCategories.labelsFor(n.categories) } });
  } catch (err) { next(err); }
});

// ── Professional Seller white-label Website Auction Widget ─────────────────────
// GET /api/sellers/me/widget — the caller's OWN widget config (tenant-scoped: the org is derived from
// req.user's owned membership, NEVER a client-supplied id). Eligible = a Professional Seller whose org is
// linked to their own professional seller_profile. Returns the opaque public key + copyable embed code +
// preview URL. Returns eligible:false (not an error) when the caller isn't a professional seller yet.
router.get('/me/widget', auth, async (req, res, next) => {
  try {
    // Demo accounts NEVER receive a real, production-usable widget key or install code. Instead the
    // dashboard offers a safe visual example (the fictional example company website), so a sales prospect
    // can SEE the feature without being handed credentials for a real embed. Server-authoritative (is_demo).
    if (await isDemoUser(req.user.id)) {
      return res.json({ success: true, eligible: false, demo: true, example_url: '/demo/example-company-website.html' });
    }
    const elig = await widgetService.eligibilityForUser(req.user.id);
    if (!elig.eligible) return res.json({ success: true, eligible: false, reason: elig.reason });
    const key = await widgetService.ensureWidgetKey(elig.org.id);
    const a = await widgetService.listPublicAuctions(elig.sellerProfileId);
    const base = (process.env.APP_BASE_URL || 'https://bid.advantage.bid').replace(/\/+$/, '');
    return res.json({
      success: true, eligible: true, key, company_name: elig.org.name,
      embed_code: widgetService.buildEmbedCode(key, base),
      preview_url: base + '/embed/auctions.html?key=' + encodeURIComponent(key),
      auction_count: a.current.length + a.upcoming.length,
    });
  } catch (err) { next(err); }
});

// POST /api/sellers/me/widget/rotate — rotate the key (revokes the old embed). Owner-scoped like GET.
router.post('/me/widget/rotate', auth, async (req, res, next) => {
  try {
    const elig = await widgetService.eligibilityForUser(req.user.id);
    if (!elig.eligible) return res.status(403).json({ success: false, code: 'WIDGET_NOT_ELIGIBLE', message: 'A Professional Seller account is required to manage the website widget.' });
    const key = await widgetService.rotateWidgetKey(elig.org.id);
    const base = (process.env.APP_BASE_URL || 'https://bid.advantage.bid').replace(/\/+$/, '');
    return res.json({ success: true, key, embed_code: widgetService.buildEmbedCode(key, base), preview_url: base + '/embed/auctions.html?key=' + encodeURIComponent(key) });
  } catch (err) { next(err); }
});

// GET /api/sellers/me/dashboard
// Returns all auctions for the authenticated seller with aggregated marketing metrics.
// Gated: a seller must hold dashboard access (signed agreement / waived / grandfathered).
router.get('/me/dashboard', auth, requireSellerAgreement, async (req, res, next) => {
  try {
    const { rows } = await db.query(
      `SELECT
         a.id,
         a.title,
         a.state,
         a.end_time,
         a.created_at,
         a.revision_note,
         a.revision_count,
         a.rejection_reason,
         a.rejected_at,
         mj.package_type,
         mj.status           AS marketing_status,
         COALESCE(mj.views_count,        0) AS views_count,
         COALESCE(mj.clicks_count,       0) AS clicks_count,
         COALESCE(mj.reach_count,        0) AS reach_count,
         COALESCE(mj.watchlist_adds,     0) AS watchlist_adds,
         COALESCE(mj.bidder_conversions, 0) AS bidder_conversions
       FROM auctions a
       JOIN seller_profiles sp ON sp.id = a.seller_id
       LEFT JOIN LATERAL (
         SELECT package_type, status, views_count, clicks_count,
                reach_count, watchlist_adds, bidder_conversions
         FROM marketing_jobs
         WHERE auction_id = a.id
         ORDER BY created_at DESC
         LIMIT 1
       ) mj ON true
       WHERE sp.user_id = $1
       ORDER BY a.created_at DESC`,
      [req.user.id]
    );

    const summary = {
      active_count:           rows.filter(r => r.state === 'published').length,
      closed_count:           rows.filter(r => r.state === 'closed').length,
      total_views:            rows.reduce((s, r) => s + Number(r.views_count), 0),
      total_clicks:           rows.reduce((s, r) => s + Number(r.clicks_count), 0),
      total_watchlist_adds:   rows.reduce((s, r) => s + Number(r.watchlist_adds), 0),
      total_bidder_conversions: rows.reduce((s, r) => s + Number(r.bidder_conversions), 0),
    };

    return res.json({ success: true, data: { summary, auctions: rows } });
  } catch (err) {
    next(err);
  }
});

// GET /api/sellers/me/audience
// Returns lightweight audience summary for the authenticated seller.
// Combines follower metrics and active-lot watcher counts in three parallel queries.
router.get('/me/audience', auth, async (req, res, next) => {
  try {
    const spRes = await db.query(
      'SELECT id FROM seller_profiles WHERE user_id = $1',
      [req.user.id]
    );
    if (!spRes.rows[0]) {
      return res.status(404).json({ success: false, message: 'Seller profile not found' });
    }
    const sellerId = spRes.rows[0].id;

    const [follRes, watchRes, lotsRes] = await Promise.all([
      // Followers total + 7-day growth in one pass
      db.query(
        `SELECT COUNT(*)::int AS followers_total,
                COUNT(CASE WHEN created_at > NOW() - INTERVAL '7 days' THEN 1 END)::int AS followers_7d
           FROM seller_followers
          WHERE seller_id = $1`,
        [sellerId]
      ),
      // Unique buyers watching any open lot across the seller's live auctions
      db.query(
        `SELECT COUNT(DISTINCT w.user_id)::int AS count
           FROM watchlists w
           JOIN lots l    ON l.id    = w.lot_id
           JOIN auctions a ON a.id   = l.auction_id
          WHERE a.seller_id = $1
            AND l.state      = 'open'
            AND a.state      IN ('published', 'active')`,
        [sellerId]
      ),
      // Open lots in live auctions
      db.query(
        `SELECT COUNT(*)::int AS count
           FROM lots l
           JOIN auctions a ON a.id = l.auction_id
          WHERE a.seller_id = $1
            AND l.state      = 'open'
            AND a.state      IN ('published', 'active')`,
        [sellerId]
      ),
    ]);

    return res.json({
      success: true,
      data: {
        followers_total:  follRes.rows[0].followers_total,
        followers_7d:     follRes.rows[0].followers_7d,
        active_watchers:  watchRes.rows[0].count,
        active_lot_count: lotsRes.rows[0].count,
      },
    });
  } catch (err) {
    next(err);
  }
});

// ── Seller Followers ──────────────────────────────────────────────────────────
// GET /api/sellers/following — list sellers the authenticated buyer follows.
// Must be declared before /:sellerId routes to avoid "following" matching as a param.
router.get('/following', auth, async (req, res, next) => {
  try {
    const { rows } = await db.query(
      // Buyer-facing: NEVER expose personal seller contact (no email/phone). Seller name is shown only
      // for a professional seller with branding enabled (buyer-privacy policy); otherwise NULL and the
      // buyer UI falls back to a generic label. Private/other/unknown are always anonymous.
      `SELECT sf.seller_id,
              sf.created_at AS followed_at,
              ${brandedColSql('sp.display_name')} AS seller_display_name,
              sp.seller_type,
              COUNT(a.id)::int AS active_auction_count
         FROM seller_followers sf
         JOIN seller_profiles sp ON sp.id = sf.seller_id
         LEFT JOIN auctions a     ON a.seller_id = sp.id
                                 AND a.state IN ('published', 'active')
        WHERE sf.user_id = $1
        GROUP BY sf.seller_id, sf.created_at, sp.display_name, sp.seller_type, sp.show_branding_to_buyers
        ORDER BY sf.created_at DESC`,
      [req.user.id]
    );
    return res.json({ success: true, data: rows });
  } catch (err) {
    next(err);
  }
});

// GET /api/sellers/:sellerId/followers/count — public; follower count for a seller.
router.get('/:sellerId/followers/count', async (req, res, next) => {
  try {
    const { sellerId } = req.params;
    const { rows } = await db.query(
      `SELECT COUNT(*)::int AS count FROM seller_followers WHERE seller_id = $1`,
      [sellerId]
    );
    return res.json({ success: true, data: { seller_id: sellerId, count: rows[0].count } });
  } catch (err) {
    next(err);
  }
});

// POST /api/sellers/:sellerId/follow — buyer follows a seller. Idempotent.
router.post('/:sellerId/follow', auth, async (req, res, next) => {
  try {
    const { sellerId } = req.params;

    // Verify the seller profile exists before inserting.
    const check = await db.query(
      'SELECT id FROM seller_profiles WHERE id = $1',
      [sellerId]
    );
    if (!check.rows[0]) {
      return res.status(404).json({ success: false, message: 'Seller not found' });
    }

    await db.query(
      `INSERT INTO seller_followers (user_id, seller_id)
       VALUES ($1, $2)
       ON CONFLICT (user_id, seller_id) DO NOTHING`,
      [req.user.id, sellerId]
    );
    return res.json({ success: true });
  } catch (err) {
    next(err);
  }
});

// DELETE /api/sellers/:sellerId/follow — buyer unfollows a seller. Idempotent.
router.delete('/:sellerId/follow', auth, async (req, res, next) => {
  try {
    const { sellerId } = req.params;
    await db.query(
      `DELETE FROM seller_followers WHERE user_id = $1 AND seller_id = $2`,
      [req.user.id, sellerId]
    );
    return res.json({ success: true });
  } catch (err) {
    next(err);
  }
});

// GET /api/sellers/me/walkthrough-videos
// OPS-5: returns the walkthrough videos for every auction this seller owns,
// surfacing review_status + rejection_reason so the seller dashboard can show
// review progress. Videos default to pending_review on upload (per migration
// 038), require admin approval, and visibility flags are off by default until
// admin sets them. This endpoint is the seller's window into that workflow.
router.get('/me/walkthrough-videos', auth, async (req, res, next) => {
  try {
    const { rows } = await db.query(
      `SELECT v.id, v.auction_id, v.title, v.caption, v.review_status,
              v.approved_at, v.rejection_reason,
              v.visible_public, v.featured_for_marketing,
              v.created_at, v.updated_at,
              a.title AS auction_title, a.state AS auction_state
         FROM auction_walkthrough_videos v
         JOIN auctions a ON a.id = v.auction_id
         JOIN seller_profiles sp ON sp.id = a.seller_id
        WHERE sp.user_id = $1
        ORDER BY v.created_at DESC`,
      [req.user.id]
    );
    return res.json({ success: true, data: rows });
  } catch (err) {
    next(err);
  }
});

// GET /api/sellers/me/audit?auction_id=&limit=&offset=
// AUD-EXP: seller-visible audit history for a single auction the seller
// owns. Filters by a strict allow-list of event types — sellers must see
// the major lifecycle and moderation events that affect them, but must
// NOT see internal admin telemetry (capability changes, suspensions,
// other sellers' events, raw mutation diffs that may include data the
// seller has no claim to inspect).
//
// Allow-listed event types:
//   auction_submitted         — seller submitted the auction
//   auction_returned_to_draft — admin sent it back with revisions
//   auction_rejected          — admin terminally rejected
//   auction.published         — auction went live
//   auction.closed            — auction closed
//   lot_auto_closed           — individual lot finalized at closes_at
// Everything else is filtered out server-side.
//
// Ownership is enforced by joining audit_log → auctions → seller_profiles
// → users in a single query; an auction_id query param that the seller
// does not own returns an empty list (never a 403, to avoid disclosing
// the existence of someone else's auction id).
router.get('/me/audit', auth, async (req, res, next) => {
  try {
    const auctionId = req.query.auction_id ? String(req.query.auction_id) : null;
    const limit  = Math.min(parseInt(req.query.limit, 10)  || 50, 200);
    const offset = Math.max(parseInt(req.query.offset, 10) || 0, 0);

    const allowedEvents = [
      'auction_submitted',
      'auction_returned_to_draft',
      'auction_rejected',
      'auction.published',
      'auction.closed',
      'lot_auto_closed',
    ];

    const params = [req.user.id, allowedEvents];
    let extraWhere = '';
    if (auctionId) {
      params.push(auctionId);
      extraWhere = ` AND al.auction_id = $${params.length}`;
    }
    params.push(limit, offset);

    const { rows } = await db.query(
      `SELECT al.id, al.event_type, al.entity_type, al.entity_id,
              al.auction_id, al.lot_id, al.metadata, al.created_at,
              CASE WHEN al.actor_id = $1 THEN 'you'
                   WHEN al.actor_id IS NULL THEN 'system'
                   ELSE 'advantage'
              END AS actor_label
         FROM audit_log al
         JOIN auctions a        ON a.id  = al.auction_id
         JOIN seller_profiles sp ON sp.id = a.seller_id
        WHERE sp.user_id      = $1
          AND al.event_type = ANY($2::text[])
          ${extraWhere}
        ORDER BY al.created_at DESC
        LIMIT $${params.length - 1} OFFSET $${params.length}`,
      params
    );

    return res.json({ success: true, data: rows, count: rows.length, limit, offset });
  } catch (err) {
    next(err);
  }
});

module.exports = router;
