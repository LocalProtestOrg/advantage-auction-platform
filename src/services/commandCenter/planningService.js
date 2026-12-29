'use strict';

/**
 * Campaign, asset, budget and content-calendar records.
 *
 * These are PLANNING records the owner keeps. Nothing here spends money, creates or edits an ad at any provider, or
 * publishes to a social platform. "Approve" on a calendar entry records the owner's approval only; publishing stays in the
 * existing social publishing system, which has its own authorization. Budget lines are plans and limits that raise owner
 * alerts; they cannot buy anything.
 */

const db = require('../../db');
const periods = require('./periods');

const CATEGORIES = ['estate_sale_companies', 'auction_houses', 'storefront_sellers_artists', 'individual_sellers', 'buyer_acquisition', 'retargeting', 'general_brand_awareness'];
const CAMPAIGN_STATUS = ['draft', 'planned', 'active', 'paused', 'completed', 'cancelled'];
const ASSET_KINDS = ['video', 'image_ad', 'social_graphic', 'ad_copy', 'email_copy', 'landing_page', 'offer'];
const PLATFORMS = ['total', 'meta', 'instagram', 'google_ads', 'tiktok', 'chatgpt_ads', 'email', 'organic_social', 'outreach', 'referral', 'other'];
const CAL_PLATFORMS = ['facebook', 'instagram', 'tiktok', 'linkedin', 'youtube', 'other'];
const CAL_STATUS = ['draft', 'proposed', 'approved', 'scheduled', 'published', 'failed', 'cancelled'];

const bad = (m) => { const e = new Error(m); e.status = 400; return e; };
const text = (v, max, req = false, name = 'Field') => { const s = String(v == null ? '' : v).trim().slice(0, max); if (req && !s) throw bad(`${name} is required.`); return s || null; };
const cents = (v, name) => { if (v == null || v === '') return 0; const n = Number(v); if (!Number.isInteger(n) || n < 0) throw bad(`${name} must be a whole number of cents, zero or more.`); return n; };
const oneOf = (v, list, name) => { if (!list.includes(v)) throw bad(`${name} must be one of: ${list.join(', ')}.`); return v; };
const day = (v, name) => { if (v == null || v === '') return null; if (!/^\d{4}-\d{2}-\d{2}$/.test(String(v))) throw bad(`${name} must be YYYY-MM-DD.`); return String(v); };
const isoOrNull = (v, name) => { if (v == null || v === '') return null; const d = new Date(v); if (isNaN(d)) throw bad(`${name} is not a valid date and time.`); return d.toISOString(); };
const uuidOrNull = (v) => (v && /^[0-9a-f-]{36}$/i.test(String(v)) ? String(v) : null);
const monthOf = (v) => { const m = String(v || ''); if (!/^\d{4}-\d{2}-01$/.test(m)) throw bad('Month must be the first day of a month (YYYY-MM-01).'); return m; };

// ── campaigns ──
function campaignFields(b) {
  return [text(b.name, 140, true, 'Name'), oneOf(b.category, CATEGORIES, 'Category'), text(b.objective, 400), text(b.target_industry, 120), text(b.target_audience, 300), text(b.geography, 200), text(b.channel, 80), text(b.landing_page, 300),
    text(b.utm_campaign, 100), text(b.offer, 300), day(b.start_date, 'Start date'), day(b.end_date, 'End date'), cents(b.budget_cents, 'Budget'), cents(b.actual_spend_cents, 'Actual spend'), oneOf(b.status || 'draft', CAMPAIGN_STATUS, 'Status'), text(b.notes, 1000)];
}
const CAMPAIGN_COLS = 'name, category, objective, target_industry, target_audience, geography, channel, landing_page, utm_campaign, offer, start_date, end_date, budget_cents, actual_spend_cents, status, notes';
async function createCampaign(b, userId, runner = db) {
  const v = campaignFields(b);
  return (await runner.query(`INSERT INTO cc_campaigns (${CAMPAIGN_COLS}, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17) RETURNING *`, [...v, userId || null])).rows[0];
}
async function updateCampaign(id, b, runner = db) {
  const v = campaignFields(b);
  const sets = CAMPAIGN_COLS.split(', ').map((c, i) => `${c} = $${i + 2}`).join(', ');
  return (await runner.query(`UPDATE cc_campaigns SET ${sets}, updated_at = now() WHERE id = $1 RETURNING *`, [id, ...v])).rows[0] || null;
}
async function listCampaigns(runner = db) {
  return (await runner.query(`SELECT c.*, COALESCE((SELECT json_agg(json_build_object('id', a.id, 'title', a.title, 'kind', a.kind)) FROM cc_campaign_assets ca JOIN cc_assets a ON a.id = ca.asset_id WHERE ca.campaign_id = c.id), '[]'::json) AS assets
    FROM cc_campaigns c ORDER BY CASE c.status WHEN 'active' THEN 0 WHEN 'planned' THEN 1 WHEN 'draft' THEN 2 ELSE 3 END, c.created_at DESC LIMIT 300`)).rows;
}
async function deleteCampaign(id, runner = db) { return (await runner.query(`DELETE FROM cc_campaigns WHERE id = $1`, [id])).rowCount; }

// ── assets ──
async function createAsset(b, userId, runner = db) {
  return (await runner.query(`INSERT INTO cc_assets (kind, title, storage_ref, body, notes, created_by) VALUES ($1,$2,$3,$4,$5,$6) RETURNING *`,
    [oneOf(b.kind, ASSET_KINDS, 'Kind'), text(b.title, 160, true, 'Title'), text(b.storage_ref, 500), text(b.body, 6000), text(b.notes, 600), userId || null])).rows[0];
}
async function listAssets(runner = db) {
  return (await runner.query(`SELECT a.*, COALESCE((SELECT json_agg(json_build_object('id', c.id, 'name', c.name)) FROM cc_campaign_assets ca JOIN cc_campaigns c ON c.id = ca.campaign_id WHERE ca.asset_id = a.id), '[]'::json) AS campaigns
    FROM cc_assets a ORDER BY a.created_at DESC LIMIT 300`)).rows;
}
async function deleteAsset(id, runner = db) { return (await runner.query(`DELETE FROM cc_assets WHERE id = $1`, [id])).rowCount; }
async function linkAsset(campaignId, assetId, runner = db) {
  if (!uuidOrNull(campaignId) || !uuidOrNull(assetId)) throw bad('A campaign and an asset are required.');
  await runner.query(`INSERT INTO cc_campaign_assets (campaign_id, asset_id) VALUES ($1,$2) ON CONFLICT DO NOTHING`, [campaignId, assetId]); return { linked: true };
}
async function unlinkAsset(campaignId, assetId, runner = db) { return (await runner.query(`DELETE FROM cc_campaign_assets WHERE campaign_id = $1 AND asset_id = $2`, [campaignId, assetId])).rowCount; }

// ── budgets ──
async function upsertBudget(b, userId, runner = db, notifier = null) {
  const month = monthOf(b.month); const platform = oneOf(b.platform || 'total', PLATFORMS, 'Platform');
  const campaignId = uuidOrNull(b.campaign_id); const thr = Math.round(Number(b.alert_threshold_pct ?? 80));
  if (!(thr >= 1 && thr <= 200)) throw bad('Alert threshold must be between 1 and 200 percent.');
  const r = await runner.query(
    `INSERT INTO cc_budgets (month, platform, campaign_id, planned_cents, committed_cents, actual_cents, alert_threshold_pct, notes, updated_by)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)
     ON CONFLICT (month, platform, COALESCE(campaign_id, '00000000-0000-0000-0000-000000000000'::uuid))
     DO UPDATE SET planned_cents = EXCLUDED.planned_cents, committed_cents = EXCLUDED.committed_cents, actual_cents = EXCLUDED.actual_cents,
       alert_threshold_pct = EXCLUDED.alert_threshold_pct, notes = EXCLUDED.notes, updated_by = EXCLUDED.updated_by, updated_at = now() RETURNING *`,
    [month, platform, campaignId, cents(b.planned_cents, 'Planned'), cents(b.committed_cents, 'Committed'), cents(b.actual_cents, 'Actual'), thr, text(b.notes, 400), userId || null]);
  await checkBudgetAlerts({ month, runner, notifier }).catch(() => {});
  return r.rows[0];
}
async function deleteBudget(id, runner = db) { return (await runner.query(`DELETE FROM cc_budgets WHERE id = $1`, [id])).rowCount; }

/** Budgets for a month with utilization. Utilization uses the larger of committed and actual against the plan. */
async function listBudgets({ month = null, now = new Date(), runner = db } = {}) {
  const t = periods.etParts(now);
  const m = month ? monthOf(month) : `${t.y}-${String(t.m).padStart(2, '0')}-01`;
  const rows = (await runner.query(`SELECT b.*, c.name AS campaign_name FROM cc_budgets b LEFT JOIN cc_campaigns c ON c.id = b.campaign_id WHERE b.month = $1 ORDER BY (b.platform = 'total') DESC, b.platform, c.name`, [m])).rows;
  const lines = rows.map((r) => {
    const used = Math.max(Number(r.committed_cents), Number(r.actual_cents));
    const util = Number(r.planned_cents) > 0 ? Math.round((used / Number(r.planned_cents)) * 1000) / 10 : null;
    return { ...r, utilization_pct: util, over_threshold: util != null && util >= r.alert_threshold_pct, over_limit: util != null && util > 100 };
  });
  return { month: m, lines, note: 'Plans and limits only. Nothing here purchases advertising or raises a budget at any provider.' };
}

/** Owner alert when a budget line first crosses its threshold (and again at 100%) for the month. Deduped. */
async function checkBudgetAlerts({ month, runner = db, notifier = null } = {}) {
  const { lines } = await listBudgets({ month, runner });
  let sent = 0;
  for (const l of lines) {
    if (l.utilization_pct == null) continue;
    for (const level of [l.alert_threshold_pct, 100]) {
      if (l.utilization_pct < level) continue;
      const key = `budget:${l.id}:${l.month instanceof Date ? l.month.toISOString().slice(0, 10) : l.month}:${level}`;
      const ins = await runner.query(`INSERT INTO cc_budget_alert_log (dedup_key, budget_id, month, threshold_pct, utilization_pct) VALUES ($1,$2,$3,$4,$5) ON CONFLICT (dedup_key) DO NOTHING RETURNING id`, [key, l.id, month || l.month, level, l.utilization_pct]);
      if (!ins.rows[0]) continue;
      try {
        const n = notifier || require('../ownerNotifyService');
        await n.notify({ subject: `Advertising budget at ${Math.round(l.utilization_pct)}%`, reason: `${l.platform}${l.campaign_name ? ' / ' + l.campaign_name : ''} has reached ${Math.round(l.utilization_pct)}% of its planned budget for the month (alert level ${level}%).`, recommendation: 'Review the plan. No spending is changed automatically.', adminPath: '/admin/command-center.html' });
        await runner.query(`UPDATE cc_budget_alert_log SET notified = true WHERE id = $1`, [ins.rows[0].id]); sent++;
      } catch (_) { /* logged row remains; failure never blocks */ }
    }
  }
  return { alerts: sent };
}

// ── content calendar ──
async function createPost(b, userId, runner = db) {
  const status = oneOf(b.status || 'draft', ['draft', 'proposed', 'cancelled'], 'Status');
  return (await runner.query(`INSERT INTO cc_content_calendar (platform, title, copy, media_ref, scheduled_at, campaign_id, status, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *`,
    [oneOf(b.platform, CAL_PLATFORMS, 'Platform'), text(b.title, 160, true, 'Title'), text(b.copy, 6000), text(b.media_ref, 500), isoOrNull(b.scheduled_at, 'Scheduled time'), uuidOrNull(b.campaign_id), status, userId || null])).rows[0];
}
async function updatePost(id, b, userId, runner = db) {
  const cur = (await runner.query(`SELECT status FROM cc_content_calendar WHERE id = $1`, [id])).rows[0];
  if (!cur) return null;
  if (['published'].includes(cur.status)) throw bad('A published entry can no longer be edited.');
  const next = b.status ? oneOf(b.status, CAL_STATUS, 'Status') : cur.status;
  // The owner records approval here; no external post is made from this screen.
  const approving = next === 'approved' && cur.status !== 'approved';
  // Marking published or failed is a record of what the existing social system or the owner did, never an instruction to post.
  return (await runner.query(
    `UPDATE cc_content_calendar SET platform = COALESCE($2, platform), title = COALESCE($3, title), copy = $4, media_ref = $5, scheduled_at = $6, campaign_id = $7,
       status = $8, approved_by = CASE WHEN $9 THEN $10::uuid ELSE approved_by END, approved_at = CASE WHEN $9 THEN now() ELSE approved_at END,
       publish_status = CASE WHEN $8 = 'published' THEN 'published' WHEN $8 = 'failed' THEN 'failed' ELSE publish_status END,
       published_url = COALESCE($11, published_url), failure_reason = COALESCE($12, failure_reason), updated_at = now() WHERE id = $1 RETURNING *`,
    [id, b.platform ? oneOf(b.platform, CAL_PLATFORMS, 'Platform') : null, b.title ? text(b.title, 160) : null, text(b.copy, 6000), text(b.media_ref, 500), isoOrNull(b.scheduled_at, 'Scheduled time'), uuidOrNull(b.campaign_id), next, approving, userId || null, text(b.published_url, 500), text(b.failure_reason, 300)])).rows[0];
}
async function listPosts({ from = null, to = null, runner = db } = {}) {
  return (await runner.query(`SELECT p.*, c.name AS campaign_name FROM cc_content_calendar p LEFT JOIN cc_campaigns c ON c.id = p.campaign_id
    WHERE ($1::timestamptz IS NULL OR p.scheduled_at >= $1 OR p.scheduled_at IS NULL) AND ($2::timestamptz IS NULL OR p.scheduled_at < $2 OR p.scheduled_at IS NULL)
    ORDER BY p.scheduled_at NULLS LAST, p.created_at DESC LIMIT 300`, [from, to])).rows;
}
async function deletePost(id, runner = db) { return (await runner.query(`DELETE FROM cc_content_calendar WHERE id = $1 AND status <> 'published'`, [id])).rowCount; }

/** Campaign performance, read from the existing first-party attribution and paid-cost facts. */
async function campaignPerformance({ period = 'last_30_days', from = null, to = null, now = new Date(), runner = db } = {}) {
  const p = periods.resolvePeriod(period, { from, to, now });
  const out = { period: p.description, basis: 'Registrations are independently measured first-party touches. Spend and platform conversions are provider-reported and are shown separately.', rows: [], unavailable: null };
  try {
    const own = (await runner.query(
      `SELECT COALESCE(NULLIF(t.utm_campaign,''), '(no campaign)') AS campaign, COALESCE(NULLIF(t.utm_source,''), t.channel, 'direct') AS source,
              count(DISTINCT t.visitor_id)::int AS visitors, count(DISTINCT ap.user_id) FILTER (WHERE u.created_at >= $1 AND u.created_at < $2)::int AS registrations
         FROM marketing_attribution_touches t
         LEFT JOIN marketing_attribution_profiles ap ON ap.first_touch_id = t.id
         LEFT JOIN users u ON u.id = ap.user_id
        WHERE t.touched_at >= $1 AND t.touched_at < $2 GROUP BY 1, 2 ORDER BY registrations DESC, visitors DESC LIMIT 60`, [p.start, p.end])).rows;
    let facts = [];
    try {
      facts = (await runner.query(`SELECT campaign_key, provider, sum(spend_cents)::bigint AS spend, sum(impressions)::bigint AS impressions, sum(clicks)::bigint AS clicks
        FROM marketing_paid_cost_facts WHERE fact_date >= ($1 AT TIME ZONE 'America/New_York')::date AND fact_date < ($2 AT TIME ZONE 'America/New_York')::date GROUP BY 1, 2`, [p.start, p.end])).rows;
    } catch (_) { out.spend_note = 'Provider spend could not be read.'; }
    const spendBy = new Map(facts.map((f) => [String(f.campaign_key || ''), f]));
    out.rows = own.map((r) => {
      const f = spendBy.get(r.campaign);
      const spend = f ? Number(f.spend) : null;
      return { ...r, provider: f ? f.provider : null, spend_cents: spend, impressions: f ? Number(f.impressions) : null, clicks: f ? Number(f.clicks) : null,
        cost_per_registration_cents: spend != null && r.registrations > 0 ? Math.round(spend / r.registrations) : null };
    });
  } catch (e) { out.unavailable = String((e && e.message) || e).slice(0, 160); }
  return out;
}

module.exports = { CATEGORIES, ASSET_KINDS, PLATFORMS, CAL_PLATFORMS, createCampaign, updateCampaign, listCampaigns, deleteCampaign, createAsset, listAssets, deleteAsset, linkAsset, unlinkAsset,
  upsertBudget, deleteBudget, listBudgets, checkBudgetAlerts, createPost, updatePost, listPosts, deletePost, campaignPerformance };
