
const express = require('express');
const router = express.Router();
const auth = require('../middleware/authMiddleware');
const role = require('../middleware/roleMiddleware');
const idempotency = require('../middleware/idempotency');
const auctionService = require('../services/auctionService');
const verificationService = require('../services/verificationService');
const paymentService = require('../services/paymentService');
const videoService   = require('../services/walkthroughVideoService');
const { sendFinalSellerReport } = require('../services/pdfGenerationService');
const { enqueueNewAuctionNotifications } = require('../services/followerNotificationService');
const { writeAuditLog } = require('../lib/auditLog');
const { isValidSellerType, SELLER_TYPES } = require('../constants/sellerTypes');
const { describeSelections } = require('../constants/clarificationCategories');
const { listVerifications } = require('../services/lotAiVerificationService');
const db = require('../db');

// GET /api/admin/audit-log
// OPS-4: read-only audit timeline. Used by the moderation UI to render a
// timeline of admin actions on a specific auction (or filtered by entity).
// Joins users to surface the actor's email; falls back gracefully when
// actor_id is NULL (system-generated events from the state-transition
// scheduler).
//   auction_id    — most common filter (events for one auction)
//   entity_type   — narrow to a specific entity class (e.g., 'seller_profile')
//   entity_id     — narrow to a specific entity row
//   limit         — default 100, max 500
//   offset        — default 0
router.get('/audit-log', auth, role(['admin']), async (req, res, next) => {
  try {
    const where  = [];
    const params = [];
    if (req.query.auction_id) {
      params.push(req.query.auction_id);
      where.push(`al.auction_id = $${params.length}`);
    }
    if (req.query.entity_type) {
      params.push(req.query.entity_type);
      where.push(`al.entity_type = $${params.length}`);
    }
    if (req.query.entity_id) {
      params.push(req.query.entity_id);
      where.push(`al.entity_id = $${params.length}`);
    }
    const limit  = Math.min(parseInt(req.query.limit, 10) || 100, 500);
    const offset = Math.max(parseInt(req.query.offset, 10) || 0, 0);
    params.push(limit, offset);
    const sql = `
      SELECT al.id, al.event_type, al.entity_type, al.entity_id,
             al.auction_id, al.lot_id, al.payment_id,
             al.actor_id, al.metadata, al.created_at,
             u.email AS actor_email
        FROM audit_log al
        LEFT JOIN users u ON u.id = al.actor_id
       ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
       ORDER BY al.created_at DESC
       LIMIT $${params.length - 1} OFFSET $${params.length}
    `;
    const result = await db.query(sql, params);
    return res.json({ success: true, data: result.rows, count: result.rows.length, limit, offset });
  } catch (err) {
    next(err);
  }
});

// GET /api/admin/auctions
// OPS-1: server-side auction filter + search for the moderation UI. The
// diagnostics endpoint is hard-capped at 15 rows; this endpoint accepts
// state, search, seller_email, recently_updated, and pagination so the
// operator can locate any auction without scrolling all 34+ records.
//   state             — comma-separated list (e.g., 'submitted,active')
//   search            — case-insensitive title/subtitle ILIKE
//   seller_email      — exact match (case-insensitive)
//   submitted_only    — boolean; equivalent to state=submitted
//   recently_updated  — boolean; auctions updated within last 7 days
//   limit             — default 50, max 200
//   offset            — default 0
router.get('/auctions', auth, role(['admin']), async (req, res, next) => {
  try {
    const where  = [];
    const params = [];

    if (req.query.submitted_only === 'true') {
      params.push('submitted');
      where.push(`a.state = $${params.length}`);
    } else if (req.query.state) {
      const states = String(req.query.state).split(',').map(s => s.trim()).filter(Boolean);
      if (states.length) {
        params.push(states);
        where.push(`a.state = ANY($${params.length}::text[])`);
      }
    }

    if (req.query.search) {
      params.push('%' + String(req.query.search) + '%');
      where.push(`(a.title ILIKE $${params.length} OR COALESCE(a.subtitle, '') ILIKE $${params.length})`);
    }

    if (req.query.seller_email) {
      params.push(String(req.query.seller_email).trim());
      where.push(`LOWER(u.email) = LOWER($${params.length})`);
    }

    if (req.query.recently_updated === 'true') {
      where.push(`a.updated_at > NOW() - INTERVAL '7 days'`);
    }

    // ADMIN-CTRL Phase 1A: archived filter — 'only' shows hidden auctions,
    // 'exclude' hides them, default shows both (admins see everything).
    if (req.query.archived === 'only')    where.push(`a.is_archived IS TRUE`);
    else if (req.query.archived === 'exclude') where.push(`a.is_archived IS NOT TRUE`);

    // ADMIN-CTRL Phase 1A: test/demo/validation filter — title patterns + seeded
    // test seller emails. Used by the cleanup view.
    if (req.query.test === 'true') {
      where.push(`(a.title ~* '(test|demo|validation|valqa|mktqa|prod val|stagger|smoke|sample|dummy|fixture|browser|rehearsal|pipeline|toggle hardening)'
                   OR u.email ILIKE '%example.com' OR u.email ILIKE '%+test%')`);
    }

    const limit  = Math.min(parseInt(req.query.limit, 10) || 50, 200);
    const offset = Math.max(parseInt(req.query.offset, 10) || 0, 0);
    params.push(limit, offset);

    const sql = `
      SELECT a.id, a.title, a.state, a.created_at, a.updated_at, a.submitted_at,
             a.is_archived, a.archived_at, a.archive_reason,
             COUNT(l.id)::int AS lot_count,
             (SELECT COUNT(*)::int FROM bids b WHERE b.auction_id = a.id) AS bid_count,
             u.email           AS seller_email,
             sp.display_name   AS seller_name,
             sp.seller_type    AS seller_type
        FROM auctions a
        LEFT JOIN seller_profiles sp ON sp.id = a.seller_id
        LEFT JOIN users u            ON u.id  = sp.user_id
        LEFT JOIN lots l             ON l.auction_id = a.id
       ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
       GROUP BY a.id, u.email, sp.display_name, sp.seller_type
       ORDER BY a.created_at DESC
       LIMIT $${params.length - 1} OFFSET $${params.length}
    `;
    const result = await db.query(sql, params);
    return res.json({ success: true, data: result.rows, count: result.rows.length, limit, offset });
  } catch (err) {
    next(err);
  }
});

// GET /api/admin/auctions/:auctionId
// OP-A: admin full-auction-detail fetch. The seller-side getAuctionById in
// auctionService joins on user_id which 0-rows for admin (no seller_profile),
// so this endpoint reads the row directly with admin role guard.
router.get('/auctions/:auctionId', auth, role(['admin']), async (req, res, next) => {
  try {
    const { auctionId } = req.params;
    const { rows } = await db.query('SELECT * FROM auctions WHERE id = $1', [auctionId]);
    if (!rows[0]) return res.status(404).json({ success: false, message: 'Auction not found' });
    return res.json({ success: true, data: rows[0] });
  } catch (err) {
    next(err);
  }
});

// PATCH /api/admin/auctions/:auctionId
// OP-A: admin auction editing. Wires through auctionService.updateAuction
// with actorRole='admin', which bypasses the seller-ownership SQL guard
// (admin has no seller_profile so the ownership SELECT would otherwise
// return 0 rows). Field whitelist is unchanged — see updateAuction for the
// complete editable surface (title, schedule, addresses, pickup windows,
// shipping, images). State transitions still apply: admin can set any state.
router.patch('/auctions/:auctionId', auth, role(['admin']), idempotency, async (req, res, next) => {
  try {
    const auctionService = require('../services/auctionService');
    const { auctionId } = req.params;
    const updated = await auctionService.updateAuction(
      auctionId, req.user.id, req.body, 'admin',
      { overrideReason: req.body.override_reason }   // Phase C: admin schedule-rule override (reason required, audited)
    );
    if (!updated) {
      return res.status(404).json({ success: false, message: 'No valid fields or auction not found' });
    }
    return res.json({ success: true, data: updated });
  } catch (err) {
    // Phase C: schedule violation without a valid override → 422 + explanation
    // (admins can override by re-sending with override_reason).
    if (err && err.code === 'SCHEDULE_RULE_VIOLATION') {
      return res.status(422).json({
        success: false,
        code: err.code,
        message: (err.violations && err.violations[0] && err.violations[0].message) || err.message,
        violations: err.violations || [],
        adminOverrideAvailable: !!err.adminOverrideAvailable,
      });
    }
    // ADMIN-CTRL Phase 1A: field-lock / validation rejections → 422 with the
    // human message (so the admin UI shows why a field couldn't be saved) instead
    // of a generic 500.
    if (err && /locked|must be|valid JSON|tier needs|JSON object|JSON array/i.test(err.message || '')) {
      return res.status(422).json({ success: false, message: err.message });
    }
    console.error('[admin] PATCH /auctions/:id error:', err.message);
    return next(err);
  }
});

// DELETE /api/admin/auctions/:auctionId
// ADMIN-CTRL Phase 1A: safe, guarded hard-delete for test/demo auctions.
// Blocked (409) when the auction has settled/pending payments, seller payouts,
// or invoices — the operator should Archive instead. On success the auction and
// all CASCADE dependents are removed and 'auction.hard_deleted' is audit-logged
// (with a snapshot) atomically. Archive remains the preferred cleanup action.
router.delete('/auctions/:auctionId', auth, role(['admin']), idempotency, async (req, res, next) => {
  try {
    const auctionService = require('../services/auctionService');
    const { auctionId } = req.params;
    const r = await auctionService.hardDeleteAuction(auctionId, req.user.id);
    if (r.notFound) return res.status(404).json({ success: false, message: 'Auction not found' });
    if (r.blocked) {
      return res.status(409).json({
        success: false, code: 'DELETE_BLOCKED',
        message: 'Cannot hard-delete: ' + r.blockers.join('; ') + '. Archive this auction instead.',
        blockers: r.blockers, counts: r.counts,
      });
    }
    return res.json({ success: true, message: 'Auction permanently deleted.', data: r.snapshot });
  } catch (err) { next(err); }
});

// GET /api/admin/auctions/:auctionId/settlement-preview
// Buyer Premium Phase 1: read-only PREVIEW of effective billing terms + the
// hammer/BP/AAC-share/seller-share/hammer-commission/net-seller breakdown.
// NOT active — buyers are not charged the premium and the live seller platform
// fee is 0%. For admin billing/settlement preparation only.
router.get('/auctions/:auctionId/settlement-preview', auth, role(['admin']), async (req, res, next) => {
  try {
    const billing = require('../services/billingTermsService');
    const exists = await db.query('SELECT 1 FROM auctions WHERE id = $1', [req.params.auctionId]);
    if (!exists.rows[0]) return res.status(404).json({ success: false, message: 'Auction not found' });
    return res.json({ success: true, data: await billing.getSettlementPreview(req.params.auctionId) });
  } catch (err) { next(err); }
});

// POST /api/admin/sellers/:sellerId/suspend
// OPS-3: suspend a seller's user account. Sets users.is_active = false so the
// next login attempt is rejected by the auth route (return 403 with a clear
// message). Body accepts { reason: string? }; the reason is captured in the
// audit_log metadata for operational accountability.
router.post('/sellers/:sellerId/suspend', auth, role(['admin']), idempotency, async (req, res, next) => {
  try {
    const { sellerId } = req.params;
    const reason       = (req.body && typeof req.body.reason === 'string') ? req.body.reason.trim() : null;
    const cur = await db.query(
      `SELECT sp.id, sp.user_id, u.email, u.is_active
         FROM seller_profiles sp
         JOIN users u ON u.id = sp.user_id
        WHERE sp.id = $1`,
      [sellerId]
    );
    if (!cur.rows[0]) return res.status(404).json({ success: false, message: 'Seller profile not found' });
    if (cur.rows[0].is_active === false) {
      return res.status(409).json({ success: false, message: 'Seller is already suspended' });
    }
    await db.query(`UPDATE users SET is_active = false WHERE id = $1`, [cur.rows[0].user_id]);
    require('../lib/accountStatus').invalidateAccountStatus(cur.rows[0].user_id); // apply on this instance now, not after the cache TTL
    await require('../lib/sessionTokens').endAllSessions(null, cur.rows[0].user_id, 'account suspended'); // signs the account out everywhere
    const { writeAuditLog } = require('../lib/auditLog');
    await writeAuditLog({
      event_type:  'seller_suspended',
      entity_type: 'seller_profile',
      entity_id:   sellerId,
      actor_id:    req.user.id,
      metadata:    { user_id: cur.rows[0].user_id, email: cur.rows[0].email, reason },
    });
    return res.json({ success: true, data: { seller_profile_id: sellerId, is_active: false, reason } });
  } catch (err) {
    next(err);
  }
});

// POST /api/admin/sellers/:sellerId/unsuspend
// OPS-3: reverse a previous suspension. Sets users.is_active = true. Body
// accepts { reason: string? } for the audit trail.
router.post('/sellers/:sellerId/unsuspend', auth, role(['admin']), idempotency, async (req, res, next) => {
  try {
    const { sellerId } = req.params;
    const reason       = (req.body && typeof req.body.reason === 'string') ? req.body.reason.trim() : null;
    const cur = await db.query(
      `SELECT sp.id, sp.user_id, u.email, u.is_active
         FROM seller_profiles sp
         JOIN users u ON u.id = sp.user_id
        WHERE sp.id = $1`,
      [sellerId]
    );
    if (!cur.rows[0]) return res.status(404).json({ success: false, message: 'Seller profile not found' });
    if (cur.rows[0].is_active !== false) {
      return res.status(409).json({ success: false, message: 'Seller is not suspended' });
    }
    await db.query(`UPDATE users SET is_active = true WHERE id = $1`, [cur.rows[0].user_id]);
    require('../lib/accountStatus').invalidateAccountStatus(cur.rows[0].user_id); // apply on this instance now, not after the cache TTL
    const { writeAuditLog } = require('../lib/auditLog');
    await writeAuditLog({
      event_type:  'seller_unsuspended',
      entity_type: 'seller_profile',
      entity_id:   sellerId,
      actor_id:    req.user.id,
      metadata:    { user_id: cur.rows[0].user_id, email: cur.rows[0].email, reason },
    });
    return res.json({ success: true, data: { seller_profile_id: sellerId, is_active: true, reason } });
  } catch (err) {
    next(err);
  }
});

// POST /api/admin/sellers/:sellerId/capabilities
// OPS-2: closes Defect 2 partially — capability map is now writable.
// Body accepts an arbitrary key/value object that is MERGED into the existing
// seller_profiles.capabilities JSONB (keys not in the request are left
// untouched). Audit log entry per change records before/after.
// Frontend-side gating (e.g., UX-blocker-3's reserve hide) still uses
// seller_type, not capabilities — wiring the data path here is the
// prerequisite for future frontend gates that read capabilities.
router.post('/sellers/:sellerId/capabilities', auth, role(['admin']), idempotency, async (req, res, next) => {
  try {
    const { sellerId }    = req.params;
    const updates         = req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : null;
    if (!updates) {
      return res.status(400).json({ success: false, message: 'Body must be an object of capability key/value pairs' });
    }
    const cur = await db.query(
      `SELECT id, user_id, capabilities FROM seller_profiles WHERE id = $1`,
      [sellerId]
    );
    if (!cur.rows[0]) {
      return res.status(404).json({ success: false, message: 'Seller profile not found' });
    }
    const before = cur.rows[0].capabilities || {};
    const after  = { ...before, ...updates };
    const out    = await db.query(
      `UPDATE seller_profiles SET capabilities = $1::jsonb WHERE id = $2
       RETURNING id, user_id, seller_type, capabilities`,
      [JSON.stringify(after), sellerId]
    );
    const { writeAuditLog } = require('../lib/auditLog');
    await writeAuditLog({
      event_type:  'seller_capabilities_changed',
      entity_type: 'seller_profile',
      entity_id:   sellerId,
      actor_id:    req.user.id,
      metadata:    { before, after, changed_keys: Object.keys(updates) },
    });
    return res.json({ success: true, data: out.rows[0] });
  } catch (err) {
    next(err);
  }
});

// POST /api/admin/sellers/:sellerId/seller-type
// SELLER-TYPE PHASE B: admin assignment of seller_type. Validates against the
// shared SELLER_TYPES constant (kept in sync with migration 051's CHECK),
// writes the new value, and records a 'seller_type_changed' audit event with
// before/after. Phase B is assignment + audit ONLY — this change enforces no
// scheduling/pickup rule (that is Phase C). Mirrors the capabilities/suspend
// admin-mutation pattern (auth + admin + idempotency + non-blocking audit).
router.post('/sellers/:sellerId/seller-type', auth, role(['admin']), idempotency, async (req, res, next) => {
  try {
    const { sellerId } = req.params;
    const sellerType = (req.body && typeof req.body.seller_type === 'string') ? req.body.seller_type.trim() : null;
    if (!sellerType || !isValidSellerType(sellerType)) {
      return res.status(400).json({
        success: false,
        message: `seller_type must be one of: ${SELLER_TYPES.join(', ')}`,
      });
    }
    const cur = await db.query(
      `SELECT id, user_id, seller_type FROM seller_profiles WHERE id = $1`,
      [sellerId]
    );
    if (!cur.rows[0]) {
      return res.status(404).json({ success: false, message: 'Seller profile not found' });
    }
    const before = cur.rows[0].seller_type;
    const out = await db.query(
      `UPDATE seller_profiles SET seller_type = $1 WHERE id = $2
       RETURNING id, user_id, seller_type, capabilities`,
      [sellerType, sellerId]
    );
    // Audit only on an actual change. A no-op re-assignment still returns 200
    // (idempotent) but writes no misleading "changed" event.
    if (before !== sellerType) {
      await writeAuditLog({
        event_type:  'seller_type_changed',
        entity_type: 'seller_profile',
        entity_id:   sellerId,
        actor_id:    req.user.id,
        metadata:    { before, after: sellerType },
      });
    }
    // Professional-seller provisioning rule: assigning a PROFESSIONAL seller_type automatically requires
    // business approval before the seller's first sale can go public. Reuses the existing verification
    // publication gate (no second system); never applied to individual types; idempotent. This is the
    // authoritative professional-provisioning path (self-serve enroll cannot create professionals, and
    // BD/marketplace provisioning never sets seller_type), so gating here closes the gap universally.
    const provisioning = await verificationService.requireVerificationForProfessional(sellerId, sellerType, req.user.id);
    // Owner alert (Command Center): an existing account that just became a Professional Seller. After the change, never awaited.
    if (before !== sellerType && !require('../constants/sellerTypes').PROFESSIONAL_SELLER_TYPES.includes(before) && require('../constants/sellerTypes').PROFESSIONAL_SELLER_TYPES.includes(sellerType)) {
      require('../services/commandCenter/sellerRegistrationAlertService').notifyAfterCommit({ sellerProfileId: sellerId, trigger: 'capability_added' });
    }
    return res.json({ success: true, data: { ...out.rows[0], verification_required_before_publication: provisioning.applied } });
  } catch (err) {
    next(err);
  }
});

// POST /api/admin/sellers/:sellerId/platform-fee — set a Professional Seller's Advantage.Bid
// platform/software fee (per-seller, DEFAULT 4%). ADMIN ONLY (server-authoritative; sellers have no
// route to change their own fee). Accepts a decimal percent (e.g. 3.75) OR basis points; stores bps.
// This fee is deducted from the professional seller's proceeds at settlement — it is NOT the buyer
// premium, sales tax, or Stripe fee. Individual sellers are unaffected (settlement applies 0% to them).
router.post('/sellers/:sellerId/platform-fee', auth, role(['admin']), idempotency, async (req, res, next) => {
  try {
    const { sellerId } = req.params;
    const { MAX_PLATFORM_FEE_BPS } = require('../lib/settlementPolicy');
    // Accept either platform_fee_percent (decimal %) or platform_fee_bps (integer basis points).
    let bps;
    if (req.body && req.body.platform_fee_bps != null) {
      bps = Number(req.body.platform_fee_bps);
    } else if (req.body && req.body.platform_fee_percent != null) {
      const pct = Number(req.body.platform_fee_percent);
      bps = Math.round(pct * 100); // 3.75% → 375 bps
    } else {
      return res.status(400).json({ success: false, message: 'platform_fee_percent (e.g. 4.00) is required' });
    }
    if (!Number.isFinite(bps) || !Number.isInteger(bps) || bps < 0 || bps > MAX_PLATFORM_FEE_BPS) {
      return res.status(400).json({
        success: false,
        message: `Platform fee must be a number between 0% and ${MAX_PLATFORM_FEE_BPS / 100}% (max ${MAX_PLATFORM_FEE_BPS} bps).`,
      });
    }
    const cur = await db.query(
      `SELECT id, user_id, seller_type, platform_fee_bps FROM seller_profiles WHERE id = $1`, [sellerId]);
    if (!cur.rows[0]) {
      return res.status(404).json({ success: false, message: 'Seller profile not found' });
    }
    const before = cur.rows[0].platform_fee_bps;
    const out = await db.query(
      `UPDATE seller_profiles SET platform_fee_bps = $1 WHERE id = $2
       RETURNING id, user_id, seller_type, platform_fee_bps`,
      [bps, sellerId]);
    // Audit only on an actual change (idempotent no-op re-set still returns 200 without a misleading event).
    if (before !== bps) {
      await writeAuditLog({
        event_type:  'seller_platform_fee_changed',
        entity_type: 'seller_profile',
        entity_id:   sellerId,
        actor_id:    req.user.id,
        metadata:    { before_bps: before, after_bps: bps, before_pct: before != null ? before / 100 : null, after_pct: bps / 100 },
      });
    }
    return res.json({ success: true, data: { ...out.rows[0], platform_fee_percent: bps / 100 } });
  } catch (err) {
    next(err);
  }
});

// GET /api/admin/lots/:lotId/ai-verification
// AI Catalog Assistant Phase 2A: admin visibility into the verification
// provenance for a lot — the ORIGINAL AI output, the seller's button
// selections (rendered to human labels), and the FINAL accepted description.
// Read-only over the append-only lot_ai_verifications store.
router.get('/lots/:lotId/ai-verification', auth, role(['admin']), async (req, res, next) => {
  try {
    const { lotId } = req.params;
    const history = (await listVerifications(lotId)).map((row) => ({
      ...row,
      selections_described: describeSelections(row.seller_selections || {}),
    }));
    // history is newest-first; surface the most recent of each kind for display.
    const original = history.find((r) => r.event_type === 'generate') || null;
    const finalRow = history.find((r) => r.event_type === 'final') || null;
    return res.json({
      success: true,
      data: { latest: history[0] || null, original, final: finalRow, history },
    });
  } catch (err) {
    next(err);
  }
});

// POST /api/admin/auctions/:auctionId/publish
router.post('/auctions/:auctionId/publish', auth, role(['admin']), idempotency, (req, res) => {
  res.status(501).json({
    message: 'Not implemented',
    responseShape: { id: 'uuid', state: 'published' }
  });
});

// PATCH /api/admin/auctions/:auctionId/publish
router.patch('/auctions/:auctionId/publish', auth, role(['admin']), idempotency, async (req, res, next) => {
  try {
    const { auctionId } = req.params;
    // Admin/Super-Admin may publish below the 30-lot minimum ONLY with an explicit override reason
    // (server-authoritative RBAC via role(['admin']); reason required; audited in publishAuction).
    const result = await auctionService.publishAuction(auctionId, req.user.id,
      { actorRole: 'admin', overrideReason: (req.body && (req.body.override_reason || req.body.overrideReason)) || null });

    // Compliance decision-support scan on admin publish — best-effort, non-blocking.
    require('../services/complianceService').scanAuctionSafe(auctionId);

    // Fan-out NEW_AUCTION notifications to seller followers after commit.
    // Guarded: failure here must never affect the publish response.
    enqueueNewAuctionNotifications(result).catch(err => {
      const log = require('../lib/logger');
      log.warn('followers', 'NEW_AUCTION enqueue failed', { auctionId, error: err.message });
    });

    return res.json({ success: true, data: result });
  } catch (err) {
    if (err.message === 'Auction not found') {
      return res.status(404).json({ success: false, message: err.message });
    }
    if (err.message === 'Auction is already published') {
      return res.status(409).json({ success: false, message: err.message });
    }
    if (err.message === 'Cannot publish a closed auction') {
      return res.status(422).json({ success: false, message: err.message });
    }
    if (err.code === 'VERIFICATION_REQUIRED' || err.code === 'PICKUP_LOCATION_REQUIRED') {
      return res.status(422).json({ success: false, code: err.code, message: err.message, missing: err.missing || undefined });
    }
    next(err);
  }
});

// POST /api/admin/auctions/:auctionId/close
router.post('/auctions/:auctionId/close', auth, role(['admin']), async (req, res, next) => {
  try {
    const { auctionId } = req.params;
    const result = await auctionService.closeAuction(auctionId, req.user.id);
    return res.json({
      success: true,
      message: 'Auction closed successfully.',
      data: result
    });
  } catch (err) {
    if (err.message === 'Auction not found') {
      return res.status(404).json({ success: false, message: err.message });
    }
    if (err.message === 'Auction is already closed') {
      return res.status(409).json({ success: false, message: err.message });
    }
    if (err.message === 'Only published auctions can be closed') {
      return res.status(422).json({ success: false, message: err.message });
    }
    next(err);
  }
});

// POST /api/admin/auctions/:auctionId/return-to-draft
// GOV-RET: send a submitted/under_review auction back to the seller for
// revisions with a written reason. The auction reverts to 'draft' state
// (re-enabling all seller editing — the same edit-lock rule that gates
// 'draft' applies). The reason is persisted to auctions.revision_note so
// the seller dashboard can render it as a banner alongside the draft, and
// revision_count is incremented so AUD-EXP and the dashboard can tell a
// fresh draft apart from a revision cycle.
//
// Only 'submitted' and 'under_review' are valid source states. Active and
// published auctions cannot be returned to draft — that would silently
// drop live bidding state. Operators must close-then-rebuild instead.
router.post('/auctions/:auctionId/return-to-draft', auth, role(['admin']), idempotency, async (req, res, next) => {
  const { auctionId } = req.params;
  const reason = (req.body && typeof req.body.reason === 'string') ? req.body.reason.trim() : '';
  if (!reason) {
    return res.status(400).json({ success: false, message: 'A revision reason is required.' });
  }
  const client = await db.connect();
  try {
    await client.query('BEGIN');

    // Lock the auction row and verify the source state. Joining seller_profiles
    // here gives us the seller's user_id for the follow-up notification queue
    // insert without a second round-trip.
    const cur = await client.query(
      `SELECT a.id, a.state, a.title, sp.user_id AS seller_user_id
         FROM auctions a
         JOIN seller_profiles sp ON sp.id = a.seller_id
        WHERE a.id = $1
        FOR UPDATE OF a`,
      [auctionId]
    );
    if (!cur.rows[0]) {
      await client.query('ROLLBACK');
      return res.status(404).json({ success: false, message: 'Auction not found.' });
    }
    const fromState = cur.rows[0].state;
    if (fromState !== 'submitted' && fromState !== 'under_review') {
      await client.query('ROLLBACK');
      return res.status(409).json({
        success: false,
        message: `Only submitted or under_review auctions can be returned to draft. Current state: ${fromState}.`,
      });
    }

    await client.query(
      `UPDATE auctions
          SET state          = 'draft',
              revision_note  = $1,
              revision_count = revision_count + 1,
              updated_at     = NOW()
        WHERE id = $2`,
      [reason, auctionId]
    );

    // Queue the seller-facing notification inside the transaction so the
    // notification queue write rolls back with the state change if anything
    // downstream throws.
    await client.query(
      `INSERT INTO notifications_queue (user_id, type, payload)
       VALUES ($1, 'AUCTION_RETURNED_TO_DRAFT', $2::jsonb)`,
      [
        cur.rows[0].seller_user_id,
        JSON.stringify({
          auction_id: auctionId,
          title:      cur.rows[0].title,
          reason,
        }),
      ]
    );

    await client.query('COMMIT');

    // Audit write is non-blocking by design (see writeAuditLog). Runs after
    // commit so an audit failure cannot roll back the seller-visible state
    // change.
    writeAuditLog({
      event_type:  'auction_returned_to_draft',
      entity_type: 'auction',
      entity_id:   auctionId,
      auction_id:  auctionId,
      actor_id:    req.user.id,
      metadata:    { from_state: fromState, reason },
    }).catch(() => {});

    return res.json({ success: true, message: 'Auction returned to draft. Seller has been notified.' });
  } catch (err) {
    try { await client.query('ROLLBACK'); } catch (_) {}
    next(err);
  } finally {
    client.release();
  }
});

// POST /api/admin/auctions/:auctionId/reject
// GOV-REJ: terminal moderation outcome. The auction transitions to the
// new 'rejected' state, rejection_reason/rejected_at/rejected_by are
// recorded for audit and compliance, and the seller is notified.
// Source state must be 'submitted' or 'under_review' — rejecting an
// already-active or already-closed auction would either drop live bids
// or contradict an existing close result, neither of which has a
// well-defined recovery path.
//
// Sellers can no longer edit a rejected auction (the existing edit-lock
// rule refuses mutation on state != 'draft'). Restarting the workflow
// is done by creating a new auction, intentionally — we want the audit
// record of the rejection to be preserved.
router.post('/auctions/:auctionId/reject', auth, role(['admin']), idempotency, async (req, res, next) => {
  const { auctionId } = req.params;
  const reason = (req.body && typeof req.body.reason === 'string') ? req.body.reason.trim() : '';
  if (!reason) {
    return res.status(400).json({ success: false, message: 'A rejection reason is required.' });
  }
  const client = await db.connect();
  try {
    await client.query('BEGIN');

    const cur = await client.query(
      `SELECT a.id, a.state, a.title, sp.user_id AS seller_user_id
         FROM auctions a
         JOIN seller_profiles sp ON sp.id = a.seller_id
        WHERE a.id = $1
        FOR UPDATE OF a`,
      [auctionId]
    );
    if (!cur.rows[0]) {
      await client.query('ROLLBACK');
      return res.status(404).json({ success: false, message: 'Auction not found.' });
    }
    const fromState = cur.rows[0].state;
    if (fromState !== 'submitted' && fromState !== 'under_review') {
      await client.query('ROLLBACK');
      return res.status(409).json({
        success: false,
        message: `Only submitted or under_review auctions can be rejected. Current state: ${fromState}.`,
      });
    }

    await client.query(
      `UPDATE auctions
          SET state            = 'rejected',
              rejection_reason = $1,
              rejected_at      = NOW(),
              rejected_by      = $2,
              updated_at       = NOW()
        WHERE id = $3`,
      [reason, req.user.id, auctionId]
    );

    await client.query(
      `INSERT INTO notifications_queue (user_id, type, payload)
       VALUES ($1, 'AUCTION_REJECTED', $2::jsonb)`,
      [
        cur.rows[0].seller_user_id,
        JSON.stringify({
          auction_id: auctionId,
          title:      cur.rows[0].title,
          reason,
        }),
      ]
    );

    await client.query('COMMIT');

    writeAuditLog({
      event_type:  'auction_rejected',
      entity_type: 'auction',
      entity_id:   auctionId,
      auction_id:  auctionId,
      actor_id:    req.user.id,
      metadata:    { from_state: fromState, reason },
    }).catch(() => {});

    return res.json({ success: true, message: 'Auction rejected. Seller has been notified.' });
  } catch (err) {
    try { await client.query('ROLLBACK'); } catch (_) {}
    next(err);
  } finally {
    client.release();
  }
});

// POST /api/admin/auctions/:auctionId/send-final-report
// MANUAL ONLY — human-gated. Never called automatically by the auction lifecycle.
router.post('/auctions/:auctionId/send-final-report', auth, role(['admin']), async (req, res, next) => {
  try {
    // L1: Seller Settlements are OFF. This report emails a seller their payout
    // breakdown (gross / platform fee / net), so it must not run until settlements
    // are formally activated. Gate behind SELLER_SETTLEMENTS_ENABLED (default off);
    // no code change needed to enable later.
    if (!require('../lib/launchGuards').sellerSettlementsEnabled()) {
      return res.status(409).json({
        success: false,
        message: 'Seller settlements are not active yet. Final seller reports (which include payout figures) are disabled until seller settlements are enabled.',
      });
    }
    const { auctionId } = req.params;
    const result = await sendFinalSellerReport(auctionId);
    return res.json({ success: true, data: result });
  } catch (err) {
    if (err.message === 'Auction not found') {
      return res.status(404).json({ success: false, message: err.message });
    }
    if (err.message.startsWith('sendFinalSellerReport: not yet implemented')) {
      return res.status(501).json({ success: false, message: 'Final report delivery is not yet implemented. The endpoint is wired and protected.' });
    }
    next(err);
  }
});

// GET /api/admin/auctions/:auctionId/pickup-packet
// Phase 2B: combined pickup-day PDF of all buyer invoices for the auction,
// ordered unpaid-first then by buyer last/first name. Admin-only (role guard);
// buyers cannot reach this auction-wide packet. Streams application/pdf.
router.get('/auctions/:auctionId/pickup-packet', auth, role(['admin']), async (req, res, next) => {
  try {
    const { auctionId } = req.params;
    const pickupPacketService = require('../services/pickupPacketService');
    const packet = await pickupPacketService.getPacketData(auctionId);
    if (!packet) return res.status(404).json({ success: false, message: 'Auction not found' });

    const buffer = await pickupPacketService.buildPacketPdf(packet);
    const safe = (packet.auction.title || 'auction').replace(/[^a-z0-9]+/gi, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'auction';
    const fileName = `pickup-packet-${safe}.pdf`;
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="${fileName}"`);
    res.setHeader('X-Packet-Counts', `unpaid=${packet.counts.unpaid};paid=${packet.counts.paid};total=${packet.counts.total}`);
    res.setHeader('Content-Length', buffer.length);
    return res.end(buffer);
  } catch (err) {
    console.error('[admin] pickup-packet error:', err.message);
    next(err);
  }
});

// GET /api/admin/auctions/:auctionId/invoices?status=all|paid|unpaid
// Phase 2C: admin view of every invoice for an auction, ordered unpaid-first then
// by buyer last/first name (same order as the pickup packet). Admin-only.
router.get('/auctions/:auctionId/invoices', auth, role(['admin']), async (req, res, next) => {
  try {
    const { auctionId } = req.params;
    const status = String(req.query.status || 'all').toLowerCase();
    const { rows } = await db.query(
      `SELECT i.id, i.invoice_number, i.invoice_date, i.status, i.total_cents, i.amount_cents, i.hammer_cents,
              i.payment_id, i.lot_id, i.buyer_user_id, i.pdf_generated_at,
              u.full_name AS buyer_name, u.email AS buyer_email, u.phone AS buyer_phone,
              l.lot_number, l.title AS lot_title,
              p.status AS payment_status, p.charged_at AS payment_date
         FROM invoices i
         LEFT JOIN users u ON u.id = i.buyer_user_id
         LEFT JOIN lots  l ON l.id = i.lot_id
         LEFT JOIN payments p ON p.id = i.payment_id
        WHERE i.auction_id = $1
        ORDER BY (i.status = 'paid' OR p.status = 'paid') ASC,
                 lower(coalesce(u.full_name, u.email, '')) ASC,
                 i.invoice_number ASC`,
      [auctionId]
    );
    // A refunded (or partially refunded) invoice was paid and then refunded: it is neither "paid" nor "unpaid" here.
    const isRefunded = (r) => r.status === 'refunded' || r.status === 'partially_refunded'
      || r.payment_status === 'refunded' || r.payment_status === 'partially_refunded';
    const enriched = rows.map((r) => ({ ...r, is_refunded: isRefunded(r), is_paid: !isRefunded(r) && (r.status === 'paid' || r.payment_status === 'paid') }));
    const tot = (arr, f) => arr.reduce((s, r) => s + (f(r) || 0), 0);
    const lineTotal = (r) => (r.total_cents != null ? r.total_cents : r.amount_cents);
    const isUnpaid = (i) => !i.is_paid && !i.is_refunded;
    const counts = {
      total: enriched.length,
      paid: enriched.filter((i) => i.is_paid).length,
      unpaid: enriched.filter(isUnpaid).length,
      refunded: enriched.filter((i) => i.is_refunded).length,
    };
    const totals = {
      hammer_cents: tot(enriched, (r) => (r.hammer_cents != null ? r.hammer_cents : r.amount_cents)),
      paid_cents: tot(enriched.filter((i) => i.is_paid), lineTotal),
      unpaid_cents: tot(enriched.filter(isUnpaid), lineTotal),
      refunded_cents: tot(enriched.filter((i) => i.is_refunded), lineTotal),
    };
    let invoices = enriched;
    if (status === 'paid') invoices = enriched.filter((i) => i.is_paid);
    else if (status === 'unpaid') invoices = enriched.filter(isUnpaid);
    else if (status === 'refunded') invoices = enriched.filter((i) => i.is_refunded);
    return res.json({ success: true, auction_id: auctionId, counts, totals, invoices });
  } catch (err) { next(err); }
});

// POST /api/admin/auctions/:auctionId/issue-invoices
// Phase 2C repair/retry path. Idempotently ensures every winner has an invoice
// (the same generation that runs post-commit at close). Invoice generation only —
// no charge, no payment row, no capture change. Emails the newly-created unpaid
// invoices unless ?send_email=false.
router.post('/auctions/:auctionId/issue-invoices', auth, role(['admin']), async (req, res, next) => {
  try {
    const { auctionId } = req.params;
    const sendEmail = String(req.query.send_email || 'true') !== 'false';
    const invoiceService = require('../services/invoiceService');
    const result = await invoiceService.issueInvoicesForAuctionWinners(auctionId);
    if (sendEmail && result.createdIds.length) {
      const receiptService = require('../services/receiptService');
      for (const id of result.createdIds) {
        receiptService.sendUnpaidInvoiceEmail(id).catch((e) => console.error('[invoice-email] resend (issue) failed', id, e.message));
      }
    }
    return res.json({
      success: true,
      auction_id: auctionId,
      winners: result.winnerCount,
      created: result.createdIds.length,
      already_existed: result.existingCount,
      emails_dispatched: sendEmail ? result.createdIds.length : 0,
    });
  } catch (err) { next(err); }
});

// GET /api/admin/auctions/:auctionId/invoice-reconciliation
// Phase 2D READ-ONLY integrity check: missing invoices, duplicates, paid-but-not-marked,
// missing buyer/lot/number, ungenerated PDFs. Admin-only. Mutates nothing.
router.get('/auctions/:auctionId/invoice-reconciliation', auth, role(['admin']), async (req, res, next) => {
  try {
    const svc = require('../services/invoiceReconciliationService');
    const report = await svc.checkAuction(req.params.auctionId);
    if (!report) return res.status(404).json({ success: false, message: 'Auction not found' });
    return res.json({ success: true, report });
  } catch (err) { next(err); }
});

// POST /api/admin/auctions/:auctionId/invoice-reconciliation/repair
// Phase 2D SAFE repair: issue missing invoices, regenerate missing PDFs, and promote to
// 'paid' ONLY where a real paid payment exists. Never creates payments; never marks paid
// without payment evidence. Duplicates / missing buyer-lot-number are reported, not auto-fixed.
router.post('/auctions/:auctionId/invoice-reconciliation/repair', auth, role(['admin']), async (req, res, next) => {
  try {
    const svc = require('../services/invoiceReconciliationService');
    const result = await svc.repairAuction(req.params.auctionId);
    if (!result) return res.status(404).json({ success: false, message: 'Auction not found' });
    return res.json({ success: true, result });
  } catch (err) { next(err); }
});

// POST /api/admin/invoices/:invoiceId/resend-invoice-email — resend the unpaid/issued
// invoice ("payment required") email. M2: refuse on a PAID invoice so a paid buyer is
// never told to pay again; direct the operator to resend the receipt instead.
router.post('/invoices/:invoiceId/resend-invoice-email', auth, role(['admin']), async (req, res, next) => {
  try {
    const { invoiceId } = req.params;
    const { rows } = await db.query(
      `SELECT i.status, p.status AS payment_status
         FROM invoices i LEFT JOIN payments p ON p.id = i.payment_id
        WHERE i.id = $1`, [invoiceId]
    );
    if (!rows[0]) return res.status(404).json({ success: false, message: 'Invoice not found' });
    if (require('../lib/launchGuards').isInvoicePaid({ invoiceStatus: rows[0].status, paymentStatus: rows[0].payment_status })) {
      return res.status(409).json({
        success: false,
        message: 'This invoice is already paid — a "payment required" email will not be sent. Use "Resend receipt" to re-send the paid receipt.',
      });
    }
    const receiptService = require('../services/receiptService');
    const result = await receiptService.sendUnpaidInvoiceEmail(invoiceId);
    return res.json({ success: result.sent === true, data: result });
  } catch (err) { next(err); }
});

// POST /api/admin/invoices/:invoiceId/resend-receipt — resend the paid receipt (only if paid).
router.post('/invoices/:invoiceId/resend-receipt', auth, role(['admin']), async (req, res, next) => {
  try {
    const { invoiceId } = req.params;
    const { rows } = await db.query(
      `SELECT i.payment_id, i.status, p.status AS payment_status
         FROM invoices i LEFT JOIN payments p ON p.id = i.payment_id
        WHERE i.id = $1`, [invoiceId]
    );
    if (!rows[0]) return res.status(404).json({ success: false, message: 'Invoice not found' });
    const isPaid = rows[0].status === 'paid' || rows[0].payment_status === 'paid';
    if (!isPaid || !rows[0].payment_id) {
      return res.status(409).json({ success: false, message: 'Invoice is not paid; no receipt to resend. Use resend-invoice-email instead.' });
    }
    const receiptService = require('../services/receiptService');
    const result = await receiptService.sendPaymentReceipt(rows[0].payment_id);
    return res.json({ success: result.sent === true, data: result });
  } catch (err) { next(err); }
});

// GET /api/admin/invoices/:invoiceId/detail
// READ-ONLY aggregation for the Invoice Details page: the invoice + buyer + auction
// + lot + payment, its generated_documents, and its audit timeline (invoice email
// events + the linked payment's events). Reuses existing tables; mutates nothing.
router.get('/invoices/:invoiceId/detail', auth, role(['admin']), async (req, res, next) => {
  try {
    const { invoiceId } = req.params;
    const row = (await db.query(
      `SELECT i.id, i.invoice_number, i.invoice_date, i.created_at, i.status,
              i.amount_cents, i.hammer_cents, i.buyer_premium_cents, i.sales_tax_cents,
              i.shipping_cents, i.total_cents, i.payment_id, i.lot_id, i.auction_id,
              i.buyer_user_id, i.pdf_public_id, i.pdf_sha256, i.pdf_generated_at,
              u.full_name AS buyer_name, u.email AS buyer_email, u.phone AS buyer_phone,
              a.title AS auction_title,
              l.lot_number, l.title AS lot_title,
              p.status AS payment_status, p.charged_at AS payment_date,
              p.payment_provider_id, p.payment_intent_id, p.amount_cents AS payment_amount_cents
         FROM invoices i
         LEFT JOIN users u   ON u.id = i.buyer_user_id
         LEFT JOIN auctions a ON a.id = i.auction_id
         LEFT JOIN lots l    ON l.id = i.lot_id
         LEFT JOIN payments p ON p.id = i.payment_id
        WHERE i.id = $1`,
      [invoiceId]
    )).rows[0];
    if (!row) return res.status(404).json({ success: false, message: 'Invoice not found' });

    const documents = (await db.query(
      `SELECT id, doc_type, file_name, pdf_public_id, pdf_sha256, byte_size, created_at
         FROM generated_documents WHERE entity_id = $1 ORDER BY created_at ASC`,
      [invoiceId]
    )).rows;

    const audit = (await db.query(
      `SELECT event_type, entity_type, entity_id, payment_id, actor_id, metadata, created_at
         FROM audit_log
        WHERE (entity_type = 'invoice' AND entity_id = $1)
           OR ($2::uuid IS NOT NULL AND payment_id = $2::uuid)
        ORDER BY created_at ASC`,
      [invoiceId, row.payment_id]
    )).rows.map((e) => ({ ...e, metadata: (() => { try { return typeof e.metadata === 'string' ? JSON.parse(e.metadata) : e.metadata; } catch (_e) { return e.metadata; } })() }));

    const is_paid = row.status === 'paid' || row.payment_status === 'paid';
    return res.json({
      success: true,
      invoice: {
        id: row.id, invoice_number: row.invoice_number, invoice_date: row.invoice_date,
        created_at: row.created_at, status: row.status, is_paid,
        financial: {
          hammer_cents: row.hammer_cents != null ? row.hammer_cents : row.amount_cents,
          buyer_premium_cents: row.buyer_premium_cents || 0,
          sales_tax_cents: row.sales_tax_cents || 0,
          shipping_cents: row.shipping_cents || 0,
          total_cents: row.total_cents != null ? row.total_cents : row.amount_cents,
        },
        pdf: { public_id: row.pdf_public_id, sha256: row.pdf_sha256, generated_at: row.pdf_generated_at },
      },
      buyer: { id: row.buyer_user_id, name: row.buyer_name, email: row.buyer_email, phone: row.buyer_phone },
      auction: { id: row.auction_id, title: row.auction_title },
      lot: { id: row.lot_id, lot_number: row.lot_number, title: row.lot_title },
      payment: {
        id: row.payment_id, status: row.payment_status, paid_at: row.payment_date,
        stripe_payment_intent_id: row.payment_intent_id || null,
        stripe_provider_id: row.payment_provider_id || null,
        amount_cents: row.payment_amount_cents,
      },
      documents,
      audit,
    });
  } catch (err) { next(err); }
});

// POST /api/admin/payments/:paymentId/refund
// Full or partial refund of a paid payment. Admin-only.
// Body: { refund_amount_cents: number }
// Headers: Idempotency-Key (required) — also forwarded to Stripe so SDK-level
//   retries collapse to the same Stripe refund within 24h.
router.post('/payments/:paymentId/refund', auth, role(['admin']), idempotency, async (req, res, next) => {
  const idempotencyKey = req.headers['idempotency-key'];
  if (!idempotencyKey) {
    return res.status(400).json({ success: false, message: 'Missing Idempotency-Key header' });
  }
  try {
    const { paymentId } = req.params;
    const { refund_amount_cents } = req.body;

    if (refund_amount_cents == null || typeof refund_amount_cents !== 'number' || refund_amount_cents <= 0) {
      return res.status(400).json({
        success: false,
        message: 'refund_amount_cents is required and must be a positive number',
      });
    }

    const result = await paymentService.processRefund(req.user.id, paymentId, refund_amount_cents, idempotencyKey);
    return res.json({ success: true, data: result });
  } catch (err) {
    if (err.message === 'Payment not found') {
      return res.status(404).json({ success: false, message: err.message });
    }
    if (err.code === 'REFUND_IN_PROGRESS') {
      return res.status(409).json({ success: false, message: err.message });
    }
    if (
      err.message.startsWith('Cannot refund') ||
      err.message.startsWith('Refund amount') ||
      err.message.startsWith('Refund total would exceed')
    ) {
      return res.status(422).json({ success: false, message: err.message });
    }
    next(err);
  }
});

// POST /api/admin/payments/:paymentId/record-success
router.post('/payments/:paymentId/record-success', auth, role(['admin']), async (req, res, next) => {
  try {
    const { paymentId } = req.params;
    const { payment_provider_id } = req.body;
    const result = await paymentService.recordPaymentSuccess(
      paymentId,
      payment_provider_id || 'manual'
    );
    return res.json({ success: true, data: result });
  } catch (err) {
    if (err.message === 'Payment not found') {
      return res.status(404).json({ success: false, message: err.message });
    }
    next(err);
  }
});

// ── GET /api/admin/diagnostics/auctions ──────────────────────────────────────
// Pilot operational visibility: auction states and open lot counts.
router.get('/diagnostics/auctions', auth, role(['admin']), async (req, res, next) => {
  try {
    const [statesRes, openLotsRes, recentRes] = await Promise.all([
      db.query(`SELECT state, COUNT(*)::int AS count FROM auctions WHERE is_demo IS NOT TRUE GROUP BY state ORDER BY state`),
      db.query(`SELECT COUNT(*)::int AS count FROM lots WHERE state = 'open'`),
      db.query(`
        SELECT a.id, a.title, a.state, a.created_at,
               COUNT(l.id)::int AS lot_count,
               u.email           AS seller_email,
               sp.seller_type    AS seller_type
          FROM auctions a
          LEFT JOIN seller_profiles sp ON sp.id = a.seller_id
          LEFT JOIN users u            ON u.id  = sp.user_id
          LEFT JOIN lots l             ON l.auction_id = a.id
         GROUP BY a.id, u.email, sp.seller_type
         ORDER BY a.created_at DESC
         LIMIT 15
      `),
    ]);
    return res.json({
      success: true,
      data: {
        auction_states:  statesRes.rows,
        open_lots:       openLotsRes.rows[0].count,
        recent_auctions: recentRes.rows,
      },
    });
  } catch (err) {
    next(err);
  }
});

// ── GET /api/admin/diagnostics/payments ──────────────────────────────────────
// Pilot operational visibility: payment statuses and recent activity.
router.get('/diagnostics/payments', auth, role(['admin']), async (req, res, next) => {
  try {
    const [statusRes, recentRes] = await Promise.all([
      db.query(`SELECT status, COUNT(*)::int AS count FROM payments GROUP BY status ORDER BY status`),
      db.query(`
        SELECT p.id, p.amount_cents, p.status, p.created_at,
               l.title AS lot_title
          FROM payments p
          LEFT JOIN lots l ON l.id = p.lot_id
         ORDER BY p.created_at DESC
         LIMIT 15
      `),
    ]);
    return res.json({
      success: true,
      data: {
        by_status:       statusRes.rows,
        recent_payments: recentRes.rows,
      },
    });
  } catch (err) {
    next(err);
  }
});

// ── GET /api/admin/diagnostics/notifications ──────────────────────────────────
// Pilot operational visibility: notification delivery status and queue depth.
router.get('/diagnostics/notifications', auth, role(['admin']), async (req, res, next) => {
  try {
    const [statusRes, queueRes, recentRes] = await Promise.all([
      db.query(`SELECT status, COUNT(*)::int AS count FROM notifications GROUP BY status ORDER BY status`),
      db.query(`SELECT COUNT(*)::int AS count FROM notifications_queue`),
      db.query(`
        SELECT id, notification_type, channel, status, sent_at, failed_reason, retry_count, created_at
          FROM notifications
         ORDER BY created_at DESC
         LIMIT 10
      `),
    ]);
    return res.json({
      success: true,
      data: {
        by_status:            statusRes.rows,
        queue_depth:          queueRes.rows[0].count,
        recent_notifications: recentRes.rows,
      },
    });
  } catch (err) {
    next(err);
  }
});

// ── POST /api/admin/email/test ────────────────────────────────────────────────
// Sends a single test email via the configured SMTP transporter.
// Used during pilot readiness validation — confirms SMTP auth and outbound delivery.
// Does NOT queue a notification row or touch the notifications_queue table.
router.post('/email/test', auth, role(['admin']), async (req, res, next) => {
  try {
    const { to } = req.body;
    if (!to || typeof to !== 'string' || !to.includes('@')) {
      return res.status(400).json({ success: false, message: 'to must be a valid email address' });
    }

    const { sendEmail } = require('../services/emailService');
    const result = await sendEmail({
      to,
      subject: 'Advantage Auction — SMTP delivery test',
      html: `
        <p>This is an automated SMTP delivery test from the Advantage Auction Platform.</p>
        <p>If you received this email, outbound delivery is working correctly.</p>
        <ul>
          <li><strong>To:</strong> ${to}</li>
          <li><strong>Sent at:</strong> ${new Date().toISOString()}</li>
          <li><strong>Environment:</strong> ${process.env.NODE_ENV || 'development'}</li>
        </ul>
        <p>Check email headers for SPF and DKIM pass status.</p>
      `.trim(),
      text: `Advantage Auction SMTP test — sent at ${new Date().toISOString()}. If you received this, outbound delivery is working.`,
    });

    if (result.skipped) {
      return res.status(503).json({
        success: false,
        message: 'SMTP not configured — SMTP_HOST, SMTP_USER, and SMTP_PASS must be set',
        email_configured: false,
      });
    }

    return res.json({
      success: true,
      message: `Test email sent to ${to}`,
      message_id: result.messageId,
      email_configured: true,
    });
  } catch (err) {
    // Surface SMTP errors directly — this is an admin diagnostic endpoint,
    // generic 500 conceals the actionable error (e.g. "Connection timeout").
    return res.status(502).json({
      success: false,
      message: 'SMTP delivery failed',
      smtp_error: err.message,
      smtp_host: process.env.SMTP_HOST,
      smtp_port: process.env.SMTP_PORT,
    });
  }
});

// GET /api/admin/sellers?search=<email>
// Returns matching seller profiles with user email, type, capabilities, and auction count.
router.get('/sellers', auth, role(['admin']), async (req, res, next) => {
  try {
    const search = (req.query.search || '').trim();
    const rows = await db.query(
      // is_active surfaces seller suspension status (added by migration 046)
      `SELECT sp.id              AS seller_profile_id,
              sp.seller_type,
              sp.capabilities,
              sp.platform_fee_bps,
              sp.is_demo,
              sp.created_at      AS profile_created_at,
              u.id               AS user_id,
              u.email,
              u.role,
              u.is_active,
              u.created_at       AS user_created_at,
              COUNT(a.id)::int   AS auction_count
         FROM seller_profiles sp
         JOIN users u ON u.id = sp.user_id
    LEFT JOIN auctions a ON a.seller_id = sp.id
        WHERE ($1 = '' OR u.email ILIKE $2)
     GROUP BY sp.id, u.id
     ORDER BY sp.created_at DESC
        LIMIT 50`,
      [search, `%${search}%`]
    );
    // EFFECTIVE platform fee: what a professional auction published today would freeze. An accepted, effective
    // pricing agreement takes precedence over the stored Moderation rate, so the stored rate alone can mislead.
    await require('../services/sellerFeeDisplayService').annotate(rows.rows);
    return res.json({ success: true, data: rows.rows });
  } catch (err) {
    next(err);
  }
});

// GET /api/admin/payouts?status=<pending|released|all>
// Returns seller_payouts rows with seller email for operational visibility.
router.get('/payouts', auth, role(['admin']), async (req, res, next) => {
  try {
    const status = req.query.status || 'all';
    const validStatuses = ['pending', 'released', 'all'];
    if (!validStatuses.includes(status)) {
      return res.status(400).json({ error: 'status must be pending, released, or all' });
    }

    const rows = await db.query(
      `SELECT sp.id                  AS payout_id,
              sp.auction_id,
              sp.seller_user_id,
              sp.gross_revenue_cents,
              sp.platform_fee_cents,
              sp.seller_payout_cents,
              sp.payout_method,
              sp.payout_status,
              sp.payout_reference,
              sp.settlement_status,
              sp.void_reason,
              a.pre_launch_test,
              sp.created_at,
              sp.updated_at,
              u.email                AS seller_email,
              a.title                AS auction_title,
              -- Seller closeout operational status (read-only visibility). The stamp
              -- lives on the auction; the latest seller_closeout.* audit event carries
              -- the recipient, result, SES message id, and any skip/failure reason.
              a.seller_closeout_sent_at,
              (SELECT to_jsonb(al) FROM audit_log al
                WHERE al.auction_id = a.id AND al.event_type LIKE 'seller_closeout%'
                ORDER BY al.created_at DESC LIMIT 1) AS closeout_event
         FROM seller_payouts sp
         JOIN users u ON u.id = sp.seller_user_id
    LEFT JOIN auctions a ON a.id = sp.auction_id
        WHERE ($1 = 'all' OR sp.payout_status = $1)
     ORDER BY sp.created_at DESC
        LIMIT 100`,
      [status]
    );
    // Flatten the closeout event into a compact, read-only status object per row.
    const data = rows.rows.map((r) => {
      const ev = r.closeout_event || null;
      const meta = (ev && ev.metadata) || {};
      return {
        ...r,
        closeout_event: undefined,
        closeout: {
          sent_at:    r.seller_closeout_sent_at || null,
          recipient:  meta.to || null,
          // 'sent' | 'skipped' | 'failed' from the audit result, else derived.
          status:     (meta.result) || (r.seller_closeout_sent_at ? 'sent' : 'not_sent'),
          message_id: meta.messageId || null,
          reason:     meta.reason || null,
          event_at:   (ev && ev.created_at) || null,
        },
      };
    });
    return res.json({ success: true, data });
  } catch (err) {
    next(err);
  }
});

// ── Walkthrough video moderation ─────────────────────────────────────────────

// GET /api/admin/videos — all videos with optional ?status=pending_review|approved|rejected
router.get('/videos', auth, role(['admin']), async (req, res, next) => {
  try {
    const limit = parseInt(req.query.limit, 10) || 100;
    const rows = await videoService.listAllVideos(req.query.status, limit);
    return res.json({ success: true, data: rows });
  } catch (err) { next(err); }
});

// GET /api/admin/videos/pending — moderation queue (oldest first)
router.get('/videos/pending', auth, role(['admin']), async (req, res, next) => {
  try {
    const limit = Math.min(parseInt(req.query.limit, 10) || 50, 200);
    const rows = await videoService.getPendingVideos(limit);
    return res.json({ success: true, data: rows });
  } catch (err) { next(err); }
});

// POST /api/admin/videos/:videoId/approve
// #3: Queue approval auto-publishes — sets review_status='approved' AND
// visible_public=true (see walkthroughVideoService.approveVideo). The separate
// visibility endpoint is preserved so admins can hide/re-show an approved video.
router.post('/videos/:videoId/approve', auth, role(['admin']), async (req, res, next) => {
  try {
    const { videoId } = req.params;
    const adminUserId = req.user.id;
    const row = await videoService.approveVideo(videoId, adminUserId);
    if (!row) return res.status(404).json({ success: false, message: 'Video not found' });
    return res.json({ success: true, data: row });
  } catch (err) { next(err); }
});

// POST /api/admin/videos/:videoId/reject
// Body: { reason? }
router.post('/videos/:videoId/reject', auth, role(['admin']), async (req, res, next) => {
  try {
    const { videoId } = req.params;
    const { reason } = req.body || {};
    const adminUserId = req.user.id;
    const row = await videoService.rejectVideo(videoId, adminUserId, reason || null);
    if (!row) return res.status(404).json({ success: false, message: 'Video not found' });
    return res.json({ success: true, data: row });
  } catch (err) { next(err); }
});

// PATCH /api/admin/videos/:videoId/visibility
// Body: { visible: true|false }  — only works after approval
router.patch('/videos/:videoId/visibility', auth, role(['admin']), async (req, res, next) => {
  try {
    const { videoId } = req.params;
    const { visible } = req.body || {};
    if (typeof visible !== 'boolean') {
      return res.status(400).json({ success: false, message: 'visible must be a boolean' });
    }
    const row = await videoService.setPublicVisibility(videoId, visible);
    if (!row) return res.status(404).json({ success: false, message: 'Video not found or not yet approved' });
    return res.json({ success: true, data: row });
  } catch (err) { next(err); }
});

// PATCH /api/admin/videos/:videoId/featured
// Body: { featured: true|false }  — only works after approval
router.patch('/videos/:videoId/featured', auth, role(['admin']), async (req, res, next) => {
  try {
    const { videoId } = req.params;
    const { featured } = req.body || {};
    if (typeof featured !== 'boolean') {
      return res.status(400).json({ success: false, message: 'featured must be a boolean' });
    }
    const row = await videoService.setFeaturedForMarketing(videoId, featured);
    if (!row) return res.status(404).json({ success: false, message: 'Video not found or not yet approved' });
    return res.json({ success: true, data: row });
  } catch (err) { next(err); }
});

// PATCH /api/admin/auctions/:auctionId/discovery
// Updates marketplace discovery fields: priority, lat, lng.
// All body fields are optional — only supplied fields are updated.
// Body: { priority?: integer 0–10000, lat?: float, lng?: float }
// PATCH /api/admin/auctions/:auctionId/seller — reassign the auction's seller (#4).
router.patch('/auctions/:auctionId/seller', auth, role(['admin']), async (req, res, next) => {
  try {
    const { auctionId } = req.params;
    const { seller_id } = req.body || {};
    if (!seller_id) return res.status(400).json({ success: false, message: 'seller_id is required' });
    const sp = await db.query('SELECT id FROM seller_profiles WHERE id = $1', [seller_id]);
    if (!sp.rows.length) return res.status(404).json({ success: false, message: 'Seller profile not found' });
    const { rows } = await db.query(
      `UPDATE auctions SET seller_id = $1, updated_at = now() WHERE id = $2 RETURNING id, title, seller_id`,
      [seller_id, auctionId]
    );
    if (!rows.length) return res.status(404).json({ success: false, message: 'Auction not found' });
    try {
      await writeAuditLog({ event_type: 'auction.seller_reassigned', entity_type: 'auction', entity_id: auctionId, auction_id: auctionId, actor_id: req.user.id, metadata: { seller_id } });
    } catch (e) { console.error('[admin] seller reassign audit log failed:', e.message); }
    return res.json({ success: true, data: rows[0] });
  } catch (err) { next(err); }
});

router.patch('/auctions/:auctionId/discovery', auth, role(['admin']), async (req, res, next) => {
  try {
    const { auctionId } = req.params;
    const { priority, lat, lng } = req.body || {};

    const updates = [];
    const params  = [];

    if (priority !== undefined) {
      if (typeof priority !== 'number' || !Number.isInteger(priority) || priority < 0 || priority > 10000) {
        return res.status(400).json({ success: false, message: 'priority must be a non-negative integer (0–10000)' });
      }
      params.push(priority);
      updates.push(`marketplace_priority = $${params.length}`);
    }

    if (lat !== undefined) {
      const latF = parseFloat(lat);
      if (isNaN(latF) || latF < -90 || latF > 90) {
        return res.status(400).json({ success: false, message: 'lat must be a number between -90 and 90' });
      }
      params.push(latF);
      updates.push(`lat = $${params.length}`);
    }

    if (lng !== undefined) {
      const lngF = parseFloat(lng);
      if (isNaN(lngF) || lngF < -180 || lngF > 180) {
        return res.status(400).json({ success: false, message: 'lng must be a number between -180 and 180' });
      }
      params.push(lngF);
      updates.push(`lng = $${params.length}`);
    }

    // #4: a lone coordinate is meaningless and would half-move the marker.
    if ((lat === undefined) !== (lng === undefined)) {
      return res.status(400).json({ success: false, message: 'lat and lng must be provided together' });
    }

    // #4: an admin-supplied coordinate is a MANUAL OVERRIDE and must survive every
    // later automatic pass — without this flag the next geocode would silently
    // overwrite the admin's pin. Only an explicit Retry Geocoding clears it.
    if (lat !== undefined && lng !== undefined) {
      updates.push(
        'coordinates_manually_overridden = true',
        `geocoding_status = 'manual'`,
        `geocoding_source = 'manual'`,
        'geocoding_error = NULL',
        'geocoded_at = NOW()'
      );
    }

    if (updates.length === 0) {
      return res.status(400).json({ success: false, message: 'At least one of priority, lat, lng is required' });
    }

    params.push(auctionId);
    const { rows } = await db.query(
      `UPDATE auctions
          SET ${updates.join(', ')}, updated_at = now()
        WHERE id = $${params.length}
        RETURNING id, title, state, marketplace_priority, lat, lng,
                  geocoding_status, coordinates_manually_overridden`,
      params
    );

    if (!rows.length) return res.status(404).json({ success: false, message: 'Auction not found' });
    try {
      await writeAuditLog({
        event_type:  'auction.discovery_updated',
        entity_type: 'auction',
        entity_id:   auctionId,
        auction_id:  auctionId,
        actor_id:    req.user.id,
        metadata:    { priority, lat, lng, manual_override: lat !== undefined },
      });
    } catch (e) { console.error('[admin] discovery audit log failed:', e.message); }
    return res.json({ success: true, data: rows[0] });
  } catch (err) { next(err); }
});

// POST /api/admin/auctions/:auctionId/geocode — Retry Geocoding (#4).
// The explicit admin action that re-runs the provider. This is the ONLY path that
// replaces a manual coordinate override, which is why force is hard-coded here and
// not accepted from the body — no other caller can reach it.
// Returns the outcome so the admin sees the provider's actual result, including the
// failure reason. A failed retry never clears the existing marker.
router.post('/auctions/:auctionId/geocode', auth, role(['admin']), async (req, res, next) => {
  try {
    const { auctionId } = req.params;
    const result = await require('../services/auctionGeocodingService')
      .geocodeAuction(auctionId, { force: true });

    if (result.status === 'not_found') {
      return res.status(404).json({ success: false, message: 'Auction not found' });
    }
    try {
      await writeAuditLog({
        event_type:  'auction.geocode_retried',
        entity_type: 'auction',
        entity_id:   auctionId,
        auction_id:  auctionId,
        actor_id:    req.user.id,
        metadata:    { status: result.status, ok: result.ok },
      });
    } catch (e) { console.error('[admin] geocode audit log failed:', e.message); }

    // 200 even on provider failure: the request was handled correctly and the status
    // is the payload. The admin UI renders the error text and offers another retry.
    return res.json({
      success: result.ok,
      data:    { status: result.status, coordinates: result.public || null, normalized: result.normalized || null },
      message: result.error || null,
    });
  } catch (err) { next(err); }
});

// ── Config sub-router ─────────────────────────────────────────────────────────
// Handles /api/admin/config/platform, /widgets, /packages
// Auth + role enforcement is applied inside adminConfig.js
router.use('/config', require('./adminConfig').router);

// ── #22 Archive / hide auction (launch-safe; NO hard delete, NO cascade) ─────
// POST /api/admin/auctions/:auctionId/archive — hide from public surfaces.
router.post('/auctions/:auctionId/archive', auth, role(['admin']), async (req, res, next) => {
  try {
    const { auctionId } = req.params;
    const reason = (req.body && typeof req.body.reason === 'string') ? req.body.reason.slice(0, 1000) : null;
    const { rows } = await db.query(
      `UPDATE auctions
          SET is_archived = true, archived_at = now(), archived_by = $2, archive_reason = $3, updated_at = now()
        WHERE id = $1
        RETURNING id, title, state, is_archived, archived_at, archived_by, archive_reason`,
      [auctionId, req.user.id, reason]
    );
    if (!rows[0]) return res.status(404).json({ success: false, message: 'Auction not found' });
    writeAuditLog({ event_type: 'auction.archived', entity_type: 'auction', entity_id: auctionId, auction_id: auctionId, actor_id: req.user.id, metadata: { reason } }).catch(() => {});
    return res.json({ success: true, data: rows[0] });
  } catch (err) { next(err); }
});

// POST /api/admin/auctions/:auctionId/unarchive — restore public visibility.
router.post('/auctions/:auctionId/unarchive', auth, role(['admin']), async (req, res, next) => {
  try {
    const { auctionId } = req.params;
    const { rows } = await db.query(
      `UPDATE auctions
          SET is_archived = false, archived_at = NULL, archived_by = NULL, archive_reason = NULL, updated_at = now()
        WHERE id = $1
        RETURNING id, title, state, is_archived`,
      [auctionId]
    );
    if (!rows[0]) return res.status(404).json({ success: false, message: 'Auction not found' });
    writeAuditLog({ event_type: 'auction.unarchived', entity_type: 'auction', entity_id: auctionId, auction_id: auctionId, actor_id: req.user.id, metadata: {} }).catch(() => {});
    return res.json({ success: true, data: rows[0] });
  } catch (err) { next(err); }
});

module.exports = router;
