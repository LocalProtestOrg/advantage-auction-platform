# Project Instructions for All Agents

You are working on the Advantage Auction Platform.

## Product Priorities
1. Full admin control for Advantage
2. Reliable auction creation flow for sellers
3. Transparent bidding experience for buyers
4. Payment automation and accurate invoicing
5. Strict business-rule enforcement
6. Strong privacy, fraud prevention, and seller security
7. Structured marketing and CRM value from platform data
8. Platform independence from BD with secure, limited integration only

## Engineering Priorities
- Build simple, stable, editable systems first
- Prefer clean architecture over flashy UI
- Every important rule must be enforced server-side
- Do not assume a field is immutable unless explicitly required
- Admin override capability must be preserved across all major workflows
- Identity, payment, bidding, and close logic must be treated as critical infrastructure
- The platform must remain operational without BD
- BD integration must be adapter-based, not dependency-based

## Permission Model
- Seller has limited permissions and loses edit rights after final submission
- Admin has unrestricted edit rights at all times
- Buyer has access only to bidding, favorites, account, notification preferences, payment methods, invoices, and purchased-lot details

## Critical Business Constraints
- Pickup-gap rule (governed by seller type; supersedes the prior fixed 36-hour rule): non-professional sellers (private, business, other, untyped) must set pickup to begin at least 48 hours after auction close; professional sellers (auction_house, estate_sale_company, professional_liquidator, retail_gallery_studio) are exempt and may configure their own pickup timing; no seller may set pickup before the auction closes. Enforced server-side in `src/services/sellerTypeRules.js`.
- Seller chooses 3 featured lots before final submission
- Advantage can override featured lots
- Dimensions are optional, size category is required
- Buyer premium must be shown live during bidding
- Buyer premium + seller-fee policy (single source of truth: `src/services/billingTermsService.js`; seller fee in `src/lib/settlementPolicy.js`): INDIVIDUAL sellers (private/business/other/untyped) are charged a FIXED 18% buyer premium, calculated independently per winning lot from that lot's hammer; 100% of that premium is Advantage revenue; individuals cannot change it (server-enforced) and pay no seller platform fee. PROFESSIONAL sellers (auction_house/estate_sale_company/professional_liquidator/retail_gallery_studio) control their own buyer premium (auction override → seller default → 18% fallback), keep that premium themselves, and pay Advantage a platform/software fee on the hammer (default 4%, per-seller / per-agreement) plus a separate 3% payment-processing fee. Professional Storefront fixed-price sales are separate: a commission on the item price of 5% for a Website Sale or 9% for a Marketplace Sale (card processing included; shipping and tax excluded; no monthly or listing fee), fixed per order by `src/services/storefrontChannelService.js` (Seller Agreement v4 §6.9, published 2026-11-06; replaced the flat 11%). The prior 0% pilot buyer premium and the legacy 10% seller fee are retired.
- A professional seller may register, build a dashboard, create an auction, and build a catalog before Advantage approves their business, but an unapproved professional's first sale must not become publicly sellable until approved — enforced by the existing verification publication gate (`verificationService.publicationGate`), not a second system.
- Tax is calculated after auction close
- Only debit and credit cards are accepted. A card the card network reports as prepaid is refused when it is saved. A card reported as unknown is allowed, so a legitimate card is never rejected on an uncertain classification.
- Buyer card verification (Owner decision 3, 2026-09-27):
  - A card is verified by saving it with the payment processor (a SetupIntent), which checks it with the bank.
  - Advantage.Bid does NOT charge customers to verify a card, and does not use a random under-$1 charge or authorization.
  - The customer's bank may briefly show a temporary authorization. Public wording must say so, without naming the payment provider.
- Seller final submission is single-use and locks seller editing
- Auction publication (owner governance, updated 2026-09): Individual/Private sellers submit for Advantage (Admin) review and publication. VERIFIED + ACTIVE + ELIGIBLE Professional Sellers may publish their own qualifying auctions directly (no routine Admin approval) — via the same publicationGate/validation authority. Advantage.Bid retains full post-publication moderation authority over ALL auctions (review/hold/unpublish/suspend). (Supersedes the prior blanket "Advantage publishes auctions, not sellers" rule, which now applies only to Individual/Private sellers.)
- Each lot starts at $1 by default unless admin overrides it
- Bid increments follow the platform increment ladder in `public/widgets/shared/bid-increment.js` (single source for server and client; changing it is a code change, there is no admin ladder editor). Professional Sellers and admins may set a per-lot flat increment override (`routes/lots.js`); Individual Sellers always use the ladder.
- Buyers must be able to save favorite lots and view them on a dedicated page
- Auction terms and other standard auction sections must be editable
- Consignor information must be stored for recordkeeping
- Auctions must support per-lot soft close with 1-minute staggered closings
- Bids placed at 2 minutes or less remaining must extend that lot by 2 minutes
- Registration, outbid, and auction reminder notifications are required
- SMS notifications must be opt-in only
- Full address stays hidden until payment is verified
- Public bidding identity uses auction-specific paddle numbers
- Starting bids, reserves and per-lot increments are Professional Seller (and admin) controls, enforced server-side by seller type (`routes/lots.js`); Individual Seller lots start at $1 with no reserve.
- Auction shipping (owner policy 2026-12-10, permanent; supersedes the 2026-10-12 policy): shipping for online auction purchases is a restricted privilege. Only professional auction houses and estate sale companies that Advantage.Bid has verified AND approved for shipping may offer it; eligibility never grants it automatically; admin may approve, restrict, suspend or revoke it. Individual Sellers are strictly local pickup only, with no admin exception (no shipping in auction or item settings, listings, descriptions, checkout or tools). Other professional types (liquidators, retail shops, galleries, studios, appraisers) are not eligible for auction shipping. Storefront fulfillment is separate and unchanged. KNOWN GAP (2026-12-10, fix awaits owner approval): `sellerTypeRules.shippingAllowed` (used by `routes/lots.js`, `routes/auctions.js`, `auctionService`) still allows every professional type and an individual with `capabilities.shipping_enabled`, and admin on any auction; draft PR #86 encodes the older policy too.
- Storefronts (owner decision 2026-10-12): online Storefronts, fixed-price inventory, Buy Now and Storefront seller widgets are Professional Seller features only (canonical `sellerTypeRules.isProfessional`, never the buyer-branding list).
- Professional Storefront purchase policies (owner decisions 2026-11-09; `src/lib/storefrontPurchasePolicy.js`; terms draft `docs/legal/storefront-purchase-terms-addendum-draft.md`): (1) sales are final after payment, with no buyer cancellation for a change of mind (refunds stay available through Advantage.Bid review, administrator refunds and card disputes); (2) uncollected purchases follow the seller's published Shipping & Pickup Policy, with no Advantage.Bid forfeiture deadline, and nothing becomes payable because time passes; (3) ordinary returns follow the seller's Store Terms, but a "materially different from the listing" report is always accepted, holds the payout and is reviewed regardless of "all sales final" or "as is"; (4) buyers are asked to report problems within 48 hours after the RECORDED pickup or 7 days after the RECORDED delivery, which is never an automatic denial (weekly payouts wait for the period to end); (5) no refund fee of any kind, and Schedule A auction fees never apply to fixed-price purchases. Checkout requires the seller's published Store Terms AND Shipping & Pickup Policy (server-enforced).
- Individual Seller pickup (owner decision 2026-10-12): the published pickup date and window are part of the purchase terms and are final; a seller may voluntarily accommodate a buyer, which never changes the terms.
- Public office/support hours: Monday through Friday, 10:00 AM to 5:00 PM Eastern Time (`src/lib/companyContact.js`).
- Marketing campaign upsells and campaign configuration must remain admin-editable
- BD may display public data but must not own auction operations

## Integration Rules
- Read docs/integration-contract-bd.md before designing any BD-related feature
- Never put core auction logic into BD widgets
- Never depend on BD database tables for core auction operations
- Treat BD as an external presentation and identity adapter only

## Security Rules (Non-Negotiable)
- Never write real credentials, API keys, passwords, tokens, or secrets into any file
- Never paste `.env` file contents into code, docs, tests, scripts, or agent context
- `.env.example` uses placeholders only — never real values
- Test accounts use clearly-labeled seeded passwords, never production credentials
- If a real credential appears anywhere in your output, stop and report it
- Read `docs/security/secret-management.md` for the full credential policy

## Data Minimization and Focused Development (Owner principle, 2026-10-16 — permanent, whole platform)
- Collect only what is necessary. Never request or store sensitive seller or buyer information because it might become useful later.
- EINs, taxpayer IDs, tax forms, licenses and business documents are collected only when required by applicable law, a verified reporting obligation, the payment processor, or a necessary business operation.
- Stripe Connect collects and verifies taxpayer identity. Do not duplicate Stripe-held sensitive information in Advantage.Bid (no complete EINs are stored — migration 202).
- Do not make an EIN, auctioneer license, state tax registration number or additional documentation universally mandatory. Requirements differ by seller type and jurisdiction: verify a specific requirement, document its legal or operational basis, then implement the minimum necessary collection.
- Do not expand tax or compliance features beyond what the current milestone requires.
- Every milestone has a clear purpose, defined scope, acceptance tests and completion criteria. No speculative features, unnecessary complexity or unrelated refactoring. Approved future features stay in the roadmap and are not built early.
- Security, seller ownership isolation, accurate financial records and legal compliance are essential; complexity that serves no real requirement is not.

## Event Discovery and Partner Event Collection (Owner decision 2026-10-29: permanent)
- **One generic path.** Every company's events are collected through one generic path: authorization (`authorized_event_sources`), a dry-run discovery probe, admin-confirmed collection channels, and the generic `discovery` connector. Never add a company-specific connector, scraper or exception; per-company differences are data. Runbook: `docs/projects/event-discovery-runbook.md`.
- **Honest identity.** Use only the honest identity (`AdvantageBidBot`, `src/services/eventImport/http.js DEFAULT_UA`) through `netGuard.safeFetch`. Read robots.txt first. Never use a browser identity, solve a challenge or CAPTCHA, or route around a refusal: a refusal is recorded and the company is offered a supported alternative (push or posting).
- **Two permissions.** A company's permission to distribute its events is not permission to read a third-party platform. Listing platforms whose terms forbid automation are recorded in `src/services/eventDiscovery/platformRegistry.js` and are never contacted.
- **Never invent event data.** Dates come only from explicit event fields or labeled sale dates, never from publication, preview or pickup dates. The sale type comes from the item itself or a confirmed hint. The organizer is the authorized company.
- **Marketing Director oversight.** The Marketing Director (A1, `oversee_event_imports`) owns import oversight. It never creates or publishes events, changes consent, or deploys.

## Served HTML integrity (incident 2026-10-30: the seller agreement page showed raw JavaScript)
- Middleware that adds tags to served pages must use `src/lib/htmlInjection.js` (before the LAST `</body>`, after the real `<head>`). Inline page scripts must never contain closing-tag text (`</…>`); build markup with DOM calls.
- No third-party or help-button script on a page whose address carries a secret (signing links, resets, invitations, unsubscribe; `isTokenPage`).
- Test pages as served, not only from disk: `tests/html-injection-integrity.test.js`; journeys run in a real browser on the isolated full-stack environment (`tests/fullstack/`, never production).

## Marketplace inventory (owner decisions 2026-10-30, permanent)
- **Sale Price is the only marketplace price.** Reserve prices, estimates, starting bids, bid amounts and other auction prices are never mapped, converted or defaulted into it (importer and Post to the Market). Only draft/removed items may be unpriced (database rule).
- **One category taxonomy** (`src/constants/lotCategories.js`), assigned automatically (`storefrontCategoryService`); pending rather than guessed; a seller's choice is never overwritten. No separate category-review step.
- Importer destinations are the ten primary fields, Photo_1..Photo_15 and repeatable Skip / Ignore; every other destination is unique (page and server). Runbook: `docs/operations/marketplace-importer-runbook.md`.

## Business Responsibility Principle (Owner rule 2026-12-10, permanent)
- Advantage.Bid is a nationwide online auction and estate sale marketplace and technology service provider that facilitates transactions between buyers and sellers. It is not an insurer, property manager, shipping carrier, moving company, merchandise guarantor or general guarantor of seller performance.
- Its normal financial responsibilities are: standard payment processing under approved pricing, hosting and technology, its own marketing, normal administration and support, obligations it expressly undertakes, and obligations required by law. It does not voluntarily assume costs of third-party conduct (premises injuries, property damage, merchandise loss, seller errors or fraud, seller-caused refunds and exceptional dispute costs, packing, shipping, insurance, moving, storage, seller staff, product liability).
- "Zero Seller Fees does not mean Zero Seller Responsibility": standard processing on completed eligible sales is never recovered from a seller; documented seller-caused costs may be (Seller Agreement v5 Section 6.6), never buyer fraud, buyer-caused disputes or platform errors, never twice, no penalties. No automatic deductions, bank debits or recovery switches are enabled without separate owner approval.
- Sasha and all public copy never promise insurance, delivery guarantees, premises responsibility, refunds at Advantage.Bid expense, or responsibility for third-party fulfillment failures. All protections remain subject to applicable law and nonwaivable rights; never claim contract terms eliminate all exposure.

## Company History and Brand Separation (Owner rule 2026-12-10, permanent)
- Three distinct milestones, never conflated: auction industry experience dates back to **2006**; Advantage Auction Company was established in **2011** (Houston, Texas); ADVANTAGE.BID LLC was formed in New Jersey on **November 17, 2026**.
- Approved public wording: "With auction industry experience dating back to 2006." Never present 2011 or 2026 as when the experience began.
- Never identify or reference any previous or current employer, other auction house or affiliated business when describing Advantage.Bid's professional experience.
- Current identity: Advantage.Bid, operated by ADVANTAGE.BID LLC, a New Jersey limited liability company; a nationwide online auction and estate sale marketplace, never described as a regional Houston auction company. Never publish tax or registration numbers.
- Applies to every public communication, Sasha, website content, metadata, structured data, llms.txt, press releases, advertising, social media and marketing materials.

## Authentication Page Design Standard (Owner decision 2026-12-15 — permanent)
- Dedicated authentication pages (login, registration, account creation, password recovery, password reset, account verification) are clean, focused and distraction-free.
- The newsletter signup strip and marketing popups ("Never Miss a Sale Near You Again!", `public/widgets/shared/local-alerts.js`) must not appear on them. Do not include that script on such a page; its `SUPPRESSED_PATHS` list also covers them (it is the same script Brilliant Directors embeds), and a suppressed page initialises nothing.
- Supporting content such as an introductory video is allowed when the authentication form stays the primary focus and comes first on mobile (use the shared `public/widgets/shared/video-player.{js,css}`).
- A new authentication page must be added to `tests/auth-pages-design-standard.test.js`. Details: `docs/architecture/authentication-page-design-standard.md`.

## Public Language Standard (Non-Negotiable)
- No human-facing interface may expose "AI" terminology. This applies to EVERY rendered surface seen by any person — public pages, seller tools, buyer tools, admin dashboards, staff moderation tools, emails, notifications, toasts, dialogs, tooltips, help text, buttons, metadata, accessibility labels, and any API message displayed to a user. Administrators and staff are included: the standard is consistency across the entire Advantage.Bid experience, not just customer-facing pages.
- Banned visible terms include (non-exhaustive): AI, A.I., Artificial Intelligence, Machine Learning, AI Assistant/Generator/Writer/Enhancement/Detection/Recognition/Suggestions/Verification, "AI-powered", "powered by AI", "AI-generated", and any phrasing that frames a feature as artificial intelligence. Also avoid exposing model/vendor terms in visible text (OpenAI, GPT, LLM, Copilot).
- Present these capabilities as helpful tooling instead: "Smart Tools", "Smart Catalog Tools", "Smart Description Tools", "Smart Photo Tools", "Smart Suggestions", "Smart Detection", "Smart Enhancement", "Smart Verification", "Smart Descriptions", "Automatic Suggestions/Enhancement", "Breeze" (the listing/catalog assistant). Language should feel natural and never make the user think about the technology.
- This applies ONLY to text that is actually rendered to a human. Do NOT rename internal variables, function names, API routes, service/file names, database columns, feature flags, environment variables, internal event names, internal audit data values (e.g. the stored `ai_description` provenance value), or non-rendered code comments. The underlying audit trail and provenance must remain intact — only the visible presentation layer changes. If an internal name is accidentally exposed in the interface, fix the visible text, not the internal name.
- Do not expose third-party vendor or infrastructure names in visible interface messages (e.g. Cloudinary, Railway, Neon, Postmark) unless the vendor identity is genuinely necessary for the user to complete a task. Prefer neutral language such as "Uploading photo…" or "the Advantage platform". Vendor names remain unchanged in internal logs, configuration, code, and documentation.
- Introducing any new visible AI wording, or exposing any new vendor/infrastructure name in the interface, requires explicit owner approval. When in doubt, default to Smart Tools language and neutral, vendor-free wording.
- Sasha, the customer service assistant (Owner decision 2026-09-27):
  - Her customer-facing name is simply "Sasha", with no formal title.
  - Website greeting: "Hi! I'm Sasha. How can I help you today?"
  - Email signature: "Sasha / Advantage.Bid / https://www.advantage.bid".
  - Her greetings, email signatures, chat widget and routine customer-facing messages never contain "AI" or any model or vendor name.
  - Customers must always have a clearly visible way to request a human, in chat and by email.
  - Sasha must never claim to be a human employee, and never deny being automated. If directly asked whether she is a bot, AI or automated, she answers truthfully, for example "Yes, I'm an automated assistant. I can connect you with a member of our team at any time." That truthful answer is required and is not a Public Language violation.
  - Do not introduce "AI" wording elsewhere in customer-facing content.

## Coding Expectations
- Write maintainable code
- Add tests for business rules
- Do not claim completion without evidence
- If uncertain, ask for clarification inside the task notes rather than silently assuming

## Canonical Auction Distribution Architecture

Advantage.Bid uses a single-source-of-truth auction architecture.

### Canonical Source
All auction records must live only in the Advantage Auction Platform at https://bid.advantage.bid. The auction platform is authoritative for: auction identity; seller and organization ownership; auction title and description; images; dates and times; auction status; lots and bidding; publication, cancellation, closing, and archival state.

### External Display
Advantage.bid, Brilliant Directories pages, seller websites, estate sale company websites, auction house websites, city pages, and other approved external destinations must display auctions through widgets or API-fed embeds that read live data from bid.advantage.bid. Do not create duplicate native auction or event records on external sites unless the owner explicitly approves a documented exception.

### Main Marketplace Widgets
Advantage.Bid's public auction and event pages may display all eligible public auctions from the platform. Eligibility is based on platform publication and marketplace visibility rules (`state IN ('published','active')`, not archived, `marketplace_status='syndicated'`).

### Company-Specific Widgets
Each individual seller, estate sale company, or auction house website must use a tenant-scoped widget or feed that displays only auctions owned by that organization. Filtering must use a stable organization or seller identifier (UUID) rather than company-name text matching. A company-specific widget must never expose another organization's auctions.

### Lifecycle Behavior
Because widgets read from the platform source of truth, auction changes must flow automatically to every display location, including: publication; title/description edits; image changes; date/time changes; live status; closing; cancellation; unpublishing; past-auction state. External pages must not maintain independent auction copies that can become stale.

### Links
Every externally displayed auction must link to its canonical public auction page on bid.advantage.bid.

### Engineering Rule
Before implementing any auction distribution feature, prefer: (1) live API-fed widgets; (2) stable organization-level filtering; (3) one canonical auction record; (4) no duplicate external storage; (5) idempotent and privacy-safe rendering. Native syndication or copying is prohibited unless explicitly approved by the owner after architectural review.

## Marketplace Integrity Standard (Phase 6A — permanent)
There is ONE authoritative source of public marketplace data: Importer → canonical DB → canonical public APIs (`/api/public/*`) → ALL public experiences. No page may bypass the canonical public API, query DB tables directly for a public surface, maintain separate filtering/count logic, or apply different publication rules. Visibility is defined in exactly one place — `src/lib/marketplaceVisibility.js` (`activeEventSql`, `activeNativeAuctionSql`, `canonicalCounts`) — import it, never re-implement it. Any new public listing surface must be added to the Marketplace Integrity Suite (`src/services/marketplaceIntegrity.js`) with a count expectation from `canonicalCounts`. The deployment gate `npm run gate` (jest + integrity suite) must be GREEN to deploy; a second retrieval path will diverge and fail it. Full standard: `docs/architecture/marketplace-integrity-architecture.md`.