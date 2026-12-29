require('dotenv').config();
// Credential-shaped values never reach the logs (src/lib/logRedaction.js); background workers load it too (spawnWorker).
require('./src/lib/logRedaction').install();
const Sentry     = require('@sentry/node');
const express    = require('express');
const path       = require('path');
const fs         = require('fs');
const http       = require('http');
const { fork }   = require('child_process');
const { Server } = require('socket.io');
const helmet     = require('helmet');
const db   = require('./src/db');
const authMiddleware = require('./src/middleware/authMiddleware');
const logger = require('./src/middleware/logger');
const log  = require('./src/lib/logger');

if (process.env.SENTRY_DSN) {
  Sentry.init({
    dsn:         process.env.SENTRY_DSN,
    environment: process.env.NODE_ENV || 'development',
  });
  log.info('startup', 'Sentry initialized');
}

// ── Process-level error handlers — must be first ──────────────────────────────
// Catches unhandled async rejections and synchronous exceptions that escape all
// try/catch blocks. Logs structured context then exits so the process manager
// (or cloud platform) can restart cleanly rather than running in a broken state.
process.on('unhandledRejection', (reason) => {
  if (process.env.SENTRY_DSN) Sentry.captureException(reason instanceof Error ? reason : new Error(String(reason)));
  log.error('process', 'Unhandled promise rejection — exiting', {
    reason: reason instanceof Error ? reason.message : String(reason),
    stack:  reason instanceof Error ? reason.stack    : undefined,
  });
  process.exit(1);
});

process.on('uncaughtException', (err) => {
  if (process.env.SENTRY_DSN) Sentry.captureException(err);
  log.error('process', 'Uncaught exception — exiting', {
    error: err.message,
    stack: err.stack,
  });
  process.exit(1);
});

// ── Startup: env validation ───────────────────────────────────────────────────
const REQUIRED_ENV  = ['JWT_SECRET', 'DATABASE_URL'];
// Stripe is required in production — the platform cannot accept payments without it.
const STRIPE_ENV    = ['STRIPE_SECRET_KEY', 'STRIPE_PUBLISHABLE_KEY', 'STRIPE_WEBHOOK_SECRET'];
const WARN_ONLY_ENV = ['SMTP_HOST', 'SMTP_USER', 'SMTP_PASS'];

const missingRequired = REQUIRED_ENV.filter(k => !process.env[k]);
if (missingRequired.length) {
  console.error(`[startup] FATAL — missing required env vars: ${missingRequired.join(', ')}`);
  process.exit(1);
}

if (process.env.NODE_ENV === 'production') {
  const missingStripe = STRIPE_ENV.filter(k => !process.env[k]);
  if (missingStripe.length) {
    console.error(`[startup] FATAL — missing Stripe env vars in production: ${missingStripe.join(', ')}`);
    process.exit(1);
  }
} else {
  const missingStripe = STRIPE_ENV.filter(k => !process.env[k]);
  if (missingStripe.length) {
    log.warn('startup', 'Stripe not fully configured — payment features unavailable', { missing: missingStripe });
  }
}

const missingWarn = WARN_ONLY_ENV.filter(k => !process.env[k]);
if (missingWarn.length) {
  log.warn('startup', 'missing optional env vars — some features may be unavailable', { missing: missingWarn });
}

const stripeMode = process.env.STRIPE_SECRET_KEY?.startsWith('sk_test_') ? 'TEST'
  : process.env.STRIPE_SECRET_KEY ? 'LIVE' : 'NOT_SET';
// TEST/LIVE key consistency: a secret/publishable mode mismatch is logged loudly here, and the payment
// endpoints refuse requests (503) until it is fixed (src/lib/stripeMode.js). Never prints key material.
require('./src/lib/stripeMode').logStartupModeCheck();
log.info('startup', 'Advantage Auction Platform', {
  env:    process.env.NODE_ENV || 'development',
  db:     process.env.DATABASE_URL?.includes('neon') ? 'NEON' : 'LOCAL',
  stripe: stripeMode,
});

const app = express();
app.set('trust proxy', 1); // Railway sits behind a proxy; req.ip must use X-Forwarded-For
app.use(require('./src/middleware/canonicalHost')); // www.bid.advantage.bid → bid.advantage.bid (first, before any gate/CORS)
const server = http.createServer(app);

// Allowed origins for CORS + socket.io. FRONTEND_URL may be a comma-separated
// list (e.g. the Railway URL AND https://bid.advantage.bid during cutover).
const { allowedOrigins, isOriginAllowed } = require('./src/lib/publicUrls');
const ALLOWED_ORIGINS = allowedOrigins();
const PRIMARY_ORIGIN  = ALLOWED_ORIGINS[0];

const io = new Server(server, {
  cors: {
    origin: ALLOWED_ORIGINS,   // socket.io accepts an array of allowed origins
    methods: ['GET', 'POST'],
  },
});
// Share the io instance with route handlers (req.app.get('io')).
app.set('io', io);
// Phone Sasha live calls: Twilio ConversationRelay WebSocket at /api/voice/relay (refused unless the line is on, the
// handshake is Twilio-signed and it carries a valid relay ticket). Other upgrade paths are left to Socket.IO.
require('./src/services/sasha/phone/relayServer').attach(server);

// ── Socket.IO — auction rooms + per-user rooms (#1 real-time) ──────────────────
const jwt = require('jsonwebtoken');
io.on('connection', (socket) => {
  // Optional auth: a valid token joins the socket to its private user room so it
  // can receive targeted, privacy-safe winning/outbid signals. Anonymous sockets
  // still receive the public lot:update broadcasts.
  try {
    const token = socket.handshake && socket.handshake.auth && socket.handshake.auth.token;
    if (token && process.env.JWT_SECRET) {
      const decoded = jwt.verify(token, process.env.JWT_SECRET);
      // A session ended on the server (signed out, password reset, ...) stays anonymous.
      if (decoded && decoded.id) {
        require('./src/lib/sessionTokens').checkSession(decoded, token)
          .then((check) => { if (check.state !== 'revoked' && socket.connected) socket.join(`user:${decoded.id}`); })
          .catch(() => {});
      }
    }
  } catch (_) { /* invalid/expired token → anonymous socket */ }

  socket.on('joinAuction', (auctionId) => {
    if (typeof auctionId === 'string' && auctionId) socket.join(`auction:${auctionId}`);
  });
});

// ── HTTP middleware ───────────────────────────────────────────────────────────

// Security headers — helmet adds X-Frame-Options, X-Content-Type-Options,
// Strict-Transport-Security, Referrer-Policy, etc. CSP is disabled because the
// HTML pages use inline <script> blocks; it can be enabled with nonces later.
app.use(helmet({ contentSecurityPolicy: false }));
// Content Security Policy in REPORT-ONLY mode (owner-approved 2026-10-15): nothing is blocked; browsers report what a
// policy would block to /api/csp-report so it can be reviewed before any enforcement. Kill switch: CSP_REPORT_ONLY=off.
{
  const csp = require('./src/middleware/cspReportOnly');
  const cspLimiter = require('express-rate-limit')({ windowMs: 60 * 1000, max: 60, standardHeaders: false, legacyHeaders: false });
  app.post('/api/csp-report', cspLimiter, csp.reportParser, csp.receiveReport);
  app.use(csp.cspReportOnly);
}

// Framing exception — ONLY /widgets/* may be embedded by the approved BD parent origins.
// Drops X-Frame-Options (SAMEORIGIN can't allowlist) and sets a narrow CSP frame-ancestors
// for those routes only; every other route keeps helmet's SAMEORIGIN. See the module.
app.use(require('./src/middleware/widgetFraming'));

// CORS
// Public discovery endpoints and widget assets are designed for cross-origin consumption by BD.
app.use((req, res, next) => {
  const isPublicDiscovery = req.path.startsWith('/api/public/')
    || req.path.startsWith('/widgets/')
    || req.path === '/marketplace.css'
    || req.path === '/marketplace-components.js'
    // The official logo files: shown in Advantage.Bid emails and on partner pages (owner request 2026-11-05).
    || req.path.startsWith('/img/brand/');
  const reqOrigin = req.headers.origin;
  // The directory (www.advantage.bid) may POST first-party analytics events, and nothing else.
  const directoryOrigin = require('./src/lib/corsPolicy').directoryOriginFor(reqOrigin, req.path);
  if (isPublicDiscovery) {
    res.header('Access-Control-Allow-Origin', '*');
  } else if (directoryOrigin) {
    res.header('Access-Control-Allow-Origin', directoryOrigin);
    res.header('Vary', 'Origin');
  } else if (reqOrigin && isOriginAllowed(reqOrigin)) {
    // Echo the matching allowed origin (supports the multi-origin cutover window).
    res.header('Access-Control-Allow-Origin', reqOrigin);
    res.header('Vary', 'Origin');
  } else {
    res.header('Access-Control-Allow-Origin', PRIMARY_ORIGIN);
  }
  res.header('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, OPTIONS');
  res.header('Access-Control-Allow-Headers', 'Content-Type, Authorization');
  if (isPublicDiscovery) {
    res.header('Cross-Origin-Resource-Policy', 'cross-origin');
  }
  next();
});

app.options('/{*path}', (req, res) => {
  res.sendStatus(200);
});

// Analytics tag — MOUNT A (patch). Wraps res.send so any HTML sent by a later handler
// (shareMeta for /auction-view.html, /lot.html, /event.html; the /items SSR page) is
// tagged on the way out. MUST be after canonicalHost (308 alias fires first) and CORS,
// and immediately before shareMeta (which res.send()s and never reaches express.static).
// Fail-open, idempotent, head-only, and env-gated (ANALYTICS_TAG_ENABLED). shareMeta is
// not modified. See docs/analytics/ANALYTICS_INTEGRATION_SPEC.md §2–§4.
// Sasha help-button loader — MOUNT A (patch). Before the analytics patch so it also wraps the analytics tag's own
// res.send (the loader shows nothing unless chat is switched on; never on live bidding pages).
app.use(require('./src/middleware/sashaTag').patch);
app.use(require('./src/middleware/analyticsTag').patch);

// Server-side share-meta injection — MUST run before express.static so shared
// links to /auction-view.html and /lot.html get per-entity OG/Twitter/canonical
// meta. Fast, head-only, and fail-open (any error falls through to static).
app.use(require('./src/middleware/shareMeta'));

// Dynamic sitemap — MUST run before express.static so it wins over any static
// file. Emits the static marketing pages PLUS every publicly-visible auction and
// lot. FAIL-SAFE: on any DB error it still returns the static pages.
app.get('/sitemap.xml', async (req, res) => {
  const { publicBaseUrl } = require('./src/lib/publicUrls');
  const shareMetaService = require('./src/services/shareMetaService');
  const base = publicBaseUrl().replace(/\/+$/, '');

  // XML-escape a URL for embedding in <loc> (ampersands in query strings etc.).
  const xmlEscape = (s) => String(s == null ? '' : s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');

  // yyyy-mm-dd for <lastmod>, or null when absent/invalid.
  const lastmodDate = (v) => {
    if (!v) return null;
    try {
      const d = (v instanceof Date) ? v : new Date(v);
      return isNaN(d.getTime()) ? null : d.toISOString().slice(0, 10);
    } catch (e) { return null; }
  };

  const urlEl = (loc, lastmod) => {
    const parts = [`  <url>`, `    <loc>${xmlEscape(loc)}</loc>`];
    if (lastmod) parts.push(`    <lastmod>${lastmod}</lastmod>`);
    parts.push(`  </url>`);
    return parts.join('\n');
  };

  // Static marketing pages (mirrors the prior public/sitemap.xml inventory).
  const staticPaths = [
    '/',
    '/how-it-works',
    '/how-to-buy.html',
    '/start-selling.html',
    '/faq.html',
    '/buyer-faq.html',
    '/seller-faq.html',
    '/browse-categories.html',
    '/browse-locations.html',
    '/featured-auctions.html',
    '/ending-soon.html',
    '/past-auctions.html',
    '/search.html',
    '/items',
    '/shop',
    '/professional-sellers.html',
    '/seller-demo',
    '/shipping-available.html',
    '/how-sellers-get-paid.html',
    '/after-estate-sale.html',
    '/downsizing-liquidation.html',
    '/free-event-promotion',
    '/events.html',
    '/terms.html',
    '/privacy.html',
    '/buyer-terms.html',
  ];

  if (process.env.SELL_ONLINE_PAGE_ENABLED === 'true') staticPaths.push('/sell-online');   // listed once launched
  const urls = staticPaths.map(p => urlEl(base + p, null));

  try {
    const entries = await shareMetaService.getSitemapEntries();
    for (const a of entries.auctions) {
      urls.push(urlEl(`${base}/auction-view.html?auctionId=${a.id}`, lastmodDate(a.lastmod)));
    }
    for (const l of entries.lots) {
      urls.push(urlEl(`${base}/lot.html?lotId=${l.id}`, lastmodDate(l.lastmod)));
    }
    for (const ev of (entries.events || [])) {
      urls.push(urlEl(`${base}/event.html?slug=${encodeURIComponent(ev.slug)}`, lastmodDate(ev.lastmod)));
    }
    // Professional Storefront pages and items for sale (canonical item URLs; demo, draft, taken-down and sold excluded).
    const shop = await require('./src/services/productPageService').sitemapEntries();
    for (const sf of shop.storefronts) urls.push(urlEl(base + sf.path, null));
    for (const pp of (shop.policies || [])) urls.push(urlEl(base + pp.path, lastmodDate(pp.lastmod)));
    for (const it of shop.items) urls.push(urlEl(base + it.path, lastmodDate(it.lastmod)));
    // The marketplace's category pages that have items (/shop?category=<key>).
    for (const c of await require('./src/services/shopService').categoryCounts()) urls.push(urlEl(`${base}/shop?category=${encodeURIComponent(c.key)}`, null));
  } catch (e) {
    // FAIL-SAFE: fall through with just the static pages already collected.
  }

  const xml = `<?xml version="1.0" encoding="UTF-8"?>\n`
    + `<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n`
    + urls.join('\n') + `\n`
    + `</urlset>\n`;

  res.set('Content-Type', 'application/xml');
  res.set('Cache-Control', 'public, max-age=3600');
  return res.send(xml);
});

// ── GET / — the home page (the map). Same file express.static served, plus crawlable links to live and upcoming
// auctions, estate sales and items placed in its existing no-JavaScript block (homeDiscoveryService; shared visibility
// rules only). Fail-open: any problem serves the unchanged file through express.static.
let _homeTpl = null;
app.get('/', async (req, res, next) => {
  try {
    if (_homeTpl == null) { try { _homeTpl = fs.readFileSync(path.join(__dirname, 'public', 'index.html'), 'utf8'); } catch (e) { _homeTpl = ''; } }
    if (!_homeTpl || _homeTpl.indexOf('<!-- SSR-DISCOVER -->') === -1) return next();
    const links = await require('./src/services/homeDiscoveryService').linksHtml();
    res.set('Content-Type', 'text/html; charset=utf-8');
    return res.send(_homeTpl.replace('<!-- SSR-DISCOVER -->', () => links));
  } catch (e) { return next(); }
});

// ── GET /shop — the fixed-price marketplace: every Professional Seller's items for sale, crawlable (shopPageService) ──
app.get('/shop', async (req, res) => {
  try {
    const cat = typeof req.query.category === 'string' ? req.query.category : null;
    const r = await require('./src/services/shopPageService').render({ page: req.query.page, category: cat });
    res.set('Content-Type', 'text/html; charset=utf-8');
    res.set('Cache-Control', 'public, max-age=120');
    return res.status(r.status).send(r.html);
  } catch (e) {
    console.error('[shop] render failed', e && e.message);
    res.set('Content-Type', 'text/html; charset=utf-8');
    return res.status(503).send('<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Shop | Advantage.Bid</title><meta name="robots" content="noindex"></head>'
      + '<body><h1>Shop</h1><p>The shop is temporarily unavailable. Please try again shortly.</p><a href="/search.html">Browse Auctions</a></body></html>');
  }
});

// ── GET /items — crawlable, server-rendered "Featured Items Available Now" discovery page ──
// The canonical, independently-indexable Railway page behind the BD widget: real HTML + lot links
// before any JS, numbered ?page pagination, WebPage + ItemList + BreadcrumbList JSON-LD. The BD
// iframe is a display surface; THIS page is what crawlers and AI systems read. Fail-open to a minimal
// page on any error. Individual lot pages carry their own Product JSON-LD (shareMeta) + are sitemapped.
app.get('/items', async (req, res) => {
  const { publicBaseUrl } = require('./src/lib/publicUrls');
  const discoveryService = require('./src/services/discoveryService');
  const b = publicBaseUrl().replace(/\/+$/, '');
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  try {
    let page = Math.max(parseInt(req.query.page, 10) || 1, 1);
    const result = await discoveryService.getFeaturedItems({ page, placement: 'standalone', sort: 'featured' });
    page = result.pagination.page;
    const { data, pagination } = result;
    const pageUrl = (n) => b + '/items' + (n > 1 ? ('?page=' + n) : '');
    const canonical = pageUrl(page);
    const title = 'Featured Items Available Now' + (page > 1 ? (' — Page ' + page) : '') + ' | Advantage.Bid';
    const desc = 'Discover standout items from live auctions on Advantage.Bid — furniture, art, jewelry, tools, décor and more, available to bid on now.';

    // Server-rendered card list (crawlable anchors → canonical lot pages).
    const cards = data.map((it) => {
      const loc = [it.location && it.location.city, it.location && it.location.state].filter(Boolean).join(', ');
      const price = it.pricing && it.pricing.currentBid != null
        ? ('Current bid $' + it.pricing.currentBid.toLocaleString('en-US'))
        : (it.pricing && it.pricing.startingPrice != null ? ('Starting bid $' + it.pricing.startingPrice.toLocaleString('en-US')) : '');
      const img = it.primaryImage && it.primaryImage.url
        ? `<img src="${esc(it.primaryImage.url)}" alt="${esc((it.primaryImage.alt) || it.title)}" loading="lazy" width="400" height="300">`
        : '<span class="ph" aria-hidden="true"></span>';
      return `<li class="c"><a href="${esc(it.canonicalUrl)}">${img}`
        + `<span class="t">${esc(it.title)}</span>`
        + (price ? `<span class="p">${esc(price)}</span>` : '')
        + (loc ? `<span class="m">${esc(loc)}</span>` : '')
        + `</a></li>`;
    }).join('');

    // Numbered pagination (crawlable links).
    let pag = '';
    if (pagination.totalPages > 1) {
      const parts = [];
      if (pagination.hasPrevious) parts.push(`<a rel="prev" href="${esc(pageUrl(page - 1))}">‹ Previous</a>`);
      for (let n = 1; n <= pagination.totalPages; n++) parts.push(n === page ? `<span aria-current="page">${n}</span>` : `<a href="${esc(pageUrl(n))}">${n}</a>`);
      if (pagination.hasNext) parts.push(`<a rel="next" href="${esc(pageUrl(page + 1))}">Next ›</a>`);
      pag = `<nav class="pg" aria-label="Featured items pagination">${parts.join('')}</nav>`;
    }

    const body = data.length
      ? `<ol class="grid">${cards}</ol>${pag}`
      : `<div class="empty"><p>New items are being added. Explore active auctions available now.</p><a class="btn" href="${esc(b)}/search.html?mode=auctions&amp;status=active">Browse active auctions</a></div>`;

    // JSON-LD: WebPage + BreadcrumbList + ItemList (ListItem → canonical lot URLs). No Product here —
    // ItemList truthfully models a discovery collection without asserting fixed-price retail.
    const graph = [
      { '@type': 'WebPage', name: 'Featured Items Available Now', description: desc, url: canonical },
      { '@type': 'BreadcrumbList', itemListElement: [
        { '@type': 'ListItem', position: 1, name: 'Home', item: b + '/' },
        { '@type': 'ListItem', position: 2, name: 'Featured Items', item: b + '/items' },
      ] },
      { '@type': 'ItemList', name: 'Featured Items Available Now', numberOfItems: data.length,
        itemListElement: data.map((it, i) => ({
          '@type': 'ListItem', position: (page - 1) * pagination.limit + i + 1,
          url: it.canonicalUrl, name: it.title,
        })) },
    ];
    const jsonLd = `<script type="application/ld+json">${JSON.stringify({ '@context': 'https://schema.org', '@graph': graph }).replace(/</g, '\\u003c')}</script>`;

    const relPrev = pagination.hasPrevious ? `<link rel="prev" href="${esc(pageUrl(page - 1))}">` : '';
    const relNext = pagination.hasNext ? `<link rel="next" href="${esc(pageUrl(page + 1))}">` : '';

    const html = `<!doctype html><html lang="en"><head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)}</title>
<meta name="description" content="${esc(desc)}">
<meta name="robots" content="index,follow">
<link rel="canonical" href="${esc(canonical)}">${relPrev}${relNext}
<meta property="og:type" content="website"><meta property="og:title" content="${esc(title)}">
<meta property="og:description" content="${esc(desc)}"><meta property="og:url" content="${esc(canonical)}">
<meta property="og:image" content="${esc(b)}/img/social-card.png"><meta name="twitter:card" content="summary_large_image">
${jsonLd}
<style>
 body{font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif;color:#0f172a;margin:0;background:#f8fafc}
 .wrap{max-width:1180px;margin:0 auto;padding:22px 16px 60px}
 h1{font-size:26px;margin:0 0 4px}.lead{color:#64748b;margin:0 0 18px}
 .grid{list-style:none;padding:0;margin:0;display:grid;gap:18px;grid-template-columns:repeat(4,1fr)}
 @media(max-width:1024px){.grid{grid-template-columns:repeat(3,1fr)}}
 @media(max-width:760px){.grid{grid-template-columns:repeat(2,1fr)}}
 @media(max-width:520px){.grid{grid-template-columns:1fr}}
 .c a{display:flex;flex-direction:column;background:#fff;border:1px solid #e6e9ef;border-radius:16px;overflow:hidden;text-decoration:none;color:inherit}
 .c img,.c .ph{width:100%;aspect-ratio:4/3;object-fit:cover;background:#eef1f5;display:block}
 .c .t{font-weight:700;font-size:15px;padding:12px 14px 2px}.c .p{font-weight:800;padding:0 14px}.c .m{color:#64748b;font-size:12.5px;padding:2px 14px 14px}
 .pg{display:flex;gap:6px;justify-content:center;flex-wrap:wrap;margin:26px 0}
 .pg a,.pg span{min-width:40px;height:40px;display:inline-flex;align-items:center;justify-content:center;padding:0 12px;border:1px solid #e2e8f0;border-radius:10px;font-weight:700;text-decoration:none;color:#0f172a}
 .pg span[aria-current]{background:#0f172a;color:#fff;border-color:#0f172a}
 .empty{text-align:center;padding:50px 20px;color:#64748b}.btn{display:inline-block;margin-top:8px;background:#2563eb;color:#fff;padding:10px 18px;border-radius:11px;text-decoration:none;font-weight:700}
</style></head><body>
<div class="wrap">
<h1>Featured Items Available Now</h1>
<p class="lead">Discover standout finds from auctions happening now.</p>
${body}
</div></body></html>`;

    res.set('Content-Type', 'text/html; charset=utf-8');
    res.set('Cache-Control', 'public, max-age=120');
    return res.send(html);
  } catch (e) {
    res.set('Content-Type', 'text/html; charset=utf-8');
    return res.send('<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Featured Items | Advantage.Bid</title>'
      + '<meta name="robots" content="index,follow"><link rel="canonical" href="' + esc(b) + '/items"></head>'
      + '<body><h1>Featured Items Available Now</h1><p>Explore active auctions available now on Advantage.Bid.</p>'
      + '<a href="' + esc(b) + '/search.html?mode=auctions&amp;status=active">Browse active auctions</a></body></html>');
  }
});

// Clean, canonical URL for the seller "How It Works" experience — serve the file at
// the extensionless /how-it-works (its canonical), and 301 the .html form to it so
// existing links consolidate. Must run before express.static.
//
// Served via res.send (NOT res.sendFile) so the analytics patch (Mount A, mounted above) injects the
// GA tag on the way out — exactly like every other public marketing page. res.sendFile streams the file
// past res.send and would leave this high-value page as the one untagged public page. The HTML is read
// once and cached (mirrors the static file express.static would have served). Fail-safe: on any read
// error we fall back to res.sendFile so the page always serves (untagged) rather than erroring.
const HOW_IT_WORKS_FILE = path.join(__dirname, 'public', 'how-it-works.html');
let _howItWorksHtml = null;
app.get('/how-it-works', (req, res) => {
  try {
    if (_howItWorksHtml == null) _howItWorksHtml = fs.readFileSync(HOW_IT_WORKS_FILE, 'utf8');
    return res.type('html').send(_howItWorksHtml);
  } catch (e) {
    return res.sendFile(HOW_IT_WORKS_FILE);
  }
});
app.get('/how-it-works.html', (req, res) => res.redirect(301, '/how-it-works'));

// Clean addresses for the professional seller demo and the Seller How To Center (static pages read once and sent with
// res.send, like /how-it-works, so the page middleware still applies); the .html forms redirect to them.
// The Seller How To Center, its scripts and its downloads are for Professional Sellers and administrators only (owner
// decision 2026-11-05): checked here, before the route below, every API router and express.static. The demo stays public.
app.use(require('./src/middleware/sellerResourceGate'));
for (const [route, file] of [['/seller-demo', 'seller-demo.html'], ['/seller-how-to', 'seller-how-to.html']]) {
  const full = path.join(__dirname, 'public', file);
  let cached = null;
  app.get(route, (req, res) => {
    try { if (cached == null) cached = fs.readFileSync(full, 'utf8'); return res.type('html').send(cached); } catch (e) { return res.sendFile(full); }
  });
  app.get('/' + file, (req, res) => res.redirect(301, route + (req.url.includes('?') ? req.url.slice(req.url.indexOf('?')) : '')));
}

// Public Event Partner acquisition page. This is the SEARCH-DISCOVERABLE door for a company that has
// never heard of Advantage.Bid — deliberately NOT the token-bearing /authorize-event-promotion.html
// (which stays noindex), and deliberately NOT linked from the primary nav, the Start Selling flow, or
// professional seller onboarding. It is an external acquisition door, not a seller-product alternative.
const FREE_EVENT_PROMO_FILE = path.join(__dirname, 'public', 'free-event-promotion.html');
let _freeEventPromoHtml = null;
app.get('/free-event-promotion', (req, res) => {
  try {
    if (_freeEventPromoHtml == null) _freeEventPromoHtml = fs.readFileSync(FREE_EVENT_PROMO_FILE, 'utf8');
    return res.type('html').send(_freeEventPromoHtml);
  } catch (e) {
    return res.sendFile(FREE_EVENT_PROMO_FILE);
  }
});
app.get('/free-event-promotion.html', (req, res) => res.redirect(301, '/free-event-promotion'));

// Professional Seller Storefront marketing page (independent shops, galleries, artists and makers). Same pattern as
// /how-it-works: served with res.send so the analytics patch tags it; canonical clean URL, .html redirects to it.
const SELL_ONLINE_FILE = path.join(__dirname, 'public', 'sell-online.html');
let _sellOnlineHtml = null;
// Staged until the owner launches it (with verified online purchasing): SELL_ONLINE_PAGE_ENABLED=true. Until then the
// address answers 404 and the page is left out of the sitemap.
const sellOnlineLive = () => process.env.SELL_ONLINE_PAGE_ENABLED === 'true';
const sellOnlineStaged = (req, res) => require('./src/middleware/notFound').notFoundHandler(req, res);   // never the static file
app.get('/sell-online', (req, res) => {
  if (!sellOnlineLive()) return sellOnlineStaged(req, res);
  try {
    if (_sellOnlineHtml == null) _sellOnlineHtml = fs.readFileSync(SELL_ONLINE_FILE, 'utf8');
    return res.type('html').send(_sellOnlineHtml);
  } catch (e) {
    return res.sendFile(SELL_ONLINE_FILE);
  }
});
app.get('/sell-online.html', (req, res) => (sellOnlineLive() ? res.redirect(301, '/sell-online') : sellOnlineStaged(req, res)));

// Professional Seller website widget page. When the BROWSER reports it is loading this page as a frame on another website
// (Fetch Metadata), the server signs a website pass for that seller into the page; Buy Now hands it to checkout, where
// it sets the 5% website commission (storefrontChannelService; owner decision 2026-11-03). Never cached: each load is its own.
app.get('/embed/storefront.html', require('./src/routes/embedStorefrontPage'));

// Route legacy signed-in pages into the unified member shell (/app.html). Additive + reversible: the
// old page files remain in the repo, but these redirects win because they run before express.static.
// Does NOT modify the BD auth bridge — the bridge still lands on /dashboard.html, which now forwards
// members into the unified shell. The role-aware shell shows the right Home (buyer/seller/admin).
app.get(['/app', '/home'], (req, res) => res.redirect(302, '/app.html'));
app.get(['/account', '/account.html'], (req, res) => res.redirect(302, '/app.html#account'));
app.get(['/dashboard', '/dashboard.html'], (req, res) => res.redirect(302, '/app.html'));
app.get('/seller-dashboard.html', (req, res) => res.redirect(302, '/app.html'));
app.get('/watchlist.html', (req, res) => res.redirect(302, '/app.html#watchlist')); // shell has a full Watchlist tab (my-bids.html intentionally kept — no shell equivalent yet)

// Central logout: clear the server session cookie, then a tiny no-store page clears the client's
// localStorage token and redirects to the login page. Every logout button navigates here so a
// single path invalidates both halves of the session. Safe for already-logged-out users.
app.get('/logout', async (req, res) => {
  // End the cookie's sign-in on the server too (best-effort), then clear it.
  try {
    const t = require('./src/lib/sessionCookie').readSessionToken(req);
    const decoded = t ? require('./src/lib/sessionAuth').verifyToken(t) : null;
    if (decoded) await require('./src/lib/sessionTokens').endSession(decoded, t, 'logout');
  } catch (_) { /* signing out in the browser always succeeds */ }
  require('./src/lib/sessionCookie').clearSessionCookie(res);
  res.set('Cache-Control', 'no-store, must-revalidate');
  res.type('html').send(
    '<!doctype html><html><head><meta charset="utf-8"><meta name="robots" content="noindex,nofollow">' +
    '<title>Signing out…</title></head><body>' +
    '<script>try{localStorage.removeItem("token");sessionStorage.clear();}catch(e){}' +
    'location.replace("/login.html?loggedout=1");</script>Signing out…</body></html>'
  );
});

// ── GET /pro/:slug — public Professional Seller Storefront, server-rendered SEO (mirrors shareMeta) ──
// Serves the storefront.html shell with per-seller <title>/meta/canonical/OG + LocalBusiness JSON-LD
// injected into the head. Draft/demo storefronts get noindex. Fail-open to the raw shell (client renders).
let _storefrontTpl = null;
function storefrontTemplate() {
  if (_storefrontTpl == null) { try { _storefrontTpl = fs.readFileSync(path.join(__dirname, 'public', 'storefront.html'), 'utf8'); } catch (e) { _storefrontTpl = ''; } }
  return _storefrontTpl;
}
app.get('/pro/:slug', async (req, res, next) => {
  const tpl = storefrontTemplate();
  if (!tpl) return next();
  try {
    const meta = await require('./src/services/storefrontService').ssrMeta(req.params.slug);
    const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    if (!meta) { // unknown/unpublished slug: a real 404 (SEO 2026-11-11), same shell (client shows "not found"), noindex
      res.set('Cache-Control', 'no-store');
      return res.status(404).send(tpl.replace('<!-- SSR-META -->', '<meta name="robots" content="noindex">'));
    }
    const head = [
      `<title>${esc(meta.title)}</title>`,
      `<meta name="description" content="${esc(meta.description)}">`,
      `<link rel="canonical" href="${esc(meta.canonical)}">`,
      meta.noindex ? '<meta name="robots" content="noindex">' : '<meta name="robots" content="index,follow">',
      `<meta property="og:type" content="website">`,
      `<meta property="og:title" content="${esc(meta.title)}">`,
      `<meta property="og:description" content="${esc(meta.description)}">`,
      `<meta property="og:url" content="${esc(meta.canonical)}">`,
      meta.image ? `<meta property="og:image" content="${esc(meta.image)}">` : '',
      `<meta name="twitter:card" content="summary_large_image">`,
    ].filter(Boolean).join('');
    const jsonld = `<script type="application/ld+json">${JSON.stringify(meta.jsonld).replace(/</g, '\\u003c')}</script>`;
    // Crawlable links to every listed item's canonical product page (the browser replaces this with the full storefront).
    const itemsHtml = require('./src/services/storefrontService').ssrItemsHtml(meta);
    // The page lists item prices, and any item can sell at any moment: revalidated on every view (§12.3).
    res.set('Cache-Control', 'no-cache');
    // Strip the static <title> so the SSR one is the ONLY title crawlers see, then inject meta + JSON-LD + item links.
    // Function replacements: seller text is inserted literally ("$&" or "$'" in a name never acts as a pattern).
    const html = tpl.replace(/<title>[\s\S]*?<\/title>/i, () => '').replace('<!-- SSR-META -->', () => head)
      .replace('<!-- SSR-JSONLD -->', () => jsonld).replace('<!-- SSR-ITEMS -->', () => itemsHtml);
    return res.send(html);
  } catch (e) { return res.send(tpl); } // fail-open
});

// ── Professional Seller policy pages: /pro/:slug/terms and /pro/:slug/shipping-pickup (seller's own words; migration 203) ──
app.get('/pro/:slug/:page', async (req, res, next) => {
  if (!['terms', 'shipping-pickup'].includes(req.params.page)) return next();
  try {
    const { publicBaseUrl } = require('./src/lib/publicUrls');
    const r = await require('./src/services/policyPageService').render(req.params.slug, req.params.page, publicBaseUrl());
    res.set('Cache-Control', 'public, max-age=60');
    return res.status(r.status).send(r.html);
  } catch (e) { console.error('[policy-page] render failed:', e.message); return next(); }
});

// ── Professional Storefront item pages: ONE canonical, server-rendered URL per item (roadmap §4.1) ──
// /shop/item/<id>/<slug>: title, description, canonical, Open Graph, Product + Offer + BreadcrumbList JSON-LD and the item
// content in the HTML. A changed title 301s to the current slug; /item.html?id= 301s here. Non-public → 404 + noindex.
// Fail-open to the plain shell (the browser renders the item from the public API).
app.get(['/shop/item/:id', '/shop/item/:id/:slug'], async (req, res) => {
  try {
    const { publicBaseUrl } = require('./src/lib/publicUrls');
    const r = await require('./src/services/productPageService').render(req.params.id, req.params.slug, publicBaseUrl());
    if (r.redirect) return res.redirect(301, r.redirect);
    // A priced page is revalidated on every view so it can never be served after the item sells (§12.3).
    if (r.html) { res.set('Cache-Control', r.cacheControl || 'public, max-age=60'); return res.status(r.status).send(r.html); }
  } catch (e) { console.error('[product-page] render failed:', e.message); }
  return res.sendFile(path.join(__dirname, 'public', 'item.html'));
});
app.get('/item.html', async (req, res, next) => {
  const id = req.query && req.query.id;
  if (!id) return next();
  try {
    const pages = require('./src/services/productPageService');
    const to = await pages.canonicalPathFor(String(id));
    if (to) return res.redirect(301, to);
    const nf = pages.notFoundPage();
    return res.status(nf.status).send(nf.html);
  } catch (e) { return next(); }
});

// Claimed Listing token-first landing (/claim/:token): server-rendered, noindex, no third-party scripts.
// Opening it never consumes the token. Mounted before the HTML gate and static files.
app.use(require('./src/routes/claimListing'));

// SERVER-SIDE AUTH GATE for private HTML pages — MUST run before express.static so a protected
// page is never served to an unauthenticated browser (client-side guards are now defense-in-depth).
app.use(require('./src/middleware/htmlAuthGate'));

// Analytics tag — MOUNT B (serve). Injects into the plain static HTML pages that
// express.static would stream (Mount A only sees res.send responses). MUST be AFTER
// htmlAuthGate — an unauthenticated private-page request is already redirected before
// this can read a file from disk, so the gate is never bypassed — and immediately
// BEFORE express.static, with nothing between. Fail-open + env-gated; non-.html paths
// fall straight through to express.static. See docs/analytics/ANALYTICS_INTEGRATION_SPEC.md §2–§4.
app.use(require('./src/middleware/analyticsTag').serve);
// Sasha help-button loader — MOUNT B (serve): static pages the analytics tag did not already send.
app.use(require('./src/middleware/sashaTag').serve);

// Static frontend — must be before routes and 404 handler
app.use(express.static(path.join(__dirname, 'public')));

// Logging — logs method, path, status, duration on response finish
app.use(logger);

// JSON body parsing — skip the Stripe webhook path so it receives the raw buffer
// required for signature verification.
app.use((req, res, next) => {
  if (req.path === '/api/payments/webhook') return next();
  if (req.path === '/api/meta/webhook') return next();   // Meta X-Hub-Signature-256 needs the raw body
  if (req.path.startsWith('/api/intake/')) return next();  // partner event push parses its own 1 MB JSON / iCal bodies
  if (req.path === '/api/watchdog/ingest') return next();  // HMAC over the exact raw bytes (site watchdog, mig 210)
  express.json()(req, res, next);
});

// ── Route imports ─────────────────────────────────────────────────────────────
const authRoutes = require(path.join(__dirname, 'src/routes/auth'));
const auctionRoutes = require(path.join(__dirname, 'src/routes/auctions'));
const paymentRoutes = require(path.join(__dirname, 'src/routes/payments'));
const adminRoutes = require(path.join(__dirname, 'src/routes/admin'));
const lotRoutes = require('./src/routes/lots');
const termsRoutes = require('./src/routes/terms');
// bidsRoutes intentionally removed 2026-05-28: its POST mounted at the
// unreachable path /api/:lotId/bids (missing /lots/ prefix) and its GET
// was shadowed by an identical handler in lots.js. src/routes/bids.js
// remains as orphaned source for a future housekeeping pass.
const marketingRoutes = require('./src/routes/marketing');
const payoutPreferencesRoutes = require('./src/routes/payoutPreferences');
const payoutProfileRoutes = require('./src/routes/payoutProfile');
const adminSettlementsRoutes = require('./src/routes/adminSettlements');
const sellerSettlementsRoutes = require('./src/routes/sellerSettlements');
const aiRoutes = require('./src/routes/ai');
const sellersRoutes = require('./src/routes/sellers');
const watchlistRoutes = require('./src/routes/watchlist');
const { router: invoicesRoutes, fetchInvoicesForBuyer } = require('./src/routes/invoices');
const marketingReportsRoutes    = require('./src/routes/marketingReports');
const imageProcessingRoutes     = require('./src/routes/imageProcessing');
const uploadsRoutes             = require('./src/routes/uploads');
const publicRoutes              = require('./src/routes/public');
const analyticsRoutes           = require('./src/routes/analytics');
const appraiserRoutes           = require('./src/routes/appraiser');
const estateSaleRoutes          = require('./src/routes/estateSale');
const adminAgreementsRoutes     = require('./src/routes/adminAgreements');
const adminBuyersRoutes         = require('./src/routes/adminBuyers');
const adminUsersRoutes          = require('./src/routes/adminUsers');
const agreementsRoutes          = require('./src/routes/agreements');
const adminVerificationRoutes   = require('./src/routes/adminVerification');
const verificationRoutes        = require('./src/routes/verification');
const taxExemptionRoutes        = require('./src/routes/taxExemption');
const orgEventsRoutes           = require('./src/routes/orgEvents');
const adminEventsRoutes         = require('./src/routes/adminEvents');
const adminEventImportsRoutes   = require('./src/routes/adminEventImports');
const publicEventsRoutes        = require('./src/routes/publicEvents');
const publicEventPartnerRoutes  = require('./src/routes/publicEventPartner');
const webhooksEmailRoutes       = require('./src/routes/webhooksEmail');
const adminEventPartnersRoutes  = require('./src/routes/adminEventPartners');
const adminMarketplaceRoutes    = require('./src/routes/adminMarketplace');
const adminMarketplaceLinkRoutes = require('./src/routes/adminMarketplaceLinks');
const adminPartnersRoutes       = require('./src/routes/adminPartners');
const adminLaunchReadinessRoutes = require('./src/routes/adminLaunchReadiness');
const orgClaimRoutes            = require('./src/routes/orgClaim');
const adminCrmRoutes            = require('./src/routes/adminCrm');
const adminSalesRoutes          = require('./src/routes/adminSales');
const adminPricingRoutes        = require('./src/routes/adminPricing');
const adminStaffRoutes          = require('./src/routes/adminStaff');
const adminPickupRoutes         = require('./src/routes/adminPickup');
const legalRoutes               = require('./src/routes/legal');
const configRoutes              = require('./src/routes/config');
const adminContactRoutes        = require('./src/routes/adminContact');
const sesFeedbackRoutes         = require('./src/routes/sesFeedback');

// ── Database-backed routes (frontend API shape) ───────────────────────────────

// DEV-only: reset a test auction's state between E2E test runs
if (process.env.NODE_ENV !== 'production') {
  app.post('/api/test/reset-auction', async (req, res) => {
    const { auction_id } = req.body || {};
    if (!auction_id) return res.status(400).json({ error: 'auction_id required' });
    try {
      await db.query('DELETE FROM app_bids WHERE auction_id = $1', [auction_id]);
      await db.query(
        'UPDATE app_auctions SET current_price = 100.00, current_winner_id = NULL WHERE id = $1',
        [auction_id]
      );
      res.json({ ok: true });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });
}


// ── Production route mounts ───────────────────────────────────────────────────
app.use('/api/auth', authRoutes);

// BD → Advantage.Bid identity bridge (Option B). NON-PRODUCTION + flag-gated: mounts NOTHING unless
// IDENTITY_BRIDGE_ENABLED === 'true', so production authentication is unaffected by default.
if (require('./src/lib/bridgeConfig').bridgeEnabled()) {
  app.use(require('./src/routes/authBridge'));
  console.log('[identity-bridge] ENABLED (non-production feature flag on)');
}
app.use('/api/auctions', auctionRoutes);
app.use('/api/payments', paymentRoutes);
app.use('/api/admin/agreements', adminAgreementsRoutes);
app.use('/api/admin/verification', adminVerificationRoutes);
app.use('/api/admin/buyers', adminBuyersRoutes);
app.use('/api/admin/users', adminUsersRoutes);
app.use('/api/admin/events', adminEventsRoutes);
app.use('/api/admin/event-imports', adminEventImportsRoutes);
app.use('/api/admin/watchdog', require('./src/routes/adminWatchdog')); // site watchdog dashboard + run-now (admin; mig 210)
app.use('/api/admin/event-discovery', require('./src/routes/adminEventDiscovery')); // provider-neutral event discovery: probes, channels, sending keys (admin; mig 208)
app.use('/api/admin/event-partners', adminEventPartnersRoutes);
app.use('/api/admin/marketplace', adminMarketplaceRoutes);
app.use('/api/admin/storefront', require('./src/routes/adminStorefrontModeration')); // storefront moderation: takedowns, reports, order issues (marketplace.moderate; mig 198)
app.use('/api/admin/marketplace-links', adminMarketplaceLinkRoutes);
app.use('/api/admin/partners', adminPartnersRoutes);
app.use('/api/admin/crm', adminCrmRoutes);
app.use('/api/admin/sales', adminSalesRoutes);
app.use('/api/admin/sasha', require('./src/routes/adminSasha')); // Sasha Shared Inbox, settings, knowledge (support.* permissions)
app.use('/api/account', require('./src/routes/accountPhone')); // verified phone + optional text-alert preferences (self only)
app.use('/pay', require('./src/routes/payLink')); // Phone Sasha payment links: single-use, then normal sign-in → existing payment flow
app.use('/api/sms', require('./src/routes/smsInbound')); // Twilio inbound STOP/START/HELP sync (signed requests only; mig 190)
app.use('/api/voice', require('./src/routes/voice')); // Phone Sasha voice webhooks (signed; OFF / staff-only until authorized; mig 191)
app.use('/api/admin/claimed-listings', require('./src/routes/adminClaimedListings')); // Toolbox: Claimed Listings tab (listings.* permissions)
app.use('/api/admin/founding-partners', require('./src/routes/adminFoundingPartners')); // Founding Auction Partners (mig 185; Super Admin writes)
app.use('/api/auction-partner', require('./src/routes/auctionPartner')); // Auction Partner Program: invitation-only agreement acceptance
app.use('/api/admin/pricing', adminPricingRoutes);
app.use('/api/admin/pricing-agreements', require('./src/routes/adminPricingAgreements'));
app.use('/api/admin/owner-alerts', require('./src/routes/adminOwnerAlerts'));
app.use('/api/admin/command-center', require('./src/routes/adminCommandCenter'));
app.use('/api/admin/marketing-packages', require('./src/routes/adminMarketingPackages'));
app.use('/api/admin/marketing-runtime', require('./src/routes/adminMarketingRuntime'));
app.use('/api/admin/marketing-agency', require('./src/routes/adminMarketingAgency'));
// Owner-approved production creative, served to the admin control centre for preview only. Admin
// session required: these are internal advertising assets, not public files.
app.use('/marketing-creative',
  require('./src/middleware/authMiddleware'),
  require('./src/middleware/roleMiddleware')(['admin']),
  express.static(path.join(__dirname, 'docs', 'marketing', 'production-creative'), { fallthrough: false, index: false }));
app.use('/api/admin/staff', adminStaffRoutes);
app.use('/api/admin/pickup', adminPickupRoutes);
app.use('/api/admin/launch-readiness', adminLaunchReadinessRoutes);
app.use('/api/admin/settlements', adminSettlementsRoutes);
app.use('/api/admin/storefront-payouts', require('./src/routes/adminStorefrontPayouts')); // storefront seller payouts (admin; mig 213)
app.use('/api/admin/tax-jurisdictions', require('./src/routes/adminTaxJurisdictions')); // sales tax rule per state, all channels (admin; migs 214, 231)
app.use('/api/admin/tax', require('./src/routes/adminTax')); // sales tax administration: ledger, registrations, filings, nexus, reports (admin; mig 231)
app.use('/api/admin/subscribers', require('./src/routes/adminSubscribers'));
app.use('/api/admin/marketing-campaigns', require('./src/routes/adminMarketingCampaigns'));
app.use('/api/admin/audiences', require('./src/routes/adminAudiences'));
app.use('/api/admin/director', require('./src/routes/adminDirector'));
app.use('/api/admin/contact', adminContactRoutes);
app.use('/api/admin', adminRoutes);
app.use('/api/agreements', agreementsRoutes);
app.use('/api/pricing-agreements', require('./src/routes/pricingAgreements'));
app.use('/api/marketing-packages', require('./src/routes/marketingPackages'));
app.use('/api/verification', verificationRoutes);
app.use('/api/tax-exemption', taxExemptionRoutes);
app.use('/api/lots', lotRoutes);
app.use('/api/terms', termsRoutes);
app.use('/api/marketing', marketingRoutes);
app.use('/api/ses', sesFeedbackRoutes);
app.use('/api/meta', require('./src/routes/metaWebhook'));   // Meta webhook receiver (verified, idempotent, read-only; 503 until configured)
app.use('/api/payout-preferences', payoutPreferencesRoutes);
app.use('/api/payout-profile', payoutProfileRoutes);
app.use('/api/seller/settlements', sellerSettlementsRoutes);
app.use('/api/ai', aiRoutes);
app.use('/api/sellers', sellersRoutes);
app.use('/api/watchlist', watchlistRoutes);
app.use('/api/invoices', invoicesRoutes);
app.use('/api/seller/marketing-report', marketingReportsRoutes);
app.use('/api/image-processing', imageProcessingRoutes);
app.use('/api/uploads', uploadsRoutes);
app.use('/api/public/sasha', require('./src/routes/publicSasha')); // Sasha: is the help button on for this site (on/off only)
app.use('/api/sasha/chat', require('./src/routes/sashaChat'));     // Sasha website chat (bid origin + X-Sasha-Client only)
app.use('/api/public', require('./src/routes/publicListings')); // Claimed Listing: claim context, claim link, help, by-bd lookup, unsubscribe
app.use('/api/public', publicRoutes);
app.use('/api/seller-resources', require('./src/routes/sellerResources')); // How To Center downloads (sellerResourceGate)
app.use('/api/public', publicEventsRoutes);   // event feed (+ restricted CORS); falls through public.js
// Event Partner one-click authorization (no auth, no session, token-gated, master gate OFF by default).
app.use('/api/public/event-partner', publicEventPartnerRoutes);
// Inbound Event Partner mail from the parsed-inbound provider. Authenticates with its own shared
// secret (+ optional source allowlist), records every callback, and is gated OFF by default.
app.use('/api/webhooks/email', webhooksEmailRoutes);
app.use('/api/public/storefront', require('./src/routes/publicStorefront')); // public seller storefront data + item detail + inquiry
app.use('/api/public/widget', require('./src/routes/publicWidget')); // white-label company auction widget feed (token-scoped, public)
app.use('/api/seller-storefront', require('./src/routes/sellerStorefront')); // seller storefront mgmt + marketplace inventory + conversion (auth)
app.use('/api/storefront-messages', require('./src/routes/storefrontMessages')); // item questions buyer <-> seller company (auth; OFF unless STOREFRONT_MESSAGING_ENABLED; mig 205)
app.use('/api/marketplace', require('./src/routes/marketplaceOrders')); // fixed-price Buy Now checkout + buyer/seller/admin order mgmt (auth; flag-gated)
app.use('/api/seller-staff', require('./src/routes/sellerStaff')); // Professional Seller staff accounts: invitations, roles, step-up (auth; SELLER_STAFF_ENABLED; mig 199)
app.use('/api/public/follower-emails', require('./src/routes/publicFollowerEmails')); // one-click unsubscribe (no auth)
app.use('/api/public/subscribers', require('./src/routes/publicSubscribe')); // first-party newsletter signup (collection only)
app.use('/api/public/marketing-email', require('./src/routes/publicMarketingEmail')); // marketing unsubscribe + click (no auth, token-signed)
app.use('/api/public/consent', require('./src/routes/publicConsent')); // first-party consent (visitor-scoped, no auth)
app.use('/api/public/assisted-service', require('./src/routes/publicAssistedService')); // Phase 3P.2 assisted / full-service inquiries (pricing never stated)
app.use('/api/public/measurement-config', require('./src/routes/publicMeasurement')); // Phase 3P.2 consent-gated measurement loader config (all gates OFF)
app.use('/api/public/onsite', require('./src/routes/publicOnsite')); // onsite personalization treatment (consent + auth gated)
app.use('/api/admin/follower-emails', require('./src/routes/adminFollowerEmails'));    // admin campaign review + privilege
app.use('/api/org/claim', orgClaimRoutes);
app.use('/api/org/event-distribution', require('./src/routes/orgEventDistribution')); // a member promotes its events: authorize once + website (mig 208)
app.use('/api/watchdog', require('./src/routes/watchdogIngest')); // browser watchdog results (HMAC, WATCHDOG_INGEST_KEY; mig 210)
app.use('/api/intake/v1', require('./src/routes/eventIntake')); // partner push: a company sends its own events (sending key; EVENT_INTAKE_ENABLED)
app.use('/api/org', orgEventsRoutes);
app.use('/api/admin/business-listings', require('./src/routes/adminBusinessListings'));
app.use('/api/admin/compliance', require('./src/routes/adminCompliance')); // admin-only auction compliance review
app.use('/api/legal', legalRoutes);
app.use('/api/config', configRoutes);
app.use('/api/analytics', analyticsRoutes);
app.use('/api/appraiser', appraiserRoutes);
app.use('/api/estate-sale', estateSaleRoutes);

// Root is served by express.static → public/index.html (the live marketplace).
// (The old app.get('/')→demo.html route was dead code — static precedes it — and
// demo.html now redirects to '/'.)

// ✅ Force serve payment page (MUST be before 404)
app.get('/payment.html', (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'payment.html'));
});

// Pretty alias for the organizer Create-Event page. A simple server-side redirect
// that PRESERVES the query string (e.g. ?market=houston, ?market=nyc_tristate). BD
// "Create Event" links point at /org/events/new; the page is served statically as
// /org/event-new.html. No DB, no auth — additive. MUST be before the 404 handler.
app.get('/org/events/new', (req, res) => {
  const i = req.originalUrl.indexOf('?');
  const qs = i >= 0 ? req.originalUrl.slice(i) : '';
  res.redirect(302, '/org/event-new.html' + qs);
});

// GET /api/me/invoices — buyer dashboard
app.get('/api/me/invoices', authMiddleware, async (req, res) => {
  try {
    const rows = await fetchInvoicesForBuyer(req.user.id);
    return res.json({ invoices: rows });
  } catch (err) {
    console.error('[invoices] GET /api/me/invoices error:', err.message);
    return res.status(500).json({ error: 'Failed to fetch invoices' });
  }
});

// ── Health check ──────────────────────────────────────────────────────────────
// Each reconciliation query is wrapped in its own try/catch so a DB hiccup
// on any single query never breaks the health endpoint. The reconciliation
// fields are informational only — they DO NOT affect the response status code.
async function _safeQueryScalar(sql, fallback = null) {
  try {
    const { rows } = await db.query(sql);
    return rows[0] ? Object.values(rows[0])[0] : fallback;
  } catch {
    return fallback;
  }
}

app.get('/api/health', async (req, res) => {
  let dbReachable = false;
  try { await db.query('SELECT 1'); dbReachable = true; } catch { /* db down */ }

  const healthy = dbReachable;
  const stripeMode = process.env.STRIPE_SECRET_KEY?.startsWith('sk_test_') ? 'test'
    : process.env.STRIPE_SECRET_KEY ? 'live' : 'not_set';

  // Reconciliation surface (R-2). Read-only; nulls on query failure.
  // Only attempted when the DB is reachable; otherwise reported as null.
  let reconciliation = {
    last_webhook_received_at:       null,
    last_webhook_processed_at:      null,
    webhook_failed_count_1h:        null,
    payments_orphaned_intent_count: null,
  };
  if (dbReachable) {
    const [lastRecv, lastProc, failed1h, orphans] = await Promise.all([
      _safeQueryScalar(`SELECT MAX(received_at) FROM stripe_webhook_events`),
      _safeQueryScalar(`SELECT MAX(processed_at) FROM stripe_webhook_events WHERE status = 'processed'`),
      _safeQueryScalar(`SELECT COUNT(*)::int FROM stripe_webhook_events WHERE status = 'failed' AND received_at > now() - interval '1 hour'`, null),
      _safeQueryScalar(`SELECT COUNT(*)::int FROM payments WHERE payment_intent_id IS NULL AND status = 'pending' AND created_at < now() - interval '5 minutes'`, null),
    ]);
    reconciliation = {
      last_webhook_received_at:       lastRecv,
      last_webhook_processed_at:      lastProc,
      webhook_failed_count_1h:        failed1h,
      payments_orphaned_intent_count: orphans,
    };
  }

  return res.status(healthy ? 200 : 503).json({
    status:            healthy ? 'ok' : 'degraded',
    env:               process.env.NODE_ENV || 'development',
    uptime_seconds:    Math.floor(process.uptime()),
    started_at:        log.startedAt,
    db_reachable:      dbReachable,
    stripe_configured: !!(process.env.STRIPE_SECRET_KEY && process.env.STRIPE_PUBLISHABLE_KEY),
    stripe_mode:       stripeMode,
    stripe_keys_consistent: require('./src/lib/stripeMode').modeConsistency().ok,
    email_configured:  !!(process.env.SMTP_HOST && process.env.SMTP_USER),
    reconciliation,
  });
});

// Sentry error handler — must be before the 404 and generic error handlers
if (process.env.SENTRY_DSN) Sentry.setupExpressErrorHandler(app);

// 404 — JSON for API / non-HTML clients (contract unchanged); branded HTML for browser page requests.
app.use(require('./src/middleware/notFound').notFoundHandler);

// Global error handler
app.use((err, req, res, next) => {
  if (process.env.NODE_ENV === 'development') {
    console.error(err.stack);
    return res.status(err.status || 500).json({ error: err.message, stack: err.stack });
  }
  console.error(err.message);
  return res.status(err.status || 500).json({ error: 'Internal server error' });
});

// ── Worker processes ──────────────────────────────────────────────────────────
// Workers are forked as child processes so their event loops are isolated from
// the HTTP server. AAP_IS_WORKER=1 is set in the child env to prevent any
// accidental recursive spawn if this file is ever loaded in a worker context.

const activeWorkers = new Map();  // workerPath → ChildProcess
let   shuttingDown  = false;

function spawnWorker(workerPath) {
  if (shuttingDown) return;
  const label = path.relative(__dirname, workerPath);
  const child = fork(workerPath, [], {
    env: { ...process.env, AAP_IS_WORKER: '1' },
    execArgv: [...process.execArgv, '--require', path.join(__dirname, 'src/lib/logRedactionPreload.js')],
  });
  activeWorkers.set(workerPath, child);
  child.on('exit', (code, signal) => {
    activeWorkers.delete(workerPath);
    if (shuttingDown) return;
    log.warn('worker', `${label} exited (code=${code} signal=${signal}), restarting in 5s`);
    setTimeout(() => spawnWorker(workerPath), 5_000);
  });
  child.on('error', (err) => {
    log.error('worker', `${label} error`, { error: err.message });
  });
  log.info('worker', `spawned ${label} pid=${child.pid}`);
}

function shutdown(signal) {
  shuttingDown = true;
  log.info('startup', `${signal} — shutting down workers and server`);
  for (const child of activeWorkers.values()) {
    try { child.kill('SIGTERM'); } catch { /* already gone */ }
  }
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(1), 10_000).unref();
}

process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT',  () => shutdown('SIGINT'));

// ── Start ─────────────────────────────────────────────────────────────────────
const PORT = process.env.PORT || 3000;

server.on('error', (err) => {
  console.error('Server failed to start:', err.message);
  process.exit(1);
});

server.listen(PORT, () => {
  log.info('startup', `server listening on port ${PORT}`);
  // Phase 3P.2: official logo registry check (SHA-256 of every registered lockup). Report-only — a failure blocks the
  // creative engine's logo stage (which re-checks before compositing), never the platform.
  try {
    const ba = require('./src/services/creativeReference/brandAssets').verify();
    log.info('startup', `brand logo registry ${ba.ok ? 'verified' : 'NOT verified'} (${ba.variants.filter((v) => v.verified).length}/${ba.variants.length})${ba.problems.length ? ': ' + ba.problems.join('; ') : ''}`);
  } catch (e) { log.info('startup', 'brand logo registry check unavailable: ' + e.message); }
  // Only spawn workers from the primary process — not from forked worker children.
  if (!process.env.AAP_IS_WORKER) {
    spawnWorker(path.join(__dirname, 'src/workers/notificationWorker.js'));
    spawnWorker(path.join(__dirname, 'src/workers/imageProcessingWorker.js'));
    // Daily BD -> marketplace sync (00:00 America/New_York). Self-gates on env; the
    // scheduler no-ops unless enabled (prod + BD_API_KEY, and not MARKETPLACE_SYNC_DISABLED).
    spawnWorker(path.join(__dirname, 'src/workers/directorySyncWorker.js'));
    // Daily owner review digest (9:00 AM America/New_York): every task waiting for a person, by email and by text to the
    // owner's verified phone. One run per day (database-backed), retried per recipient; read-only toward every workflow.
    spawnWorker(path.join(__dirname, 'src/workers/ownerDigestWorker.js'));
    // Scheduled Event Import worker (weekly, draft-only, review-queue gated). Self-gates on env;
    // stays idle unless EVENT_IMPORT_WORKER_ENABLED=true, so it is inert until the owner activates it.
    spawnWorker(path.join(__dirname, 'src/workers/eventImportWorker.js'));
    // Claimed Listing scheduler (10 min). Sends NOTHING unless claimed_listings.sending_enabled and all nine send gates pass.
    spawnWorker(path.join(__dirname, 'src/workers/claimedListingWorker.js'));
    // Sasha: read NEW mail from info@advantage.bid over IMAP (read-only). Inert unless sasha.imap_read_enabled is ON
    // and the sealed SASHA_IMAP_* variables are set; a rejected login latches off until a Super Admin clears it.
    spawnWorker(path.join(__dirname, 'src/workers/sashaImapWorker.js'));
    // Marketing audience auto-refresh (platform-fact + behavioral). Self-gates on
    // marketing.behavioral.enabled; never sends/spends/connects a provider.
    spawnWorker(path.join(__dirname, 'src/workers/marketingRefreshWorker.js'));
    // Autonomous email dispatch. Claims due email_dispatch jobs and sends via the certified sendCampaignLive
    // path. Self-gates on marketing.a7_send_enabled (inert while A7 off); idempotent + bounded retry.
    spawnWorker(path.join(__dirname, 'src/workers/marketingDispatchWorker.js'));
    // Re-verifies provider callbacks held because verification infrastructure was unavailable, and
    // applies each exactly once when authenticity is finally established (migration 155).
    spawnWorker(path.join(__dirname, 'src/workers/webhookQuarantineWorker.js'));
    // Autonomous ORGANIC social dispatch. Claims social_dispatch jobs and publishes via socialAdapter/Meta.
    // DOUBLE self-gated on marketing.a9_publish_enabled + marketing.destinations.meta_enabled (both OFF → inert).
    spawnWorker(path.join(__dirname, 'src/workers/marketingSocialDispatchWorker.js'));
    // Organic social INSIGHTS ingestion (read-only toward Meta). Self-gated on marketing.social.insights_enabled
    // and structurally inert until a REAL post exists; never publishes/replies/spends.
    spawnWorker(path.join(__dirname, 'src/workers/marketingSocialInsightsWorker.js'));
    // Site watchdog: non-destructive checks of every page and key API on a risk-tier schedule; alerts on new problems.
    // Idle unless WATCHDOG_ENABLED=true (src/services/watchdog, migration 210).
    spawnWorker(path.join(__dirname, 'src/workers/watchdogWorker.js'));
    // Sales tax bookkeeping: keeps the tax ledger current (every 15 minutes) and, once a day, opens due filing rows, raises
    // deadline and nexus alerts and reconciles the ledger. Records and alerts only: it never registers, files or pays.
    // TAX_WORKER_DISABLED=true turns it off.
    spawnWorker(path.join(__dirname, 'src/workers/taxWorker.js'));
    // Phase 3P Owner Creative Reference library: reconcile folders/sidecars by content hash and upsert the durable
    // index at boot (best-effort; adding approved images needs no software change). Never publishes anything.
    setTimeout(() => {
      require('./src/services/creativeReference/indexer').buildIndex({ db: require('./src/db') })
        .then((r) => log.info('creative', `reference index ${r.index.index_version}: ${r.index.counts.references} refs, ${r.tasks.length} task(s), ${r.problems.length} problem(s)`))
        .catch((e) => log.error('creative', 'reference index build failed', { error: e.message }));
    }, 15_000);
    // Phase 3O Marketing Package fulfillment monitor (SHADOW). Self-gates on marketing.pkg.enabled;
    // advances obligations, never sends/publishes/spends on a non-ACTIVE channel (shadow evidence only).
    // Founding Auction Partners: Owner alert before/after an introductory fee end date. Never changes a fee.
    try { require('./src/services/acquisition/foundingPartnerService').startReminders(); } catch (e) { log.error('founding-partners', 'reminder start failed', { error: e.message }); }
    try { require('./src/services/marketingFulfillmentWorker').start(); } catch (e) { log.error('marketing', 'fulfillment monitor start failed', { error: e.message }); }
    // Storefront seller notices (queued in the paid transaction; delivered with retries). Idle while nothing is queued.
    try { require('./src/services/storefrontNotificationService').start(); } catch (e) { log.error('storefront', 'notification sender start failed', { error: e.message }); }
    // Professional Seller welcome emails (queued at enrollment, migration 221; delivered with retries). Idle while nothing is queued.
    try { require('./src/services/sellerWelcomeEmailService').start(); } catch (e) { log.error('seller-welcome', 'sender start failed', { error: e.message }); }
    // #1 real-time: bridge Postgres NOTIFY (from web + worker processes) to
    // socket.io. Polling on the clients remains the permanent fallback.
    require('./src/lib/realtime').startListener(io)
      .catch(e => log.error('realtime', 'listener start failed', { error: e.message }));
  }
});
