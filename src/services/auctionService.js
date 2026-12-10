const db = require('../db/index');
const auditService = require('./auditService');
const realtime = require('../lib/realtime'); // #1 real-time push (pg NOTIFY)
const { writeAuditLog } = require('../lib/auditLog');
const { getSellerPayoutPreference } = require('./payoutPreferenceService');
const { validateAuctionSchedule, assertStartBeforeEnd, ScheduleRuleError, isProfessional, shippingAllowed } = require('./sellerTypeRules');
const verificationService = require('./verificationService'); // publication gate (verification-required)
const { combinedInvoicingEnabled } = require('./../lib/launchGuards'); // Design C flag gate at close
const { platformFeeCents } = require('../lib/settlementPolicy'); // seller platform fee = 0% (shared)
const ownerAlertService = require('./ownerAlertService'); // best-effort owner SMS on submit-for-review
const saleLocation = require('../lib/saleLocation');

// #18: default gap between consecutive lot closings (AAC timed model). Lot N
// closes at start_time + N * this interval. Editable config is a post-launch
// follow-up; 60s is the AAC default.
const LOT_CLOSE_INTERVAL_SECONDS = 60;

// Minimum valid lots a seller-created online auction needs before it can be SUBMITTED or PUBLISHED.
// Drafts may be built freely below this; the minimum is enforced only at the submit/publish transition.
const MIN_LOTS_FOR_SUBMISSION = 30;

// Authoritative valid-lot counter — the ONE definition shared by publish/submit + marketing eligibility.
// Valid = not withdrawn (matches every other valid-lot query in the codebase). Withdrawn/removed lots
// cannot be used to reach the minimum.
async function countValidLots(auctionId, runner = db) {
  const r = await runner.query(
    "SELECT count(*)::int AS c FROM lots WHERE auction_id = $1 AND state <> 'withdrawn'", [auctionId]);
  return r.rows[0] ? r.rows[0].c : 0;
}

// Shared minimum-lots gate for a submit/publish transition. Admin + a non-empty reason overrides (audited);
// otherwise throws an actionable MINIMUM_LOTS_NOT_MET (422). Returns { overridden, validLots } on pass.
async function enforceMinimumLots(auctionId, { actorRole, overrideReason, runner = db } = {}) {
  const validLots = await countValidLots(auctionId, runner);
  if (validLots >= MIN_LOTS_FOR_SUBMISSION) return { overridden: false, validLots };
  const isAdmin = actorRole === 'admin';
  const hasReason = overrideReason != null && String(overrideReason).trim().length > 0;
  if (isAdmin && hasReason) return { overridden: true, validLots };
  const need = MIN_LOTS_FOR_SUBMISSION - validLots;
  const e = new Error(`This auction needs at least ${MIN_LOTS_FOR_SUBMISSION} lots before it can be submitted or published. You currently have ${validLots}. Add ${need} more to continue.`);
  e.code = 'MINIMUM_LOTS_NOT_MET'; e.status = 422;
  e.valid_lots = validLots; e.required = MIN_LOTS_FOR_SUBMISSION; e.adminOverrideAvailable = isAdmin;
  throw e;
}

// Fields that define WHERE an auction is. A change to any of them re-triggers
// geocoding for the homepage map; a change to anything else must not.
const LOCATION_FIELDS = ['street_address', 'city', 'address_state', 'zip'];

// The auction's pickup address is where its sales happen (sales tax) and where buyers collect their items, so an
// auction cannot be submitted or published without a complete one. Applies to admins too (enter the address).
function assertPickupLocationComplete(row) {
  const missing = saleLocation.missingParts(saleLocation.fromAuction(row));
  if (!missing.length) return;
  const e = new Error(`Add the auction's full pickup address before publishing (missing: ${saleLocation.describeMissing(missing)}).`);
  e.code = 'PICKUP_LOCATION_REQUIRED'; e.status = 422; e.missing = missing;
  throw e;
}

// Phase C: server-authoritative seller-type schedule enforcement, shared by
// createAuction + updateAuction. Pure decision over a resolved sellerType.
// - No violation        → { overridden: false }.
// - Admin + override reason → { overridden: true }  (caller audits the override).
// - Otherwise (seller, or admin without a reason) → throws ScheduleRuleError.
function enforceScheduleRule({ sellerType, endTime, pickupWindowStart, actorRole, overrideReason }) {
  const { ok, violations } = validateAuctionSchedule({ sellerType, endTime, pickupWindowStart });
  if (ok) return { overridden: false, violations: [] };
  const isAdmin   = actorRole === 'admin';
  const hasReason = overrideReason != null && String(overrideReason).trim().length > 0;
  if (isAdmin && hasReason) return { overridden: true, violations };
  throw new ScheduleRuleError(violations, { adminOverrideAvailable: isAdmin });
}

async function createAuction(data) {
  const {
    sellerId,
    title,
    subtitle,
    description,
    state,
    startTime,
    endTime,
    streetAddress,
    city,
    addressState,
    zip,
    previewStart,
    previewEnd,
    pickupWindowStart,
    pickupWindowEnd,
    timezone,
    shippingAvailable,
    bannerImageUrl,
    coverImageUrl,
  } = data;

  // Fundamental validity (all sellers + admins, non-overridable): close is never
  // before start. Guards against an end-before-start schedule being persisted.
  assertStartBeforeEnd(startTime, endTime);

  // Phase C / C.2: resolve seller_type once when needed for the schedule rule or
  // preview gating. sellerId IS the seller_profile id.
  let sellerType = null;
  if ((endTime && pickupWindowStart) || previewStart || previewEnd) {
    const spRes = await db.query('SELECT seller_type FROM seller_profiles WHERE id = $1', [sellerId]);
    sellerType = spRes.rows[0] ? spRes.rows[0].seller_type : null;
  }

  // Phase C: server-authoritative 48h pickup rule (admin may override w/ reason).
  let scheduleOverride = null;
  if (endTime && pickupWindowStart) {
    const res = enforceScheduleRule({
      sellerType, endTime, pickupWindowStart,
      actorRole: data.actorRole, overrideReason: data.overrideReason,
    });
    if (res.overridden) scheduleOverride = res.violations;
  }

  // Phase C.2: Preview Start/End are professional-only. Non-professional (and
  // untyped) sellers cannot set them; force null on create. Admin bypasses.
  let effPreviewStart = previewStart || null;
  let effPreviewEnd   = previewEnd   || null;
  if (data.actorRole !== 'admin' && !isProfessional(sellerType)) {
    effPreviewStart = null;
    effPreviewEnd   = null;
  }

  // Shipping gate (owner policy 2026-10-12): admin always; professional sellers choose;
  // an Individual seller only when an admin enabled capabilities.shipping_enabled.
  // Otherwise the requested value is ignored and the auction is created without shipping.
  let effShippingAvailable = shippingAvailable === true;
  if (effShippingAvailable && data.actorRole !== 'admin') {
    const shRes = await db.query('SELECT seller_type, capabilities FROM seller_profiles WHERE id = $1', [sellerId]);
    const sp = shRes.rows[0];
    if (!sp || !shippingAllowed({ role: data.actorRole, sellerType: sp.seller_type, capabilities: sp.capabilities })) {
      effShippingAvailable = false;
    }
  }

  const result = await db.query(
    `INSERT INTO auctions (
       seller_id, title, subtitle, description, state,
       start_time, end_time,
       street_address, city, address_state, zip,
       preview_start, preview_end,
       pickup_window_start, pickup_window_end, timezone,
       shipping_available, banner_image_url, cover_image_url
     )
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19)
     RETURNING *`,
    [
      sellerId,
      title,
      subtitle        || null,
      description     || null,
      state           || 'draft',
      startTime       || null,
      endTime         || null,
      streetAddress   || null,
      city            || null,
      addressState    || null,
      zip             || null,
      effPreviewStart,
      effPreviewEnd,
      pickupWindowStart || null,
      pickupWindowEnd   || null,
      timezone        || 'America/New_York',  // Phase: capture auction timezone (default Eastern)
      effShippingAvailable,
      bannerImageUrl  || null,
      coverImageUrl   || null,
    ]
  );
  const created = result.rows[0];

  // Demo isolation: any auction created by a DEMO seller is marked is_demo + hidden so it can NEVER
  // reach the public marketplace/feed/widget (all of which exclude is_demo). Server-authoritative — a
  // sales prospect exploring the demo seller account cannot create real public marketplace inventory.
  if (created) {
    try {
      const demoSeller = (await db.query('SELECT is_demo FROM seller_profiles WHERE id = $1', [sellerId])).rows[0];
      if (demoSeller && demoSeller.is_demo === true) {
        await db.query(`UPDATE auctions SET is_demo = true, marketplace_status = 'hidden' WHERE id = $1`, [created.id]);
        created.is_demo = true; created.marketplace_status = 'hidden';
      }
    } catch (e) { console.error('[demo] create-auction is_demo tagging failed:', e.message); }
  }

  // Phase C: record an admin override of the schedule rule (non-blocking audit;
  // visible in History). Only reached when an admin supplied an override reason.
  if (created && scheduleOverride) {
    writeAuditLog({
      event_type:  'schedule_rule_overridden',
      entity_type: 'auction',
      entity_id:   created.id,
      auction_id:  created.id,
      actor_id:    data.actorUserId || null,
      metadata: {
        violations:      scheduleOverride,
        override_reason: data.overrideReason || null,
        schedule:        { end_time: endTime, pickup_window_start: pickupWindowStart },
        phase:           'create',
      },
    }).catch(() => {});
  }

  // Geocoding trigger: a new auction with location information. Fire-and-forget —
  // creation has already committed and must never fail on a provider problem.
  if (created && (city || zip)) {
    require('./auctionGeocodingService').geocodeAuctionSafe(created.id).catch(() => {});
  }

  return created;
}


// Update auction (only allowed fields, enforce ownership via seller_profiles)
//
// actorRole governs state-transition permission:
//   admin     → any state value accepted
//   non-admin → only 'submitted' accepted, and only when current state is
//               'draft' (one-shot seller self-submission for AAC Review).
//               All other non-admin state requests are silently dropped.
// Other field whitelisting is unchanged.
async function updateAuction(auctionId, userId, updates, actorRole, options = {}) {
  const allowed = [
    'title', 'subtitle', 'description',
    'start_time', 'end_time',
    'street_address', 'city', 'address_state', 'zip',
    'preview_start', 'preview_end',
    'pickup_window_start', 'pickup_window_end',
    'shipping_available', 'banner_image_url', 'cover_image_url',
  ];
  // Phase 4: admin-only auction settings (sellers can never set these). Closes
  // the "orphaned editable fields" gaps from the admin-controls audit.
  //   auction_terms        — per-auction terms/disclosure text
  //   public_auction_type  — drives public filtering
  //   admin_notes          — internal JSONB notes (also the only field editable
  //                          once an auction is closed — see the guard below)
  //   bid_increment_cents  — flat per-auction increment override (honored by
  //                          bidService.resolveAuctionIncrementOverride)
  //   buyer_premium_bps    — stored only; NOT charged yet (migration 067)
  //   ADMIN-CTRL Phase 1A — advanced admin-editable fields (per approved matrix):
  //   timezone, default_starting_bid_cents, increment_ladder (validated),
  //   marketing_selection (admin marketing panel). Bidding/price fields are
  //   additionally locked once the auction is ACTIVE (see ACTIVE_LOCKED below).
  const adminOnly = ['auction_terms', 'public_auction_type', 'admin_notes', 'bid_increment_cents', 'buyer_premium_bps',
    'timezone', 'default_starting_bid_cents', 'increment_ladder', 'marketing_selection',
    // Buyer Premium Phase 1: per-auction override of the internal BP split + hammer commission.
    'aac_bp_share_bps', 'aac_hammer_commission_bps'];
  // Professional sellers may self-manage a small set of auction-level pricing fields on
  // their OWN auction (owner policy — V1.0 Professional self-service). Individuals never
  // can (they keep the plain `allowed` list); admin already gets everything via adminOnly.
  // Ownership is still enforced by the seller_id WHERE clause in the UPDATE below.
  let sellerTypeForAuth = null;
  if (actorRole !== 'admin') {
    const stAuth = await db.query(
      `SELECT sp.seller_type FROM auctions a JOIN seller_profiles sp ON sp.id = a.seller_id WHERE a.id = $1`,
      [auctionId]
    );
    sellerTypeForAuth = stAuth.rows[0] ? stAuth.rows[0].seller_type : null;
  }
  const isProAuthor = actorRole !== 'admin' && isProfessional(sellerTypeForAuth);
  // Auction-level Professional self-service fields. Buyer Premium is the auction's
  // buyer_premium_bps (billingTermsService.resolveEffectiveTerms prefers it over the seller
  // default). Bid increment stays a per-lot control (enforced in src/routes/lots.js), not here.
  const professionalSelfService = ['buyer_premium_bps'];
  let effectiveAllowed = actorRole === 'admin'
    ? [...allowed, ...adminOnly]
    : (isProAuthor ? [...allowed, ...professionalSelfService] : allowed);
  // Shipping gate (owner policy 2026-10-12): an Individual (non-admin, non-professional)
  // seller may change shipping_available only when an admin enabled
  // capabilities.shipping_enabled for them; otherwise the field is dropped (ignored,
  // existing stored value preserved).
  if (actorRole !== 'admin' && !isProAuthor && updates.shipping_available !== undefined) {
    const capRes = await db.query(
      `SELECT sp.capabilities FROM auctions a JOIN seller_profiles sp ON sp.id = a.seller_id WHERE a.id = $1`,
      [auctionId]
    );
    const caps = capRes.rows[0] ? capRes.rows[0].capabilities : null;
    if (!shippingAllowed({ role: actorRole, sellerType: sellerTypeForAuth, capabilities: caps })) {
      effectiveAllowed = effectiveAllowed.filter((k) => k !== 'shipping_available');
    }
  }

  // Gate state transitions separately from the generic whitelist. Defense-in-
  // depth on top of GOV-1's route-layer canMutateAuction gate — also protects
  // business sellers (who bypass GOV-1 for non-draft auctions) from setting
  // arbitrary states like 'published' / 'active' / 'closed' from the seller
  // PATCH endpoint.
  let stateToWrite = null;
  if (updates.state !== undefined) {
    if (actorRole === 'admin') {
      stateToWrite = updates.state;
    } else if (updates.state === 'submitted') {
      const cur = await db.query('SELECT state FROM auctions WHERE id = $1', [auctionId]);
      if (cur.rows[0] && cur.rows[0].state === 'draft') {
        stateToWrite = 'submitted';
      }
    }
    // All other non-admin state requests silently dropped.
  }
  // Current Seller Agreement (owner decisions 2026-11-07): a seller submitting (or an administrator publishing) a NEW
  // auction needs the current agreement version accepted; refused with AGREEMENT_REQUIRED, nothing changes and the
  // draft is kept. Administrators may proceed (admin override), which is audited.
  if (stateToWrite === 'submitted' || stateToWrite === 'published') {
    const own = (await db.query('SELECT seller_id, state FROM auctions WHERE id = $1', [auctionId])).rows[0];
    if (own && ['draft', 'submitted'].includes(own.state) && own.state !== stateToWrite) {
      await require('./agreementService').assertCurrentAgreementForPublish(own.seller_id,
        { actorUserId: userId, actorRole, action: 'auction_' + stateToWrite, entityType: 'auction', entityId: auctionId });
    }
  }

  // Phase C: server-authoritative schedule validation. Validate ONLY when the
  // patch touches a schedule field, or on a submit/publish transition — so
  // unrelated edits to existing auctions are never re-validated (grandfathering
  // of legacy auctions). Computes the EFFECTIVE schedule (patch value ?? stored)
  // and classifies by the auction's seller_type. Throws ScheduleRuleError unless
  // valid or an admin supplied an override reason (then captured for audit).
  let scheduleOverride = null;
  const scheduleTouched = updates.start_time !== undefined || updates.end_time !== undefined || updates.pickup_window_start !== undefined;
  const submitOrPublish = stateToWrite === 'submitted' || stateToWrite === 'published';
  if (scheduleTouched || submitOrPublish) {
    const sched = await db.query(
      `SELECT a.start_time, a.end_time, a.pickup_window_start, sp.seller_type
         FROM auctions a
         JOIN seller_profiles sp ON sp.id = a.seller_id
        WHERE a.id = $1`,
      [auctionId]
    );
    if (sched.rows[0]) {
      const effStart  = updates.start_time !== undefined          ? updates.start_time          : sched.rows[0].start_time;
      const effEnd    = updates.end_time !== undefined            ? updates.end_time            : sched.rows[0].end_time;
      const effPickup = updates.pickup_window_start !== undefined ? updates.pickup_window_start : sched.rows[0].pickup_window_start;
      // Fundamental validity first (non-overridable): close never before start.
      assertStartBeforeEnd(effStart, effEnd);
      const res = enforceScheduleRule({
        sellerType:       sched.rows[0].seller_type,
        endTime:          effEnd,
        pickupWindowStart: effPickup,
        actorRole,
        overrideReason:   options.overrideReason,
      });
      if (res.overridden) {
        scheduleOverride = { violations: res.violations, end_time: effEnd, pickup_window_start: effPickup };
      }
    }
  }

  // 30-LOT MINIMUM: a seller-created online auction needs >= 30 valid lots to submit or publish. Enforced
  // server-side on the submit/publish transition (covers Individual submit AND the seller PATCH state=submitted
  // path). Admin + a reason overrides (audited). Drafts below 30 are untouched (this only runs on transition).
  let minLotsOverride = null;
  if (submitOrPublish) {
    const mres = await enforceMinimumLots(auctionId, { actorRole, overrideReason: options.overrideReason });
    if (mres.overridden) minLotsOverride = { valid_lots: mres.validLots, required: MIN_LOTS_FOR_SUBMISSION, reason: options.overrideReason };
  }

  // Phase C.2: Preview Start/End are professional-only. For non-professional
  // (non-admin) sellers, strip preview fields from the update so they are never
  // written — existing values are preserved (grandfathering of existing auctions).
  if (actorRole !== 'admin' && (updates.preview_start !== undefined || updates.preview_end !== undefined)) {
    const ptRes = await db.query(
      `SELECT sp.seller_type FROM auctions a
         JOIN seller_profiles sp ON sp.id = a.seller_id
        WHERE a.id = $1`,
      [auctionId]
    );
    if (!ptRes.rows[0] || !isProfessional(ptRes.rows[0].seller_type)) {
      delete updates.preview_start;
      delete updates.preview_end;
    }
  }

  // Professional self-service validation (non-admin professional owner). Mirrors the admin
  // range check. No individual-fixed-18% guard is needed here because individuals never reach
  // this branch — buyer_premium_bps is not in their effectiveAllowed, so it is dropped for them.
  if (isProAuthor && updates.buyer_premium_bps !== undefined && updates.buyer_premium_bps !== null) {
    assertProfessionalPremiumBps(updates.buyer_premium_bps);
  }

  // Phase 4: validate + normalize admin-only settings.
  if (actorRole === 'admin') {
    if (updates.buyer_premium_bps !== undefined && updates.buyer_premium_bps !== null) {
      const bp = Number(updates.buyer_premium_bps);
      assertProfessionalPremiumBps(bp);   // same 0-100% whole-percent rule as the Professional self-service path
      // INDIVIDUAL sellers have a FIXED 18% buyer premium (100% Advantage revenue) — reject any override
      // attempt at write time. Server-authoritative; resolveEffectiveTerms also ignores a stored override
      // for individuals as defense-in-depth, so the charged rate is 18% even if this were bypassed.
      const stRes = await db.query(
        `SELECT sp.seller_type FROM auctions a
           LEFT JOIN seller_profiles sp ON sp.id = a.seller_id WHERE a.id = $1`, [auctionId]);
      const sellerType = stRes.rows[0] ? stRes.rows[0].seller_type : null;
      if (!isProfessional(sellerType) && bp !== 1800) {
        throw new Error('Buyer premium is fixed at 18% for individual sellers and cannot be overridden');
      }
    }
    if (updates.bid_increment_cents !== undefined && updates.bid_increment_cents !== null) {
      const inc = Number(updates.bid_increment_cents);
      if (!Number.isInteger(inc) || inc < 1 || inc > 1000000) throw new Error('bid_increment_cents must be a positive integer (cents)');
    }
    // admin_notes is JSONB — accept a plain string as { text } for convenience.
    if (typeof updates.admin_notes === 'string') updates.admin_notes = { text: updates.admin_notes };
    // ADMIN-CTRL Phase 1A: validate advanced fields.
    if (updates.default_starting_bid_cents !== undefined && updates.default_starting_bid_cents !== null) {
      const d = Number(updates.default_starting_bid_cents);
      if (!Number.isInteger(d) || d < 1 || d > 100000000) throw new Error('default_starting_bid_cents must be a positive integer (cents)');
    }
    if (updates.increment_ladder !== undefined && updates.increment_ladder !== null) {
      if (!Array.isArray(updates.increment_ladder)) throw new Error('increment_ladder must be a JSON array of { threshold_cents, increment_cents }');
      for (const tier of updates.increment_ladder) {
        if (!tier || typeof tier !== 'object' || !Number.isInteger(Number(tier.increment_cents)) || Number(tier.increment_cents) < 1) {
          throw new Error('Each increment_ladder tier needs a positive integer increment_cents');
        }
      }
      // node-pg serializes a JS array as a Postgres array literal, not JSON —
      // stringify so it binds correctly to the jsonb column (pg casts text→jsonb).
      updates.increment_ladder = JSON.stringify(updates.increment_ladder);
    }
    if (updates.marketing_selection !== undefined && updates.marketing_selection !== null && typeof updates.marketing_selection !== 'object') {
      throw new Error('marketing_selection must be a JSON object');
    }
    for (const k of ['aac_bp_share_bps', 'aac_hammer_commission_bps']) {
      if (updates[k] !== undefined && updates[k] !== null) {
        const v = Number(updates[k]);
        if (!Number.isInteger(v) || v < 0 || v > 10000) throw new Error(k + ' must be an integer 0-10000 basis points (0-100%)');
      }
    }
  }

  // Phase 4: closed-auction protection. Once closed, fields are locked except
  // internal admin_notes (annotations). State changes still flow via the
  // dedicated lifecycle endpoints / admin stateToWrite below.
  const curStateRow = await db.query('SELECT state FROM auctions WHERE id = $1', [auctionId]);
  const curState = curStateRow.rows[0] && curStateRow.rows[0].state;
  if (curState === 'closed') {
    for (const k of effectiveAllowed) {
      if (k !== 'admin_notes' && updates[k] !== undefined) {
        throw new Error('Closed auctions are locked. Only admin notes may be edited.');
      }
    }
  }
  // ADMIN-CTRL Phase 1A: bidding/price structure is locked once the auction is
  // live (active) — changing it mid-auction would move the goalposts for bidders.
  // (Title/description/location/schedule remain editable-with-care on active.)
  const ACTIVE_LOCKED = ['increment_ladder', 'bid_increment_cents', 'buyer_premium_bps', 'default_starting_bid_cents', 'aac_bp_share_bps', 'aac_hammer_commission_bps'];
  if (curState === 'active') {
    for (const k of ACTIVE_LOCKED) {
      if (updates[k] !== undefined) throw new Error('Bidding and price fields are locked once the auction is active.');
    }
  }
  // The buyer's premium is frozen at publication (owner policy 2026-10-15: preserve the premium on every published
  // auction), so it cannot change once the auction is published, for anyone.
  if (['published', 'closed'].includes(curState) && updates.buyer_premium_bps !== undefined) {
    const e = new Error("The buyer's premium is fixed once an auction is published.");
    e.code = 'BUYER_PREMIUM_LOCKED'; e.status = 409;
    throw e;
  }

  const fields = [];
  const values = [];
  let idx = 1;

  for (const key of effectiveAllowed) {
    if (updates[key] !== undefined) {
      fields.push(`${key} = $${idx++}`);
      values.push(updates[key]);
    }
  }

  if (stateToWrite !== null) {
    fields.push(`state = $${idx++}`);
    values.push(stateToWrite);
  }

  if (fields.length === 0) return null;

  values.push(new Date()); // updated_at
  fields.push(`updated_at = $${idx++}`);

  values.push(auctionId, userId);

  // OP-A: admin bypasses ownership check. Sellers still require their
  // user_id to match the auction's seller_profile owner. This is the same
  // bypass pattern used by GOV-1's canMutateAuction and other admin paths.
  const isAdmin = actorRole === 'admin';
  const query = isAdmin
    ? `
        UPDATE auctions
        SET ${fields.join(', ')}
        WHERE id = $${idx++}
        RETURNING *
      `
    : `
        UPDATE auctions
        SET ${fields.join(', ')}
        WHERE id = $${idx++}
          AND seller_id = (SELECT id FROM seller_profiles WHERE user_id = $${idx})
        RETURNING *
      `;
  // Admin path doesn't reference userId in the WHERE — drop it from the
  // parameter list to keep $${idx} substitutions aligned.
  if (isAdmin) values.pop();

  // INT-2: snapshot pre-update values so we can write a diff to audit_log
  // after the UPDATE succeeds. Run this just-in-time and tolerate failure —
  // an audit gap must never block the mutation.
  let beforeRow = null;
  try {
    const beforeRes = await db.query(
      `SELECT ${[...effectiveAllowed, 'state'].join(', ')} FROM auctions WHERE id = $1`,
      [auctionId]
    );
    beforeRow = beforeRes.rows[0] || null;
  } catch (_) { /* audit snapshot is best-effort */ }

  const result = await db.query(query, values);
  if (!result.rows[0]) return null;

  // Phase C: record an admin override of the schedule rule (non-blocking;
  // visible in the auction History timeline). Only set when an admin proceeded
  // past a violation with an override reason.
  // Admin override of the 30-lot minimum (explicit, reason-required, audited — actor/auction/count/reason).
  if (minLotsOverride) {
    writeAuditLog({
      event_type:  'minimum_lots_overridden',
      entity_type: 'auction',
      entity_id:   auctionId,
      auction_id:  auctionId,
      actor_id:    userId,
      metadata: { valid_lots: minLotsOverride.valid_lots, required: minLotsOverride.required, override_reason: minLotsOverride.reason, phase: 'update' },
    }).catch(() => {});
  }
  if (scheduleOverride) {
    writeAuditLog({
      event_type:  'schedule_rule_overridden',
      entity_type: 'auction',
      entity_id:   auctionId,
      auction_id:  auctionId,
      actor_id:    userId,
      metadata: {
        violations:      scheduleOverride.violations,
        override_reason: options.overrideReason || null,
        schedule:        { end_time: scheduleOverride.end_time, pickup_window_start: scheduleOverride.pickup_window_start },
        phase:           'update',
      },
    }).catch(() => {});
  }

  // INT-2: write audit_log entry. Pick a more specific event type when the
  // change is an entry into 'submitted' state (the moderation queue trigger);
  // every other field/state change is 'auction_updated' with a diff blob.
  try {
    const after = result.rows[0];
    const changed = {};
    for (const k of [...effectiveAllowed, 'state']) {
      if (updates[k] === undefined) continue;
      const fromVal = beforeRow ? beforeRow[k] : null;
      const toVal   = after[k];
      if (String(fromVal) !== String(toVal)) {
        changed[k] = { from: fromVal, to: toVal };
      }
    }
    const enteredSubmitted = changed.state && changed.state.to === 'submitted';
    writeAuditLog({
      event_type:  enteredSubmitted ? 'auction_submitted' : 'auction_updated',
      entity_type: 'auction',
      entity_id:   auctionId,
      auction_id:  auctionId,
      actor_id:    userId,
      metadata:    { changed_fields: changed, actor_role: actorRole || 'unknown' },
    }).catch(() => {});

    // Owner operational SMS: fire ONLY on the authoritative transition INTO 'submitted' (the moderation
    // queue trigger). A plain edit, or editing an already-submitted auction, has no state change so this
    // never fires; a legitimate resubmission (draft/rejected -> submitted) is a new transition and alerts
    // again. Best-effort + fully non-blocking — a provider outage must never fail a valid submission.
    if (enteredSubmitted) {
      ownerAlertService.notifyOwnerAuctionSubmitted(auctionId).catch(() => {});
    }
  } catch (_) { /* audit failures are non-blocking by design */ }

  // Geocoding trigger: a seller or admin changed the auction location. Fire-and-forget
  // and deliberately NOT awaited — the save has already succeeded and a provider
  // outage must never surface as a failed edit. geocodeAuctionSafe applies the
  // "unchanged location / manual override" rules itself, so an edit that leaves the
  // address alone costs nothing.
  if (LOCATION_FIELDS.some((f) => updates[f] !== undefined)) {
    require('./auctionGeocodingService').geocodeAuctionSafe(auctionId).catch(() => {});
  }

  return result.rows[0];
}

// ── Deletion safety + cascade (ADMIN-CTRL Phase 1A) ──────────────────────────
// Money/obligation guard for hard deletion. An auction is UNSAFE to hard-delete
// if it has any settled/in-flight payment, any seller payout record, or any
// invoice (issued or paid). Returns { safe, blockers[], counts }. Pure read;
// callers should re-check inside the delete transaction.
async function assessAuctionDeletable(auctionId, client = db) {
  const { rows } = await client.query(`
    SELECT
      (SELECT COUNT(*)::int FROM payments       WHERE auction_id=$1)                                 AS payments_total,
      (SELECT COUNT(*)::int FROM payments       WHERE auction_id=$1 AND status IN ('paid','pending')) AS payments_settled,
      (SELECT COUNT(*)::int FROM seller_payouts WHERE auction_id=$1)                                 AS payouts,
      (SELECT COUNT(*)::int FROM invoices       WHERE auction_id=$1)                                 AS invoices_total,
      (SELECT COUNT(*)::int FROM invoices       WHERE auction_id=$1 AND status IN ('issued','paid','partially_refunded','refunded'))  AS invoices_open,
      (SELECT COUNT(*)::int FROM lots           WHERE auction_id=$1)                                 AS lots,
      (SELECT COUNT(*)::int FROM bids           WHERE auction_id=$1)                                 AS bids,
      (SELECT state FROM auctions WHERE id=$1)                                                        AS state
  `, [auctionId]);
  const c = rows[0] || {};
  const blockers = [];
  if ((c.payments_settled || 0) > 0) blockers.push(`${c.payments_settled} settled/pending payment(s)`);
  if ((c.payouts || 0)          > 0) blockers.push(`${c.payouts} seller payout record(s)`);
  if ((c.invoices_open || 0)    > 0) blockers.push(`${c.invoices_open} invoice(s)`);
  return { safe: blockers.length === 0, blockers, counts: c };
}

// Physically remove an auction and all dependent rows. Almost every child FK is
// ON DELETE CASCADE; the two exceptions are handled explicitly first:
//   • pickup_schedules.auction_id is NO ACTION (would block) → cleared first,
//     after pickup_assignments (by lot) in case they reference a schedule.
//   • audit_log has NO FK to auctions, so the trail survives the delete.
// Runs inside the caller's transaction client.
async function purgeAuctionCascade(client, auctionId) {
  await client.query(`DELETE FROM pickup_assignments WHERE lot_id IN (SELECT id FROM lots WHERE auction_id=$1)`, [auctionId]);
  await client.query(`DELETE FROM pickup_schedules   WHERE auction_id=$1`, [auctionId]);
  await client.query(`DELETE FROM auctions           WHERE id=$1`, [auctionId]); // cascades lots, bids, payments, payouts, etc.
}

// Admin hard-delete with money-guard + audit snapshot. Returns one of:
//   { deleted:true, snapshot } | { notFound:true } | { blocked:true, blockers, counts }
async function hardDeleteAuction(auctionId, actorId = null) {
  const client = await db.connect();
  try {
    await client.query('BEGIN');
    const cur = await client.query(`SELECT id, title, state FROM auctions WHERE id=$1 FOR UPDATE`, [auctionId]);
    if (!cur.rows[0]) { await client.query('ROLLBACK'); return { notFound: true }; }
    const assess = await assessAuctionDeletable(auctionId, client);
    if (!assess.safe) { await client.query('ROLLBACK'); return { blocked: true, blockers: assess.blockers, counts: assess.counts }; }
    const snapshot = { title: cur.rows[0].title, state: cur.rows[0].state, counts: assess.counts };
    // Audit BEFORE the row vanishes (audit_log has no FK to auctions, but log the
    // intent atomically inside the same transaction so it commits with the delete).
    await auditService.logEvent(client, {
      eventType: 'auction.hard_deleted', entityType: 'auction', entityId: auctionId,
      auctionId, actorId, metadata: snapshot,
    });
    await purgeAuctionCascade(client, auctionId);
    await client.query('COMMIT');
    return { deleted: true, snapshot };
  } catch (e) {
    await client.query('ROLLBACK').catch(() => {});
    throw e;
  } finally {
    client.release();
  }
}

// Delete auction (seller path — enforce ownership; now money-guarded + cascade).
async function deleteAuction(auctionId, userId) {
  const owns = await db.query(
    `SELECT a.id FROM auctions a
       JOIN seller_profiles sp ON sp.id = a.seller_id
      WHERE a.id = $1 AND sp.user_id = $2`,
    [auctionId, userId]
  );
  if (!owns.rows[0]) return null;
  const assess = await assessAuctionDeletable(auctionId);
  if (!assess.safe) { const e = new Error('Cannot delete: ' + assess.blockers.join('; ') + '. Archive instead.'); e.code = 'DELETE_BLOCKED'; e.blockers = assess.blockers; throw e; }
  const client = await db.connect();
  try {
    await client.query('BEGIN');
    await purgeAuctionCascade(client, auctionId);
    await client.query('COMMIT');
    return { id: auctionId };
  } catch (e) {
    await client.query('ROLLBACK').catch(() => {});
    throw e;
  } finally {
    client.release();
  }
}


// Get all auctions for a seller (by user_id via seller_profiles)
async function getSellerAuctions(userId) {
  const result = await db.query(
    `SELECT a.*
     FROM auctions a
     JOIN seller_profiles sp ON sp.id = a.seller_id
     WHERE sp.user_id = $1
     ORDER BY a.created_at DESC`,
    [userId]
  );
  return result.rows;
}


// Get a single auction by id, verifying ownership via seller_profiles
async function getAuctionById(auctionId, userId) {
  const result = await db.query(
    `SELECT a.*
     FROM auctions a
     JOIN seller_profiles sp ON sp.id = a.seller_id
     WHERE a.id = $1 AND sp.user_id = $2
     LIMIT 1`,
    [auctionId, userId]
  );
  return result.rows[0] || null;
}

// ── Professional buyer's premium (owner policy 2026-10-15) ───────────────────────────────────────────────
// Professional Sellers choose their buyer's premium: any WHOLE percentage from 0% through 100% (0-10000 bps in steps of
// 100). No platform-wide ceiling; a seller-specific limit would come from that seller's agreement (none define one
// today). Individual Sellers are unchanged: fixed 18%, no override.
function assertProfessionalPremiumBps(value) {
  const bp = Number(value);
  if (!Number.isInteger(bp) || bp < 0 || bp > 10000 || bp % 100 !== 0) {
    const e = new Error("Buyer's premium must be a whole percentage from 0% to 100%.");
    e.code = 'INVALID_BUYER_PREMIUM'; e.status = 400;
    throw e;
  }
  return bp;
}

// A Professional auction needs a premium the seller chose: the auction's own rate, or the seller's current default
// terms (seller_terms). Individual auctions always pass (fixed 18%).
async function assertProfessionalPremiumChosen(auctionId, runner = db) {
  const r = (await runner.query(
    `SELECT sp.seller_type, a.buyer_premium_bps,
            (SELECT st.buyer_premium_pct FROM seller_terms st WHERE st.seller_profile_id = sp.id AND st.superseded_at IS NULL LIMIT 1) AS seller_pct
       FROM auctions a LEFT JOIN seller_profiles sp ON sp.id = a.seller_id WHERE a.id = $1`, [auctionId])).rows[0];
  if (!r || !isProfessional(r.seller_type)) return;
  if (r.buyer_premium_bps != null || r.seller_pct != null) return;
  const e = new Error("Choose this auction's buyer's premium (a whole percentage from 0% to 100%) before it is published.");
  e.code = 'BUYER_PREMIUM_REQUIRED'; e.status = 422;
  throw e;
}

async function publishAuction(auctionId, actorId = null, options = {}) {
  const client = await db.connect();
  try {
    await client.query('BEGIN');

    const current = await client.query(
      'SELECT id, state, seller_id, start_time, street_address, city, address_state, zip FROM auctions WHERE id = $1 FOR UPDATE',
      [auctionId]
    );
    if (!current.rows[0]) {
      throw new Error('Auction not found');
    }
    const { state } = current.rows[0];
    if (state === 'published') {
      throw new Error('Auction is already published');
    }
    if (state === 'closed') {
      throw new Error('Cannot publish a closed auction');
    }

    // LR-P0-1 launch guard: never publish an auction that would be "dead". Without a
    // start_time the state scheduler never activates it (and lots never get closes_at);
    // with no lots there is nothing to bid on. Applies to admins too — this is a
    // correctness guard, not a permission (set a start_time / add a lot, then publish).
    if (!current.rows[0].start_time) {
      const e = new Error('This auction has no start time. Set a start time before publishing.');
      e.code = 'START_TIME_REQUIRED'; e.status = 422;
      throw e;
    }
    assertPickupLocationComplete(current.rows[0]);
    const lotCountRes = await client.query(
      "SELECT count(*)::int AS c FROM lots WHERE auction_id = $1 AND state != 'withdrawn'",
      [auctionId]
    );
    if (lotCountRes.rows[0].c === 0) {
      const e = new Error('This auction has no lots. Add at least one lot before publishing.');
      e.code = 'AUCTION_HAS_NO_LOTS'; e.status = 422;
      throw e;
    }

    // 30-LOT MINIMUM (server-authoritative, applies to the publish authority — covers admin direct-publish
    // and Professional auto-publish via sellerSubmitAuction). Admin + a reason overrides (audited). The
    // ≥1-lot guard above remains non-overridable (a real auction always needs at least one lot).
    let minLotsOverridden = false;
    if (lotCountRes.rows[0].c < MIN_LOTS_FOR_SUBMISSION) {
      const isAdmin = options.actorRole === 'admin';
      const hasReason = options.overrideReason != null && String(options.overrideReason).trim().length > 0;
      if (isAdmin && hasReason) { minLotsOverridden = true; }
      else {
        const need = MIN_LOTS_FOR_SUBMISSION - lotCountRes.rows[0].c;
        const e = new Error(`This auction needs at least ${MIN_LOTS_FOR_SUBMISSION} lots before it can be published. It currently has ${lotCountRes.rows[0].c}. Add ${need} more to continue.`);
        e.code = 'MINIMUM_LOTS_NOT_MET'; e.status = 422;
        e.valid_lots = lotCountRes.rows[0].c; e.required = MIN_LOTS_FOR_SUBMISSION; e.adminOverrideAvailable = isAdmin;
        throw e;
      }
    }

    // Verification publication gate: ONLY blocks when the seller is explicitly
    // flagged verification_required_before_publication AND has no approved
    // verification. Normal publication is otherwise unchanged. (Sellers can still
    // build/edit drafts regardless; this guards the publish transition only.)
    // AUCTION PARTNER: never freeze the wrong economics. A seller who signed the Auction Partner addendum but is not
    // activated yet, or whose Term ended with the 0% fee still applied, cannot be published until staff act.
    const apGuard = await require('./auctionPartnerAgreementService').publishGuard(current.rows[0].seller_id, client);
    if (apGuard) { const e = new Error(apGuard.message); e.code = apGuard.code; e.status = 409; throw e; }

    // PROFESSIONAL BUYER'S PREMIUM (owner policy 2026-10-15): a Professional auction is published only with a premium
    // the seller chose (on the auction, or the seller's own default terms). No silent 18% default. Already-published
    // auctions never pass through here again, so their frozen premium is untouched.
    await assertProfessionalPremiumChosen(auctionId, client);

    const gate = await verificationService.publicationGate(current.rows[0].seller_id);
    if (gate.blocked) {
      const e = new Error('Verification is required before this auction can be published. Approve the seller\'s verification documents first.');
      e.code = 'VERIFICATION_REQUIRED'; e.status = 422;
      throw e;
    }

    // SALES TAX (owner 2026-11-16; services/tax/taxPolicy): an auction is taxed where it is picked up, so the state's tax
    // rule is checked here, before anyone can bid. With enforcement on, a state with no rule cannot be published (a won
    // lot is then never blocked at payment). In report mode nothing is refused: the tax administrator is alerted.
    {
      const taxPolicy = require('./tax/taxPolicy');
      const taxCheck = await taxPolicy.auctionPublicationCheck(current.rows[0].address_state, client);
      if (taxCheck.code === 'TAX_CONFIGURATION_REQUIRED') {
        await require('./tax/taxAlerts').raise({ key: `auction_publish_no_rule:${auctionId}`, type: 'auction_no_tax_rule',
          severity: taxCheck.allowed ? 'warning' : 'critical',
          message: taxCheck.allowed
            ? `An auction with pickup in ${taxCheck.state} was published, and ${taxCheck.state} has no sales tax rule (report mode). Add a rule before it closes.`
            : `An auction with pickup in ${taxCheck.state} could not be published: ${taxCheck.state} has no sales tax rule. Add the rule, then it can be published.`,
          detail: { auction_id: auctionId, state: taxCheck.state, mode: taxCheck.mode } });
        // The owner is texted once per auction and state in either mode, so a rule can be entered before the auction closes.
        await require('./ownerAlertService').notifyAdminActionRequired({ actionType: 'tax_rule_needed', entityType: 'auction_tax_rule',
          entityId: `${auctionId}:${taxCheck.state}`, headline: taxCheck.allowed ? 'An auction was published in a state with no sales tax rule' : 'An auction is waiting on a sales tax rule',
          context: 'State: ' + taxCheck.state, adminPath: '/admin/tax.html', actionLabel: 'Review' }).catch(() => {});
        if (!taxCheck.allowed) {
          const e = new Error(taxPolicy.PUBLICATION_MESSAGE); e.code = 'TAX_CONFIGURATION_REQUIRED'; e.status = 409; throw e;
        }
      }
    }

    // Current Seller Agreement (owner decisions 2026-11-07): the single publish authority refuses a seller (Professional
    // self-publish) who has not accepted the current version; an administrator publishing proceeds (audited override).
    const actorRole = actorId ? ((await client.query('SELECT role FROM users WHERE id = $1', [actorId])).rows[0] || {}).role : null;
    await require('./agreementService').assertCurrentAgreementForPublish(current.rows[0].seller_id,
      { actorUserId: actorId, actorRole: actorId ? actorRole : 'admin', action: 'auction_publish', entityType: 'auction', entityId: auctionId }, client);

    // PUB-5: publish no longer overwrites seller-provided start_time/end_time.
    // The seller chose these in seller-create.html and they are authoritative
    // through the publish transition. published → active and active → closed
    // are now driven by the state transition scheduler (PUB-7) which compares
    // start_time / end_time to NOW(). Auctions submitted without times stay
    // in 'published' until an admin edits them.
    const result = await client.query(
      `UPDATE auctions
       SET state = 'published',
           updated_at = NOW()
       WHERE id = $1
       RETURNING *`,
      [auctionId]
    );

    // PRICING SNAPSHOT (centralized-pricing v2): freeze the applicable economics BEFORE bidding, exactly
    // once, and only for an auction that was never frozen (pricing_model IS NULL — i.e. a draft published
    // after cutover). Legacy auctions (pricing_model='legacy') and already-frozen v2 auctions are left
    // untouched, so future config/seller-rate changes can never alter a published auction. Platform and
    // processing are kept SEPARATE: professional → per-seller platform rate (or config default) + 3%
    // processing; individual → 0% platform + 3% processing. Buyer premium is frozen to the effective rate.
    // FAIL CLOSED for a reduced-fee professional (a Founding Auction Partner, or any 0% seller rate): an unfrozen auction
    // would settle as legacy, i.e. with NO processing deduction and the LIVE seller rate, so the introductory 0% would
    // follow a later restore and Advantage.Bid would absorb processing. For those sellers a snapshot failure aborts the
    // publish (the transaction rolls back) instead of publishing unfrozen.
    let mustFreeze = false;
    try {
      const billingTerms = require('./billingTermsService');
      const pricingConfig = require('./pricingConfigService');
      const pricingAgreements = require('./sellerPricingAgreementService');
      const sp = (await client.query(
        `SELECT a.seller_id AS seller_profile_id, sp.seller_type, sp.platform_fee_bps AS seller_platform_bps,
                st.buyer_premium_pct, a.buyer_premium_bps
           FROM auctions a
           LEFT JOIN seller_profiles sp ON sp.id = a.seller_id
           LEFT JOIN seller_terms st ON st.seller_profile_id = sp.id AND st.superseded_at IS NULL
          WHERE a.id = $1`, [auctionId])).rows[0] || {};
      const isPro = billingTerms.isProfessional(sp.seller_type);
      const foundingPartner = isPro && sp.seller_profile_id
        ? await require('./acquisition/foundingPartnerService').forSeller(sp.seller_profile_id, client) : null;
      mustFreeze = !!foundingPartner || (isPro && sp.seller_platform_bps != null && Number(sp.seller_platform_bps) === 0);
      // AUCTION PARTNER 0% ARRANGEMENT: the partner's introductory fee is applied (not yet restored). Decided below once the
      // platform rate is resolved; frozen with the snapshot so a later status or fee change never alters this auction.
      const partnerArrangement = !!(foundingPartner && foundingPartner.fee_applied_at && !foundingPartner.fee_restored_at);
      const buyerPremiumBps = billingTerms.effectiveBuyerPremiumBps(sp.seller_type, { auctionBps: sp.buyer_premium_bps, sellerPct: sp.buyer_premium_pct });
      // Applicable PLATFORM fee follows the owner hierarchy: an ACCEPTED + effective negotiated agreement
      // wins over the bare per-seller override, which wins over the sitewide default. Resolved ONCE here and
      // frozen into the snapshot below — so a later agreement/version/config change never alters this auction.
      let agreementBps = null;
      if (isPro && sp.seller_profile_id) {
        try { agreementBps = await pricingAgreements.effectivePlatformFeeBps(sp.seller_profile_id, new Date(), client); }
        catch (_) { agreementBps = null; }
      }
      const platformBps = isPro
        ? pricingAgreements.resolvePlatformFeeBps({
            agreementBps,
            sellerOverrideBps: sp.seller_platform_bps,
            sitewideDefaultBps: await pricingConfig.currentProPlatformBps(),
          })
        : 0;
      // Individual sellers: Zero Seller Fees (0 by default, Super Admin editable). Professionals: unchanged.
      const processingBps = isPro ? await pricingConfig.currentProcessingBps() : await pricingConfig.currentIndividualProcessingBps();
      // Processing basis: an Auction Partner auction at a 0% platform fee passes the ACTUAL Stripe fee through
      // (Owner policy 2026-10-05). Everyone else keeps the frozen policy rate of hammer (unchanged).
      const actualProcessingBasis = isPro && partnerArrangement && platformBps === 0;
      await client.query(
        `UPDATE auctions
            SET platform_fee_bps = $2, processing_fee_bps = $3, buyer_premium_bps = $4,
                pricing_model = 'v2_separated', pricing_snapshot_at = now(), processing_fee_basis = $5
          WHERE id = $1 AND pricing_model IS NULL`,
        [auctionId, platformBps, processingBps, buyerPremiumBps, actualProcessingBasis ? 'actual_stripe' : 'policy_rate']);
      // Durable attribution: the Founding Partner record this auction was first published under (never moved later).
      if (foundingPartner) {
        await client.query(`UPDATE auctions SET founding_partner_id = $2 WHERE id = $1 AND founding_partner_id IS NULL`, [auctionId, foundingPartner.id]);
      }
      if (mustFreeze) {
        const frozen = (await client.query(`SELECT pricing_model, processing_fee_bps, processing_fee_basis FROM auctions WHERE id = $1`, [auctionId])).rows[0] || {};
        if (frozen.pricing_model !== 'v2_separated' || frozen.processing_fee_bps == null || !frozen.processing_fee_basis) throw new Error('pricing snapshot not frozen');
      }
    } catch (e) {
      if (mustFreeze) {
        console.error('[pricing] publish ABORTED for auction_id=' + auctionId + ' (reduced-fee professional seller): ' + e.message);
        const err = new Error('Publishing stopped: the auction pricing could not be locked for this seller. Nothing was published; try again or contact engineering.');
        err.code = 'PRICING_SNAPSHOT_REQUIRED'; err.status = 503;
        throw err;
      }
      // A snapshot failure must not break publication; a NULL pricing_model settles safely as legacy
      // (processing 0) and can be re-frozen on re-publish. Surface for diagnostics.
      console.error('[pricing] publish snapshot failed for auction_id=' + auctionId + ':', e.message);
    }

    // Seller intent is authoritative: a lot withdrawn while the auction was still a Draft MUST stay
    // withdrawn across Publish. Lots are created 'open' by default, so the only rows ever in 'withdrawn'
    // are ones a seller/admin explicitly pulled — never resurrect them. (The close-schedule query below
    // targets only state='open', so withdrawn lots correctly get no closes_at and stay out of the catalog.)

    // #18: generate the staggered close schedule from the seller's start_time so
    // lots close sequentially (Lot 1 closes one interval after start, each later
    // lot one interval after the previous). end_time is set to the LAST lot's
    // close so the auction-level scheduler (runAuctionStateTransitions) only
    // closes the auction after every lot has finished. This reuses the existing
    // lot-auto-close + anti-snipe machinery — no scheduler change. Only runs when
    // a start_time is set; auctions without one stay unscheduled until an admin
    // sets times (then re-publish regenerates).
    const startTime = result.rows[0].start_time;
    if (startTime) {
      await client.query(
        `WITH ordered AS (
           SELECT id, ROW_NUMBER() OVER (ORDER BY lot_number ASC NULLS LAST, lot_number_display ASC NULLS LAST, created_at ASC) AS pos
             FROM lots
            WHERE auction_id = $1 AND state = 'open'
         )
         UPDATE lots l
            SET closes_at = $2::timestamptz + make_interval(secs => (ordered.pos * $3))
           FROM ordered
          WHERE l.id = ordered.id`,
        [auctionId, startTime, LOT_CLOSE_INTERVAL_SECONDS]
      );
      await client.query(
        `UPDATE auctions a
            SET end_time = sub.max_close, updated_at = NOW()
           FROM (SELECT MAX(closes_at) AS max_close
                   FROM lots WHERE auction_id = $1 AND state != 'withdrawn') sub
          WHERE a.id = $1 AND sub.max_close IS NOT NULL`,
        [auctionId]
      );
    }

    await auditService.logEvent(client, {
      eventType:  'auction.published',
      entityType: 'auction',
      entityId:   auctionId,
      auctionId,
      actorId
    });

    await client.query('COMMIT');

    // Admin override of the 30-lot minimum at publish (explicit, reason-required, audited).
    if (minLotsOverridden) {
      writeAuditLog({
        event_type: 'minimum_lots_overridden', entity_type: 'auction', entity_id: auctionId,
        auction_id: auctionId, actor_id: actorId,
        metadata: { valid_lots: lotCountRes.rows[0].c, required: MIN_LOTS_FOR_SUBMISSION, override_reason: options.overrideReason, phase: 'publish' },
      }).catch(() => {});
    }

    // Geocoding recovery attempt: an auction reaching the public map with no marker
    // is the exact defect this exists to prevent, so publish is the last chance to
    // fill in coordinates that an earlier attempt missed (provider was down, token
    // was unset, address was fixed later). AFTER commit and fire-and-forget —
    // publication must never depend on a geocoding provider. geocodeAuctionSafe
    // no-ops when coordinates are already present or manually overridden.
    require('./auctionGeocodingService').geocodeAuctionSafe(auctionId).catch(() => {});
    // First-party conversion ledger (post-commit, fire-and-forget): attributed to the seller's user. Contained — a
    // measurement failure (sync or async) can never affect publication.
    try {
      db.query('SELECT sp.user_id FROM auctions a JOIN seller_profiles sp ON sp.id = a.seller_id WHERE a.id = $1', [auctionId])
        .then((r) => { if (r && r.rows && r.rows[0]) require('./conversionService').emit('auction_published', { userId: r.rows[0].user_id, subjectType: 'auction', subjectId: auctionId }); })
        .catch(() => {});
    } catch (_) { /* measurement never blocks publish */ }

    return result.rows[0];
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

async function closeAuction(auctionId, actorId = null) {
  const client = await db.connect();
  try {
    await client.query('BEGIN');

    // Lock auction row and verify it exists and is not already closed
    const auctionRes = await client.query(
      `SELECT a.id, a.state, sp.user_id AS seller_user_id
       FROM auctions a
       JOIN seller_profiles sp ON sp.id = a.seller_id
       WHERE a.id = $1 FOR UPDATE OF a`,
      [auctionId]
    );
    if (!auctionRes.rows[0]) {
      throw new Error('Auction not found');
    }
    const { state } = auctionRes.rows[0];
    if (state === 'closed') {
      throw new Error('Auction is already closed');
    }
    // PUB-6: accept 'active' as a valid pre-close state in addition to
    // 'published'. Both paths reach closeAuction:
    //   • admin emergency takedown of a 'published' (not yet live) auction
    //   • scheduler auto-close of an 'active' (live) auction whose end_time
    //     has arrived (PUB-7)
    if (state !== 'published' && state !== 'active') {
      throw new Error('Only published or active auctions can be closed');
    }

    // Mark auction closed
    await client.query(
      `UPDATE auctions SET state = 'closed', updated_at = now() WHERE id = $1`,
      [auctionId]
    );

    // Lock all non-withdrawn lots for this auction before reading bids.
    // This blocks any concurrent createBid calls (which also SELECT lots FOR UPDATE)
    // from slipping a new bid in between the top-bid read and the lot state write.
    // Withdrawn lots are excluded — they are already settled and must not be re-opened.
    const lotsRes = await client.query(
      `SELECT id, reserve_cents FROM lots WHERE auction_id = $1 AND state != 'withdrawn' FOR UPDATE`,
      [auctionId]
    );

    const results = [];

    for (const lot of lotsRes.rows) {
      // Highest bid: max amount_cents, earliest created_at as tiebreaker
      const bidRes = await client.query(
        `SELECT bidder_user_id, amount_cents FROM bids
         WHERE lot_id = $1
         ORDER BY amount_cents DESC, created_at ASC
         LIMIT 1`,
        [lot.id]
      );

      const topBid = bidRes.rows[0];
      // Authoritative reserve gate: a lot sells only if the top bid meets its reserve. If a reserve is
      // set and the top bid is below it, the lot closes UNSOLD (reserve not met) — no winner, and thus
      // (downstream all filter on non-null winner) no invoice, no payout, no winner notification.
      const reserve = lot.reserve_cents != null ? Number(lot.reserve_cents) : null;
      const reserveNotMet = !!(topBid && reserve != null && topBid.amount_cents < reserve);

      if (topBid && !reserveNotMet) {
        const winningCents = topBid.amount_cents;
        await client.query(
          `UPDATE lots
           SET state = 'closed',
               winning_buyer_user_id = $1,
               winning_amount_cents = $2,
               reserve_not_met = false
           WHERE id = $3 AND state != 'closed'`,
          [topBid.bidder_user_id, winningCents, lot.id]
        );
        // Batch A (communication behavior): the standalone per-lot "you won"
        // (WINNING) email has been removed. The buyer's only post-close email is
        // the Design C combined package (success / payment-required + reminders),
        // sent per (buyer, auction) — not per lot. No WINNING enqueue here.
        results.push({
          lot_id: lot.id,
          winner_user_id: topBid.bidder_user_id,
          winning_amount_cents: winningCents
        });
      } else {
        // No sale: either no bids, or the reserve was not met. Never assign a winner/invoice/payout.
        await client.query(
          `UPDATE lots SET state = 'closed', reserve_not_met = $2 WHERE id = $1 AND state != 'closed'`,
          [lot.id, reserveNotMet]
        );
        results.push({
          lot_id: lot.id,
          winner_user_id: null,
          winning_amount_cents: null,
          reserve_not_met: reserveNotMet
        });
      }
    }

    await auditService.logEvent(client, {
      eventType:  'auction.closed',
      entityType: 'auction',
      entityId:   auctionId,
      auctionId,
      actorId,
      metadata: { lots_closed: results.length, results }
    });

    // Create seller payout record inside the transaction so it is guaranteed to exist
    // after close, even if the process crashes immediately after COMMIT.
    // Figures are computed from the in-transaction results array; using pool connections
    // here would read stale lot data (winning amounts not yet committed).
    //
    // Settlement uses the ONE authoritative model (billingTermsService) — the SAME numbers as the
    // buyer invoice and the post-close reconciler, so there is no preview/actual divergence:
    //   • INDIVIDUAL seller → buyer premium is 100% Advantage revenue; seller receives the hammer;
    //     no hammer platform fee.
    //   • PROFESSIONAL seller → seller keeps their buyer premium; Advantage takes a per-seller
    //     software fee on the hammer (DEFAULT 4%, configurable per seller via platform_fee_bps).
    const billingTerms = require('./billingTermsService');
    const sellerUserId = auctionRes.rows[0].seller_user_id;
    const hammerLots = results.filter(r => r.winning_amount_cents != null).map(r => r.winning_amount_cents);
    const grossRevenueCents = hammerLots.reduce((sum, v) => sum + (v || 0), 0);
    const terms = await billingTerms.resolveEffectiveTerms(auctionId, client);
    const buyerPremiumCents = billingTerms.buyerPremiumForLots(hammerLots, terms.buyer_premium_bps);
    // Processing fee is kept SEPARATE from the platform fee (v2 auctions only; legacy = 0). The frozen
    // publish-time snapshot (terms.pricing_model + processing_fee_bps) governs — never live config.
    const s = billingTerms.settlement({
      sellerType: terms.seller_type, hammerCents: grossRevenueCents, buyerPremiumCents,
      platformFeeBps: terms.platform_fee_bps, processingFeeBps: terms.processing_fee_bps,
      pricingModel: terms.pricing_model, processingFeeBasis: terms.processing_fee_basis,   // Auction Partner: pending until Stripe's actual fee is recorded
    });
    const pref = await getSellerPayoutPreference(sellerUserId);
    await client.query(
      `INSERT INTO seller_payouts
         (auction_id, seller_user_id, gross_revenue_cents, buyer_premium_cents, platform_fee_cents, platform_fee_bps,
          processing_fee_bps, processing_fee_cents, seller_payout_cents, payout_method)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
       ON CONFLICT (auction_id) DO NOTHING`,
      [auctionId, sellerUserId, grossRevenueCents, s.buyer_premium_cents, s.platform_fee_cents, (s.platform_fee_bps != null ? s.platform_fee_bps : null),
       (s.processing_fee_bps != null ? s.processing_fee_bps : 0), (s.processing_fee_cents || 0), s.seller_payout_cents, pref ? pref.payout_method : null]
    );

    await client.query('COMMIT');

    // #1 real-time: results-mode transition — tell everyone viewing the auction
    // to reload into the sale-results view. Best-effort (close already committed).
    realtime.publish('auction', { auction_id: auctionId, state: 'closed' });

    // Fire-and-forget: cache report data after close is committed.
    // DATA GENERATION ONLY — does not send email, does not send PDF.
    // Final seller report (stats + payout + PDF) is human-gated and sent separately
    // via POST /api/admin/auctions/:auctionId/send-final-report.
    require('./reportingService').generateAuctionReport(auctionId)
      .then(() => console.log(`[reporting] generated auction report for auction_id=${auctionId}`))
      .catch(err => console.error(`[reporting] failed for auction_id=${auctionId}:`, err.message));

    // Post-commit reconciler: re-derive the SAME authoritative settlement from committed winning lots
    // and stamp terms_snapshot onto seller_payouts. Idempotent — writes the identical numbers the
    // in-transaction INSERT above already stored (same billingTermsService model), plus the snapshot.
    require('./billingTermsService').storeSettlement(auctionId)
      .catch(err => console.error(`[billingTerms] settlement store failed for auction_id=${auctionId}:`, err.message));

    // Buyer-Centric Global Pickup Scheduling: generate the consolidated per-buyer pickup
    // plan now that all winners are known (before payment). Best-effort, post-commit —
    // no-ops gracefully if the auction has no pickup window. Enqueues PICKUP_SCHEDULED.
    require('./pickupPlanService').generatePlanAtClose(auctionId)
      .then(r => console.log(`[pickup] plan at close for auction_id=${auctionId}: ${JSON.stringify(r)}`))
      .catch(err => console.error(`[pickup] plan generation failed for auction_id=${auctionId}:`, err.message));

    // Design C flag gate: when COMBINED_INVOICING_ENABLED is OFF (production default),
    // the proven per-lot path below runs EXACTLY as before — immediate seller
    // operational close email + per-lot unpaid-invoice issuance/email. When ON, the
    // combined per-buyer path runs INSTEAD: one combined header + one off-session
    // charge per buyer, and the seller closeout is HELD (sent later by the worker's
    // runSellerCloseoutScan), NOT sent immediately here.
    if (!combinedInvoicingEnabled(process.env)) {
      // ── Per-lot path (UNCHANGED — byte-for-byte the pre-Design-C behavior) ──

      // Fire-and-forget: operational close email to seller (NOT the final payout/stat report).
      // Sends auction total, buyer list, and unpaid item warnings.
      // Email failures must never surface to the caller — auction close is already committed.
      require('./operationalCloseEmailService').sendOperationalCloseEmail(auctionId)
        .catch(err => console.error(`[email] operational close email failed for auction_id=${auctionId}:`, err.message));

      // Phase 2C (POST-COMMIT, best-effort): ensure every winner has an invoice by
      // creating an unpaid 'issued' invoice per winning lot, then emailing it (payment
      // required before pickup). Decoupled from the close transaction so an invoice/email
      // problem can NEVER roll back the close. Idempotent (ON CONFLICT DO NOTHING): if the
      // buyer already paid in the meantime, the conflict is a no-op and no email is sent.
      // Invoice generation only — no charge, no payment row, no capture change.
      //
      // If this best-effort step fails or is interrupted after COMMIT, the same idempotent
      // generation can be re-run by an admin via POST /api/admin/auctions/:id/issue-invoices
      // (the repair path) — both call invoiceService.issueInvoicesForAuctionWinners.
      require('./invoiceService').issueInvoicesForAuctionWinners(auctionId)
        .then(({ createdIds }) => {
          const receiptService = require('./receiptService');
          for (const id of createdIds) {
            receiptService.sendUnpaidInvoiceEmail(id)
              .catch(err => console.error('[invoice-email] unpaid send failed', id, err.message));
          }
        })
        .catch(err => console.error(`[invoice] issued-invoice generation failed for auction_id=${auctionId}:`, err.message));
    } else {
      // ── Combined per-buyer path (Design C) — fire-and-forget, NEVER throws out of close ──
      // Issue one combined header per winning buyer, attempt one off-session charge each,
      // and route the outcome: settle+receipt / payment_required+Reminder#1 (+ enqueue #2/#3)
      // / leave pending (webhook settles) / skip in-progress. The immediate seller closeout
      // is deliberately HELD — the worker's runSellerCloseoutScan sends it once all buyers
      // have paid OR 24h post-close. Wrapped so any failure only logs.
      (async () => {
        const combinedInvoiceService = require('./combinedInvoiceService');
        const paymentService = require('./paymentService');
        const combinedReceiptService = require('./combinedReceiptService');

        // Reminder anchor: the combined headers' closed_at is stamped now() at issue,
        // so anchoring the +12h/+24h schedule to now is equivalent to the header value.
        const closedAt = new Date();
        const [plus12h, plus24h] = combinedInvoiceService.reminderSchedule(closedAt);

        // Create the per-lot 'issued' invoices too (idempotent), but WITHOUT the per-lot
        // email — the combined package is the buyer's single email. These remain as the
        // admin-view + pickup-packet artifacts and are flipped to paid by settleCombined.
        await require('./invoiceService').issueInvoicesForAuctionWinners(auctionId)
          .catch(err => console.error(`[combined] per-lot invoice issuance failed for auction_id=${auctionId}:`, err.message));

        const issued = await combinedInvoiceService.issueForAuction(auctionId);
        console.log(`[combined] issued ${issued.length} combined invoice(s) for auction_id=${auctionId}`);

        // payment_required + Reminder #1 now, and Reminder #2 (+12h) / Final notice #3 (+24h) enqueued with
        // future next_attempt_at (already honored by the worker's claim query; it self-skips if paid by then).
        const routePaymentRequired = async (combinedInvoiceId, buyerUserId, reason) => {
          await combinedInvoiceService.markFailed(combinedInvoiceId, reason);
          await combinedReceiptService.sendPaymentRequired(combinedInvoiceId, 1); // Reminder #1 (immediate)
          await db.query(
            `INSERT INTO notifications_queue (user_id, type, payload, next_attempt_at)
             VALUES ($1, 'PAYMENT_REMINDER', jsonb_build_object('combined_invoice_id', $2::text, 'n', 2), $3),
                    ($1, 'PAYMENT_REMINDER', jsonb_build_object('combined_invoice_id', $2::text, 'n', 3), $4)`,
            [buyerUserId, combinedInvoiceId, plus12h, plus24h]
          );
        };

        for (const { combinedInvoiceId, buyerUserId, totalCents } of issued) {
          try {
            const r = await paymentService.chargeCombinedOffSession({
              auctionId, buyerUserId, combinedInvoiceId,
              amountCents: totalCents, idempotencyKey: 'combined:' + combinedInvoiceId,
            });

            if (r.status === 'succeeded') {
              // Send the success package only if THIS settle flipped it to paid, so the
              // email is sent exactly once (the webhook may also fire and settle-first).
              const s = await combinedInvoiceService.settleCombined(combinedInvoiceId, r.intentId, r.paymentId);
              if (s && s.settled) await combinedReceiptService.sendSuccessPackage(combinedInvoiceId);
            } else if (r.skipped || r.status === 'failed') {
              await routePaymentRequired(combinedInvoiceId, buyerUserId, r.reason || r.skipped);
            } else if (r.status === 'pending') {
              // requires_action / processing — leave the header; the webhook settles it
              // (payment_intent.succeeded) and sends the success package on arrival.
            } else if (r.status === 'tax_hold') {
              // Held by the sales tax safeguard (services/tax/taxPolicy): no charge and no payment request. The tax
              // administrator has been alerted; the invoice stays open and is paid once the configuration is completed.
            } else if (r.status === 'location_missing') {
              // The auction's pickup address is incomplete, so tax cannot be calculated. Not the buyer's problem:
              // no charge and no payment request. paymentService has already audited it and told the admin what
              // is missing (once per auction).
            } else if (r.status === 'test_record') {
              // Pre-launch test auction (mig 176): never charged, and the buyer is never asked to pay.
            } else if (r.status === 'uncertain') {
              // The provider could not be reached: the charge may have been made. No email now; the
              // combined-charge reconciler resolves it (settles, or routes to payment_required) within minutes.
            } else if (r.inProgress) {
              // A combined charge is already in flight for this buyer — skip.
            }
          } catch (perBuyerErr) {
            console.error(`[combined] per-buyer charge failed for combined_invoice_id=${combinedInvoiceId}:`, perBuyerErr.message);
            // Never leave the buyer without a way to pay: unless a charge for this invoice is already paid or
            // in flight (a PaymentIntent is attached), route it to payment_required like a decline.
            try {
              const inFlight = (await db.query(
                `SELECT 1 FROM payments
                  WHERE auction_id = $1 AND buyer_user_id = $2 AND lot_id IS NULL
                    AND (status IN ('paid', 'refunded', 'partially_refunded')
                         OR (status = 'pending' AND payment_intent_id IS NOT NULL))
                  LIMIT 1`, [auctionId, buyerUserId])).rowCount > 0;
              if (!inFlight && await combinedInvoiceService.stillUnpaid(combinedInvoiceId)) {
                await routePaymentRequired(combinedInvoiceId, buyerUserId, 'charge_error');
              }
            } catch (routeErr) {
              console.error(`[combined] payment_required fallback failed for combined_invoice_id=${combinedInvoiceId}:`, routeErr.message);
            }
          }
        }
        // Seller closeout is HELD — no immediate seller email in the combined branch.
      })().catch(err => console.error(`[combined] combined invoicing failed for auction_id=${auctionId}:`, err.message));
    }

    return {
      auction_id: auctionId,
      lots_closed: results.length,
      results
    };
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

// ── Professional Seller auction auto-publish (owner governance change) ─────────
// Individual/Private sellers keep the submission → Admin-review workflow. A VERIFIED + ACTIVE + ELIGIBLE
// Professional Seller may publish their own qualifying auction directly (no routine Admin approval), while
// Advantage.Bid retains full post-publication moderation. Eligibility is decided SERVER-SIDE from the
// authenticated user + authoritative seller/profile records — never a client-supplied field.
async function professionalAutoPublishEligibility(auctionId, userId) {
  const row = (await db.query(
    `SELECT a.state, sp.id AS seller_profile_id, sp.user_id AS owner_id, sp.seller_type,
            COALESCE(u.is_active, true) AS is_active
       FROM auctions a
       JOIN seller_profiles sp ON sp.id = a.seller_id
       JOIN users u ON u.id = sp.user_id
      WHERE a.id = $1`, [auctionId])).rows[0];
  if (!row) return { eligible: false, reason: 'not_found', ownerId: null };
  const owns = String(row.owner_id) === String(userId);
  if (!owns) return { eligible: false, reason: 'not_owner', ownerId: row.owner_id, sellerProfileId: row.seller_profile_id, state: row.state };
  if (!isProfessional(row.seller_type)) return { eligible: false, reason: 'not_professional', ownerId: row.owner_id, sellerProfileId: row.seller_profile_id, state: row.state };
  if (row.is_active === false) return { eligible: false, reason: 'inactive', ownerId: row.owner_id, sellerProfileId: row.seller_profile_id, state: row.state };
  // Verified/active = the SAME publication gate used everywhere is not blocking (business verification done).
  const gate = await verificationService.publicationGate(row.seller_profile_id);
  if (gate.blocked) return { eligible: false, reason: 'verification_required', ownerId: row.owner_id, sellerProfileId: row.seller_profile_id, state: row.state };
  return { eligible: true, reason: 'ok', ownerId: row.owner_id, sellerProfileId: row.seller_profile_id, state: row.state };
}

// The authoritative seller SUBMIT action. Ownership is verified server-side (tenant isolation). For an
// eligible Professional Seller it PUBLISHES via the single publishAuction authority (which enforces
// publicationGate + start_time + lots), then fires the informational owner SMS — NO AUCTION_SUBMITTED.
// Everyone else takes the existing submit → Admin-review path (updateAuction fires AUCTION_SUBMITTED).
async function sellerSubmitAuction(auctionId, userId) {
  const elig = await professionalAutoPublishEligibility(auctionId, userId);
  if (elig.reason === 'not_found') { const e = new Error('Auction not found'); e.status = 404; e.code = 'NOT_FOUND'; throw e; }
  if (elig.reason === 'not_owner') { const e = new Error('You do not have access to this auction.'); e.status = 403; e.code = 'FORBIDDEN'; throw e; }
  // A Professional seller chooses the buyer's premium BEFORE the single-use submission (auto-publish or review).
  await assertProfessionalPremiumChosen(auctionId);

  if (elig.eligible) {
    // draft → published (publishAuction validates gate/start_time/lots and throws actionable codes; a retry
    // on an already-published auction throws 'already published' BEFORE the SMS, so the alert fires once).
    const auction = await publishAuction(auctionId, userId);
    ownerAlertService.notifyOwnerProfessionalAuctionPublished(auctionId).catch(() => {});
    // Compliance decision-support scan — best-effort, NON-BLOCKING; never delays/fails publication.
    require('./complianceService').scanAuctionSafe(auctionId);
    return { auto_published: true, auction };
  }
  // Ineligible professional or Individual/Private → existing submit-for-review path (AUCTION_SUBMITTED SMS
  // fires from updateAuction). Individuals never reach the auto-publish branch above.
  // Final submission is single-use, so the pickup address is checked BEFORE the seller loses edit rights.
  assertPickupLocationComplete((await db.query(
    'SELECT street_address, city, address_state, zip FROM auctions WHERE id = $1', [auctionId])).rows[0]);
  const auction = await updateAuction(auctionId, userId, { state: 'submitted' }, 'seller');
  require('./complianceService').scanAuctionSafe(auctionId); // best-effort; supports the admin review queue
  return { auto_published: false, auction };
}

module.exports = {
  assertProfessionalPremiumBps,
  assertProfessionalPremiumChosen,
  createAuction,
  getSellerAuctions,
  getAuctionById,
  updateAuction,
  deleteAuction,
  assessAuctionDeletable,
  hardDeleteAuction,
  publishAuction,
  professionalAutoPublishEligibility,
  sellerSubmitAuction,
  MIN_LOTS_FOR_SUBMISSION,
  countValidLots,
  enforceMinimumLots,
  closeAuction,
  // Exported for unit-testing the Phase C override decision without a DB.
  enforceScheduleRule,
  assertPickupLocationComplete,
};
