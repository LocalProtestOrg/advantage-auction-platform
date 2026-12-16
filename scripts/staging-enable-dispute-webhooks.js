#!/usr/bin/env node
/* STAGING / Stripe TEST only: subscribe the staging test-mode webhook endpoint to the dispute events the app handles
 * (charge.dispute.created / updated / closed). It refuses any live key and any endpoint that is not the staging URL. */
if (!/^sk_test_/.test(process.env.STRIPE_SECRET_KEY || '')) { console.error('REFUSE: not a TEST key'); process.exit(2); }
const S = require('stripe');
(async () => {
  const s = new S(process.env.STRIPE_SECRET_KEY);
  const want = ['charge.dispute.created', 'charge.dispute.updated', 'charge.dispute.closed'];
  const list = await s.webhookEndpoints.list({ limit: 20 });
  const ep = list.data.find((e) => e.url.startsWith('https://advantage-staging-production.up.railway.app/'));
  if (!ep) throw new Error('staging endpoint not found');
  const merged = Array.from(new Set([...ep.enabled_events, ...want]));
  await s.webhookEndpoints.update(ep.id, { enabled_events: merged });
  console.log('UPDATED events now:', merged.join(','));
})().catch((e) => { console.error('ERR', e.message); process.exit(1); });
