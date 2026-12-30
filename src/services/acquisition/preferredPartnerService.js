'use strict';

/**
 * preferredPartnerService - the Preferred Business Partner pipeline on top of founding_partners (migrations 185, 234).
 *
 * Exclusivity (owner, 2026-12-30): the platform-fee exemption is individual and invitation-only. A record can be activated
 * (fee waived) or sent an invitation ONLY after the owner has approved THAT company with approveExemption(). Nothing else
 * qualifies a business: not registering, being a seller, being an existing prospect, a campaign, a location or a referral.
 * The default for every record is "not approved" and standard pricing. This service never changes a fee.
 */

const db = require('../../db');
const auditService = require('../auditService');

const STAGES = [
  ['prospect_identified', 'Prospect identified'], ['contacted', 'Contacted'], ['follow_up_required', 'Follow-up required'],
  ['interested', 'Interested'], ['invitation_approved', 'Invitation approved'], ['invitation_sent', 'Invitation sent'],
  ['account_claimed', 'Account claimed'], ['onboarding_completed', 'Onboarding completed'], ['first_event_published', 'First event published'],
  ['first_sale_completed', 'First completed sale'], ['actively_participating', 'Actively participating'], ['inactive_or_declined', 'Inactive or declined'],
];
const STAGE_KEYS = STAGES.map((s) => s[0]);
const NOTE_KINDS = ['note', 'call', 'email', 'research', 'decision'];
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const err = (status, code, message) => { const e = new Error(message); e.status = status; e.code = code; e.expose = true; return e; };
const text = (v, max) => { const s = String(v == null ? '' : v).trim(); return s ? s.slice(0, max) : null; };

async function load(id, runner = db) {
  const r = (await runner.query(`SELECT * FROM founding_partners WHERE id = $1`, [id])).rows[0];
  if (!r) throw err(404, 'NOT_FOUND', 'Record not found.');
  return r;
}

/** The owner approves THIS company for the fee exemption and for an invitation. Super Admin (the route enforces). */
async function approveExemption(id, { actorId, note } = {}) {
  if (!actorId) throw err(401, 'ACTOR_REQUIRED', 'An acting administrator is required.');
  const n = text(note, 500);
  if (!n || n.length < 5) throw err(400, 'NOTE_REQUIRED', 'Write why this business is approved (at least a short sentence).');
  const fp = await load(id);
  if (fp.status === 'ended') throw err(409, 'ENDED', 'This record has ended.');
  if (fp.exemption_approved_at) throw err(409, 'ALREADY_APPROVED', 'This business is already approved.');
  const row = (await db.query(
    `UPDATE founding_partners SET exemption_approved_at = now(), exemption_approved_by = $2, exemption_approval_note = $3, updated_at = now()
      WHERE id = $1 AND exemption_approved_at IS NULL RETURNING *`, [id, actorId, n])).rows[0];
  if (!row) throw err(409, 'ALREADY_APPROVED', 'This business is already approved.');
  await auditService.logEvent(db, { eventType: 'founding_partner.exemption_approved', entityType: 'founding_partner', entityId: id, actorId,
    metadata: { display_name: fp.display_name, market: fp.market } });
  return row;
}

/** Withdraw the approval. Refused while the fee waiver is applied: restore the fee first (a deliberate step). */
async function revokeExemption(id, { actorId, reason } = {}) {
  if (!actorId) throw err(401, 'ACTOR_REQUIRED', 'An acting administrator is required.');
  const fp = await load(id);
  if (fp.status === 'active' && fp.fee_applied_at && !fp.fee_restored_at) throw err(409, 'FEE_APPLIED', 'The fee waiver is applied. Restore the fee first, then withdraw the approval.');
  if (!fp.exemption_approved_at) throw err(409, 'NOT_APPROVED', 'This business is not approved.');
  const row = (await db.query(
    `UPDATE founding_partners SET exemption_approved_at = NULL, exemption_approved_by = NULL, exemption_approval_note = NULL, updated_at = now()
      WHERE id = $1 AND (status <> 'active' OR fee_restored_at IS NOT NULL) RETURNING *`, [id])).rows[0];
  if (!row) throw err(409, 'FEE_APPLIED', 'The fee waiver is applied. Restore the fee first.');
  await auditService.logEvent(db, { eventType: 'founding_partner.exemption_revoked', entityType: 'founding_partner', entityId: id, actorId,
    metadata: { reason: text(reason, 300) } });
  return row;
}

/** Pipeline fields. The stage 'invitation_approved' onward requires the individual approval. */
async function setPipeline(id, fields = {}, { actorId } = {}) {
  if (!actorId) throw err(401, 'ACTOR_REQUIRED', 'An acting administrator is required.');
  const fp = await load(id);
  const sets = []; const vals = [id]; const add = (col, v) => { vals.push(v); sets.push(`${col} = $${vals.length}`); };
  if ('pipeline_stage' in fields) {
    const st = String(fields.pipeline_stage || '');
    if (!STAGE_KEYS.includes(st)) throw err(400, 'INVALID_STAGE', 'Unknown stage.');
    if (STAGE_KEYS.indexOf(st) >= STAGE_KEYS.indexOf('invitation_approved') && st !== 'inactive_or_declined' && !fp.exemption_approved_at) {
      throw err(409, 'APPROVAL_REQUIRED', 'Approve this business individually before moving it to an invitation stage.');
    }
    add('pipeline_stage', st);
  }
  if ('follow_up_date' in fields) {
    const d = fields.follow_up_date ? String(fields.follow_up_date).slice(0, 10) : null;
    if (d && !DATE_RE.test(d)) throw err(400, 'INVALID_DATE', 'Follow-up date must be YYYY-MM-DD.');
    add('follow_up_date', d);
  }
  if ('seller_category' in fields) add('seller_category', text(fields.seller_category, 80));
  if ('territory' in fields) add('territory', text(fields.territory, 200));
  if ('assigned_offer' in fields) add('assigned_offer', text(fields.assigned_offer, 120));
  if (!sets.length) throw err(400, 'NOTHING_TO_UPDATE', 'No pipeline field given.');
  sets.push('last_activity_at = now()', 'updated_at = now()');
  const row = (await db.query(`UPDATE founding_partners SET ${sets.join(', ')} WHERE id = $1 RETURNING *`, vals)).rows[0];
  await auditService.logEvent(db, { eventType: 'founding_partner.pipeline_updated', entityType: 'founding_partner', entityId: id, actorId,
    metadata: { fields: Object.keys(fields) } });
  return row;
}

async function addNote(id, { actorId, kind = 'note', body, outcome = null, followUpDate = null } = {}) {
  if (!actorId) throw err(401, 'ACTOR_REQUIRED', 'An acting administrator is required.');
  await load(id);
  const k = NOTE_KINDS.includes(kind) ? kind : 'note';
  const b = text(body, 4000);
  if (!b || b.length < 2) throw err(400, 'NOTE_REQUIRED', 'Write the note.');
  const d = followUpDate ? String(followUpDate).slice(0, 10) : null;
  if (d && !DATE_RE.test(d)) throw err(400, 'INVALID_DATE', 'Follow-up date must be YYYY-MM-DD.');
  const row = (await db.query(
    `INSERT INTO founding_partner_notes (founding_partner_id, author_user_id, kind, outcome, body, follow_up_date) VALUES ($1,$2,$3,$4,$5,$6) RETURNING *`,
    [id, actorId, k, text(outcome, 120), b, d])).rows[0];
  await db.query(`UPDATE founding_partners SET last_activity_at = now(), follow_up_date = COALESCE($2::date, follow_up_date), updated_at = now() WHERE id = $1`, [id, d]);
  await auditService.logEvent(db, { eventType: 'founding_partner.note_added', entityType: 'founding_partner', entityId: id, actorId, metadata: { kind: k } });
  return row;
}

async function listNotes(id, { limit = 100 } = {}) {
  return (await db.query(
    `SELECT n.id, n.kind, n.outcome, n.body, n.follow_up_date, n.created_at, u.full_name AS author
       FROM founding_partner_notes n LEFT JOIN users u ON u.id = n.author_user_id
      WHERE n.founding_partner_id = $1 ORDER BY n.created_at DESC LIMIT $2`, [id, Math.min(Math.max(Number(limit) || 100, 1), 500)])).rows;
}

/** Read-only activity summary from existing tables. Unknown stays unknown (null), never zero. */
async function activity(id) {
  const fp = await load(id);
  const out = { seller_profile_id: fp.seller_profile_id || null, invitation: fp.seller_profile_id ? 'accepted' : 'none_or_pending', account_claimed: !!fp.seller_profile_id,
    verification: null, published_auctions: null, completed_payments: null, last_activity_at: fp.last_activity_at || null };
  if (fp.seller_profile_id) {
    out.published_auctions = (await db.query(`SELECT count(*)::int n FROM auctions WHERE founding_partner_id = $1 AND state IN ('published','active','closed')`, [id])
      .catch(() => ({ rows: [{ n: null }] }))).rows[0].n;
  }
  return out;
}

module.exports = { STAGES, STAGE_KEYS, NOTE_KINDS, approveExemption, revokeExemption, setPipeline, addNote, listNotes, activity };
