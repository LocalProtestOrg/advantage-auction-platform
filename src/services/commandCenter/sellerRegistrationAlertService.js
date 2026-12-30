'use strict';

/**
 * Immediate owner alert for a genuine new seller account, by text and by email.
 *
 *   When     only AFTER the account or the seller-role activation has been committed. Callers invoke
 *            `notifySellerRegistered` after COMMIT and never wait on it; it never throws, so a delivery problem can
 *            never prevent or undo an account creation.
 *   Who      the owner's existing verified destinations (ownerReviewDigestService.resolveDestinations): the owner
 *            notice emails (owner.notify_emails) and the platform owner's VERIFIED phone. Nothing is hardcoded.
 *   Controls platform_config key command_center.seller_alerts { sms_enabled, email_enabled }, independent, edited in
 *            Admin. Both default to ON because the owner asked for immediate alerts.
 *   Dedupe   one row per event in cc_seller_registration_alerts (unique key per seller registration, or per seller and
 *            type for a new capability), so a retry or a repeated call never sends a second alert to the same channel.
 *   Retry    a failed channel is retried by `retryFailed` (worker tick), at most MAX_ATTEMPTS times.
 *   Excluded demo, validation, test, staff and admin accounts are recorded as skipped and never alert.
 *   Privacy  the text names no individual: a business name for professionals, "Individual seller" otherwise. The
 *            email adds the account's display name and city/state for the owner. The row stores no phone, address or
 *            message text, only statuses.
 */

const db = require('../../db');
const { writeAuditLog } = require('../../lib/auditLog');
const rules = require('./countingRules');
const { PROFESSIONAL_SELLER_TYPES } = require('../../constants/sellerTypes');

const CONFIG_KEY = 'command_center.seller_alerts';
const MAX_ATTEMPTS = 3;
const BASE = () => (process.env.APP_BASE_URL || 'https://bid.advantage.bid').replace(/\/+$/, '');

const TYPE_LABELS = {
  private: 'Individual seller', business: 'Individual seller', other: 'Individual seller',
  auction_house: 'Auction house', estate_sale_company: 'Estate sale company', professional_liquidator: 'Professional liquidator',
  retail_gallery_studio: 'Retailer, gallery or artist',
};
const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const clean = (s, max = 80) => String(s == null ? '' : s).replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/[–—―]/g, '-').replace(/\s+/g, ' ').trim().slice(0, max);

async function getPrefs(runner = db) {
  try {
    const r = (await runner.query(`SELECT value FROM platform_config WHERE key = $1`, [CONFIG_KEY])).rows[0];
    const v = r && r.value && typeof r.value === 'object' ? r.value : {};
    return { sms_enabled: v.sms_enabled !== false, email_enabled: v.email_enabled !== false };
  } catch (_) { return { sms_enabled: true, email_enabled: true }; }
}

async function setPrefs({ sms_enabled, email_enabled, userId = null }, runner = db) {
  const cur = await getPrefs(runner);
  const next = { sms_enabled: typeof sms_enabled === 'boolean' ? sms_enabled : cur.sms_enabled, email_enabled: typeof email_enabled === 'boolean' ? email_enabled : cur.email_enabled };
  await runner.query(
    `INSERT INTO platform_config (key, value, category, description) VALUES ($1, $2::jsonb, 'command_center', 'Owner alerts for new seller registrations: independent SMS and email switches')
     ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()`, [CONFIG_KEY, JSON.stringify(next)]);
  await writeAuditLog({ event_type: 'command_center.seller_alert_prefs_changed', entity_type: 'platform_config', entity_id: userId || '00000000-0000-0000-0000-000000000000', actor_id: userId, metadata: next }).catch(() => {});
  return next;
}

/** What the alert says. Pure. `ctx` carries already-read, sanitized facts. */
function compose(ctx, { test = false } = {}) {
  const label = TYPE_LABELS[ctx.seller_type] || 'Seller';
  const isPro = PROFESSIONAL_SELLER_TYPES.includes(ctx.seller_type);
  const where = [clean(ctx.city, 40), clean(ctx.state, 12)].filter(Boolean).join(', ');
  const link = BASE() + '/admin/member.html?id=' + encodeURIComponent(ctx.user_id || '');
  const when = ctx.created_at ? new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', dateStyle: 'medium', timeStyle: 'short' }).format(new Date(ctx.created_at)) + ' ET' : '';
  const src = [clean(ctx.source, 30), clean(ctx.campaign, 40)].filter(Boolean).join(' / ');
  const tag = test ? 'TEST ' : '';
  const verb = ctx.trigger === 'capability_added' ? 'now selling' : 'new seller';
  const who = isPro && ctx.business_name ? `${label}: ${clean(ctx.business_name, 40)}` : label;
  const smsParts = [`Advantage.Bid ${tag}${verb}: ${who}`, where, src ? `via ${src}` : '', link].filter(Boolean);
  const sms = smsParts.join('. ').replace(/\.\s+(https?:)/, '.\n$1');
  const lines = [
    ['Category', label], ['Seller or business', clean(ctx.business_name || ctx.display_name, 80) || 'Not provided'], ['Location', where || 'Not provided'],
    ['Registered', when || 'Not recorded'], ['Acquisition source', clean(ctx.source, 60) || 'Not recorded (direct, or before tracking)'],
    ['Campaign', clean(ctx.campaign, 80) || 'Not recorded'], ['Reason for this alert', ctx.trigger === 'capability_added' ? 'An existing account gained seller capability' : ctx.trigger === 'admin_created' ? 'Seller account created by an administrator' : 'New seller account created'],
  ];
  const subject = `Advantage.Bid ${tag}${verb}: ${label}${where ? ' in ' + where : ''}`;
  const text = lines.map(([k, v]) => `${k}: ${v}`).join('\n') + `\n\nOpen the account (administrator sign-in required):\n${link}\n\nThis is an information notice. Nothing waits for a reply.\nAdvantage.Bid`;
  const html = `<!doctype html><html><body style="font-family:system-ui,-apple-system,'Segoe UI',Roboto,sans-serif;color:#111;max-width:600px;margin:0 auto;padding:16px">
<h2 style="font-size:17px;margin:0 0 12px">${esc(subject)}</h2>
<table style="border-collapse:collapse;font-size:14px">${lines.map(([k, v]) => `<tr><td style="padding:4px 14px 4px 0;color:#64748b">${esc(k)}</td><td style="padding:4px 0">${esc(v)}</td></tr>`).join('')}</table>
<p style="margin:16px 0"><a href="${esc(link)}" style="display:inline-block;background:#0f2038;color:#fff;text-decoration:none;font-weight:700;padding:10px 16px;border-radius:8px">Open the account</a></p>
<p style="margin:0;font-size:12px;color:#64748b">Administrator sign-in required. This is an information notice; nothing waits for a reply.</p></body></html>`;
  return { sms, subject, text, html };
}

/** Facts about the seller for the message. Reads only what the message needs. */
async function loadContext(sellerProfileId, runner = db) {
  const r = (await runner.query(
    `SELECT sp.id, sp.user_id, sp.seller_type, sp.display_name, sp.is_demo AS sp_demo, sp.created_at,
            u.email, u.role, u.staff_role, u.is_demo AS u_demo, u.created_at AS user_created_at,
            o.name AS org_name, o.city AS org_city, o.state AS org_state,
            sp.default_pickup_city, sp.default_pickup_state,
            t.utm_source, t.utm_campaign, t.channel
       FROM seller_profiles sp
       JOIN users u ON u.id = sp.user_id
       LEFT JOIN organizations o ON o.linked_seller_profile_id = sp.id
       LEFT JOIN marketing_attribution_profiles ap ON ap.user_id = sp.user_id
       LEFT JOIN marketing_attribution_touches t ON t.id = ap.first_touch_id
      WHERE sp.id = $1 LIMIT 1`, [sellerProfileId])).rows[0];
  if (!r) return null;
  const isPro = PROFESSIONAL_SELLER_TYPES.includes(r.seller_type);
  return {
    seller_profile_id: r.id, user_id: r.user_id, seller_type: r.seller_type, display_name: r.display_name, business_name: isPro ? (r.org_name || r.display_name) : null,
    city: r.org_city || r.default_pickup_city || '', state: r.org_state || r.default_pickup_state || '', created_at: r.created_at,
    source: r.utm_source || r.channel || '', campaign: r.utm_campaign || '',
    nonproduction: r.sp_demo === true || rules.isNonProductionUser({ is_demo: r.u_demo, role: r.role, staff_role: r.staff_role, email: r.email }),
  };
}

async function destinations(deps) {
  const digest = (deps && deps.digest) || require('../ownerReviewDigestService');
  return digest.resolveDestinations({ runner: (deps && deps.runner) || db });
}

async function deliver(channel, ctx, dest, deps, opts = {}) {
  const msg = compose(ctx, opts);
  if (channel === 'sms') {
    if (!dest.sms.length) return { status: 'skipped', error: dest.sms_problem || 'no verified owner phone' };
    const sms = (deps && deps.smsService) || require('../smsService');
    if (!sms.isConfigured()) return { status: 'failed', error: 'text provider not configured' };
    let sent = 0; let lastErr = null;
    for (const d of dest.sms) { try { await sms.sendSMS({ to: d.to, message: msg.sms }); sent++; } catch (e) { lastErr = clean((e && e.message) || 'send failed', 160); } }
    return sent ? { status: 'sent' } : { status: 'failed', error: lastErr || 'send failed' };
  }
  if (!dest.email.length) return { status: 'skipped', error: dest.email_problem || 'no owner email configured' };
  const mail = (deps && deps.emailService) || require('../emailService');
  let sent = 0; let lastErr = null;
  for (const d of dest.email) {
    try { const r = await mail.sendEmail({ to: d.to, subject: msg.subject, text: msg.text, html: msg.html }); if (r && r.skipped) lastErr = 'email transport not configured'; else sent++; }
    catch (e) { lastErr = clean((e && e.message) || 'send failed', 160); }
  }
  return sent ? { status: 'sent' } : { status: 'failed', error: lastErr || 'send failed' };
}

/** Send whatever is still owed for one alert row (pending or failed channels). Returns the updated statuses. */
async function sendOwed(row, ctx, prefs, deps) {
  const runner = (deps && deps.runner) || db;
  const dest = await destinations(deps);
  const out = { sms_status: row.sms_status, email_status: row.email_status, last_error: row.last_error };
  const opts = { test: row.trigger === 'test' };
  for (const channel of ['sms', 'email']) {
    const col = channel + '_status'; const attemptsCol = channel + '_attempts';
    const owed = row[col] === 'pending' || (row[col] === 'failed' && row[attemptsCol] < MAX_ATTEMPTS);
    if (!owed) continue;
    if (!prefs[channel + '_enabled']) {
      out[col] = 'disabled';
      await runner.query(`UPDATE cc_seller_registration_alerts SET ${col} = 'disabled', updated_at = now() WHERE id = $1`, [row.id]);
      continue;
    }
    const r = await deliver(channel, ctx, dest, deps, opts);
    out[col] = r.status; if (r.error) out.last_error = r.error;
    await runner.query(
      `UPDATE cc_seller_registration_alerts SET ${col} = $2, ${attemptsCol} = ${attemptsCol} + 1, ${channel}_sent_at = CASE WHEN $2 = 'sent' THEN now() ELSE ${channel}_sent_at END, last_error = $3, updated_at = now() WHERE id = $1`,
      [row.id, r.status, r.error || null]);
  }
  return out;
}

/**
 * Entry point. `trigger`: 'registered' (a new seller profile), 'capability_added' (an existing account became a seller of
 * a new kind), 'admin_created'. Never throws. Returns a small result for tests and logs.
 */
async function notifySellerRegistered({ sellerProfileId, trigger = 'registered', deps = null } = {}) {
  const runner = (deps && deps.runner) || db;
  try {
    if (!sellerProfileId) return { ok: false, reason: 'no_seller' };
    const ctx = await loadContext(sellerProfileId, runner);
    if (!ctx) return { ok: false, reason: 'seller_not_found' };
    const key = trigger === 'capability_added' ? `capability:${sellerProfileId}:${ctx.seller_type}` : `registered:${sellerProfileId}`;
    const prefs = await getPrefs(runner);
    const skipAll = ctx.nonproduction;
    const ins = await runner.query(
      `INSERT INTO cc_seller_registration_alerts (dedup_key, seller_profile_id, user_id, trigger, seller_type, sms_status, email_status, last_error)
       VALUES ($1,$2,$3,$4,$5,$6,$6,$7) ON CONFLICT (dedup_key) DO NOTHING RETURNING *`,
      [key, sellerProfileId, ctx.user_id, trigger, ctx.seller_type, skipAll ? 'skipped' : 'pending', skipAll ? 'non-production account' : null]);
    if (!ins.rows[0]) return { ok: true, duplicate: true };   // already handled; a retry sweep covers any failed channel
    if (skipAll) return { ok: true, skipped: 'non_production' };
    const out = await sendOwed(ins.rows[0], ctx, prefs, deps);
    await writeAuditLog({ event_type: 'command_center.seller_registration_alert', entity_type: 'seller_profile', entity_id: sellerProfileId, actor_id: null,
      metadata: { trigger, seller_type: ctx.seller_type, sms: out.sms_status, email: out.email_status } }).catch(() => {});
    return { ok: true, ...out };
  } catch (e) {
    console.error('[seller-alert] failed (account creation is unaffected):', clean(e && e.message, 160));
    return { ok: false, reason: 'error', error: clean(e && e.message, 160) };
  }
}

/** Fire and forget helper for route code: run after COMMIT, never awaited by the response. */
// A short pause lets the request's own writes (registration conversions, attribution) finish first, so this extra
// work never competes with them for the database connection. An owner notice a few seconds later loses nothing.
const ALERT_DELAY_MS = 2500;
function notifyAfterCommit(args) { const t = setTimeout(() => { notifySellerRegistered(args).catch(() => {}); }, ALERT_DELAY_MS); if (t.unref) t.unref(); }

/** Retry channels that failed or never completed. Safe to call every few minutes. */
async function retryFailed({ limit = 20, deps = null } = {}) {
  const runner = (deps && deps.runner) || db;
  const rows = (await runner.query(
    `SELECT * FROM cc_seller_registration_alerts
      WHERE trigger <> 'test' AND ((sms_status IN ('failed','pending') AND sms_attempts < $1) OR (email_status IN ('failed','pending') AND email_attempts < $1))
        AND updated_at < now() - interval '2 minutes' AND created_at > now() - interval '2 days' ORDER BY created_at LIMIT $2`, [MAX_ATTEMPTS, limit])).rows;
  const prefs = await getPrefs(runner); let retried = 0;
  for (const row of rows) {
    const ctx = await loadContext(row.seller_profile_id, runner);
    if (!ctx || ctx.nonproduction) continue;
    await sendOwed(row, ctx, prefs, deps); retried++;
  }
  return { retried };
}

/** Owner-authorized test: a clearly labelled sample alert through the real channels. Creates no seller. */
async function sendTest({ userId, deps = null } = {}) {
  const runner = (deps && deps.runner) || db;
  const prefs = await getPrefs(runner);
  const key = `test:${userId || 'admin'}:${Date.now()}`;
  const ins = (await runner.query(
    `INSERT INTO cc_seller_registration_alerts (dedup_key, seller_profile_id, user_id, trigger, seller_type, sms_status, email_status)
     VALUES ($1,'00000000-0000-0000-0000-000000000000',$2,'test','estate_sale_company','pending','pending') RETURNING *`, [key, userId || null])).rows[0];
  const ctx = { seller_profile_id: null, user_id: userId || '', seller_type: 'estate_sale_company', business_name: 'Sample Estate Sales (test)', display_name: 'Sample', city: 'Newark', state: 'NJ', created_at: new Date(), source: 'test', campaign: 'command_center_test', trigger: 'test' };
  const out = await sendOwed(ins, ctx, prefs, deps);
  await writeAuditLog({ event_type: 'command_center.seller_alert_test', entity_type: 'owner_alert', entity_id: userId || '00000000-0000-0000-0000-000000000000', actor_id: userId || null, metadata: { sms: out.sms_status, email: out.email_status } }).catch(() => {});
  return { sms: out.sms_status, email: out.email_status, error: out.last_error || null };
}

async function status({ runner = db, deps = null } = {}) {
  const prefs = await getPrefs(runner);
  let dest = null; try { const d = await destinations(deps); const digest = require('../ownerReviewDigestService'); dest = digest.publicDestinations(d); } catch (e) { dest = { error: 'Destinations could not be read.' }; }
  const recent = (await runner.query(
    `SELECT trigger, seller_type, sms_status, email_status, sms_attempts, email_attempts, last_error, created_at FROM cc_seller_registration_alerts ORDER BY created_at DESC LIMIT 15`)).rows;
  const counts = (await runner.query(`SELECT count(*)::int AS total, count(*) FILTER (WHERE sms_status = 'failed' OR email_status = 'failed')::int AS failed FROM cc_seller_registration_alerts WHERE created_at > now() - interval '30 days' AND trigger <> 'test'`)).rows[0];
  return { prefs, destinations: dest, recent, last_30_days: counts, max_attempts: MAX_ATTEMPTS };
}

module.exports = { notifySellerRegistered, notifyAfterCommit, retryFailed, sendTest, getPrefs, setPrefs, status, compose, loadContext, CONFIG_KEY, MAX_ATTEMPTS };
