# Legal Review Packet: Seller Agreement v5, Terms of Service v5 and Buyer Terms v5 (DRAFT FOR OWNER AND COUNSEL REVIEW)

**Status: proposed drafts only. Nothing is published, seeded into production or active.** Prepared by an engineering assistant on 2026-12-10; owner business decisions are incorporated; there has been **no counsel review**. Owner approval is not legal approval. Contract language reduces and allocates risk; it does not eliminate legal exposure, bind third parties who never agreed to it, or override nonwaivable law.

**Documents (complete text):**
- Seller Agreement v5: `docs/legal/seller-agreement-v5-proposed.md`
- Terms of Service v5 (public `/terms` page): `docs/legal/terms-of-service-v5-proposed.md`
- Buyer Terms & Conditions of Sale v5 (the acceptance-tracked buyer document): `docs/legal/buyer-terms-v5-proposed.md`, reproduced in Appendix A
- Bracketed text in the documents marks an open owner or counsel decision (section 8).

## 1. Prioritized exposure assessment (highest first)

| # | Exposure | Severity | Why it matters | What reduces it |
|---|---|---|---|---|
| 1 | **Payment processor liability after payout.** Refunds, disputes and chargebacks arriving after a seller is paid are debited from Advantage.Bid by the processor. Card disputes can arrive months after the sale. | High | Advantage.Bid pays first and must then collect from the seller. Auction recovery after payout is manual today; there is no reserve and no bank-debit authority. | Existing: weekly payout only after pickup, dispute webhook holds unpaid payouts, suspended sellers never paid. Proposed: v5 Sections 6.6 and 7.5 (offset, invoice, optional reserve). Residual: unrecoverable if the seller has no later payouts and does not pay. |
| 2 | **Physical injury or property damage at a seller's location.** | High (low frequency, high severity) | An injured buyer can sue Advantage.Bid directly; the seller's indemnity is only as good as the seller's assets or insurance, and defense costs are paid before any recovery. | Proposed: v5 Sections 1.2, 8.4, 8.5, 8B and 12; Terms Sections 3, 21 and 40. Recommended: Advantage.Bid's own commercial general liability insurance (decision O-8). |
| 3 | **Auction shipping enforcement does not match the new policy** (section 6). | Medium | Liquidators, retail/gallery sellers, and individuals with an admin flag can mark lots "shipping available"; two individual draft auctions in production carry the flag. | Minimum code correction and clearing two draft flags (owner approval needed). |
| 4 | **Consumer protection claims** (New Jersey Consumer Fraud Act, Truth-in-Consumer Contract, Warranty and Notice Act, and other states' laws). | Medium | Terms Schedule A processing fee ($20 or 30% "for approved refund"), "sole discretion" refund wording, broad "as is" and waiver clauses and "maximum extent permitted by law" savings language can draw statutory claims, fee-shifting and per-violation damages if a clause is found to violate a clearly established right. | Proposed: nonwaivable-rights statements, refund-fee carve-out (bracketed), cap that never limits required refunds. Counsel review required (section 9). |
| 5 | **Seller insolvency or abandonment.** | Medium | Contract rights to offset or invoice do not guarantee collection. | Section 7.5(e) reserve (owner decision), prompt holds; otherwise residual. |
| 6 | **Agency and licensing classification.** | Medium | "Consignment" and "selling agent" language, collecting buyer payments and settling proceeds can support agency, fiduciary or auctioneer-type obligations in some states; removing "agent" entirely could weaken the agent-of-payee position relevant to money-transmission rules. | Proposed: limited agency (list, conduct bidding, collect payment) plus marketplace role (v5 1.1, 1.2, 15.1). Counsel to confirm; wording alone does not change legal classification. |
| 7 | **Zero Seller Fees absorbed costs.** | Low to Medium | Standard processing on completed sales is absorbed by design; fees on refunds that are not seller-caused and dispute fees from buyer fraud are also absorbed. | Business decision already made; tracked monthly (TODO 007). |
| 8 | **Document identity and consistency.** | Low (fix before publication) | The accepted Buyer Terms v4 say "Advantage Auction"; the public Terms v4 name Texas law; the Seller Agreement v4 names Michigan. | Corrected in the v5 drafts. |
| 9 | **Advantage.Bid's own errors** (platform bugs, wrong payouts, data incidents). | Residual by design | Fairly and legally Advantage.Bid's responsibility; caps apply only where lawful. | Technology E&O and cyber insurance (decision O-8). |

## 2. Seller Agreement v5: material changes and purpose

| Section | Change | Purpose |
|---|---|---|
| Preamble | ADVANTAGE.BID LLC, New Jersey LLC; describes the nationwide marketplace | Correct contracting entity |
| 1.1 | Appointment narrowed to a **limited agent** to list, market, conduct bidding and collect payment | Keep the needed agency (payment collection) while avoiding broad agency |
| 1.2 (new title) | Role of Advantage.Bid: marketplace and technology; no possession, storage, packing, moving, premises control, supervision or guarantees; cataloging, approval, scheduling, payments and settlement do not change that | Accurate business role; reduces premises, bailment and guarantee claims |
| 1.3 | Review or approval is a policy check, not authentication, inspection or certification | Prevents reliance on approval as a guarantee |
| 3.3 | Seller reviews and approves titles, descriptions, photos, measurements, quantities, condition, authenticity, attribution, ownership, pickup and fulfillment information | Seller accountability for catalog |
| 3.4 (new) | Smart Catalog Tools are assistance only; seller must review and correct; published information is the seller's | Allocates accuracy risk of assisted descriptions |
| 6.1 | Adds: Zero Seller Fees does not relieve the seller of responsibility for its own conduct | "Zero Seller Fees does not mean Zero Seller Responsibility" |
| 6.3 | Standard processing on a completed sale is never a Seller-Caused Cost | Protects the Zero Seller Fees promise |
| 6.6 (rewritten) | **Seller-Caused Costs**: documented costs actually caused by the seller's breach, misrepresentation, failure to deliver, cancellation or withdrawal, negligence or fraud, or permitted-shipping fulfillment failure; listed cost types; safeguards (no double recovery, no buyer-fraud or platform-error charges, no penalties, itemized, reviewable) | Narrow, documented exceptional cost recovery (replaces the separately drafted clause, which stays unpublished) |
| 6.6A | Individual auctions local pickup only; refunds and lost chargebacks reduce that sale's proceeds; Advantage.Bid bears standard processing and dispute fees unless seller-caused | Matches owner decisions |
| 6.9 | Storefront fulfillment responsibilities point to 8A.4 | Storefront covered without changing features or fees |
| 7.1 | Payment collection as the seller's limited agent | Supports agent-of-payee structure (counsel) |
| 7.5 (rewritten) | Holds; offsets; recovery of paid proceeds after refund or reversal; invoice payable in 30 days; **[optional reserve]**; no bank debit without separate authorization; itemized | Contractual recovery rights, honestly limited |
| 8.4, 8.5 (new) | Seller responsible for premises, access, parking, loading, hazards, its people and providers; Advantage.Bid does not control premises; injury and damage claims allocated to the seller except where caused by Advantage.Bid's negligence or misconduct | Premises liability allocation |
| 8A (new) | Individuals local pickup only; auction shipping a restricted privilege for verified and approved auction houses and estate sale companies; full fulfillment responsibility list; storefront fulfillment; Advantage.Bid not a carrier, insurer or guarantor | Permanent shipping policy and fulfillment allocation |
| 8B (new) | Advantage.Bid provides no insurance; professionals should carry appropriate coverage; individuals check their own coverage | Insurance clarity, no mandatory purchase |
| 11 | Exclusions broadened; cap = greater of compensation Advantage.Bid actually retained on the affected sale and **[$100]**; cap never limits payment of collected proceeds owed, fraud, willful misconduct, gross negligence, seller obligations or nonwaivable liability | Replaces ambiguous "commission earned" (zero under Zero Seller Fees); more enforceable |
| 12 (rewritten) | Defend, indemnify and hold harmless ADVANTAGE.BID LLC, owners, members, managers, officers, employees, contractors and agents for listed claim types including attorneys' fees; limited to the seller's responsibility; defense procedure | Strengthened, proportionate indemnity |
| 13.4 (new) | Survival of financial, premises, shipping, insurance, liability, indemnity and dispute terms after termination, account closure and auction completion | Obligations outlive the account |
| 15.1 | Limited agent only; not a fiduciary beyond that role, custodian, bailee, partner or employer | Classification clarity |
| 16, 18.3 | New Jersey law, Hudson County venue; transition clause | Owner decisions (earlier draft) |
| 10.2, 11.1 | "maximum extent permitted by law" replaced by "to the extent the law allows" | Reduces savings-clause risk under New Jersey law (counsel to confirm) |
| Unchanged | Fees in 6.1 to 6.5 and 6.7 to 6.9, publication rules, payout schedule, banking, signatures | Pricing and safeguards preserved |

Title "Seller Consignment and Auction Services Agreement" is kept: the production publish script checks for it, and renaming is a counsel decision (C-6). A rename needs a one-line script change at publication.

## 3. Terms of Service v5: material changes and purpose

| Section | Change | Purpose |
|---|---|---|
| Header | Corrects what the document is: the public `/terms` page, incorporated by the accepted Buyer Terms; the v4 source header wrongly said it was published as `buyer_terms` v4 | Accurate record |
| Opening, 3 | Operator ADVANTAGE.BID LLC; nationwide marketplace; role paragraph (not insurer, carrier, mover, guarantor; no premises control; approval and Smart Catalog Tools are not authentication) | Role and entity |
| 20 | Individual-seller auctions always local pickup only | Shipping policy |
| 21 | Seller controls pickup locations; Advantage.Bid does not; buyer responsible for own conduct, people and transport; "at your own risk, to the extent the law allows"; the seller (not Advantage.Bid) controls access | Premises allocation; removes wording implying Advantage.Bid controls site access |
| 23 | Shipping only from verified, approved auction houses and estate sale companies; seller fulfillment duties; Advantage.Bid not carrier, insurer or guarantor; responsibility follows cause; storefront purchases follow Buyer Terms Part B | Shipping allocation |
| 25 | Processing fee only per Schedule A; **[no fee on refunds caused by seller or Advantage.Bid]**; nonwaivable rights preserved | Consumer protection |
| 38 | No insurance provided; general nonwaivable-rights statement | Insurance clarity; consumer law |
| 39 | Cap = greater of compensation Advantage.Bid retained for the item and **[$100]**; never limits required refunds, fraud, gross negligence, willful misconduct or nonwaivable liability | Consistent with Seller Agreement 11 |
| 40 | Names ADVANTAGE.BID LLC and members and managers; adds movers, helpers, carriers; proportionality; survival | Harmonized with Seller Agreement 12 |
| 45, 47 | New Jersey law, Hudson County; contact block (earlier draft) | Owner decisions |
| Schedule A | Processing fee row flagged, amount unchanged | No fee change without owner approval |

## 4. Buyer Terms v5 (acceptance-tracked)
Production check (read-only, 2026-12-10): the current `buyer_terms` is **version 4, "Advantage.Bid Buyer Terms & Conditions of Sale"** (Part A auctions, Part B storefront fixed-price), matching `docs/legal/buyer-terms-v4-fixed-price.md`. Its Part A item 10 still says **"Advantage Auction"**. Proposed v5 changes only: operator line, item 10 corrected, item 7 adds individual-seller local pickup. Part B (storefront: returns, materially-different items, seller pays return cost, no refund fee, card disputes, nonwaivable rights) already matches the responsibility principle and is unchanged. Publishing v5 requires buyers to re-accept at their next registration or purchase.

## 5. Existing technical protections vs proposed contractual protections

| Protection | Implemented in the platform today | Contract only (proposed) |
|---|---|---|
| Payout timing | Weekly Thursday payouts after pickup or fulfillment; frozen per-auction pricing | |
| Dispute hold | Dispute webhook puts an **unpaid** auction payout on hold (verified on staging) | Hold for refunds, fulfillment, fraud, compliance (7.5(a)); admins can place holds manually |
| Suspended sellers | Never paid without an audited admin override | |
| Payout destination change | 7-day review hold, identity confirmation, audit, email | |
| Adjustments before payout | Manual settlement adjustments (audited) before a payout is paid | Seller-Caused Costs categories (6.6) |
| Recovery after payout (auctions) | **None automated.** Dispute record notes recovery is a manual owner decision | Offset from later payouts and invoice (7.5(b) to (d)) |
| Recovery after payout (storefront) | Recovery of refunded proceeds from later storefront payouts (built); recovery of processing cost on seller-caused refunds built but **switched off** | Same, under 6.6 |
| Reserves | None | Optional 7.5(e) (owner decision) |
| Bank debit | None, and none proposed | v5 states no debit without separate authorization |
| Shipping restriction | Partial (section 6) | v5 8A, Terms 23 |
| Premises, insurance, indemnity, liability caps | Not technical | v5 8, 8B, 11, 12; Terms 21, 38 to 40 |

## 6. Auction shipping enforcement review (server-side)
Current rule, `src/services/sellerTypeRules.js` `shippingAllowed`: admin always; any professional type; an individual only with `capabilities.shipping_enabled`. Used server-side by `routes/lots.js` (create and edit lots), `routes/auctions.js` and `auctionService` (auction `shipping_available`). In production today auction "shipping" is a listing label only: there is no auction shipping checkout, quote, label or payout-hold flow (those are in draft PR #86, unmerged, flag off, migrations 218 and 219 not applied). Production read (2026-12-10): no seller has `shipping_enabled`; **two individual draft auctions** (types `other` and `private`) have `shipping_available = true`; one closed estate sale company lot is marked shippable.

| Gap | Severity | Financial implication | Minimum corrective action (not done; needs owner approval) |
|---|---|---|---|
| G1: professional liquidators and retail/gallery/studio sellers can mark auctions and lots shipping-available | Medium | Fulfillment disputes and refunds outside policy | In `shippingAllowed`, allow non-admins only for verified `auction_house` / `estate_sale_company` with an explicit admin approval flag; unit tests |
| G2: an individual seller can be enabled by `capabilities.shipping_enabled`, and an admin can set shipping on an individual's auction | Medium | Same; contradicts "no admin exception" | Remove the individual path; make the server ignore or reject shipping for individual sellers even for admin actors |
| G3: two individual draft auctions in production carry `shipping_available = true` | Medium (they are among the four drafts not to be published) | A published auction would show "Shipping available" | Production data change: set the flag false on those two drafts (owner approval) |
| G4: professional eligibility does not require business verification or a separate shipping approval | Low to Medium | Unverified professionals could label shipping | Covered by the G1 change (verified plus approval flag) |
| G5: draft PR #86 eligibility (`auctionShippingPolicy.sellerShippingEligibility`) allows all verified professionals and approved individuals | Medium if merged as is | Would build shipping on the old rule | Revise PR #86 before any merge |
| G6: free text (descriptions) can still mention shipping | Low | Representation risk | Contract (8A.1) and moderation; Sasha and public pages now state local pickup only |

The two public pages that said shipping could be "arranged" for individual sellers (`start-selling.html`, `seller-faq.html`) were corrected in this branch.

## 7. Where Advantage.Bid can still lose money despite the contracts
1. A refund, dispute or chargeback after the seller was paid when the seller has no later payouts and does not pay the invoice (processor debits Advantage.Bid first).
2. A seller who is insolvent, closes the account or cannot be located; collection costs may exceed the amount.
3. Injury or damage claims brought directly against Advantage.Bid; defense costs before indemnity, and an uninsured or judgment-proof seller.
4. Buyer fraud (stolen cards, friendly fraud) that is not seller-caused: refund, dispute fee and unrecoverable processing are absorbed by design.
5. Processing fees the processor does not return on refunds that are not seller-caused.
6. Platform errors, outages, data incidents and Advantage.Bid's own negligence.
7. A court or regulator refusing to enforce a clause (cap, waiver, fee, indemnity), especially against consumers, or applying another state's law.
8. Statutory consumer claims with fee-shifting or per-violation damages.
9. Auctions published under earlier agreements remain under their earlier terms.
10. Payment processor rules that override contract terms (dispute outcomes, reserves the processor imposes).

## 8. Owner decisions still open
- **O-1** Liability cap floor: $100 (bracketed) or no floor (Seller Agreement 11.2, Terms 39).
- **O-2** Optional reserve right, 7.5(e): keep or delete. It creates a right only; no reserve functionality is built.
- **O-3** Schedule A processing fee: keep as is, or adopt the bracketed carve-out (no fee on refunds caused by the seller or Advantage.Bid). Counsel also to review the amount.
- **O-4** Authorize the minimum shipping enforcement correction (G1, G2, G4) and the production data change (G3).
- **O-5** Whether and when to publish Buyer Terms v5 (re-acceptance by buyers).
- **O-6** Whether to turn on, later and separately, any automated recovery (storefront processing-cost switch, auction offsets). Nothing is enabled now.
- **O-7** Whether to rename "Consignment" in the agreement title (with counsel).
- **O-8** Advantage.Bid's own insurance: commercial general liability, technology errors and omissions, and cyber liability (consider with a broker; nothing purchased).
- Already decided (2026-12-10): New Jersey law, Hudson County venue, 30-day notice, Advantage.Bid absorbs standard processing and standard dispute fees on individual auctions subject to 6.6, optional services only when chosen, existing sellers accept v5 before their next new listing.

## 9. Matters for counsel
- **C-1** Enforceability in New Jersey and other buyers' and sellers' states of: liability caps, consequential-damages exclusions, "as is" disclaimers, class-action and jury-trial waivers, "to the extent the law allows" savings language (Truth-in-Consumer Contract, Warranty and Notice Act), and consumer "sole discretion" refund wording (Consumer Fraud Act).
- **C-2** Schedule A processing fee ($20 or 30%) and other buyer fees: lawfulness as fees or liquidated damages.
- **C-3** Indemnity scope and the duty to defend for individual (consumer) sellers versus professional sellers; anti-indemnity limits; survival.
- **C-4** Premises allocation: whether Advantage.Bid's scheduling, approval or pickup coordination could create a duty of care regardless of contract.
- **C-5** Agency and classification: limited agency wording, fiduciary duties over collected funds, auctioneer or auction-firm licensing in states where sellers operate, and money-transmission (agent-of-payee) position.
- **C-6** Agreement title ("Consignment") and Section 15.1.
- **C-7** Seller-Caused Costs and offsets: enforceability against consumers, set-off rights, notice, collection costs and attorneys' fees recovery.
- **C-8** Optional reserves (7.5(e)) under applicable law.
- **C-9** Contracting entity transition (18.3) and whether an assignment of v4 agreements is also needed.
- **C-10** 30-day pricing-change notice; "No Credit Card Processing Fees" public qualification.
- **C-11** Smart Catalog Tools disclaimer and Advantage.Bid's responsibility for edits it makes (3.3).
- **C-12** Buyer Terms v5 re-acceptance mechanics; consistency of Buyer Terms, Terms of Service and storefront store policies.

## 10. Company identity, history and other documents (from the earlier draft, unchanged)
- Contracting entity: ADVANTAGE.BID LLC, New Jersey, formed November 17, 2026. Federal filings use the IRS form "ADVANTAGE BID LLC".
- History (permanent rule): auction industry experience dates back to 2006; Advantage Auction Company established in Houston in 2011; ADVANTAGE.BID LLC formed 2026. Never name previous or current employers, other auction houses or affiliated businesses when describing experience.
- Signed v1 to v4 agreements, signatures, PDFs, acceptance and financial records stay unchanged; existing sellers accept v5 in the app before their next new listing; published auctions keep their version and frozen pricing.
- Privacy Policy: names only "Advantage.Bid"; proposed operator line and contact block "Advantage.Bid (ADVANTAGE.BID LLC)" (not applied).
- Auction Partner addendum: old entity line to be replaced with ADVANTAGE.BID LLC when next published; it has no separate liability or shipping terms and defers to the Seller Agreement.
- Public qualification for Zero Seller Fees (pricing and seller pages): "Zero Seller Fees applies to individual sellers hosting their own online auctions, on completed sales. Refunds, chargebacks, optional services you choose and seller-caused costs are handled as described in the Seller Agreement. Professional Seller, Auction Partner and Storefront pricing is separate."
- Activation rehearsal (staging): rerun on this revised v5 text on 2026-12-10: 18 of 18 passed (new and existing individual sellers, professional and storefront sellers, version tracking, timestamps, audit, historical agreements intact, Auction Partner addendum untouched, frozen auction pricing unchanged).

## Appendix A: Buyer Terms & Conditions of Sale v5 (proposed, complete text)

### Advantage.Bid Buyer Terms & Conditions of Sale (Version 5)

Advantage.Bid is operated by ADVANTAGE.BID LLC, a New Jersey limited liability company.

These terms have two parts. **Part A** applies when you register for or bid in an auction, and is unchanged in substance
from Version 3. **Part B** applies when you buy a fixed-price item from a Professional Seller's storefront. By registering
to bid, or by buying a fixed-price item, you agree to these terms and to the Advantage.Bid Terms of Service. A new version
of these terms requires re-acceptance.

#### Part A: Auctions

By registering to bid you agree to the following.

1. **Account-based bidding.** Bidding requires an active account and login. You
   are responsible for activity under your account.
2. **Binding bids.** Every bid, including proxy/maximum bids, is a binding,
   irrevocable offer to purchase at that price plus applicable buyer premium,
   fees, and taxes.
3. **Proxy / maximum bidding.** A maximum bid authorizes the platform to bid on
   your behalf up to your maximum, in the configured increments.
4. **Timed close & anti-snipe.** Lots close on a timed, staggered schedule. A bid
   placed in the final moments extends that lot's close time. Closing times are
   approximate and may be extended by anti-snipe rules.
5. **Auction registration & card on file.** You may be required to register for an
   auction and keep a valid payment method on file before bidding.
6. **Payment.** Winning buyers authorize charges to their payment method for the
   hammer price, buyer premium, fees, and taxes. Non-payment may result in
   account suspension and loss of bidding privileges.
7. **Pickup obligations.** Buyers must collect won lots within the scheduled
   pickup window. Uncollected lots may be subject to fees or forfeiture.
   Auctions by individual sellers are local pickup only. Shipping is offered only
   where the listing expressly offers it, as described in the Terms of Service.
8. **As-is sale.** All items are sold AS-IS, WHERE-IS, with no warranties except
   as required by law. Descriptions and images are provided in good faith.
9. **Realized-price privacy.** Sold/realized prices are visible only to
   logged-in account holders.
10. **Platform governance.** Advantage.Bid may refuse or cancel bids, suspend
    accounts, and administer auctions at its discretion to protect platform
    integrity.
11. **Sales Near You.** Registration includes email notifications about qualifying
    upcoming auctions and estate sales near you, generally within 30 miles of your
    location.

#### Part B: Fixed-Price Purchases from Professional Seller Storefronts

Part B applies when you buy an item at a fixed price ("Buy Now") from a Professional Seller's storefront, whether you find
the item on Advantage.Bid or on the seller's own website. Part A does not apply to these purchases.

##### 1. How these terms fit together

When you buy a fixed-price item, these apply:

1. **Part B of these Buyer Terms.**
2. **The seller's own policies**: the seller's Store Terms and the seller's Shipping & Pickup Policy, shown to you before
   you pay.
3. **The Advantage.Bid Terms of Service**, for everything not covered here (your account, acceptable use, privacy and the
   general provisions).

If they conflict, Part B controls, then the seller's policies, then the Terms of Service. Provisions of the Terms of
Service that are written for auctions (bidding, buyer's premium, auction pickup windows, abandoned auction lots, auction
refund requests, and the fees in Schedule A) do not apply to fixed-price purchases.

A seller's policies cannot take away the protections in sections 7, 10, 12 and 14 of Part B.

##### 2. Who you are buying from

You are buying from the Professional Seller named on the item page. Advantage.Bid operates the marketplace and checkout,
processes your payment and keeps the record of your order. The seller is responsible for the item, its description, its
condition, and for handing it over at pickup or shipping it.

To complete your purchase, Advantage.Bid gives the seller your name and email address and, if you choose shipping, your
shipping address, so the seller can fulfill your order and contact you about it.

##### 3. Your order and payment

- The total shown on the review screen before you pay is the item price, any shipping charge and any sales tax. There is
  no buyer's premium on fixed-price purchases.
- Checkout always takes place on Advantage.Bid, including when you start from the seller's own website, and Advantage.Bid
  charges your card.
- You pay by debit or credit card. Prepaid cards are not accepted.
- While you check out, the item is reserved for you for up to 30 minutes.
- Your purchase is complete when your payment succeeds and you see the order confirmation with an order number. If the
  seller changed the price, shipping charge or its policies while you were checking out, you are asked to review the order
  again before anything is charged.
- In the rare case that a seller cannot supply an item after you paid (for example it was sold elsewhere), your payment is
  refunded in full.

##### 4. Sales are final after payment

Once your payment succeeds, you cannot cancel the purchase simply because you changed your mind.

This does not limit your rights to a refund or other remedy when:

- the item is materially different from its listing (section 7);
- the item is not delivered or not made available for pickup as promised;
- the seller cannot or does not complete the sale;
- the seller's own Store Terms allow a return or cancellation; or
- applicable law gives you a right to cancel, a refund or another remedy.

##### 5. The seller's policies

Every seller must publish Store Terms and a Shipping & Pickup Policy before you can buy from them. Both are linked on the
item page and on the review screen, and you confirm you have read them before you pay. The exact versions shown to you are
saved with your order and do not change if the seller later updates them.

##### 6. Returns

Ordinary returns (for example, the item fits differently than you hoped, or you no longer want it) follow the seller's
Store Terms. If the seller does not accept returns, ordinary returns are not available. Section 7 still applies.

##### 7. Items materially different from their listing

Whatever the seller's own return policy says, including "all sales final" or "sold as is", you may report an item that is
materially different from its listing, and Advantage.Bid will review it.

An item is materially different from its listing when a significant fact in the listing is untrue or a significant
problem was left out, for example:

- it is a different item, maker, material, era, size or quantity than described;
- it is a reproduction, copy or replacement presented as an original;
- it has damage, a defect, a missing part or a repair that the listing did not disclose and that significantly affects
  its value or use; or
- it does not work when the listing said it does.

An item is not materially different because of wear, condition or flaws that the listing described or that are clearly
visible in its photos, normal signs of age or use for that kind of item, small differences in color caused by screens or
lighting, or because it does not meet expectations the listing did not create.

When you report such a problem, Advantage.Bid holds the seller's payment for your order while it reviews the report. If
Advantage.Bid finds the item materially different from its listing, it may issue a full or partial refund or arrange
another appropriate remedy. It may ask you to return the item, in the same condition, as described in section 11.

##### 8. Pickup and shipping

**Pickup.** Collect your item at the location, in the time and in the way stated in the seller's Shipping & Pickup Policy.
Bring the order confirmation and identification if the seller requires it. The seller confirms the pickup in its order
records.

**Shipping.** When a seller offers shipping, the seller ships to the address you gave at checkout and records the carrier
and tracking number. The shipping charge is shown before you pay. The seller records delivery once the carrier shows the
item delivered.

##### 9. Items that are not collected

What happens when an item is not collected follows the seller's Shipping & Pickup Policy, which you see before you pay.
That includes pickup deadlines and any storage charge, forfeiture or disposal the seller's policy states. Advantage.Bid
does not apply a deadline or forfeiture of its own.

A seller may enforce only terms that its policy disclosed before you paid and that applicable law allows. If you cannot
collect an item, contact the seller or Advantage.Bid as soon as you can.

##### 10. Reporting a problem

Report any problem from My Purchases (Report a problem). Please report problems you can discover by looking at or using
the item:

- within 48 hours after you pick it up, for a pickup purchase; or
- within 7 calendar days after it is delivered, for a shipped purchase.

These periods start when the pickup or delivery is recorded for your order, not when you paid. Your order page shows the
date.

These are reporting expectations that help everyone resolve problems quickly. They are not a deadline that cancels your
rights. A later report is still reviewed on its merits, and these periods do not limit your rights under applicable law,
including for fraud, hidden defects you could not reasonably have discovered in that time, items that never arrived, or
your rights with your card issuer. If the pickup or delivery time is unknown or uncertain, Advantage.Bid reviews the report
from the facts available. Report an item that never arrived, or a pickup that could not happen, at any time.

##### 11. How Advantage.Bid reviews a problem

Advantage.Bid reviews the report, hears from you and the seller, and may ask for photos or other information. While the
review is open, the seller is not paid for your order. Advantage.Bid then decides the outcome, which may be a full refund,
a partial refund, a return and refund, or no refund. If a return is needed, Advantage.Bid tells you how; the seller is
responsible for the cost of returning an item that was materially different from its listing.

Opening a report is not a finding against you or the seller.

##### 12. Refunds

- Refunds go back to the card you paid with.
- A full refund includes the item price, any shipping charge and any sales tax you paid.
- No refund fee. Advantage.Bid does not charge a cancellation, restocking, administrative or processing fee because a
  refund is issued, and does not deduct its card processing costs from your refund.
- A seller's Store Terms may describe its own return conditions for ordinary returns (section 6); they cannot add a fee to
  a refund for an item that was materially different from its listing, not delivered, or not supplied.

Your bank may take several business days to show the refund.

##### 13. Card disputes (chargebacks)

You keep any right you have to dispute a charge with your card issuer. We ask that you report a problem to us first
(section 10), because most problems are resolved faster that way. While a card dispute is open, the seller is not paid
for that order.

##### 14. Your rights under the law

Nothing in these terms limits any right you have under applicable law that cannot be waived or limited by agreement,
including consumer protection law.

##### 15. Sales tax

Sales tax, if any, is calculated at checkout from the pickup location or the shipping address and shown before you pay.

##### 16. Changes

Advantage.Bid may update these terms. The version in effect when you place an order applies to that order.
