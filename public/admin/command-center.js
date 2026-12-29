(function () {
  'use strict';
  var token = localStorage.getItem('token');
  if (!token) location.href = '/login.html?next=' + encodeURIComponent('/admin/command-center.html');
  var BASE = '/api/admin/command-center';
  var TABS = [['overview', 'Executive Overview'], ['growth', 'Growth & Customers'], ['seo', 'SEO & Search'], ['marketing', 'Marketing & Campaigns'], ['finance', 'Financial & Calculator'], ['comms', 'Communications'], ['integrations', 'Integrations & Data Health']];
  var state = { tab: (location.hash || '#overview').slice(1), period: 'last_30_days' };
  var view = document.getElementById('view'); var msg = document.getElementById('msg');

  function h(tag, attrs) {
    var el = document.createElement(tag);
    if (attrs) Object.keys(attrs).forEach(function (k) { if (k === 'class') el.className = attrs[k]; else if (k === 'text') el.textContent = attrs[k]; else if (k.indexOf('on') === 0) el.addEventListener(k.slice(2), attrs[k]); else if (attrs[k] != null) el.setAttribute(k, attrs[k]); });
    for (var i = 2; i < arguments.length; i++) {
      var c = arguments[i]; if (c == null || c === false) continue;
      if (Array.isArray(c)) { c.forEach(function (x) { if (x) el.appendChild(x.nodeType ? x : document.createTextNode(String(x))); }); continue; }
      el.appendChild(typeof c === 'string' || typeof c === 'number' ? document.createTextNode(String(c)) : c);
    }
    return el;
  }
  function api(path, method, body) {
    var o = { method: method || 'GET', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token } };
    if (body) o.body = JSON.stringify(body);
    return fetch(BASE + path, o).then(function (r) {
      if (r.status === 401) { localStorage.removeItem('token'); location.href = '/login.html'; throw new Error('Session expired'); }
      return r.json().then(function (j) { if (!r.ok || j.success === false) throw new Error(j.message || j.error || 'Request failed'); return j.data; });
    });
  }
  function say(t, bad) { msg.textContent = t || ''; msg.className = 'msg ' + (bad ? 'bad' : 'ok'); }
  function usd(c) { if (c == null) return 'Not available'; return (c < 0 ? '-' : '') + '$' + (Math.abs(c) / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }); }
  function num(n) { return n == null ? 'Not available' : Number(n).toLocaleString('en-US', { maximumFractionDigits: 1 }); }
  function pct(n) { return n == null ? 'n/a' : (n > 0 ? '+' : '') + n + '%'; }
  function when(t) { if (!t) return 'Not recorded'; var d = new Date(t); return isNaN(d) ? 'Not recorded' : d.toLocaleString('en-US', { timeZone: 'America/New_York', dateStyle: 'medium', timeStyle: 'short' }) + ' ET'; }
  function table(cols, rows, empty) {
    if (!rows || !rows.length) return h('p', { class: 'muted', text: empty || 'Nothing to show for this period.' });
    var t = h('table', null, h('thead', null, h('tr', null, cols.map(function (c) { return h('th', { class: c.n ? 'n' : '', text: c.label }); }))));
    var b = h('tbody');
    rows.forEach(function (r) { b.appendChild(h('tr', null, cols.map(function (c) { var v = c.get ? c.get(r) : r[c.key]; return h('td', { class: c.n ? 'n' : '' }, v == null ? '' : (v.nodeType ? v : String(v))); }))); });
    t.appendChild(b); return h('div', { class: 'tw' }, t);
  }
  function card(title, body, sub) { return h('div', { class: 'card' }, title ? h('h2', { text: title }) : null, sub ? h('p', { class: 'muted', text: sub }) : null, body); }
  function note(t) { return h('div', { class: 'note', text: t }); }
  function pill(s) { return h('span', { class: 'pill st-' + s, text: String(s).replace(/_/g, ' ') }); }
  function field(label, input) { return h('label', null, label, input); }
  function inp(name, type, val, ph) { var i = h('input', { name: name, type: type || 'text', placeholder: ph || '' }); if (val != null) i.value = val; return i; }
  function sel(name, opts, val) { var s = h('select', { name: name }); opts.forEach(function (o) { var v = Array.isArray(o) ? o[0] : o; var l = Array.isArray(o) ? o[1] : String(o).replace(/_/g, ' '); var op = h('option', { value: v, text: l }); if (v === val) op.selected = true; s.appendChild(op); }); return s; }
  function vals(form) { var o = {}; Array.prototype.forEach.call(form.querySelectorAll('input,select,textarea'), function (e) { if (e.name) o[e.name] = e.value; }); return o; }
  function cents(v) { var n = Number(String(v || '0').replace(/[$,]/g, '')); return Math.round(n * 100); }
  function periodQs() { var q = '?period=' + encodeURIComponent(state.period); if (state.period === 'custom') q += '&from=' + document.getElementById('from').value + '&to=' + document.getElementById('to').value; return q; }
  function fail(x) { say(x.message, true); }
  function delBtn(path) { return h('button', { class: 'btn', text: 'Delete', onclick: function () { if (confirm('Delete this record?')) api(path, 'DELETE').then(show).catch(fail); } }); }

  // Executive Overview
  function metricCard(m) {
    if (m.status === 'unavailable') return h('div', { class: 'card' }, h('div', { class: 'k', text: m.label }), h('div', { class: 'v na', text: 'Not connected' }), h('div', { class: 'd', text: m.reason || '' }), h('div', { class: 'rule', text: m.source || '' }));
    var money = m.unit === 'cents'; var g = m.growth_pct;
    return h('div', { class: 'card' }, h('div', { class: 'k', text: m.label }), h('div', { class: 'v', text: money ? usd(m.value) : num(m.value) }),
      m.previous != null ? h('div', { class: 'd' }, 'Before: ' + (money ? usd(m.previous) : num(m.previous)) + ' ', h('span', { class: g == null ? '' : g >= 0 ? 'up' : 'down', text: '(' + pct(g) + ')' })) : null,
      h('div', { class: 'rule', text: (m.rule || '') + (m.source ? ' Source: ' + m.source : '') }));
  }
  function loadOverview() {
    return api('/overview' + periodQs()).then(function (d) {
      document.getElementById('periodNote').textContent = d.period.description;
      var groups = {}; var order = [];
      d.metrics.forEach(function (m) { var g = m.group || 'Other'; if (!groups[g]) { groups[g] = []; order.push(g); } groups[g].push(m); });
      var out = h('div');
      out.appendChild(note('Counting period: ' + d.period.description + (d.comparison ? '. Compared with: ' + d.comparison.description + ' (' + d.comparison.basis + ').' : '. No comparison for this period.')));
      order.forEach(function (g) { out.appendChild(h('h3', { text: g })); out.appendChild(h('div', { class: 'grid' }, groups[g].map(metricCard))); });
      return out;
    });
  }

  // Growth
  function rowsOf(x) { return Array.isArray(x) ? x : (x && (x.rows || x.stages)) || []; }
  function unavailable(x) { return x && x.status === 'unavailable' ? note('Not connected: ' + (x.reason || 'source could not be read')) : null; }
  function stageTable(x, who) { return unavailable(x) || h('div', null, table([{ label: 'Stage', key: 'label' }, { label: who, get: function (r) { return r.value == null ? 'Not available' : r.value; }, n: 1 }, { label: 'Note', get: function (r) { return r.note || ''; } }], rowsOf(x)), x && x.rule ? h('p', { class: 'muted', text: x.rule }) : null); }
  function loadGrowth() {
    return api('/growth' + periodQs()).then(function (d) {
      var out = h('div'); var av = d.active_vs_registered;
      out.appendChild(card('Members by type', unavailable(d.breakdown) || table([{ label: 'Type', key: 'label' }, { label: 'Total', key: 'total', n: 1 }, { label: 'New in period', key: 'in_period', n: 1 }], rowsOf(d.breakdown))));
      out.appendChild(card('Registered versus active (last 90 days)', unavailable(av) || (av ? h('div', null, h('p', { text: 'Buyers: ' + av.buyers_active_90d + ' active of ' + av.buyers_registered + ' registered. Sellers: ' + av.sellers_active_90d + ' active of ' + av.sellers_registered + ' registered.' }), h('p', { class: 'muted', text: av.rule })) : null)));
      out.appendChild(card('Seller activation funnel', stageTable(d.seller_funnel, 'Sellers')));
      out.appendChild(card('Buyer acquisition, activation and retention', stageTable(d.buyer_funnel, 'Buyers')));
      var acq = d.acquisition;
      out.appendChild(card('Acquisition by source and campaign (first touch)', unavailable(acq) || h('div', null, table([{ label: 'Source', key: 'source' }, { label: 'Campaign', key: 'campaign' }, { label: 'Members', key: 'members', n: 1 }], rowsOf(acq)), acq ? h('p', { class: 'muted', text: acq.attributed_members + ' of ' + acq.total_members + ' members have a recorded first touch. ' + (acq.rule || '') }) : null)));
      var geo = d.geography;
      out.appendChild(card('Geography', unavailable(geo) || h('div', null, h('h3', { text: 'New sellers by state' }), table([{ label: 'State', key: 'state' }, { label: 'Sellers', key: 'sellers', n: 1 }], geo && geo.sellers), h('h3', { text: 'Visitors by state' }), table([{ label: 'State', key: 'state' }, { label: 'Visitors', key: 'visitors', n: 1 }], geo && geo.visitors), geo ? h('p', { class: 'muted', text: geo.note }) : null)));
      var st = d.stalled_onboarding;
      out.appendChild(card('Stalled seller onboarding', unavailable(st) || h('div', null, table([{ label: 'Stage', key: 'stage' }, { label: 'Sellers', key: 'sellers', n: 1 }, { label: 'Need attention', key: 'needs_attention', n: 1 }], st && st.by_stage), h('h3', { text: 'Stalled longest' }), table([{ label: 'Seller', key: 'display_name' }, { label: 'Type', key: 'seller_type' }, { label: 'Stage', key: 'stage' }, { label: 'Days', key: 'days_stalled', n: 1 }], st && st.stalled, 'None stalled beyond the threshold.'), st ? h('p', { class: 'muted', text: st.note }) : null)));
      return out;
    });
  }

  // SEO
  function siteBlock(name, g, s) {
    var out = h('div', { class: 'card' }, h('h2', { text: name }));
    if (g) {
      out.appendChild(h('p', { text: 'Analytics: ' + num(g.totals.sessions) + ' sessions, ' + num(g.totals.active_users) + ' users, ' + num(g.totals.page_views) + ' page views, engagement ' + (g.totals.engagement_rate != null ? Math.round(g.totals.engagement_rate * 100) + '%' : 'n/a') + '.' }));
      if (g.by_host && g.by_host.length > 1) { out.appendChild(h('h3', { text: 'By website' })); out.appendChild(table([{ label: 'Website', key: 'host' }, { label: 'Sessions', key: 'sessions', n: 1 }, { label: 'Users', key: 'users', n: 1 }, { label: 'Page views', key: 'page_views', n: 1 }], g.by_host)); out.appendChild(h('p', { class: 'muted', text: 'One analytics property covers both sites. Users are counted per website here; a person who visits both appears in each row but once in the property total.' })); }
      out.appendChild(h('h3', { text: 'Traffic sources' })); out.appendChild(table([{ label: 'Source', key: 'source' }, { label: 'Medium', key: 'medium' }, { label: 'Sessions', key: 'sessions', n: 1 }], g.sources.slice(0, 12)));
      out.appendChild(h('h3', { text: 'Landing pages' })); out.appendChild(table([{ label: 'Page', key: 'page' }, { label: 'Sessions', key: 'sessions', n: 1 }], g.landing_pages.slice(0, 10)));
      if (g.ai_search_referrals && g.ai_search_referrals.length) { out.appendChild(h('h3', { text: 'Search-assistant referrals' })); out.appendChild(table([{ label: 'Source', key: 'source' }, { label: 'Sessions', key: 'sessions', n: 1 }], g.ai_search_referrals)); }
    }
    if (s) {
      out.appendChild(h('h3', { text: 'Search performance' }));
      out.appendChild(h('p', { text: s.totals.clicks + ' clicks, ' + s.totals.impressions + ' impressions, average position ' + (s.totals.position != null ? Math.round(s.totals.position * 10) / 10 : 'n/a') + '.' }));
      out.appendChild(table([{ label: 'Query', key: 'query' }, { label: 'Clicks', key: 'clicks', n: 1 }, { label: 'Impressions', key: 'impressions', n: 1 }], s.queries.slice(0, 12)));
      out.appendChild(h('h3', { text: 'Sitemaps' })); out.appendChild(table([{ label: 'Sitemap', key: 'path' }, { label: 'Submitted URLs', key: 'submitted', n: 1 }, { label: 'Errors', key: 'errors', n: 1 }], s.sitemaps, 'No sitemap information.'));
      out.appendChild(h('p', { class: 'muted', text: s.coverage_note }));
    }
    return out;
  }
  function loadSeo() {
    return api('/seo').then(function (d) {
      var out = h('div'); var steps = [];
      d.readiness.ga4.missing.forEach(function (s) { if (steps.indexOf(s) < 0) steps.push(s); });
      d.readiness.search_console.missing.forEach(function (s) { if (steps.indexOf(s) < 0) steps.push(s); });
      if (steps.length) out.appendChild(card('Connect Google reporting', h('ul', { class: 'steps' }, steps.map(function (s) { return h('li', { text: s }); })), 'Until these are done, search and analytics numbers are not shown, and nothing is estimated.'));
      var ga = (d.ga4 && d.ga4.payload && d.ga4.payload.sites) || {}; var gs = (d.search_console && d.search_console.payload && d.search_console.payload.sites) || {};
      [['shared', 'Both websites combined'], ['www', 'www.advantage.bid (search only)'], ['bid', 'bid.advantage.bid (search only)']].forEach(function (p) { if (ga[p[0]] || gs[p[0]]) out.appendChild(siteBlock(p[1], ga[p[0]], gs[p[0]])); });
      out.appendChild(card('Notes', h('ul', { class: 'steps' }, d.site_notes.map(function (s) { return h('li', { text: s }); }))));
      var b = h('button', { class: 'btn', text: 'Refresh Google reports', onclick: function () { b.disabled = true; api('/integrations/refresh-all', 'POST').then(function () { say('Refresh finished.'); show(); }).catch(fail).then(function () { b.disabled = false; }); } });
      out.appendChild(b); return out;
    });
  }

  // Marketing
  function loadMarketing() {
    return api('/marketing' + periodQs()).then(function (d) {
      var out = h('div'); out.appendChild(note(d.guardrail));
      var f = h('form', { class: 'form', onsubmit: function (e) { e.preventDefault(); var v = vals(f); v.budget_cents = cents(v.budget); v.actual_spend_cents = cents(v.spend); api('/campaigns', 'POST', v).then(function () { say('Campaign saved.'); show(); }).catch(fail); } },
        field('Name', inp('name')), field('Category', sel('category', d.categories)), field('Objective', inp('objective')), field('Industry', inp('target_industry')), field('Audience', inp('target_audience')), field('Geography', inp('geography')), field('Channel', inp('channel')), field('Landing page', inp('landing_page')), field('Offer', inp('offer')), field('Campaign tag (utm_campaign)', inp('utm_campaign')), field('Start', inp('start_date', 'date')), field('End', inp('end_date', 'date')), field('Budget ($)', inp('budget')), field('Actual spend ($)', inp('spend')), field('Status', sel('status', ['draft', 'planned', 'active', 'paused', 'completed', 'cancelled'])), h('button', { class: 'btn primary', text: 'Add campaign' }));
      out.appendChild(card('Campaigns', h('div', null, table([{ label: 'Name', key: 'name' }, { label: 'Category', get: function (r) { return r.category.replace(/_/g, ' '); } }, { label: 'Channel', key: 'channel' }, { label: 'Status', key: 'status' }, { label: 'Budget', get: function (r) { return usd(Number(r.budget_cents)); }, n: 1 }, { label: 'Spent', get: function (r) { return usd(Number(r.actual_spend_cents)); }, n: 1 }, { label: '', get: function (r) { return delBtn('/campaigns/' + r.id); } }], d.campaigns, 'No campaigns yet.'), f), 'Records for planning and reporting. Creating one does not create an ad anywhere.'));
      out.appendChild(card('Campaign performance', table([{ label: 'Campaign tag', key: 'campaign' }, { label: 'Source', key: 'source' }, { label: 'Visitors', key: 'visitors', n: 1 }, { label: 'Registrations', key: 'registrations', n: 1 }, { label: 'Provider spend', get: function (r) { return r.spend_cents == null ? 'Not reported' : usd(r.spend_cents); }, n: 1 }, { label: 'Cost per registration', get: function (r) { return r.cost_per_registration_cents == null ? 'n/a' : usd(r.cost_per_registration_cents); }, n: 1 }], d.performance.rows, d.performance.unavailable || 'No attributed activity in this period.'), d.performance.basis));
      var bf = h('form', { class: 'form', onsubmit: function (e) { e.preventDefault(); var v = vals(bf); v.planned_cents = cents(v.planned); v.committed_cents = cents(v.committed); v.actual_cents = cents(v.actual); api('/budgets', 'PUT', v).then(function () { say('Budget saved.'); show(); }).catch(fail); } },
        field('Month (first day)', inp('month', 'date', String(d.budgets.month).slice(0, 10))), field('Platform', sel('platform', d.platforms)), field('Planned ($)', inp('planned')), field('Committed ($)', inp('committed')), field('Actual ($)', inp('actual')), field('Alert at (%)', inp('alert_threshold_pct', 'number', 80)), h('button', { class: 'btn primary', text: 'Save budget line' }));
      out.appendChild(card('Budgets for ' + String(d.budgets.month).slice(0, 7), h('div', null, table([{ label: 'Platform', key: 'platform' }, { label: 'Planned', get: function (r) { return usd(Number(r.planned_cents)); }, n: 1 }, { label: 'Committed', get: function (r) { return usd(Number(r.committed_cents)); }, n: 1 }, { label: 'Actual', get: function (r) { return usd(Number(r.actual_cents)); }, n: 1 }, { label: 'Used', get: function (r) { return r.utilization_pct == null ? 'n/a' : r.utilization_pct + '%'; }, n: 1 }, { label: 'Alert', get: function (r) { return r.over_limit ? pill('error') : r.over_threshold ? pill('partial') : ''; } }, { label: '', get: function (r) { return delBtn('/budgets/' + r.id); } }], d.budgets.lines, 'No budget lines.'), bf), d.budgets.note));
      var cf = h('form', { class: 'form', onsubmit: function (e) { e.preventDefault(); api('/calendar', 'POST', vals(cf)).then(function () { say('Entry saved.'); show(); }).catch(fail); } },
        field('Platform', sel('platform', d.calendar_platforms)), field('Title', inp('title')), field('Copy', inp('copy')), field('Media reference', inp('media_ref')), field('Scheduled', inp('scheduled_at', 'datetime-local')), h('button', { class: 'btn primary', text: 'Add to calendar' }));
      out.appendChild(card('Social content calendar', h('div', null, table([{ label: 'When', get: function (r) { return when(r.scheduled_at); } }, { label: 'Platform', key: 'platform' }, { label: 'Title', key: 'title' }, { label: 'Status', key: 'status' }, { label: '', get: function (r) { return r.status === 'published' ? '' : h('span', null, r.status !== 'approved' ? h('button', { class: 'btn', text: 'Approve', onclick: function () { api('/calendar/' + r.id, 'PUT', { status: 'approved', copy: r.copy, media_ref: r.media_ref, scheduled_at: r.scheduled_at, campaign_id: r.campaign_id }).then(show).catch(fail); } }) : null, ' ', delBtn('/calendar/' + r.id)); } }], d.calendar, 'No entries yet.'), cf), 'Approving records your approval only. Posting is done through the social publishing tools with their own authorization; nothing is published from this screen.'));
      var af = h('form', { class: 'form', onsubmit: function (e) { e.preventDefault(); api('/assets', 'POST', vals(af)).then(function () { say('Asset saved.'); show(); }).catch(fail); } },
        field('Kind', sel('kind', d.asset_kinds)), field('Title', inp('title')), field('Storage address or link', inp('storage_ref')), field('Text (for copy)', inp('body')), h('button', { class: 'btn primary', text: 'Add asset' }));
      out.appendChild(card('Marketing asset library', h('div', null, table([{ label: 'Kind', get: function (r) { return r.kind.replace(/_/g, ' '); } }, { label: 'Title', key: 'title' }, { label: 'Reference', key: 'storage_ref' }, { label: 'Campaigns', get: function (r) { return (r.campaigns || []).map(function (c) { return c.name; }).join(', '); } }, { label: '', get: function (r) { return delBtn('/assets/' + r.id); } }], d.assets, 'No assets yet.'), af), 'References existing storage. No files are copied or uploaded here.'));
      return out;
    });
  }

  // Finance
  function loadFinance() {
    return Promise.all([api('/finance'), api('/finance/assumptions')]).then(function (r) {
      var d = r[0], as = r[1], a = d.actual, g = d.goals, out = h('div');
      out.appendChild(note('ACTUAL figures are recorded settlements and expenses. ESTIMATE and PROJECTION figures are labeled and never mixed into the actuals. The calculator reads the current approved pricing from the platform.'));
      out.appendChild(card('Actual, ' + a.period.description, h('div', null, table([{ label: 'Line', key: 'label' }, { label: 'Amount', get: function (l) { return usd(l.cents); }, n: 1 }, { label: 'Note', get: function (l) { return l.note || ''; } }], a.lines), h('p', { text: 'Recorded revenue: ' + usd(a.revenue_cents) + '. Recorded expenses: ' + usd(a.expense_cents) + '. Profit: ' + usd(a.profit_cents) + ' (' + a.profit_status + ').' }), a.gaps.length ? note(a.gaps.join(' ')) : null)));
      out.appendChild(card('Month-end estimate', h('p', { text: d.estimate.basis + ': revenue ' + usd(d.estimate.estimated_revenue_cents) + ', profit ' + usd(d.estimate.estimated_profit_cents) + '. ' + d.estimate.caveat })));
      var gf = h('form', { class: 'form', onsubmit: function (e) { e.preventDefault(); var v = vals(gf); api('/finance/goals', 'PUT', { month: g.month, metric: v.metric, target_cents: cents(v.target) }).then(function () { say('Goal saved.'); show(); }).catch(fail); } }, field('Goal', sel('metric', ['revenue', 'profit'])), field('Target for ' + String(g.month).slice(0, 7) + ' ($)', inp('target')), h('button', { class: 'btn primary', text: 'Set goal' }));
      out.appendChild(card('Monthly goals', h('div', null, h('p', { text: 'Revenue goal: ' + (g.revenue.target_cents == null ? 'not set' : usd(g.revenue.target_cents) + ' (' + (g.revenue.progress_pct == null ? 'n/a' : g.revenue.progress_pct + '%') + ' reached)') }), h('p', { text: 'Profit goal: ' + (g.profit.target_cents == null ? 'not set' : usd(g.profit.target_cents) + ' (' + (g.profit.progress_pct == null ? 'n/a' : g.profit.progress_pct + '%') + ' reached, ' + g.profit.actual_status + ')') }), gf), g.note));
      var ef = h('form', { class: 'form', onsubmit: function (e) { e.preventDefault(); var v = vals(ef); api('/finance/expenses', 'POST', { month: v.month, category: v.category, label: v.label, amount_cents: cents(v.amount) }).then(function () { say('Expense recorded.'); show(); }).catch(fail); } }, field('Month (first day)', inp('month', 'date', String(g.month).slice(0, 10))), field('Category', sel('category', ['software', 'marketing', 'other'])), field('Description', inp('label')), field('Amount ($)', inp('amount')), h('button', { class: 'btn primary', text: 'Record expense' }));
      out.appendChild(card('Recorded expenses', h('div', null, table([{ label: 'Month', get: function (x) { return String(x.month).slice(0, 7); } }, { label: 'Category', key: 'category' }, { label: 'Description', key: 'label' }, { label: 'Amount', get: function (x) { return usd(Number(x.amount_cents)); }, n: 1 }, { label: '', get: function (x) { return delBtn('/finance/expenses/' + x.id); } }], d.expenses, 'No manual expenses recorded.'), ef), 'Software and other costs are entered by hand because the platform does not record them elsewhere.'));
      var rec = as.recorded || {}; var res = h('div');
      var cf = h('form', { class: 'form' },
        field('Auctions per month', inp('auctions_per_month', 'number', rec.auctions_per_month_90d || 4)), field('Average sold total per auction ($)', inp('avg', 'number', rec.avg_hammer_per_auction_cents ? rec.avg_hammer_per_auction_cents / 100 : 25000)), field('Professional share of auctions (%)', inp('professional_share_pct', 'number', rec.professional_share_of_auctions == null ? 60 : rec.professional_share_of_auctions)),
        field('Storefront volume per month ($)', inp('sf', 'number', 0)), field('Share sold on seller websites (%)', inp('storefront_website_share_pct', 'number', 0)), field('Monthly growth (%)', inp('monthly_growth_pct', 'number', 0)),
        field('Processor rate (basis points)', inp('processor_rate_bps', 'number', rec.processor_effective_rate_bps || 290)), field('Marketing per month ($)', inp('mk', 'number', 0)), field('Software per month ($)', inp('sw', 'number', 0)), field('Other per month ($)', inp('ot', 'number', 0)), field('Months', inp('months', 'number', 12)),
        h('button', { class: 'btn primary', type: 'button', text: 'Project', onclick: function () {
          var v = vals(cf);
          api('/finance/project', 'POST', { auctions_per_month: Number(v.auctions_per_month), avg_hammer_per_auction_cents: cents(v.avg), professional_share_pct: Number(v.professional_share_pct), storefront_monthly_volume_cents: cents(v.sf), storefront_website_share_pct: Number(v.storefront_website_share_pct), monthly_growth_pct: Number(v.monthly_growth_pct), processor_rate_bps: Number(v.processor_rate_bps), marketing_monthly_cents: cents(v.mk), software_monthly_cents: cents(v.sw), other_monthly_cents: cents(v.ot), months: Number(v.months) }).then(function (p) {
            res.textContent = ''; res.appendChild(note(p.basis + '. ' + p.notes.join(' ')));
            res.appendChild(table([{ label: 'Month', key: 'month' }, { label: 'Auctions', key: 'auctions', n: 1 }, { label: 'Sales volume', get: function (x) { return usd(x.sales_volume_cents); }, n: 1 }, { label: 'Revenue', get: function (x) { return usd(x.revenue_cents); }, n: 1 }, { label: 'Expenses', get: function (x) { return usd(x.expense_cents); }, n: 1 }, { label: 'Profit', get: function (x) { return usd(x.profit_cents); }, n: 1 }], p.rows));
            res.appendChild(h('p', { text: 'Total profit over ' + p.rows.length + ' months: ' + usd(p.totals.profit_cents) + '. First profitable month: ' + (p.break_even_month || 'none in this range') + '.' }));
          }).catch(fail); } }));
      var px = as.pricing;
      out.appendChild(card('Growth calculator (projection only)', h('div', null, cf, res), 'Current approved pricing: Professional platform fee ' + px.professional_platform_fee_bps / 100 + '%, processing ' + px.processing_fee_bps / 100 + '%, Individual buyer premium ' + px.individual_buyer_premium_bps / 100 + '%, Storefront ' + px.storefront_website_bps / 100 + '% website and ' + px.storefront_marketplace_bps / 100 + '% marketplace. Changing a number here changes nothing live.'));
      return out;
    });
  }

  // Communications
  function kv(o) { return o ? Object.keys(o).map(function (k) { return k.replace(/_/g, ' ') + ': ' + (o[k] && typeof o[k] === 'object' ? JSON.stringify(o[k]) : o[k]); }).join('; ') : 'Not available'; }
  function loadComms() {
    return api('/communications' + periodQs()).then(function (d) {
      var out = h('div'); var s = d.report.sections; var sa = d.seller_alerts; var dest = sa.destinations || {};
      var smsBox = h('input', { type: 'checkbox' }); smsBox.checked = !!sa.prefs.sms_enabled; var emBox = h('input', { type: 'checkbox' }); emBox.checked = !!sa.prefs.email_enabled;
      var save = h('button', { class: 'btn primary', text: 'Save', onclick: function () { api('/seller-alerts', 'PUT', { sms_enabled: smsBox.checked, email_enabled: emBox.checked }).then(function () { say('Preferences saved.'); }).catch(fail); } });
      var test = h('button', { class: 'btn', text: 'Send a test alert', onclick: function () { if (!confirm('Send one clearly labeled test alert to the verified owner destinations?')) return; test.disabled = true; api('/seller-alerts/test', 'POST').then(function (r) { say('Test result: text ' + r.sms + ', email ' + r.email + (r.error ? ' (' + r.error + ')' : '')); show(); }).catch(fail).then(function () { test.disabled = false; }); } });
      out.appendChild(card('Seller registration alerts', h('div', null,
        h('p', { class: 'muted', text: 'An alert goes to the owner as soon as a seller account, or a new seller capability, is committed. Text and email are independent. Destinations are the verified owner phone and the owner notice email list.' }),
        h('p', null, h('label', null, smsBox, ' Send a text'), ' ', h('label', null, emBox, ' Send an email'), ' ', save, ' ', test),
        h('p', { class: 'muted', text: 'Text destinations: ' + ((dest.sms || []).join(', ') || dest.sms_problem || 'none') + '. Email destinations: ' + ((dest.email || []).join(', ') || dest.email_problem || 'none') + '.' }),
        table([{ label: 'When', get: function (r) { return when(r.created_at); } }, { label: 'Reason', key: 'trigger' }, { label: 'Type', key: 'seller_type' }, { label: 'Text', key: 'sms_status' }, { label: 'Email', key: 'email_status' }, { label: 'Problem', key: 'last_error' }], sa.recent, 'No alerts yet.'))));
      [['Sales alert subscribers', s.sales_alerts], ['Newsletter', s.newsletter], ['Email delivery', s.email_delivery], ['Unsubscribes', s.unsubscribes], ['Sasha conversations and handoffs', s.sasha], ['Seller activation messages', s.seller_activation_messages], ['Seller registration alerts in period', s.seller_registration_alerts]].forEach(function (x) { out.appendChild(card(x[0], h('p', { text: kv(x[1]) }))); });
      out.appendChild(card('Owner alerts by type', table([{ label: 'Type', key: 'alert_type' }, { label: 'Total', key: 'total', n: 1 }, { label: 'Sent', key: 'sent', n: 1 }, { label: 'Not sent', key: 'not_sent', n: 1 }], s.owner_alerts, 'None in this period.')));
      out.appendChild(card('Daily executive digest (foundation)', h('p', { text: 'Settings: ' + (d.digest.settings.enabled ? 'on' : 'off') + ' at ' + d.digest.settings.hour_et + ':00 ET. ' + d.digest.note })));
      if (d.report.unavailable.length) out.appendChild(note('Some sources could not be read: ' + d.report.unavailable.map(function (u) { return u.key; }).join(', ') + '.'));
      return out;
    });
  }

  // Integrations
  function loadIntegrations() {
    return api('/integrations').then(function (d) {
      var out = h('div'); var all = h('button', { class: 'btn primary', text: 'Refresh all statistics', onclick: function () { all.disabled = true; say('Refreshing...'); api('/integrations/refresh-all', 'POST').then(function () { say('Refresh complete.'); show(); }).catch(fail).then(function () { all.disabled = false; }); } });
      out.appendChild(h('p', null, all));
      out.appendChild(h('div', { class: 'grid' }, d.items.map(function (i) {
        return h('div', { class: 'card' }, h('div', { class: 'k', text: i.name }), h('p', null, pill(i.status)), h('div', { class: 'd', text: i.detail }),
          h('div', { class: 'rule', text: 'Last success: ' + when(i.last_success_at) + (i.period ? '. Period: ' + i.period : '') }), i.last_error ? h('div', { class: 'rule bad', text: 'Last problem: ' + i.last_error }) : null,
          i.metrics && i.metrics.length ? h('div', { class: 'rule', text: 'Provides: ' + i.metrics.join(', ') }) : null,
          i.owner_actions && i.owner_actions.length ? h('ul', { class: 'steps' }, i.owner_actions.map(function (a) { return h('li', { text: a }); })) : null,
          i.can_refresh ? h('button', { class: 'btn', text: 'Refresh', onclick: function () { api('/integrations/' + i.key + '/refresh', 'POST').then(function (x) { say(x.ok ? 'Refreshed.' : 'Not refreshed: ' + (x.error || 'unknown')); show(); }).catch(fail); } }) : null);
      })));
      return out;
    });
  }

  var LOADERS = { overview: loadOverview, growth: loadGrowth, seo: loadSeo, marketing: loadMarketing, finance: loadFinance, comms: loadComms, integrations: loadIntegrations };
  var PERIODIC = { overview: 1, growth: 1, marketing: 1, comms: 1 };
  function show() {
    if (!LOADERS[state.tab]) state.tab = 'overview';
    document.getElementById('bar').style.display = PERIODIC[state.tab] ? '' : 'none';
    Array.prototype.forEach.call(document.querySelectorAll('.tab'), function (t) { t.setAttribute('aria-selected', t.getAttribute('data-tab') === state.tab ? 'true' : 'false'); });
    view.textContent = 'Loading...';
    LOADERS[state.tab]().then(function (el) { view.textContent = ''; view.appendChild(el); }).catch(function (e) { view.textContent = ''; view.appendChild(note('This section could not be loaded: ' + e.message)); });
  }
  var tabs = document.getElementById('tabs');
  TABS.forEach(function (t) { tabs.appendChild(h('button', { class: 'tab', role: 'tab', 'data-tab': t[0], text: t[1], onclick: function () { state.tab = t[0]; location.hash = t[0]; show(); } })); });
  var ps = document.getElementById('period');
  api('/periods').then(function (d) { d.presets.forEach(function (p) { ps.appendChild(h('option', { value: p.key, text: p.label })); }); ps.value = state.period; });
  ps.addEventListener('change', function () { state.period = ps.value; document.getElementById('customBox').hidden = ps.value !== 'custom'; if (ps.value !== 'custom') show(); });
  document.getElementById('reload').addEventListener('click', show);
  show();
})();
