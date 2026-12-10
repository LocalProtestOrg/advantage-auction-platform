# Zero Seller Fees: production readiness report

Date: 2026-12-09. Branch `feat/zero-seller-fees-r`, draft PR #88 against `main`. **Not deployed to production. Not merged.**

## 1. Recommendation

**Engineering: GO. Release: NO-GO until two owner items are closed** (below). Nothing found in testing blocks the money path.

Open before a production GO:
1. **Sasha recertification not run.** It is billable (329 scenarios, estimated $7.90 to $12.70 in model calls) and the standing rule requires owner approval of the cost. Run: `npm run certify:sasha-phone -- --approved`. Sasha's fee knowledge is covered by unit tests (all passing), but the certification itself has not been performed.
2. **Legal revisions not yet approved.** Published Seller Agreement v4 (sections 6.3, 7.2, 7.4) still says individual sellers pay 3%. Drafts are in `docs/legal/zero-seller-fees-legal-revisions-draft-2026-12.md` (not published). The owner decides whether v5 is published before or with this release.

## 2. Commit and PR status

| Item | State |
|---|---|
| Head commit | see `git log` on `feat/zero-seller-fees-r` (last code commit a99bcc3, plus this report) |
| PR | #88, draft, against `main`; do not mark ready or merge without approval |
| Migrations | none added; production already at `232_item_unavailable_history.sql` |
| Staging | `advantage-staging` runs this branch (deployed from a99bcc3); Stripe TEST |
| Production | untouched. Only read-only queries through `scripts/lib/prodReadOnly` |

Files changed vs main (src): `pricingConfigService`, `adminPricing`, `public` (new read-only endpoint), `auctionService` (publish snapshot), Sasha facts and tools, `marketingBrandLanguage`. No change to `settlementEngine`, `billingTermsService`, storefront or Auction Partner code.

## 3. Integrity gate

| Run | Result |
|---|---|
| Full `npm run gate` (final code) | jest: 398 suites passed, 5 failed, 12 skipped; 7782 tests passed, 8 failed. The 5 are explained in section 7; 4 pass when rerun alone, 1 fails identically on untouched `main` |
| Same failing suites rerun alone, one at a time | 4 of 4 pass (39 tests) |
| Marketplace Integrity Suite, `--strict`, against staging | PASS (all feeds, counts, sitemaps, structured data match canonical) |
| Production integrity probe | to run after deployment (section 9). Not run now because it reads the live site |

Note: `npm run gate` stops at the first jest failure, so the integrity suite was run on its own.

## 4. Financial validation (staging, Stripe TEST, real code paths)

Scripts: `scripts/staging-zero-fee-e2e.js` (17 checks) and `scripts/staging-zero-fee-connect-dispute.js` (10 checks). Both refuse any database other than staging and any live Stripe key. 27 of 27 pass.

| Requirement | Result |
|---|---|
| New individual auction froze 0% platform, 0% processing, 18% buyer premium | PASS |
| Combined invoicing: one invoice and one charge per buyer | PASS (two buyers, both paid) |
| Buyer charge = sold prices + 18% premium | PASS |
| Actual Stripe fee recorded for reconciliation, not deducted | PASS (662 cents on the test auction) |
| Seller payout = 100% of sold price | PASS (17,600 of 17,600 cents; payout row shows 0 processing) |
| Stripe Connect payout in test mode | PASS: recipient account onboarded in test mode, status sync read it as payout-ready, transfer of exactly 20,000 cents of a $200.00 sale created and verified at Stripe |
| Refund | PASS: $10.00 partial refund recorded |
| Dispute hold | PASS: dispute marks the payout on hold and the transfer is refused while it is open |
| Stripe-originated dispute | PASS using Stripe's dispute test card: Stripe itself created the dispute (`needs_response`, fraudulent); the platform recorded it and held the payout |
| Auction published while rate was 3% | PASS: keeps 3% (450 of 15,000 cents) |
| Professional auction unchanged | PASS: 4% platform + 3% processing, own 10% premium |
| Auction Partner and Storefront | Unchanged by construction: no changed file touches them (section 2), and their existing suites pass in the gate. Not re-run end to end because there is no code path through this change |
| Economics endpoint SQL | A defect was found and fixed (premium was read from `seller_payouts`; now from paid invoices) |
| Economics endpoint over HTTP, authenticated | PASS: logged in as the documented seeded staging validation admin through the normal login. Returns 200 with figures; 401 without a token; the admin pricing PUT above 0 without acknowledgement returns 409 `PUBLIC_CLAIMS_CONFLICT` |

Limitations of this validation:
- The dispute webhook did not arrive at staging within 60 seconds, so the real Stripe dispute object was passed to the platform's dispute handler directly. The handler logic is verified; the webhook subscription for dispute events on the staging endpoint is not confirmed. Check that production's webhook endpoint subscribes to `charge.dispute.*` events (it did process disputes in earlier releases).
- Economics endpoint reports `complete: false` while some paid payments have no recorded Stripe fee (the fee is captured automatically when a settlement is computed). In production 6 of 23 paid payments currently have none; the figure becomes complete as settlements are computed.
- The test of "auction published while rate was 3%" simulated the older rate by writing the setting directly in the staging database.

## 5. Production compatibility (read-only)

Read through the approved helper, from the production-linked directory (confirmed: database `ep-proud-leaf`, not staging):
- Pricing keys identical to staging. `pricing.auction.individual.processing_fee_bps` is **not set** in production, so the code default (0) takes effect at deployment. No data change is needed.
- Production flags: `COMBINED_INVOICING_ENABLED=true`, `STRIPE_CONNECT_ENABLED=true`, `ANALYTICS_TAG_ENABLED=true`.
- Auctions: 64 closed and 2 active, all `legacy` pricing with their own frozen rates: **not affected**. No v2 auctions exist yet.
- Drafts that will freeze at 0% when published after deployment: 4 individual (private, other); 3 estate sale company drafts are professional and unchanged.
- No migration required.

## 6. Public pages, browsers, screenshots

- Pages updated: start-selling, how-sellers-get-paid, seller-faq, faq, how-it-works, seller-pilot, seller-settlements, downsizing-liquidation, after-estate-sale.
- Desktop and phone (Chromium), phone and desktop WebKit, desktop Firefox: banner text present, no horizontal overflow, headline font loads, no console errors.
- Defects found and fixed during this pass: a broken font link on start-selling (replacement-token error) and consumer-facing "hammer price" left on three pages. New tests guard both.
- Remaining "hammer price" on start-selling and how-sellers-get-paid describes Professional Seller fees (allowed). "3%" remaining describes Professional and Storefront pricing.
- Known gap: on after-estate-sale the Zero Seller Fees line sits in a sidebar the site hides on phones, so phone visitors do not see it on that page (existing layout; fixing is a small copy move if wanted).
- Screenshots: `docs/projects/zero-seller-fees-screenshots/` (before = production, after = staging, desktop and phone, 36 files, 89 MB; not committed because of size). The "after" images were retaken after the final wording and font fixes.
- BD copy and SEO: `docs/marketing/zero-seller-fees-bd-copy-and-seo.md`.

## 7. Intermittent test failure investigation

Evidence:
- Run 1 failed: admin-verification, seller-importer, seller-profile-switches, storefront-experience, tax-dashboard (browser) and buyerLifecycleSalesNearYou. Run 2 failed a different set: seller-profile-switches, site-journeys, storefront-experience, tax-dashboard and buyerLifecycleSalesNearYou. admin-verification, seller-importer and site-journeys alternate between pass and fail.
- Each browser suite passes when rerun alone and sequentially (4 of 4 in the last check, 19 of 19 for storefront-experience).
- Failure messages are timeouts: `page.goto ... waiting until "networkidle"` after 30 seconds, and `waitForFunction` timeouts. Those tests start a full server and database each, and the full gate runs many at once on one machine. `networkidle` also waits for external font requests.
- An earlier failure of `estate-sale-promotion-disabled` was a file-not-found race with a browser test's temporary file under `public/widgets/`.
- `buyerLifecycleSalesNearYou` fails identically on untouched `main` in this Windows checkout (a text pattern expects line-feed endings; the file here has CRLF). It is unrelated to this work.
- The files changed by this release contain none of the code those suites exercise except the page copy, which the failing assertions do not test.

Conclusion: load-sensitive timeouts plus one pre-existing line-ending failure, unrelated to Zero Seller Fees. Recommendation (not done, out of scope): run the browser suites with limited parallelism in the gate.

## 8. Contamination of production by staging data

- Separate databases (`ep-royal-dawn` for staging, `ep-proud-leaf` for production), separate Stripe modes (staging `stripe_mode: test`, production `live`), separate Railway services. Verified through each health endpoint and by the connection context.
- Both validation scripts abort unless the database is the staging one and the Stripe key is a test key.
- All test records are labeled `ZSF-E2E-` or `ZSF-CD-`, use `example.invalid` email addresses and Stripe test objects. They exist only on staging and can stay or be deleted there.
- The staging catch-up migration script applied migrations 090 to 232 to staging only; production needs none.
- No production write of any kind was made. Production was read only through `scripts/lib/prodReadOnly`.

## 9. Production deployment, verification and rollback

Deployment (after explicit owner approval):
1. Confirm the legal decision (section 1) and run Sasha certification if approved.
2. Confirm PR #88 is current with `main`, mark ready, merge. Production auto-deploys from `main`; there is no migration.
3. Wait for `https://bid.advantage.bid/api/health` `started_at` to change.

Post-deployment verification:
1. `GET /api/public/pricing/individual-seller` returns `zero_seller_fees: true`, 0 processing, 1800 buyer premium.
2. Open the nine pages in section 6 on desktop and phone; confirm the banner text and no console errors.
3. Admin > Pricing shows the individual processing row at 0 and `GET /api/admin/pricing/zero-fee-economics` returns 200 for the owner.
4. `npm run gate` integrity step against production: `node scripts/marketplace-integrity.js --strict`.
5. Ask Sasha "what fees do individual sellers pay" on the site chat.
6. When the first individual auction is published: its frozen snapshot is 0 platform and 0 processing; after its first sale, settlement shows the full sold price and a recorded Stripe cost.
7. Existing active auctions (2) still show their original terms.

Timing risk: the owner has already placed the Zero Seller Fees banner on the BD site. Until deployment, an individual auction published in production would still freeze the old 3% processing rate. Deploy promptly after approval, or hold publication of individual auctions until then.

Rollback:
1. Revert the merge commit on `main` (or redeploy the previous Railway deployment). No database change to undo.
2. Auctions published while the release was live keep their frozen 0% terms; that is intended and honors what was advertised.
3. To stop new auctions freezing at 0: change the public copy first, then set `pricing.auction.individual.processing_fee_bps` in Admin > Pricing (it requires the acknowledgement that public claims are being changed). The setting never alters auctions already published.
4. Remove the BD banner and BD copy separately (not part of this deployment).

## 10. Outstanding risks and limitations

1. Public pages are static text; the guard forces an explicit acknowledgement when the rate is raised and the public endpoint reports the live state, but pages cannot update themselves automatically.
2. Stripe processing cost on individual sales becomes an Advantage expense (about $0.94 on a $22 charge, about $5.43 on a $177 charge in testing; combined invoicing keeps it to one charge per buyer). The economics endpoint omits refund and dispute fee effects.
3. Legal and Sasha items in section 1.
4. Webhook delivery of disputes unconfirmed on staging (section 4).
5. The phone layout gap on after-estate-sale (section 6).
