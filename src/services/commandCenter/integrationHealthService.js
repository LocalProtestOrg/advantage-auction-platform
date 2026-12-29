'use strict';

/**
 * Integrations and data health: one list, one shape, for every source the Command Center reads or depends on.
 *
 *   { key, name, status, detail, last_attempt_at, last_success_at, period, last_error, metrics[], missing[], owner_actions[], can_refresh }
 *   status: connected | partial | not_configured | disabled | not_installed | error
 *
 * Presence and validity only: no credential, token, key, phone number or address is ever read into a response. Where an
 * integration has no recorded refresh time, the field is null and the screen says "not recorded" rather than guessing.
 */

const db = require('../../db');
const google = require('./googleReportingService');

const reasonOf = (e) => String((e && e.message) || e || 'unknown error').slice(0, 160);
const has = (v) => !!(v && String(v).trim());

async function gate(runner, key) {
  try { const r = (await runner.query(`SELECT value FROM platform_config WHERE key = $1`, [key])).rows[0]; return r ? r.value === true || r.value === 'true' : false; }
  catch (_) { return null; }
}
async function one(runner, sql, params = []) { try { return (await runner.query(sql, params)).rows[0] || null; } catch (_) { return undefined; } }

async function build({ runner = db, env = process.env } = {}) {
  const items = [];
  const push = (o) => items.push({ last_attempt_at: null, last_success_at: null, period: null, last_error: null, metrics: [], missing: [], owner_actions: [], can_refresh: false, ...o });

  // Platform database: the source of truth.
  const dbOk = await one(runner, `SELECT now() AS t`);
  push({ key: 'platform_db', name: 'Platform database (Railway)', status: dbOk ? 'connected' : 'error', detail: 'Source of truth for members, auctions, storefronts, settlements and the first-party analytics events.',
    last_success_at: dbOk ? dbOk.t : null, metrics: ['Members', 'Auctions and events', 'Sales and settlement records', 'Seller activation', 'First-party visitor analytics'] });

  // Google Analytics 4: tag on the pages, and reporting access.
  const rd = google.readiness(env);
  const ga4State = await one(runner, `SELECT last_attempt_at, last_success_at, last_error, period_start, period_end FROM cc_integration_state WHERE provider = 'ga4'`);
  const tagOn = has(env.GA4_MEASUREMENT_ID) && String(env.ANALYTICS_TAG_ENABLED || '').toLowerCase() !== 'false';
  push({ key: 'ga4', name: 'Google Analytics 4', status: rd.ga4.ready ? (ga4State && ga4State.last_error && !ga4State.last_success_at ? 'error' : ga4State && ga4State.last_success_at ? 'connected' : 'partial') : (tagOn ? 'partial' : 'not_configured'),
    detail: tagOn ? 'The tag is installed on bid.advantage.bid pages. Reporting access is ' + (rd.ga4.ready ? 'configured.' : 'not configured yet.') : 'The tag is not enabled in this environment.',
    last_attempt_at: ga4State && ga4State.last_attempt_at, last_success_at: ga4State && ga4State.last_success_at, last_error: ga4State && ga4State.last_error,
    period: ga4State && ga4State.period_start ? `${ga4State.period_start.toISOString ? ga4State.period_start.toISOString().slice(0, 10) : ga4State.period_start} to ${ga4State.period_end.toISOString ? ga4State.period_end.toISOString().slice(0, 10) : ga4State.period_end}` : null,
    metrics: ['Visitors and sessions', 'Page views and engagement', 'Traffic sources and referrers', 'Landing pages', 'Geography and devices', 'Conversion events', 'Search-assistant referrals'],
    missing: rd.ga4.missing, owner_actions: rd.ga4.missing, can_refresh: rd.ga4.ready });
  const gscState = await one(runner, `SELECT last_attempt_at, last_success_at, last_error, period_start, period_end FROM cc_integration_state WHERE provider = 'search_console'`);
  push({ key: 'search_console', name: 'Google Search Console', status: rd.search_console.ready ? (gscState && gscState.last_error && !gscState.last_success_at ? 'error' : gscState && gscState.last_success_at ? 'connected' : 'partial') : 'not_configured',
    detail: 'Search impressions, clicks, average position, queries, pages and sitemap health for both sites.',
    last_attempt_at: gscState && gscState.last_attempt_at, last_success_at: gscState && gscState.last_success_at, last_error: gscState && gscState.last_error,
    metrics: ['Impressions and clicks', 'Click-through rate and position', 'Queries and pages', 'Sitemap submission and errors'],
    missing: rd.search_console.missing, owner_actions: rd.search_console.missing, can_refresh: rd.search_console.ready });

  // Meta: pixel, conversions API, spend reading.
  const [pixel, capi, adsGate, paidExec] = await Promise.all([gate(runner, 'marketing.measurement.meta_pixel_enabled'), gate(runner, 'marketing.measurement.meta_capi_enabled'), gate(runner, 'marketing.destinations.meta_ads_enabled'), gate(runner, 'marketing.paid.execution_enabled')]);
  push({ key: 'meta_pixel', name: 'Meta Pixel (browser)', status: pixel ? 'connected' : 'disabled', detail: 'Loads only for visitors who granted advertising consent. Owner gate: ' + (pixel ? 'on.' : 'off.'),
    metrics: ['ViewContent and InitiateCheckout style events for retargeting audiences'], owner_actions: pixel ? [] : ['Turn on the owner gate marketing.measurement.meta_pixel_enabled when ready.'] });
  push({ key: 'meta_capi', name: 'Meta Conversions API (server)', status: capi ? (has(env.META_CAPI_ACCESS_TOKEN) ? 'connected' : 'partial') : 'disabled',
    detail: capi ? (has(env.META_CAPI_ACCESS_TOKEN) ? 'Gate on and access token present. Events share an event id with the browser pixel so they are counted once.' : 'Gate on, but the access token is not set in this environment.') : 'Owner gate is off.',
    missing: capi && !has(env.META_CAPI_ACCESS_TOKEN) ? ['Set META_CAPI_ACCESS_TOKEN (system-user token) in the environment.'] : [], owner_actions: capi && !has(env.META_CAPI_ACCESS_TOKEN) ? ['Set META_CAPI_ACCESS_TOKEN (system-user token) in the environment.'] : [] });
  const spendSync = await one(runner, `SELECT provider, ok, error, finished_at FROM marketing_paid_spend_syncs WHERE provider = 'meta_ads' ORDER BY started_at DESC LIMIT 1`);
  const lastFact = await one(runner, `SELECT max(ingested_at) AS t, count(*)::int AS n FROM marketing_paid_cost_facts WHERE provider = 'meta_ads'`);
  push({ key: 'meta_ads_spend', name: 'Meta advertising spend (read-only)', status: has(env.META_ADS_READ_TOKEN) ? (spendSync === undefined ? 'partial' : spendSync && spendSync.ok === false ? 'error' : lastFact && lastFact.n ? 'connected' : 'partial') : 'not_configured',
    detail: 'Reads spend, impressions and clicks that the existing paid-cost ingestion has already stored. This screen cannot buy, change or create advertising.',
    last_success_at: spendSync && spendSync.ok ? spendSync.finished_at : (lastFact && lastFact.t) || null, last_error: spendSync && spendSync.ok === false ? spendSync.error : null,
    metrics: ['Spend', 'Impressions', 'Clicks', 'Platform-reported conversions'], missing: has(env.META_ADS_READ_TOKEN) ? [] : ['Set META_ADS_READ_TOKEN (read-only ads_read token) in the environment.'],
    owner_actions: has(env.META_ADS_READ_TOKEN) ? [] : ['Set META_ADS_READ_TOKEN (read-only ads_read token) in the environment.'] });
  push({ key: 'meta_paid_execution', name: 'Paid advertising execution', status: paidExec ? 'connected' : 'disabled', detail: 'Existing owner-controlled paid growth system. The Command Center never starts, funds or changes a campaign; it only reads.', owner_actions: [] });
  void adsGate;

  // Other advertising and social platforms.
  const googleAdsGate = await gate(runner, 'marketing.destinations.google_ads_enabled');
  push({ key: 'google_ads', name: 'Google Ads', status: 'not_configured', detail: googleAdsGate ? 'Gate is on but no spend ingestion exists yet.' : 'No reporting connection yet. Planning entries can still record spend by hand.', owner_actions: ['Future work: read-only Google Ads reporting, after you grant API access.'] });
  push({ key: 'tiktok', name: 'TikTok', status: 'not_installed', detail: 'No TikTok script or reporting is installed, by owner decision. Planning and calendar entries can still be created.', owner_actions: [] });
  push({ key: 'chatgpt_ads', name: 'ChatGPT Ads', status: 'not_installed', detail: 'Not supported yet. Planning entries can reserve the channel.', owner_actions: [] });
  const social = await one(runner, `SELECT count(*) FILTER (WHERE active)::int AS active, count(*)::int AS total, count(*) FILTER (WHERE readiness_status = 'ready')::int AS ready FROM marketing_social_destinations`);
  push({ key: 'social_publishing', name: 'Social publishing destinations', status: social === undefined ? 'error' : social && social.ready ? 'connected' : 'not_configured',
    detail: social ? `${social.ready} of ${social.total} destination(s) report ready. Nothing is published autonomously from the calendar.` : 'Destination table could not be read.', metrics: ['Facebook and Instagram destinations from the existing social system'] });

  // Messaging.
  const sesRow = await one(runner, `SELECT max(received_at) AS t FROM ses_feedback_events`);
  const emailService = require('../emailService');
  push({ key: 'ses', name: 'Email (Amazon SES)', status: emailService.isConfigured() ? 'connected' : 'not_configured', detail: 'Transactional and owner notice email. Delivery results arrive as bounce and complaint events.',
    last_success_at: sesRow && sesRow.t ? sesRow.t : null, metrics: ['Deliveries, bounces and complaints', 'Unsubscribes'] });
  const smsService = require('../smsService');
  push({ key: 'twilio', name: 'Text messages (Twilio)', status: smsService.isConfigured() ? 'connected' : 'not_configured', detail: 'Owner alerts and the daily digest. Texts go only to the platform owner\'s verified phone.' });

  // Directory, payments, storage, support.
  const sync = await one(runner, `SELECT created_at, event_type FROM audit_log WHERE event_type IN ('marketplace_sync_completed','marketplace_sync_failed') ORDER BY created_at DESC LIMIT 1`);
  push({ key: 'bd_directory', name: 'Brilliant Directories directory (read-only)', status: has(env.BD_API_KEY) ? (sync && sync.event_type === 'marketplace_sync_failed' ? 'error' : 'connected') : 'not_configured',
    detail: 'The directory sync runs nightly at 00:00 Eastern. BD remains presentation only.', last_success_at: sync && sync.event_type === 'marketplace_sync_completed' ? sync.created_at : null,
    last_error: sync && sync.event_type === 'marketplace_sync_failed' ? 'The last scheduled sync failed.' : null });
  const live = /^(sk|rk)_live_/.test(String(env.STRIPE_SECRET_KEY || '')); const testKey = /^(sk|rk)_test_/.test(String(env.STRIPE_SECRET_KEY || ''));
  push({ key: 'stripe', name: 'Payments (Stripe)', status: live || testKey ? 'connected' : 'not_configured', detail: live ? 'Live mode.' : testKey ? 'Test mode.' : 'No key present in this environment.' });
  push({ key: 'r2', name: 'Media storage (Cloudflare R2)', status: 'connected', detail: 'Campaign videos and creative are referenced by their storage address. The Command Center stores references, not files.' });
  const sasha = await gate(runner, 'sasha.enabled');
  push({ key: 'sasha', name: 'Sasha customer service', status: sasha ? 'connected' : 'disabled', detail: 'Conversation and handoff counts are read from the existing customer service tables.' });

  const summary = items.reduce((m, i) => { m[i.status] = (m[i.status] || 0) + 1; return m; }, {});
  return { generated_at: new Date().toISOString(), summary, items };
}

async function refresh(provider, opts = {}) {
  if (provider === 'ga4' || provider === 'search_console') return google.refresh(provider, opts);
  return { ok: true, note: 'This source is read live from the platform; there is nothing to refresh.' };
}

module.exports = { build, refresh, reasonOf };
