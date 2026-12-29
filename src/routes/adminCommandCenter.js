'use strict';

/**
 * /api/admin/command-center: the owner's Command Center. Admin only on every route (server-side).
 *
 * Read endpoints return aggregate counts and totals, never credentials, tokens, addresses or phone numbers.
 * Write endpoints change only the Command Center's own planning records and notification preferences. Nothing here
 * changes pricing, payments, settlements, auctions, or any external advertising or social account, and no route is
 * reachable without an administrator session. There is deliberately no public route for any of this data; public
 * statistics are disabled (see /public-stats), and publishing any of them needs an explicit owner decision and code.
 */

const express = require('express');
const router = express.Router();
const auth = require('../middleware/authMiddleware');
const role = require('../middleware/roleMiddleware');
const rateLimit = require('../middleware/rateLimit');
const { writeAuditLog } = require('../lib/auditLog');
const db = require('../db');

const metrics = require('../services/commandCenter/metricsService');
const growth = require('../services/commandCenter/growthService');
const finance = require('../services/commandCenter/financeService');
const planning = require('../services/commandCenter/planningService');
const comms = require('../services/commandCenter/communicationsService');
const health = require('../services/commandCenter/integrationHealthService');
const google = require('../services/commandCenter/googleReportingService');
const alerts = require('../services/commandCenter/sellerRegistrationAlertService');
const snapshots = require('../services/commandCenter/snapshotService');
const rules = require('../services/commandCenter/countingRules');
const periods = require('../services/commandCenter/periods');

router.use(auth, role(['admin']));

const wrap = (fn) => async (req, res) => {
  try { const data = await fn(req); res.json({ success: true, data }); }
  catch (e) {
    const status = e && e.status && e.status < 500 ? e.status : 500;
    if (status === 500) console.error('[command-center]', String((e && e.message) || e).slice(0, 200));
    res.status(status).json({ success: false, message: status === 500 ? 'The Command Center could not complete that request.' : e.message });
  }
};
const q = (req) => ({ period: String(req.query.period || 'last_30_days'), from: req.query.from || null, to: req.query.to || null });
const audit = (req, event_type, metadata = {}) => writeAuditLog({ event_type: `command_center.${event_type}`, entity_type: 'command_center', entity_id: req.user.id, actor_id: req.user.id, metadata }).catch(() => {});
const refreshLimiter = rateLimit.strictLimiter;

// ── read ──
router.get('/periods', wrap(async () => ({ presets: periods.PRESETS.map((k) => ({ key: k, label: periods.LABELS[k] })) })));
router.get('/overview', wrap((req) => metrics.overview(q(req))));
router.get('/counting-rules', wrap(async () => ({ rules: rules.RULES })));
router.get('/growth', wrap((req) => growth.analytics(q(req))));
router.get('/finance', wrap(async (req) => ({ actual: await finance.actual(q(req)), goals: await finance.getGoals({}), estimate: await finance.monthEstimate({}), expenses: await finance.listExpenses({}) })));
router.get('/finance/assumptions', wrap(() => finance.assumptions()));
router.get('/communications', wrap(async (req) => ({ report: await comms.overview(q(req)), seller_alerts: await alerts.status({}), digest: await comms.digestPreview({}) })));
router.get('/integrations', wrap(() => health.build()));
router.get('/history/:key', wrap((req) => snapshots.history({ key: String(req.params.key).slice(0, 80), days: req.query.days })));

router.get('/seo', wrap(async () => ({ readiness: google.readiness(), ga4: await google.cached('ga4'), search_console: await google.cached('search_console'), setup: google.SETUP,
  site_notes: ['bid.advantage.bid (the platform) and www.advantage.bid (the directory site) are separate properties. They are shown side by side and never added together.',
    'Index coverage per page is available only in Search Console itself; the API exposes sitemap health and search performance.'] })));

router.get('/marketing', wrap(async (req) => ({ campaigns: await planning.listCampaigns(), assets: await planning.listAssets(), budgets: await planning.listBudgets({ month: req.query.month || null }),
  calendar: await planning.listPosts({}), performance: await planning.campaignPerformance(q(req)), categories: planning.CATEGORIES, asset_kinds: planning.ASSET_KINDS, platforms: planning.PLATFORMS, calendar_platforms: planning.CAL_PLATFORMS,
  guardrail: 'Planning records only. This screen never creates an ad, spends money, raises a budget or publishes a post.' })));

// ── integrations refresh (rate limited, owner action) ──
router.post('/integrations/:provider/refresh', refreshLimiter, wrap(async (req) => { const r = await health.refresh(String(req.params.provider), {}); await audit(req, 'integration_refresh', { provider: req.params.provider, ok: r.ok }); return r; }));
router.post('/integrations/refresh-all', refreshLimiter, wrap(async (req) => {
  const out = {}; for (const p of ['ga4', 'search_console']) out[p] = await health.refresh(p, {});
  try { out.snapshot = await snapshots.captureDay({}); } catch (e) { out.snapshot = { error: 'snapshot failed' }; }
  await audit(req, 'refresh_all', { results: Object.fromEntries(Object.entries(out).map(([k, v]) => [k, v && v.ok !== false])) }); return out;
}));

// ── seller registration alert settings and test ──
router.get('/seller-alerts', wrap(() => alerts.status({})));
router.put('/seller-alerts', wrap(async (req) => {
  const b = req.body || {}; const next = await alerts.setPrefs({ sms_enabled: b.sms_enabled, email_enabled: b.email_enabled, userId: req.user.id }); return next;
}));
router.post('/seller-alerts/test', refreshLimiter, wrap(async (req) => { const r = await alerts.sendTest({ userId: req.user.id }); return r; }));
router.put('/digest', wrap(async (req) => comms.setDigestSettings({ enabled: req.body && req.body.enabled, hour_et: req.body && req.body.hour_et })));

// ── finance writes (own tables only) ──
router.put('/finance/goals', wrap(async (req) => { const b = req.body || {}; const r = await finance.setGoal({ month: b.month, metric: b.metric, target_cents: b.target_cents, userId: req.user.id }); await audit(req, 'goal_set', r); return r; }));
router.post('/finance/expenses', wrap(async (req) => { const r = await finance.addExpense({ ...(req.body || {}), userId: req.user.id }); await audit(req, 'expense_added', { category: r.category, amount_cents: r.amount_cents }); return r; }));
router.delete('/finance/expenses/:id', wrap(async (req) => ({ deleted: await finance.deleteExpense(req.params.id) })));
router.post('/finance/project', wrap(async (req) => finance.projectScenario(req.body || {})));
router.get('/finance/scenarios', wrap(() => finance.listScenarios()));
router.post('/finance/scenarios', wrap(async (req) => finance.saveScenario({ name: req.body && req.body.name, inputs: req.body && req.body.inputs, userId: req.user.id })));
router.delete('/finance/scenarios/:id', wrap(async (req) => ({ deleted: await finance.deleteScenario(req.params.id) })));

// ── marketing planning writes (own tables only) ──
router.post('/campaigns', wrap(async (req) => { const r = await planning.createCampaign(req.body || {}, req.user.id); await audit(req, 'campaign_created', { id: r.id }); return r; }));
router.put('/campaigns/:id', wrap(async (req) => { const r = await planning.updateCampaign(req.params.id, req.body || {}); if (!r) { const e = new Error('Campaign not found.'); e.status = 404; throw e; } return r; }));
router.delete('/campaigns/:id', wrap(async (req) => ({ deleted: await planning.deleteCampaign(req.params.id) })));
router.post('/assets', wrap(async (req) => planning.createAsset(req.body || {}, req.user.id)));
router.delete('/assets/:id', wrap(async (req) => ({ deleted: await planning.deleteAsset(req.params.id) })));
router.post('/campaigns/:id/assets/:assetId', wrap(async (req) => planning.linkAsset(req.params.id, req.params.assetId)));
router.delete('/campaigns/:id/assets/:assetId', wrap(async (req) => ({ deleted: await planning.unlinkAsset(req.params.id, req.params.assetId) })));
router.put('/budgets', wrap(async (req) => { const r = await planning.upsertBudget(req.body || {}, req.user.id); await audit(req, 'budget_set', { id: r.id, platform: r.platform }); return r; }));
router.delete('/budgets/:id', wrap(async (req) => ({ deleted: await planning.deleteBudget(req.params.id) })));
router.post('/calendar', wrap(async (req) => planning.createPost(req.body || {}, req.user.id)));
router.put('/calendar/:id', wrap(async (req) => { const r = await planning.updatePost(req.params.id, req.body || {}, req.user.id); if (!r) { const e = new Error('Entry not found.'); e.status = 404; throw e; } if (req.body && req.body.status === 'approved') await audit(req, 'calendar_approved', { id: r.id }); return r; }));
router.delete('/calendar/:id', wrap(async (req) => ({ deleted: await planning.deletePost(req.params.id) })));

// ── public statistics: designed, disabled ──
const PUBLIC_KEY = 'command_center.public_stats';
router.get('/public-stats', wrap(async () => {
  const r = (await db.query(`SELECT value FROM platform_config WHERE key = $1`, [PUBLIC_KEY]).catch(() => ({ rows: [] }))).rows[0];
  const v = (r && r.value) || {};
  return { enabled: false, selected: [], stored: { enabled: v.enabled === true, selected: Array.isArray(v.selected) ? v.selected : [] },
    candidates: ['registered_buyers', 'participating_businesses', 'listed_merchandise', 'published_auctions', 'upcoming_estate_sales'],
    note: 'Public statistics are disabled by default and nothing is shown publicly. Turning any on needs an explicit owner decision and a separate, reviewed public endpoint that returns only these rounded aggregate counts. No public route exists today.' };
}));

module.exports = router;
