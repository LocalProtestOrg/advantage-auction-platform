'use strict';

/**
 * Read-only Google reporting for the Command Center: Google Analytics 4 (Data API) and Search Console, for both
 * www.advantage.bid (the Brilliant Directors site) and bid.advantage.bid (the platform).
 *
 * Credentials. A Google service account, supplied ONLY through the environment:
 *     GOOGLE_REPORTING_CREDENTIALS_JSON   the service account key (JSON text)
 *     GA4_PROPERTY_ID_WWW, GA4_PROPERTY_ID_BID   or one GA4_PROPERTY_ID when a single property covers both domains
 *     GSC_SITE (a domain property such as sc-domain:advantage.bid covers every subdomain; split by website with a page filter), or
 *     GSC_SITE_WWW, GSC_SITE_BID                 separate properties, e.g. https://www.advantage.bid/
 * The service account's email is added as a Viewer on the GA4 property and as a user on the Search Console property.
 * Nothing here ever prints, logs, stores or returns a credential. Without credentials every call returns a status with the
 * exact setup steps instead of numbers.
 *
 * Counting. Users are never added across domains: when two properties are used they are shown side by side, and a
 * "sum" is labelled as possibly counting a person twice. Results are cached in cc_integration_state so a dashboard load
 * never calls Google; a refresh is limited to one per provider every five minutes.
 */

const crypto = require('crypto');
const db = require('../../db');

const GA_SCOPE = 'https://www.googleapis.com/auth/analytics.readonly';
const GSC_SCOPE = 'https://www.googleapis.com/auth/webmasters.readonly';
const MIN_REFRESH_MS = 5 * 60 * 1000;
const TIMEOUT_MS = 20000;
const AI_REFERRERS = ['chatgpt.com', 'chat.openai.com', 'openai.com', 'perplexity.ai', 'gemini.google.com', 'copilot.microsoft.com', 'claude.ai', 'you.com', 'meta.ai', 'poe.com', 'deepseek.com'];
const lastRefresh = new Map();

const b64u = (b) => Buffer.from(b).toString('base64').replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_');
const reasonOf = (e) => String((e && e.message) || e || 'unknown error').replace(/[A-Za-z0-9_\-]{30,}/g, '[redacted]').slice(0, 200);

function credentials(env = process.env) {
  const raw = env.GOOGLE_REPORTING_CREDENTIALS_JSON;
  if (!raw) return null;
  try { const j = JSON.parse(raw); return j && j.client_email && j.private_key ? j : null; } catch (_) { return null; }
}

function config(env = process.env) {
  const prop = { www: env.GA4_PROPERTY_ID_WWW || null, bid: env.GA4_PROPERTY_ID_BID || null, shared: env.GA4_PROPERTY_ID || null };
  const gsc = { www: env.GSC_SITE_WWW || null, bid: env.GSC_SITE_BID || null, shared: env.GSC_SITE || null };
  return { creds: !!credentials(env), ga4: prop, gsc };
}

const SETUP = {
  credentials: 'Create a Google Cloud service account (no billing needed), create a JSON key, and set it as the environment variable GOOGLE_REPORTING_CREDENTIALS_JSON on the Railway service. Enable the "Google Analytics Data API" and the "Google Search Console API" for that Google Cloud project.',
  ga4: 'In Google Analytics, open Admin, Property access management, and add the service account email as a Viewer. Then set GA4_PROPERTY_ID_WWW and GA4_PROPERTY_ID_BID (numeric property ids), or GA4_PROPERTY_ID if one property covers both sites.',
  gsc: 'In Search Console, open Settings, Users and permissions, and add the service account email as a Restricted user for each property. Then set GSC_SITE (one domain property such as sc-domain:advantage.bid, which covers every website on the domain), or GSC_SITE_WWW and GSC_SITE_BID for separate properties.',
};

/** Missing pieces for each Google source, as plain steps. */
function readiness(env = process.env) {
  const c = config(env);
  const ga4Ids = [c.ga4.www, c.ga4.bid, c.ga4.shared].filter(Boolean);
  const gscIds = [c.gsc.www, c.gsc.bid, c.gsc.shared].filter(Boolean);
  const ga4Missing = []; const gscMissing = [];
  if (!c.creds) { ga4Missing.push(SETUP.credentials); gscMissing.push(SETUP.credentials); }
  if (!ga4Ids.length) ga4Missing.push(SETUP.ga4);
  if (!gscIds.length) gscMissing.push(SETUP.gsc);
  return { ga4: { ready: !ga4Missing.length, missing: ga4Missing, properties: ga4Ids.length }, search_console: { ready: !gscMissing.length, missing: gscMissing, properties: gscIds.length } };
}

// ── Google calls ───────────────────────────────────────────────────────────────────────────────

async function http(fetchFn, url, init = {}) {
  const ctl = new AbortController(); const t = setTimeout(() => ctl.abort(), TIMEOUT_MS);
  try {
    const r = await fetchFn(url, { ...init, signal: ctl.signal });
    const txt = await r.text(); let j = null; try { j = JSON.parse(txt); } catch (_) { /* leave */ }
    if (!r.ok) { const msg = j && j.error ? (j.error.message || j.error_description || j.error) : txt.slice(0, 120); const e = new Error(`Google returned ${r.status}: ${typeof msg === 'string' ? msg : 'error'}`); e.status = r.status; throw e; }
    return j;
  } finally { clearTimeout(t); }
}

async function accessToken(scope, { env = process.env, fetchFn = fetch, now = Date.now() } = {}) {
  const sa = credentials(env);
  if (!sa) throw new Error('Google credentials are not configured.');
  const iat = Math.floor(now / 1000);
  const head = b64u(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
  const body = b64u(JSON.stringify({ iss: sa.client_email, scope, aud: 'https://oauth2.googleapis.com/token', iat, exp: iat + 3000 }));
  const sig = b64u(crypto.createSign('RSA-SHA256').update(`${head}.${body}`).sign(sa.private_key));
  const j = await http(fetchFn, 'https://oauth2.googleapis.com/token', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: `${head}.${body}.${sig}` }).toString() });
  return j.access_token;
}

const dateStr = (d) => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit' }).format(d);

async function ga4Run(token, propertyId, range, dimensions, metrics, { limit = 15, fetchFn = fetch, orderMetric = null } = {}) {
  const j = await http(fetchFn, `https://analyticsdata.googleapis.com/v1beta/properties/${encodeURIComponent(propertyId)}:runReport`, {
    method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ dateRanges: [{ startDate: range.from, endDate: range.to }], dimensions: dimensions.map((name) => ({ name })), metrics: metrics.map((name) => ({ name })), limit,
      ...(orderMetric ? { orderBys: [{ metric: { metricName: orderMetric }, desc: true }] } : {}) }) });
  return (j.rows || []).map((r) => ({ dims: (r.dimensionValues || []).map((x) => x.value), vals: (r.metricValues || []).map((x) => Number(x.value)) }));
}

function aiReferral(source) { const s = String(source || '').toLowerCase(); return AI_REFERRERS.find((d) => s === d || s.endsWith('.' + d) || s.includes(d)) || null; }

/** One GA4 property over a date range: the standard set of reports. */
async function ga4Property(propertyId, range, { env = process.env, fetchFn = fetch } = {}) {
  const token = await accessToken(GA_SCOPE, { env, fetchFn });
  const run = (dims, mets, o = {}) => ga4Run(token, propertyId, range, dims, mets, { fetchFn, ...o });
  const totals = (await run([], ['activeUsers', 'newUsers', 'sessions', 'screenPageViews', 'engagementRate', 'averageSessionDuration', 'eventCount'], { limit: 1 }))[0];
  const m = totals ? totals.vals : [];
  const channels = await run(['sessionDefaultChannelGroup'], ['sessions', 'activeUsers', 'engagementRate'], { orderMetric: 'sessions' });
  const sources = await run(['sessionSource', 'sessionMedium'], ['sessions', 'activeUsers'], { limit: 25, orderMetric: 'sessions' });
  const landing = await run(['landingPage'], ['sessions', 'activeUsers', 'engagementRate'], { limit: 20, orderMetric: 'sessions' });
  const geo = await run(['country', 'region'], ['activeUsers', 'sessions'], { limit: 20, orderMetric: 'activeUsers' });
  const devices = await run(['deviceCategory'], ['activeUsers', 'sessions'], { limit: 5, orderMetric: 'sessions' });
  const events = await run(['eventName'], ['eventCount'], { limit: 25, orderMetric: 'eventCount' });
  // One property can serve both sites (the Advantage.Bid property does). The host name splits it by domain. A person who visits both
  // sites is counted once in the property totals but once per host here, so per-host users are not added together.
  const hosts = await run(['hostName'], ['sessions', 'activeUsers', 'screenPageViews', 'engagementRate'], { limit: 10, orderMetric: 'sessions' });
  const referrals = sources.filter((r) => r.dims[1] === 'referral');
  const ai = sources.map((r) => ({ source: r.dims[0], referrer: aiReferral(r.dims[0]), sessions: r.vals[0] })).filter((x) => x.referrer).map(({ source, sessions }) => ({ source, sessions }));
  return {
    property: String(propertyId), range,
    totals: { active_users: m[0] ?? null, new_users: m[1] ?? null, sessions: m[2] ?? null, page_views: m[3] ?? null, engagement_rate: m[4] ?? null, avg_session_seconds: m[5] ?? null, events: m[6] ?? null },
    channels: channels.map((r) => ({ channel: r.dims[0], sessions: r.vals[0], users: r.vals[1], engagement_rate: r.vals[2] })),
    sources: sources.map((r) => ({ source: r.dims[0], medium: r.dims[1], sessions: r.vals[0], users: r.vals[1] })),
    referring_sites: referrals.map((r) => ({ source: r.dims[0], sessions: r.vals[0], users: r.vals[1] })),
    landing_pages: landing.map((r) => ({ page: r.dims[0], sessions: r.vals[0], users: r.vals[1], engagement_rate: r.vals[2] })),
    geography: geo.map((r) => ({ country: r.dims[0], region: r.dims[1], users: r.vals[0], sessions: r.vals[1] })),
    devices: devices.map((r) => ({ device: r.dims[0], users: r.vals[0], sessions: r.vals[1] })),
    by_host: hosts.map((r) => ({ host: r.dims[0], sessions: r.vals[0], users: r.vals[1], page_views: r.vals[2], engagement_rate: r.vals[3] })),
    conversion_events: events.map((r) => ({ event: r.dims[0], count: r.vals[0] })),
    ai_search_referrals: ai,
  };
}

async function gscQuery(token, site, range, dimensions, { rowLimit = 25, fetchFn = fetch, pageContains = null } = {}) {
  const j = await http(fetchFn, `https://www.googleapis.com/webmasters/v3/sites/${encodeURIComponent(site)}/searchAnalytics/query`, {
    method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ startDate: range.from, endDate: range.to, dimensions, rowLimit, ...(pageContains ? { dimensionFilterGroups: [{ groupType: 'and', filters: [{ dimension: 'page', operator: 'contains', expression: pageContains }] }] } : {}) }) });
  return j.rows || [];
}
const gscRow = (r) => ({ clicks: r.clicks, impressions: r.impressions, ctr: r.ctr, position: r.position });

async function searchConsoleSite(site, range, { env = process.env, fetchFn = fetch, pageContains = null } = {}) {
  const token = await accessToken(GSC_SCOPE, { env, fetchFn });
  const q = (dims, rowLimit) => gscQuery(token, site, range, dims, { rowLimit, fetchFn, pageContains });
  const total = (await q([], 1))[0];
  const queries = await q(['query'], 25); const pages = await q(['page'], 25); const countries = await q(['country'], 10); const devices = await q(['device'], 5);
  const sitemaps = await http(fetchFn, `https://www.googleapis.com/webmasters/v3/sites/${encodeURIComponent(site)}/sitemaps`, { headers: { Authorization: `Bearer ${token}` } }).catch((e) => ({ error: reasonOf(e) }));
  const sm = Array.isArray(sitemaps.sitemap) ? sitemaps.sitemap.map((s) => ({ path: s.path, last_submitted: s.lastSubmitted || null, last_downloaded: s.lastDownloaded || null, errors: Number(s.errors || 0), warnings: Number(s.warnings || 0), is_pending: !!s.isPending,
    submitted: (s.contents || []).reduce((n, c) => n + Number(c.submitted || 0), 0) })) : [];
  return {
    site, range, totals: total ? gscRow(total) : { clicks: 0, impressions: 0, ctr: null, position: null },
    queries: queries.map((r) => ({ query: r.keys[0], ...gscRow(r) })), pages: pages.map((r) => ({ page: r.keys[0], ...gscRow(r) })),
    countries: countries.map((r) => ({ country: r.keys[0], ...gscRow(r) })), devices: devices.map((r) => ({ device: r.keys[0], ...gscRow(r) })),
    sitemaps: sm, sitemap_error: sitemaps.error || null,
    coverage_note: 'Search Console does not expose its page indexing report through the API. Sitemap submission counts and errors are shown here; per-page index status needs the URL Inspection tool in Search Console.',
  };
}

// ── cache and refresh ──────────────────────────────────────────────────────────────────────────

async function saveState(runner, provider, { ok, payload = null, error = null, range = null }) {
  await runner.query(
    `INSERT INTO cc_integration_state (provider, last_attempt_at, last_success_at, last_error, period_start, period_end, payload, updated_at)
     VALUES ($1, now(), CASE WHEN $2 THEN now() END, $3, $4, $5, $6::jsonb, now())
     ON CONFLICT (provider) DO UPDATE SET last_attempt_at = now(),
       last_success_at = CASE WHEN $2 THEN now() ELSE cc_integration_state.last_success_at END,
       last_error = $3, period_start = COALESCE($4, cc_integration_state.period_start), period_end = COALESCE($5, cc_integration_state.period_end),
       payload = CASE WHEN $2 THEN $6::jsonb ELSE cc_integration_state.payload END, updated_at = now()`,
    [provider, !!ok, error, range ? range.from : null, range ? range.to : null, payload ? JSON.stringify(payload) : null]);
}

/** Refresh one Google source for the last `days` days. Never throws; returns { ok, error? }. */
async function refresh(provider, { days = 28, env = process.env, fetchFn = fetch, runner = db, now = new Date(), force = false } = {}) {
  if (!['ga4', 'search_console'].includes(provider)) return { ok: false, error: 'Unknown provider.' };
  const rd = readiness(env)[provider];
  if (!rd.ready) { await saveState(runner, provider, { ok: false, error: 'Not configured: ' + rd.missing.length + ' step(s) outstanding.' }).catch(() => {}); return { ok: false, error: 'not_configured', missing: rd.missing }; }
  const last = lastRefresh.get(provider) || 0;
  if (!force && now.getTime() - last < MIN_REFRESH_MS) return { ok: false, error: 'rate_limited', retry_after_seconds: Math.ceil((MIN_REFRESH_MS - (now.getTime() - last)) / 1000) };
  lastRefresh.set(provider, now.getTime());
  const to = dateStr(new Date(now.getTime() - 86400000)); const from = dateStr(new Date(now.getTime() - days * 86400000));
  const range = { from, to };
  try {
    const c = config(env);
    let payload;
    if (provider === 'ga4') {
      const sites = {};
      if (c.ga4.shared) sites.shared = await ga4Property(c.ga4.shared, range, { env, fetchFn });
      if (c.ga4.www) sites.www = await ga4Property(c.ga4.www, range, { env, fetchFn });
      if (c.ga4.bid) sites.bid = await ga4Property(c.ga4.bid, range, { env, fetchFn });
      payload = { sites, combined_note: sites.www && sites.bid ? 'Two properties: users are shown per domain. Adding them would count a person who visits both sites twice.' : null };
    } else {
      const sites = {};
      if (c.gsc.www) sites.www = await searchConsoleSite(c.gsc.www, range, { env, fetchFn });
      if (c.gsc.bid) sites.bid = await searchConsoleSite(c.gsc.bid, range, { env, fetchFn });
      // One domain property (sc-domain:advantage.bid) covers every subdomain. Its own total is the combined figure, so nothing is
      // added together; each website is the same property filtered to that host's pages.
      if (c.gsc.shared) {
        sites.shared = await searchConsoleSite(c.gsc.shared, range, { env, fetchFn });
        if (!sites.www) sites.www = await searchConsoleSite(c.gsc.shared, range, { env, fetchFn, pageContains: '://www.advantage.bid/' });
        if (!sites.bid) sites.bid = await searchConsoleSite(c.gsc.shared, range, { env, fetchFn, pageContains: '://bid.advantage.bid/' });
        payload_note = 'The domain property total is the combined figure. Each website is the same property filtered to its own pages, so the two do not add up to more than the total.';
      }
      payload = { sites, combined_note: payload_note };
    }
    await saveState(runner, provider, { ok: true, payload, range });
    return { ok: true };
  } catch (e) {
    const err = reasonOf(e);
    await saveState(runner, provider, { ok: false, error: err }).catch(() => {});
    return { ok: false, error: err };
  }
}

async function cached(provider, runner = db) {
  const r = (await runner.query(`SELECT last_attempt_at, last_success_at, last_error, period_start, period_end, payload FROM cc_integration_state WHERE provider = $1`, [provider])).rows[0];
  return r || null;
}

module.exports = { credentials, config, readiness, refresh, cached, accessToken, ga4Property, searchConsoleSite, aiReferral, AI_REFERRERS, SETUP, MIN_REFRESH_MS };
