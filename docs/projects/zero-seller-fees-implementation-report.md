# Zero Seller Fees: Implementation Report (2026-12-09)

Branch: `feat/zero-seller-fees` (local, not pushed, not deployed). Owner approval received for the pricing model, subject to the existing financial, legal, testing and deployment approvals.

**Status: code and Railway-hosted copy are built and tested locally. NOT ready for the advertising campaign.** Remaining gates are listed in section 9 and section 10.

## 1. What changed

**Pricing mechanism (no new money movement, no migration).**
- New Super Admin setting `pricing.auction.individual.processing_fee_bps`, default **0**. The professional key `pricing.auction.processing_fee_bps` (3%) is untouched.
- At publish (`auctionService.js`, the existing one-time snapshot) an Individual Seller's auction freezes the individual rate (0); a Professional auction freezes the professional rate (3%) exactly as before.
- Settlement already reads the frozen snapshot, so an individual's payout is the full hammer price with no change to `settlementEngine` or `billingTermsService`. The actual Stripe fee is still captured per payment (`payments.stripe_fee_cents`) for reconciliation.
- Auctions published before activation keep their frozen 3%. Their pricing is not rewritten.
- Super Admin can change the individual rate (audited, 0 to 25%) on Admin > Pricing & Fees. There is no expiration date.
- New read-only admin endpoint `GET /api/admin/pricing/zero-fee-economics?days=90`: gross buyer premium, actual Stripe expense, net, and a count of payments with no recorded Stripe fee (the figure is marked incomplete if any).

**Copy and knowledge (Railway site).** Individual-seller wording changed from "3% processing fee" to Zero Seller Fees on the pages in section 5. Professional wording (4% + 3%), Auction Partner and storefront (5% / 9%) text is untouched, and tests guard that.

**Sasha.** Facts and the seller-terms tool read the individual rate. At 0 she says Zero Seller Fees; if Super Admin sets a rate above 0 she states that rate. She tells sellers that an earlier-published auction keeps the terms it was published with.

**Marketing brand language** (`marketingBrandLanguage.js`): the two individual templates now say Zero Seller Fees and no longer take a processing placeholder.

## 2. Files modified

Code: `src/services/pricingConfigService.js`, `src/services/auctionService.js`, `src/routes/adminPricing.js`, `src/services/sasha/knowledge/platformFacts.js`, `src/services/sasha/tools.js`, `src/lib/marketingBrandLanguage.js`.
Pages: `public/admin/pricing.html`, `start-selling.html`, `how-sellers-get-paid.html`, `seller-faq.html`, `faq.html`, `how-it-works.html`, `seller-pilot.html`, `seller-settlements.html`, `downsizing-liquidation.html`, `after-estate-sale.html`.
Tests: new `tests/zero-seller-fees.test.js`; updated `tests/centralized-pricing.test.js`, `tests/marketing-phase4a.test.js`, `tests/sasha-phone/conversation-ux.test.js`.
Docs: this report.

## 3. Database migrations

None. The individual rate is a `platform_config` key with a code default of 0, and the existing `auctions.processing_fee_bps` snapshot column carries it.

## 4. Test results

- `zero-seller-fees`, `centralized-pricing`, `seller-settlement-transparency`, `professional-pricing-agreement`, `founding-partner`, `marketing-phase4a`: 156 passed.
- `sasha-phone/conversation-ux`: 72 passed (after updating assertions that encoded the old wording).
- `storefront-payouts` and `paid-reporting-live-ledger` failed once during a parallel full run and pass when run alone (shared test database contention; pass 17/17 and 19/19).
- Playwright `e2e/*` and `tests/browser/*` specs fail under Jest in this environment (a known, pre-existing condition; they need the isolated full-stack environment).
- **Not run:** the integrity gate (`npm run gate`), the isolated full-stack browser journeys, and the new economics endpoint against a real database (no local database password; the SQL was reviewed by hand only). These must run before deploy.

What the tests prove: individual payout equals the hammer at $1 and $100; the buyer premium stays 18% and revenue stays 100% premium; sales tax is unaffected (it never entered seller proceeds); the actual Stripe cost is recorded and not deducted; a pre-change auction (frozen 3%) still deducts 3%; professional settlement is unchanged at 4% + 3%.

Not yet verified (needs staging): combined invoicing and combined payment end to end, refund and chargeback paths on a zero-fee auction, and mobile and desktop funnel rendering.

## 5. Public pages updated (bid.advantage.bid)

`/start-selling.html` (new ZERO SELLER FEES banner above the fold, hero checklist, fee table, payout example, SEO title and descriptions), `/how-sellers-get-paid.html` (meta, formula, three examples, sample statement), `/seller-faq.html`, `/faq.html`, `/how-it-works.html`, `/seller-pilot.html`, `/downsizing-liquidation.html`, `/after-estate-sale.html`, `/seller-settlements.html` (statement explanation). The seller statement and closeout email already print the actual deduction, so they show $0.

Not found to need a change: homepage, seller registration, auction creation, seller dashboard and the buyer pages (no individual fee text). `professional-sellers.html`, `seller-demo.html`, `sell-online.html` intentionally keep their professional and storefront figures.

**Not done:** before-and-after screenshots (they need a running environment with the isolated database). Take them on staging.

**Note on the Cormorant Garamond headline:** the Railway pages use their own font stack; I loaded Cormorant Garamond on `start-selling.html` for the banner only.

## 6. Brilliant Directories pages (manual: I have no write access)

I read the public pages. Existing wording and replacement copy (18pt minimum, Title Case buttons, no em dashes):

| URL | Existing wording | Replacement |
|---|---|---|
| `/` (homepage) | Link title: "Create Your Auction with No Seller Fees From Advantage.Bid" | Already compatible. It becomes true on activation, so do not leave it live before then. Suggested title: "Create Your Auction With Zero Seller Fees". |
| `/sell-with-advantage` | Title "Sell With Advantage.Bid \| Estate Sales, Auctions & More"; the "I'm Selling Personal Property" card has no fee message | Add above the card: **ZERO SELLER FEES** (Cormorant Garamond). Below it: "No Listing Fees. No Selling Fees. No Payment Processing Fees Deducted From Your Proceeds. Keep 100% of Your Hammer Price. For individual sellers hosting their own online auctions." Button: "Get The Advantage". |
| `/sell-your-estate` | "Keep more control over the process and more of the proceeds, subject to applicable platform and payment processing fees." | "Keep more control over the process and keep 100% of your hammer price. Individual sellers hosting their own online auctions pay zero seller fees: no listing fees, no selling fees and no payment processing fees deducted from your proceeds." |
| `/sell-your-estate` | "Why Pay Up to 40% in Estate Sale Commissions?" body | Keep. Add: "With Advantage.Bid, individual sellers pay zero seller fees." |
| `/estate-liquidation-help` | "Want more control and potentially lower selling costs?" | "Want more control and zero seller fees? Individual sellers hosting their own online auctions keep 100% of their hammer price." |
| Meta descriptions (all four) | Current descriptions have no fee claim | Add "Zero seller fees for individual sellers." to each. |
| Any other BD page, landing page or ad landing page quoting a 3% or "processing fee" for individuals | Not found in the four pages I could read | Search the BD admin for "3%", "processing" and "no seller fees" and use the same copy. |

I only fetched the four pages above. I could not enumerate every BD page, so a BD admin search is still needed.

## 7. Safeguards (no mandatory minimum lot value or dollar cap)

- Already in place: Admin reviews and publishes every Individual auction (the strongest control), the 30-lot minimum per auction, seller verification and payout profile, dispute holds on payouts, admin override of any settlement, immutable audit trail.
- **Combined invoicing and low-value lots.** One charge is made per buyer per auction, so the fixed Stripe amount (about $0.30 at the published standard rate; confirm yours) is spread over everything that buyer won. Using the published rate only as an illustration: a buyer who wins a single $1 lot pays $1.18 and costs about $0.33, against $0.18 of premium (about $0.15 loss). A buyer who wins ten $1 lots pays $11.80, costs about $0.64 and Advantage keeps $1.80. A $20 lot yields $3.60 of premium against about $0.98 of cost. **Real cost must be measured from `payments.stripe_fee_cents`; the new endpoint does that.**
- Recommended, not built (needs your approval): a per-seller exclusion switch for account-level eligibility (needs a small migration), and a periodic review of the economics endpoint. A minimum or cap would undercut the public offer, so none is proposed.

## 8. Refunds and chargebacks; accounting

- Refund, dispute and fraud code is untouched. Stripe does not return its original fee on a refund; that cost is Advantage.Bid's (it was partly offset by the 3% before).
- The seller-caused refund cost recovery clause (`docs/legal/seller-caused-refund-cost-recovery-clause-draft.md`) is still a draft and is not in force. Because Advantage.Bid now absorbs processing, that clause has become more important. **Decision for you and counsel, presented separately:** whether to adopt it so Advantage.Bid can recover the nonrefundable processing cost only when a refund is the seller's fault.
- The new endpoint gives premium revenue, actual processing expense and net. Refund fee effects and dispute fees are not in it yet.

## 9. Outstanding legal and accounting decisions

Legal (counsel):
1. Seller Agreement v4 section 6.3 still says the seller is responsible for a 3% processing fee "that may be deducted". Advantage.Bid not deducting it is more favorable and not a breach, but the agreement and the pages now disagree. Proposed replacement for 6.3: "Advantage Auction Company does not currently deduct a payment processing fee from an Individual Seller's proceeds and bears the card processing cost of buyer payments. Advantage may change this for auctions published after at least 30 days' notice; an auction keeps the terms in force when it was published." I did not edit the published agreement or Terms.
2. "Zero seller fees" vs section 6.4 optional marketing packages, Terms Schedule A fees, shipping, and seller-caused refunds. Every public claim names individual sellers hosting their own online auctions; counsel should confirm "No Selling Fees" and "Keep 100% of Your Hammer Price" are acceptable given refunds, chargebacks and approved adjustments.
3. Whether the claim needs to say it applies to auctions published after the activation date.
4. The seller-caused refund clause (section 8).

Accounting (CPA): classification of the absorbed processing cost (cost of revenue vs. selling expense), and whether to disclose it as a separate line.

## 10. Remaining approvals and readiness

Required before production: counsel review of the wording above; approval to apply migrations (none); `npm run gate` green; staging validation of one individual auction end to end (publish, close, combined charge, settlement shows $0 deduction, a refund, a dispute hold); screenshots; owner go decision to deploy. Deployment is a stop condition, so I have not deployed.

**Activation coordination.** The code default is 0, so deploying turns on the zero rate for every auction published after deploy, and the new copy goes live in the same deploy, so they cannot drift. Publish the BD pages in the same window. Set `pricing.auction.individual.processing_fee_bps` back to 300 to restore the old rate for future auctions if needed.

**Campaign readiness: NOT confirmed.** Do not start the advertising until staging validation, counsel review and the BD page changes are done.
