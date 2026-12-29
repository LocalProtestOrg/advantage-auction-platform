'use strict';

/** Communications and notifications reporting. Counts only; no addresses, phone numbers or message bodies are returned. */

const db = require('../../db');
const periods = require('./periods');
const sellerAlerts = require('./sellerRegistrationAlertService');

const reasonOf = (e) => String((e && e.message) || e || 'unknown error').slice(0, 160);
const N = (x) => Number(x || 0);

async function overview({ period = 'last_30_days', from = null, to = null, now = new Date(), runner = db } = {}) {
  const p = periods.resolvePeriod(period, { from, to, now });
  const out = { period: p.description, sections: {}, unavailable: [] };
  const sect = async (key, fn) => { try { out.sections[key] = await fn(); } catch (e) { out.sections[key] = null; out.unavailable.push({ key, reason: reasonOf(e) }); } };
  const A = [p.start, p.end];

  await sect('seller_registration_alerts', async () => {
    const r = (await runner.query(`SELECT count(*)::int total, count(*) FILTER (WHERE sms_status='sent')::int sms_sent, count(*) FILTER (WHERE email_status='sent')::int email_sent,
      count(*) FILTER (WHERE sms_status='failed')::int sms_failed, count(*) FILTER (WHERE email_status='failed')::int email_failed, count(*) FILTER (WHERE sms_status='skipped' AND email_status='skipped')::int excluded
      FROM cc_seller_registration_alerts WHERE trigger <> 'test' AND created_at >= $1 AND created_at < $2`, A)).rows[0];
    return r;
  });
  await sect('owner_alerts', async () => {
    const r = (await runner.query(`SELECT alert_type, count(*)::int total, count(*) FILTER (WHERE status = 'sent')::int sent, count(*) FILTER (WHERE status <> 'sent')::int not_sent
      FROM owner_alert_log WHERE created_at >= $1 AND created_at < $2 GROUP BY alert_type ORDER BY total DESC LIMIT 15`, A)).rows;
    return r;
  });
  await sect('sales_alerts', async () => {
    const r = (await runner.query(`SELECT count(*)::int total, count(*) FILTER (WHERE created_at >= $1 AND created_at < $2)::int new_in_period FROM buyer_sales_near_you_enrollments`, A)).rows[0];
    return r;
  });
  await sect('newsletter', async () => {
    const r = (await runner.query(`SELECT count(DISTINCT contact_id)::int total, count(DISTINCT contact_id) FILTER (WHERE created_at >= $1 AND created_at < $2)::int new_in_period
      FROM marketing_contact_sources WHERE source_type = 'newsletter_signup'`, A)).rows[0];
    return r;
  });
  await sect('email_delivery', async () => {
    const r = (await runner.query(`SELECT event_type, count(*)::int n FROM ses_feedback_events WHERE received_at >= $1 AND received_at < $2 GROUP BY event_type ORDER BY n DESC`, A)).rows;
    const by = Object.fromEntries(r.map((x) => [String(x.event_type).toLowerCase(), x.n]));
    return { by_event: by, bounces: N(by.bounce), complaints: N(by.complaint), deliveries: N(by.delivery), note: 'Counted from the delivery notices the email provider sends back.' };
  });
  await sect('unsubscribes', async () => {
    const r = (await runner.query(`SELECT count(*)::int n FROM marketing_contacts WHERE permission_withdrawn_at >= $1 AND permission_withdrawn_at < $2`, A)).rows[0];
    return { withdrawn_in_period: r.n };
  });
  await sect('sasha', async () => {
    const c = (await runner.query(`SELECT count(*)::int conversations, count(*) FILTER (WHERE handoff_state IS NOT NULL AND handoff_state <> 'none')::int handed_off FROM cs_conversations WHERE created_at >= $1 AND created_at < $2`, A)).rows[0];
    const h = (await runner.query(`SELECT count(*)::int requests, count(*) FILTER (WHERE status NOT IN ('resolved','closed') AND resolved_at IS NULL)::int open, count(*) FILTER (WHERE callback_requested)::int callbacks FROM cs_handoffs WHERE created_at >= $1 AND created_at < $2`, A)).rows[0];
    return { ...c, human_requests: h.requests, open_handoffs: h.open, callback_requests: h.callbacks };
  });
  await sect('seller_activation_messages', async () => {
    const r = (await runner.query(`SELECT count(*)::int n, count(DISTINCT seller_profile_id)::int sellers FROM seller_activation_touches WHERE created_at >= $1 AND created_at < $2`, A)).rows[0];
    return r;
  });
  return out;
}

/** Foundation for an optional daily executive digest: its settings and a preview of the content. It sends nothing. */
const DIGEST_KEY = 'command_center.executive_digest';
async function getDigestSettings(runner = db) {
  try { const r = (await runner.query(`SELECT value FROM platform_config WHERE key = $1`, [DIGEST_KEY])).rows[0]; const v = (r && r.value) || {}; return { enabled: v.enabled === true, hour_et: Number.isInteger(v.hour_et) ? v.hour_et : 8 }; }
  catch (_) { return { enabled: false, hour_et: 8 }; }
}
async function setDigestSettings({ enabled, hour_et }, runner = db) {
  const cur = await getDigestSettings(runner);
  const next = { enabled: typeof enabled === 'boolean' ? enabled : cur.enabled, hour_et: Number.isInteger(hour_et) && hour_et >= 0 && hour_et <= 23 ? hour_et : cur.hour_et };
  await runner.query(`INSERT INTO platform_config (key, value, category, description) VALUES ($1,$2::jsonb,'command_center','Optional daily executive digest (foundation; off by default)')
    ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()`, [DIGEST_KEY, JSON.stringify(next)]);
  return next;
}
async function digestPreview({ now = new Date(), runner = db } = {}) {
  const metrics = require('./metricsService');
  const o = await metrics.overview({ period: 'yesterday', now, runner });
  const pick = ['visitors', 'buyers', 'sellers_individual', 'sellers_professional', 'completed_transactions', 'platform_revenue_cents'];
  return { period: o.period, settings: await getDigestSettings(runner), lines: pick.map((k) => { const m = (o.metrics || []).find((x) => x.key === k); return m ? { key: k, label: m.label, value: m.value, status: m.status || 'ok' } : { key: k, status: 'unavailable' }; }),
    note: 'Preview only. The digest is off by default and nothing is sent until a delivery job is turned on by the owner.' };
}

module.exports = { overview, getDigestSettings, setDigestSettings, digestPreview, sellerAlerts };
