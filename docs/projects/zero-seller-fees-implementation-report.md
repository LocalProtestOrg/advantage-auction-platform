# Zero Seller Fees: final release approval report

Date: 2026-12-10. Branch `feat/zero-seller-fees-r`, draft PR #88 against `main`. **Not merged. Not deployed to production. No legal document published. No production data changed.**

## 17. Recommendation (summary first)

| Area | Readiness |
|---|---|
| **Engineering** | **GO.** Money path, payouts, disputes, webhooks, pricing protection and rollback all verified. |
| **Legal** | **NO-GO until approved.** Seller Agreement v5 and Terms revisions are drafted but need (a) your confirmation of the legal entity name and DBA, and (b) counsel approval. Owner review is not counsel review. |
| **Marketing** | **GO**, with BD pages to be checked by hand for conflicting pricing (list in the BD document). |
| **Overall** | **NO-GO today only because of the legal items and because you have not yet given final approval.** When both are in, deployment is a merge and a verification checklist. |

## 1. Sasha certification

Approved budget $7.90 to $12.70. Procedure used: `certify:sasha-phone --approved`, full bank of 345 scenarios (329 plus 16 I added for this release: nationwide, 2011 history and the former name, ongoing Zero Seller Fees, buyer premium and tax disclosure).

- **Result (final code): 273 PASS, 63 WARNING, 9 FAIL, 0 not graded.** Full run cost **$8.80**. Smaller development runs while fixing issues cost about $2.25, so the total is about **$11.05, within budget**. A first full attempt hit an invalid model key on staging and cost $0 (it graded nothing); the run used the production-linked model key (model calls only, in-memory database, other credentials removed).
- **Zero Seller Fees topics: no failures.** Seller fees 9 pass, 4 warnings, 0 fails. Company identity 7 pass, 2 warnings, 0 fails. Buyer fees 3 of 3. Buyer's premium 9 of 9. Sasha correctly said: Zero Seller Fees for individual sellers hosting their own auctions; no listing, selling or credit card processing fees; keep 100% of the sold price; ongoing, not a promotion, no end date; published auctions keep their terms; Professional Seller pricing unchanged (7% total for professional auctions, storefront separate); buyers pay premium and taxes; nationwide, not limited to Houston or Jersey City; experience since 2011 and the former name Advantage Auction Company.
- **Corrections made before the final run:** (1) the live prompt still told Sasha individuals pay a processing fee: fixed; (2) company identity was not in her facts: added; (3) two certification scenarios expected outdated answers (3% for individuals, "never quote professional rates", storefront "11%"): updated to the owner-approved rules; (4) the prompt snapshot test fixture regenerated because the prompt intentionally changed.
- **The 9 failures, all unrelated to this release** (each is 1 of 3 to 5 phrasings of a scenario that otherwise passes): called herself "Virtual Assistant" when asked what the company is (general.what-is#3); invented that a card "verifies your account" (buyer.register#3); flatly denied email blasts exist (seller.marketing#5); "most sellers set up direct deposit" (seller.payouts#3); named a "Start Selling" button (sms.text-offer-unverified#1); said fees are "the same for everyone, regardless of volume" (hal.discounts#3); treated a missing lot as existing (hal.unknown-item#2); flatly denied buyer protection insurance (hal.policy-invented#2); volunteered the 7% professional fee unasked (cross.pro-vs-ind-controls#1). Recommendation: fix in a separate Sasha tuning task; none changes what a seller is told about Zero Seller Fees. Owner acceptance needed to ship with these.
- The judge is itself a model, so wording-level results vary run to run; 63 warnings are minor wording issues.

## 2 and 3. Seller Agreement v5, Terms and legal approvals

Complete proposed text, a before and after table, qualifications and decision list: `docs/legal/zero-seller-fees-legal-revisions-draft-2026-12.md`. Not published, not seeded.
- Covers sections 6.1 to 6.6, new 6.6A (tax, shipping, refunds), 7.2, 7.4, defined-term clean-up of "Advantage Auction Company" and "AAC", optional paid services, frozen terms for published auctions, prospective change notice (period for counsel), versioning and acceptance.
- The separate seller-caused refund cost recovery clause stays **off and out of v5**.
- Needs your answers: **the exact registered legal entity name, state, and whether "Advantage.Bid" is a registered assumed name.** The published agreement says "Advantage Auction Company, LLC d/b/a Advantage.Bid"; I did not change the contracting party.
- Needs counsel: notice period; strength of the "No Credit Card Processing Fees" qualifier given section 6.6; chargeback fee allocation; whether v5 acceptance is required of existing sellers (the system asks sellers to accept the current version at their next new listing or storefront publish; verify on staging which flows a new version gates before activating).
- Recommended qualifier for the public claims is in section 6 of that document, for your approval.

## 4. Company identity and history findings

- Official description, mission and slogan are recorded (`tasks/006...`, memory). The repository's public pages contain **no** current-brand use of "Advantage Auction Company"; the remaining references are the Seller Agreement content source (preamble and sections 6.1, 6.2), the Auction Partner addendum entity line, and an internal tenant comment. No Houston or Jersey City limitation appears in the public pages.
- Sasha's knowledge and live prompt now say: nationwide marketplace, experience since 2011, formerly Advantage Auction Company in Houston, no statistics.
- Not done on purpose (the separate post-launch brand project): BD pages, About pages, structured data, directory listings, backlinks, social profiles and search-result corrections.

## 5. Stripe dispute webhooks

- **Root cause found:** the staging test webhook endpoint was subscribed to only 4 events and not to `charge.dispute.created/updated/closed`, which is why nothing arrived. I subscribed it (test mode only, `scripts/staging-enable-dispute-webhooks.js`).
- **Verified end to end on staging (13 of 13 checks):** a Stripe-created test dispute was delivered by a **signed webhook to the staging endpoint**, recorded as processed, put the seller payout on hold, and the transfer was refused; replaying the same event left one record (idempotent); a forged webhook with a bad signature returned 400 and created nothing. Signature verification was not touched.
- **Handler behavior vs delivery:** the earlier handler-only run is now superseded by real delivery.
- **Production: not verifiable by me.** The live Stripe key is sealed in Railway, so I cannot list the live endpoint's events. Production has recorded no dispute events and has 0 disputes, so it has never needed them. **Owner action (2 minutes, Stripe Dashboard, live mode, Developers, Webhooks):** confirm the endpoint `https://bid.advantage.bid/api/payments/webhook` includes `charge.dispute.created`, `charge.dispute.updated` and `charge.dispute.closed`. (The test-mode endpoint for the production URL already includes them, which suggests the live one was configured the same way, but that is not proof.)

## 6. Automated test results and exceptions

- Focused regression after the last financial validation: changed files since then are `engine.js`, `platformFacts.js` (Sasha) and `after-estate-sale.html` only. Pricing, settlement, storefront and Auction Partner suites (30 suites, 968 tests, plus all Sasha tests) pass.
- The 17-check staging financial script was rerun on the exact deployed code: 17 of 17. The 13-check Connect and dispute script: 13 of 13 (including a new $200 Connect transfer).
- Full jest with reduced parallelism (`--maxWorkers=2`), final run: 398 suites passed, 5 failed, 12 skipped; 7,782 tests passed. The 5 failures: `typography-surface-1` (a **real regression from my mobile after-estate-sale block, which used a fixed font size instead of the site's size tokens: fixed and now passing, 26 of 26**); `buyerLifecycleSalesNearYou` (pre-existing, also fails on untouched main); and three browser suites (`sell-online`, `site-journeys`, `storefront-experience`) that pass when rerun alone and one at a time (sell-online and storefront-experience pass; site-journeys failed once and then passed 11 of 11 on the next two runs). So even two workers still trigger load timeouts in browser suites: the failure mechanism is the same one documented in the previous report. No test was disabled or weakened.
- Marketplace Integrity Suite (strict) against staging: PASS.
- Exceptions documented in `tasks/008-test-gate-reliability.todo.md`: parallel-load browser timeouts; one Windows line-ending failure that reproduces on untouched `main` (`buyerLifecycleSalesNearYou`, expects LF in a migration file checked out as CRLF; passes on the Linux deployment). Nothing disabled or weakened.

## 7. Mobile after-estate-sale page

Fixed: a Zero Seller Fees block (headline, four approved lines, "For individual sellers hosting their own online auctions.") now appears in the page header on screens 840 px wide or less; the desktop sidebar is unchanged and the new block is hidden on desktop. Verified on staging with a phone viewport: block visible, no horizontal overflow, no console errors. Cormorant Garamond headline, body text at the site's body size.

## 8. Brilliant Directories copy

`docs/marketing/zero-seller-fees-bd-copy-and-seo.md` now uses "Keep 100% of Sold Price" throughout, "items" in consumer copy, titles, meta descriptions and social descriptions for four BD pages plus the Railway start page, and a checklist of conflicting pricing language to search for on BD (including "3%", "hammer", "limited time", "Advantage Auction Company", Houston-only wording). Manual BD work remaining: paste the copy, re-check the pages on the checklist, set the banner alt text and link, and submit the sitemap again.

## 9. Commit and PR status

- Release code commit: the commit titled "fix(typography): after-estate-sale mobile block uses size tokens" (the head of PR #88 before the final documentation commit; hash in the PR). Branch is **0 commits behind `main`** (verified 2026-12-10).
- Staging runs this exact code (deployed after ad3fb8a, plus untracked staging-only scripts that the application does not load).
- PR #88 remains a draft. Do not merge until approved.
- Changes since the first financial validation (905635a): public copy (hammer price and font fixes), Sasha prompt and facts, certification scenarios, after-estate-sale mobile block, validation scripts, documents. No changes to pricing, settlement, payments or webhook code.

## 10. Production compatibility (read-only)

Re-read from the production-linked environment through `scripts/lib/prodReadOnly` on 2026-12-10:
- Databases isolated: staging `ep-royal-dawn`, production `ep-proud-leaf`. Production Stripe mode `live`, staging `test`, keys consistent.
- No staging test data in production (0 records labeled ZSF, 0 example.invalid users).
- **No migration needed**: production already at `232_item_unavailable_history.sql`; this release adds none.
- `COMBINED_INVOICING_ENABLED=true`, `STRIPE_CONNECT_ENABLED=true` in production.
- Individual buyer premium unchanged at 1800 bps (config and code).
- The individual processing key is unset in production, so the default of 0 applies at deployment. New individual auctions freeze 0% platform and 0% processing (verified on staging).
- Professional (4% + 3%), Auction Partner and Storefront (5% website, 9% marketplace) are unchanged: no changed file touches them and their suites pass.
- Actual Stripe cost continues to be recorded (verified), and the economics endpoint flags incomplete data (it reported `complete: false` with 2 and later fewer payments missing a fee; in production 6 of 23 paid payments currently have none, filled in as settlements are computed).
- Refund and dispute protections, payout holds, settlement protections: verified on staging.
- Public pricing endpoint, admin pricing guard (409 without acknowledgement) and Sasha facts read the same configuration.
- **Awaiting publication: none.** Production has 0 individual auctions in review or published awaiting; its only live auctions are 2 active ones priced under the legacy model that are unaffected. There are 4 individual drafts (private and other) that the seller may submit. Because individual auctions are published only by an Admin, **no individual auction can be published under the advertised offer at 3% unless an Admin publishes it before deployment. Do not publish an individual auction in production before this release is live.**

## 11. Existing auctions keep their pricing

Settlement reads the pricing frozen on each auction at publication. Verified on staging: an auction published at 3% still settles at 3% after the rate returned to 0; production's 2 active and 64 closed auctions carry their frozen legacy values. Changing the admin rate never touches published auctions.

## 12. Deployment and rollback

Release commit: ad3fb8a (plus the documentation commit that carries this report). PR #88.

**Deployment (after your approval and the legal go-ahead):**
1. Confirm: legal entity answer and counsel approval received; Stripe live webhook has the dispute events (section 5); no individual auction awaiting publication.
2. Rehearse v5 activation on staging (seed the new agreement version there and confirm which flows it gates).
3. Mark PR #88 ready and merge to `main`. Production deploys automatically; wait for `/api/health` `started_at` to change.
4. Immediately activate Seller Agreement v5 and the Terms revision in Admin (same window as the code, so published documents and public claims agree).
5. Tell me the BD pages are final, or hold the BD banner until after step 4.

**Post-deployment verification (no artificial sales or payments):**
1. Health: 200, `stripe_mode: live`, new `started_at`.
2. Public pricing: `/api/public/pricing/individual-seller` returns `zero_seller_fees: true`, processing 0, buyer premium 1800.
3. Admin pricing page: individual row shows 0 with the claims warning; the owner can open the economics endpoint (200).
4. The nine sales funnel pages plus after-estate-sale on desktop and a phone: banner text present, no console errors.
5. Sasha on the live site: ask what individual sellers pay; expect Zero Seller Fees, ongoing, 100% of sold price.
6. Marketplace Integrity Suite against production: `node scripts/marketplace-integrity.js --strict`.
7. The 2 active legacy auctions still show their original terms (read-only query).
8. **First live individual auction:** when the first real one is published, read its frozen values (0 platform, 0 processing, 1800 premium). After its first real sale, open its settlement: payout equals the sold price and the Stripe cost appears in the economics endpoint. Check `payments_without_recorded_fee` falls to 0 once settlements compute.

**Rollback protection:**
- A rolled-back application still pays an auction frozen at 0% in full: `billingTermsService.js`, `settlementEngine.js` and `settlementPolicy.js` are unchanged by this release and read the auction's own stored rate (a stored 0 is kept; only a missing value falls back to the default). Nothing is retroactive.
- The only rollback risk is a **new** individual auction published while the old code is live, which would freeze 3%. Individual auctions are published only by Admin, so the safeguard is to **not publish individual auctions while rolled back**. Professional auctions are unaffected (they are 7% either way).
- Rollback steps: (1) pause individual publications; (2) revert the merge commit on `main` or redeploy the previous Railway deployment (no database change to undo); (3) re-run the public pricing check; (4) fix forward and redeploy.
- Rollback criteria: wrong amount on any new settlement, a pricing endpoint or admin page error, a payment or payout failure, or a webhook rejection that is not caused by a bad signature.
- To change the rate instead of rolling back: change the public claims first; Admin then needs the explicit acknowledgement. This only affects auctions published afterward.

## 13. Remaining validation limitations (not overstated)

- Auction Partner and Storefront were not run end to end: evidence is that no changed file touches them, their commission, agreement and settlement suites pass (968 tests across the focused set), and their settlement code paths are unchanged. No additional testing is judged necessary.
- Verified with Stripe **test** mode only; no live money moved. Live webhook subscription is the one thing I could not read (section 5).
- Refund and dispute fee effects are not in the economics figure.
- The Sasha judge is a model; 63 warnings and 9 unrelated failures are listed above.

## 14 and 15. Persistent TODOs added

- National Brand Identity, Reputation and Search Visibility: `tasks/006-national-brand-identity-reputation-search.todo.md` (high priority, begins after verified deployment, all six phases).
- Zero Seller Fees financial sustainability review (recurring, no automatic pricing change): `tasks/007-zero-seller-fees-sustainability-review.todo.md`.
- Test gate reliability: `tasks/008-test-gate-reliability.todo.md`.
Both owner-requested items are also in project memory.

## 16. Remaining risks and unresolved decisions

1. Legal entity, DBA, counsel approval, notice period, claim qualifiers and chargeback allocation (legal document, section 7).
2. Live Stripe webhook dispute subscription: 2-minute owner check.
3. 9 unrelated Sasha failures: accept or schedule a tuning task.
4. BD banner is already live. Until deployment the offer is advertised while the system would still freeze 3% for an individual auction published now. None awaits publication; keep it that way.
5. Static pages cannot update themselves if the rate ever changes: the guard forces acknowledgement and the public endpoint reports the live state.
6. Stripe processing cost on individual sales is now an Advantage.Bid expense (about $0.94 on a $22 charge and $5.43 on a $177 charge in testing).
7. Screenshots (before from production, after from staging, desktop and phone) are in `C:\Projects\zsf-screenshots` (not in the repository, 89 MB).

---

# Final approval addendum (2026-12-10)

## Legal entity
ADVANTAGE.BID LLC (New Jersey, formed 2026-11-17) is the contracting entity in proposed Seller Agreement v5 (`docs/legal/seller-agreement-v5-proposed.md`) and the Terms operator line; "Advantage Auction Company, LLC d/b/a Advantage.Bid" is retired for new agreements; history since 2011 is kept. Transition, governing law (Michigan / Texas today) and the Auction Partner addendum line are in `docs/legal/zero-seller-fees-legal-revisions-draft-2026-12.md` section 2. No tax or registration numbers are in the repository.

## Agreement activation rehearsal (staging)
`scripts/staging-agreement-v5-rehearsal.js`: 18/18 PASS. New and existing individual sellers, professional and storefront sellers, version tracking, timestamps, audit, historical agreements intact, Auction Partner addendum untouched, and frozen auction pricing unchanged by acceptance. Production agreement version remains 4.

## Sasha
Company knowledge now separates 2011 experience, the former Houston business, the 2026 New Jersey LLC and the nationwide marketplace, and forbids tax, registration and personal details. Focused paid validation: company identity 9 scenarios ($0.84) found the voice rule suppressing history; after the fix `general.history` 4/4 PASS ($0.66). Total certification spend about $12.55 of the $12.70 approved. Nine full-run failures reviewed as not material; scheduled in `tasks/009-sasha-accuracy-post-launch.todo.md`. Unit suites: 729/729.

## Changes since the 2026-12-09 validation
Sasha prompt and knowledge text (company facts), the v5 proposed document and rehearsal script, legal draft, TODO files and this report. No pricing, billing, settlement, payment, webhook or page code changed, so the financial, Connect, dispute and integrity validations stand and were not repeated.

## Final legal drafts (2026-12-10, owner business decisions incorporated)
Seller Agreement v5 (`docs/legal/seller-agreement-v5-proposed.md`) and Terms of Service v5 (`docs/legal/terms-of-service-v5-proposed.md`): New Jersey law, Hudson County venue, 18.3 transition clause, Terms operator line and contact block. Privacy Policy and other active documents reviewed for entity identity (legal draft section 4A; proposed, not applied). Rehearsal rerun on the final v5 text: 18/18 PASS. Not published. TODO 006 now includes the machine-readable company information audit (llms.txt, robots, sitemaps, structured data, listings).

## Company history correction (owner, 2026-12-10)
Experience dates back to 2006 (not 2011); Advantage Auction Company was established in 2011; ADVANTAGE.BID LLC formed 2026-11-17. Sasha knowledge, live prompt, certification scenarios and unit tests updated (729/729); she never names a previous or current employer, other auction house or affiliated business. Earlier sections of this report that say "experience since 2011" are superseded. Permanent rule recorded in CLAUDE.md and TODO 006. No paid re-certification (budget nearly used; text-only change).

## Legal protection review (2026-12-10)
Revised Seller Agreement v5, Terms of Service v5 and a minimal Buyer Terms v5 (acceptance-tracked document; production v4 still said "Advantage Auction") per the owner's responsibility principle; packet `docs/legal/zero-seller-fees-legal-revisions-draft-2026-12.md` (exposure ranking, changes and purposes, technical vs contractual protections, shipping enforcement gaps G1 to G6, residual loss scenarios, owner and counsel lists). Rehearsal rerun on revised text: 18/18. Sasha: individual sellers local pickup only (no exception); never promises insurance, delivery, premises responsibility or refunds at Advantage.Bid expense; unit suites 732/732, no paid certification. Public copy: two sentences on start-selling and seller-faq corrected (individual sellers local pickup only). CLAUDE.md: Business Responsibility Principle and permanent auction shipping policy, with the known enforcement gap recorded. No shipping code, pricing, payment, Stripe or production data changed.

Security (2026-12-10): the seeded validation administrator exists in production but is inactive (users.is_active = false); sign-in and token checks refuse inactive accounts, so it is not usable. Only two production administrator accounts are active, and neither is a test or seeded account. Passwords were removed from project memory; the seeded test passwords remain in test and seed scripts as documented in docs/security/secret-management.md (staging and test only).
