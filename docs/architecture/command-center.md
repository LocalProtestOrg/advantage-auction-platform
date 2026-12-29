# Command Center (Admin) - architecture, counting rules and owner setup

Status: built on branch `feat/command-center`, verified on the isolated full-stack environment. **Not deployed.** Migration 233 is unapplied. Production release needs the owner's authorization.

Page: `/admin/command-center.html` (Admin nav: Marketing and Growth, first link; card on Admin Home). API: `/api/admin/command-center/*`, administrator only on every route. There is no public route for any of it.

## What it reuses (nothing is duplicated)

| Need | Existing source reused |
| --- | --- |
| Revenue | `billingTermsService.settlement()` records in `seller_payouts`; storefront commission from `storefrontChannelService` rates on paid, unrefunded `marketplace_orders` |
| Published inventory | `marketplaceVisibility.canonicalCounts` (the same counts the public site shows) |
| Visitors | first-party `analytics_events` (`analyticsService`) |
| Attribution | `marketing_attribution_touches` and `marketing_attribution_profiles` (`attributionService`) |
| Paid spend | `marketing_paid_cost_facts` (existing read-only ingestion); the owner's authority over ad spend stays in `paidBudgetLedger` |
| Seller activation | `seller_activation_state` and `seller_activation_touches` |
| Owner destinations | `ownerReviewDigestService.resolveDestinations()` (verified owner phone and the owner notice email list) |
| Email and text | `emailService.sendEmail` (Amazon SES) and `smsService.sendSMS` (Twilio) |
| Sasha | read-only counts from `cs_conversations` and `cs_handoffs` |
| Storage | media is referenced by address (Cloudflare R2); nothing is uploaded or copied |

New tables are all `cc_` (migration 233, additive): seller registration alert log, metric snapshots, integration cache, campaigns, assets, budgets, content calendar, goals, manual expenses, scenarios.

## Counting rules (also shown beside each number in the page)

Real production member = not `is_demo`, not an admin, no `staff_role`, and an email that does not look like test, testing, demo, validation, e2e, qa, playwright, seed or sandbox as a whole word, and not example.com, example.org, example.net, test.invalid or mailinator. "contest@..." is NOT excluded. Real auction = not demo and not a pre-launch test. Source of truth: `src/services/commandCenter/countingRules.js`.

Periods are Eastern Time, start inclusive and end exclusive, DST aware. A partial period is compared with the same elapsed span of the previous period, and the comparison basis is printed. Growth is blank, not infinite, when the earlier value is zero.

| Metric | Rule |
| --- | --- |
| Visitors, new, returning | distinct first-party visitor ids with a page view on bid.advantage.bid (www.advantage.bid is reported by Google Analytics, never added in) |
| Buyers | accounts with the buyer role created in the period |
| Individual / Professional sellers | seller profiles by type created in the period |
| Active partners | Professional Sellers whose linked organization is verified (now) |
| Published auctions, estate sales, marketplace items | exactly the public site's counts (now) |
| Storefronts | published storefronts of non-demo Professional Sellers (now) |
| Sales-alert subscribers | Sales Near You enrolments, new in the period |
| Newsletter | first-party newsletter signups, new in the period |
| Completed transactions, sales volume | paid auction invoices plus paid storefront orders by paid date, before refunds, no tax or shipping |
| Platform revenue | settlement records (platform fee, plus buyer premium for Individual Sellers) plus storefront commission on paid, unrefunded orders |
| Marketing expenditure | ingested provider spend plus manual entries |
| Profit (actual) | recorded revenue minus recorded expenses; labelled PARTIAL until software and other expenses are entered |
| Profit (estimated) | a labelled projection, never mixed with actuals |

An unreadable source shows "Not connected" with the reason, never a zero.

## Seller registration alerts

`sellerRegistrationAlertService.notifyAfterCommit` runs after COMMIT (never awaited, never throws) from: `/api/sellers/enroll`, `/api/sellers/apply-professional` (new profile, or an Individual becoming Professional), admin-created or changed sellers (`adminMemberService`, `/api/admin/sellers/:id/seller-type`). One text and one email per event, de-duplicated by key (`registered:<seller>` or `capability:<seller>:<type>`). Demo, test, validation, staff and admin accounts are recorded as skipped. Failed channels retry up to 3 times (worker, every 3 minutes, within 2 days). The row stores statuses only: no phone, address or message text. The text names a business for professionals and "Individual seller" otherwise. Preferences: `platform_config` key `command_center.seller_alerts` (independent SMS and email switches, both on by default), editable in Communications. The owner test button sends one clearly labelled sample.

Delivery depends on existing configuration: the text goes only to an owner alert number that matches the platform owner's verified phone; the email goes to `owner.notify_emails`. If neither exists the alert is recorded as skipped and the screen says why.

## Attribution audit result

Finding: `/api/sellers/apply-professional` stitched the visit's campaign to the account only for a brand-new seller profile. An existing buyer or Individual Seller who upgraded to Professional lost that visit's campaign. Fixed: stitching now runs on every professional application. It only claims touches nobody has claimed, so it cannot overwrite an earlier first touch. Verified on the full-stack environment.

Still true and unchanged: the Meta Pixel and Conversions API gates are ON in production (owner gates `marketing.measurement.meta_pixel_enabled`, `meta_capi_enabled`); the Pixel loads only after advertising consent; paid execution is owner controlled. The Command Center reads these and changes none of them. No TikTok script is installed.

## Google Analytics and Search Console (waiting on owner setup)

Nothing is estimated while unconnected. To connect (no paid service): create a Google Cloud service account, enable the Google Analytics Data API and the Search Console API, add the account's email as Viewer on each GA4 property and as a Restricted user on each Search Console property, then set on the Railway service:

- `GOOGLE_REPORTING_CREDENTIALS_JSON` (the service account key, as secret text; never commit it)
- `GA4_PROPERTY_ID_WWW` and `GA4_PROPERTY_ID_BID` (or one `GA4_PROPERTY_ID` if a single property covers both)
- `GSC_SITE_WWW` and `GSC_SITE_BID` (for example `sc-domain:advantage.bid` or `https://www.advantage.bid/`)

Reports are cached in `cc_integration_state` (a dashboard load never calls Google), refreshed every 6 hours and on demand (limit: once per 5 minutes per source). Two properties are shown side by side and never added together. Search Console does not expose per-page index coverage through its API; sitemap health and search performance are shown, and the page says so.

## Public statistics (designed, disabled)

Candidates: registered buyers, participating businesses, listed merchandise, published auctions, upcoming estate sales. Config key `command_center.public_stats` is absent and the admin endpoint always reports `enabled: false`. No public endpoint exists. Turning any on needs an explicit owner decision and a separate reviewed public route returning only rounded aggregate counts, with a count expectation added to the Marketplace Integrity Suite.

## Safeguards

Planning records (campaigns, assets, budgets, calendar) never create or change an ad, spend money, raise a budget or publish a post. Calendar "Approve" records approval only. Budget alerts are deduplicated by month and level. The calculator reads current approved pricing from the platform and writes nothing but its own saved scenarios. Tests assert that no Command Center service touches Stripe, the paid ledger, CAPI or social dispatch.

## Tests

`npm run test:command-center` runs `tests/command-center.test.js` (governance, periods, rules, calculator, Google reporting with a mocked network, wiring) and `tests/commandCenter/db-check.mjs` (accuracy, alerts, duplicates, retries, budgets against the full production schema in memory). Also: `node tests/commandCenter/stack-check.js` (real app, every endpoint, permissions, enrolment flows) and `node tests/commandCenter/browser-check.js` (real browser, all tabs, desktop and phone widths).
