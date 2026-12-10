# Seller Agreement v5 and Terms revisions for Zero Seller Fees (DRAFT FOR OWNER AND COUNSEL REVIEW)

**Status: draft. Nothing here is published, seeded into the production agreement templates, or active.** Owner review is not legal counsel review: this draft was prepared by an engineering assistant, has had no counsel review, and must be approved by counsel before publication. Publication is a separate, explicit step (`scripts/prod-publish-seller-agreement-version.js`, after the v5 body replaces the Agreement body section of `docs/seller-agreement-v1-content.md`).

**Complete final proposed documents (2026-12-10):** Seller Agreement v5 `docs/legal/seller-agreement-v5-proposed.md` (the exact body that would be published) and Terms of Service v5 `docs/legal/terms-of-service-v5-proposed.md`. Owner business decisions of 2026-12-10 are incorporated: New Jersey law, Hudson County venue, 30 days' notice, processing and standard dispute fees absorbed on individual auctions (subject to 6.6), refunded or reversed sold-price amounts deducted or recovered, v5 acceptance before the next new listing. Governing law, venue and transition language remain subject to counsel review. Sources: `docs/seller-agreement-v1-content.md` (published version 4), `docs/legal/terms-of-service-v4.md`, `docs/legal/auction-partner-program-addendum.md`.

## 1. Business decisions this draft implements (confirmed by the owner, 2026-12-09 and 2026-12-10)
Zero Seller Fees is the ongoing pricing for eligible individual sellers hosting their own online auctions: no listing fees, no selling fees, no credit card processing fees, keep 100% of the sold price. No predetermined end date, not an introductory or temporary promotion, no automatic fee increase. Advantage.Bid absorbs standard card processing cost. Individual buyer premium stays 18%. Published auctions keep their frozen terms. Future changes apply prospectively with notice and are an explicit Super Admin decision. Professional Seller, Auction Partner and Storefront pricing is unchanged. The seller-caused refund cost-recovery clause stays disabled and is excluded from v5.

## 2. Company identity (owner confirmed 2026-12-10)
- **Current contracting entity:** ADVANTAGE.BID LLC, a New Jersey limited liability company, formed November 17, 2026. Public brand: Advantage.Bid. No separate trade name is registered. The IRS notice shows "ADVANTAGE BID LLC" (no period); use that exact form only on federal tax filings and forms (for example 1099s), not in the agreements.
- **Retired for new agreements:** "Advantage Auction Company, LLC d/b/a Advantage.Bid" and the short form "AAC".
- **History (kept, not erased):** auction industry experience since 2006; Advantage Auction Company established in Houston, Texas, in 2011; rebrand to Advantage.Bid publicly announced. Neither 2011 nor the 2026 formation date of the LLC is the start of the company's experience, and the two are never conflated.
- **Not in any public page, source file, log or this repository:** the EIN, registration numbers, tax certificate numbers, or the owner's personal details.

### Contracting entity transition (for counsel)
1. **Historical records stay as signed.** Every executed v1 to v4 agreement, signature, content hash, PDF, acceptance record, financial record and audit entry is immutable and is not edited (the publication script and the staging rehearsal both verify this).
2. **Who is the counterparty on existing v4 agreements?** Existing signed agreements name "Advantage Auction Company, LLC d/b/a Advantage.Bid". Counsel to confirm whether the business and those agreements were transferred to ADVANTAGE.BID LLC (an assignment), or whether the earlier entity remains the counterparty until each seller accepts v5. Section 18.2 of v4 says a new version applies when the seller executes it, so **v5 acceptance by each continuing seller is the clean transition**: the system already asks each seller to accept the current version before their next new listing or storefront publication, without email (owner decision 2026-11-07). An administrator can still publish on a seller's behalf (audited override).
3. **Auctions already published** stay governed by the version in effect for them (v4 18.2: "the signed version in effect for a given auction governs that auction"). Their frozen pricing does not change (verified on staging, section 9).
4. **Auction Partner addendum** (`docs/legal/auction-partner-program-addendum.md`, line 20) uses the old entity line. Proposed: `**ADVANTAGE.BID LLC**, a New Jersey limited liability company ("Advantage.Bid," "we," "us," or "our")`. No fee text changes. The addendum template is currently inactive in production; publish the corrected line when the addendum is next published.
5. **Governing law (owner preference 2026-12-10, subject to counsel):** v5 Section 16 and Terms v5 Section 45 now name **New Jersey** law and **Hudson County, New Jersey** courts (replacing Michigan and Texas / Harris County). Counsel to confirm, including the enforceability of the Terms' class-action and jury-trial waivers (Sections 43 and 44) under New Jersey law. See also `docs/legal/governing-law-and-address-corrections-draft-2026-11.md`.
6. **Transition clause:** v5 adds 18.3: ADVANTAGE.BID LLC is the party to v5; earlier signed versions (including those naming Advantage Auction Company, LLC d/b/a Advantage.Bid) are unchanged and keep governing auctions published under them; v5 governs auctions published after acceptance. Counsel to confirm whether an assignment from the earlier business is also needed.
7. **Stripe and banking identity** are owner verifications (section 10), not contract text.

## 3. Proposed Seller Agreement v5: changed sections (before and after)

### Preamble
Before: `**Advantage Auction Company, LLC d/b/a Advantage.Bid** ("Advantage," "AAC," "we," "us," or "our")`
After: `**ADVANTAGE.BID LLC**, a New Jersey limited liability company ("Advantage.Bid," "Advantage," "we," "us," or "our")`

### 6.1
Before: "6.1 **Seller commission.** Advantage Auction Company currently charges a 0% seller commission. Advantage does not currently take a commission on the hammer price of items sold through the Platform. If Advantage introduces a seller commission in the future, it will be disclosed in advance and will apply only on a going-forward basis through an updated agreement."
After:
> 6.1 **Zero Seller Fees.** For an individual Seller hosting the Seller's own online auction, Advantage.Bid charges no listing fee, no selling fee or commission, no platform fee, and no credit card or payment processing fee. The Seller receives 100% of the sold price of each completed sale, subject only to the adjustments described in this Agreement. Zero Seller Fees is Advantage.Bid's ongoing pricing for individual Sellers. It is not a limited-time promotion and has no scheduled end date. Any future change is made only as described in Section 6.5.

### 6.2 (two edits)
Before: "Advantage Auction Company may charge buyers an 18% Buyer's Premium ... retained by Advantage Auction Company as compensation ..." and "The Seller's 0% commission structure is separate from, and unaffected by, the Buyer's Premium."
After: "Advantage.Bid charges buyers an 18% Buyer's Premium on an individual Seller's auction ... retained by Advantage.Bid as compensation ..." and "The Seller's Zero Seller Fees are separate from, and unaffected by, the Buyer's Premium. The Buyer's Premium is never deducted from the Seller's proceeds."

### 6.3
Before: "6.3 **Payment processing fee.** The Seller is responsible for a payment processing fee of 3%, reflecting card and payment processing costs on the sale. This fee may be deducted from the Seller's proceeds and is itemized on the Seller's settlement statement. Buyers pay by debit or credit card only."
After:
> 6.3 **Payment processing.** For an individual Seller's auction, Advantage.Bid pays the standard card and payment processing costs of each completed sale and does not deduct a payment processing fee from the Seller's proceeds. Buyers pay by debit or credit card only.

### 6.4 (one sentence added: optional paid services)
Added after "and the Seller pays for it as shown at that time.": "Optional paid services are not seller fees under Section 6.1, and nothing is charged for them unless the Seller chooses them."

### 6.5
Before: "6.5 The fees in this Section reflect the Seller's terms of record at the Effective Date. Advantage maintains the Seller's financial terms in a versioned, history-preserving record; changes apply prospectively and do not alter terms for an auction already published."
After:
> 6.5 **Terms that apply to each auction; future changes.** The seller fee terms that apply to an auction are the terms in effect when Advantage.Bid publishes that auction. They do not change for that auction afterward, including if this Agreement or Advantage.Bid's pricing later changes. Advantage.Bid maintains the Seller's financial terms in a versioned, history-preserving record. Advantage.Bid may change the pricing that applies to auctions published in the future; any such change applies only to auctions published after it takes effect, and Advantage.Bid will give the Seller at least 30 days' notice before it takes effect, by email to the address on the Seller's account and on the Platform.

### 6.6 (one sentence added; the separate refund-cost clause is NOT included)
Added after "Such amounts are itemized on the Seller's statement.": "This Section applies only to the Seller's own conduct described above; it does not permit a processing fee on completed sales."

### New 6.6A
> 6.6A **Taxes, shipping, refunds and chargebacks.** Sales tax is collected from buyers, is not part of the sold price, and is never part of the Seller's proceeds. Shipping is available only where Advantage.Bid has enabled it for the Seller or the listing; shipping charges and costs are separate from the sold price and follow the listing's terms. If a buyer receives a full or partial refund, or a payment is reversed through a chargeback that the buyer wins, the Seller's proceeds for that sale are reduced by the refunded or reversed sold-price amount (and, if already paid, may be recovered from later payouts). Advantage.Bid bears its own payment processing and dispute fees unless Section 6.6 applies.

### 6.7 (one cross-reference corrected; professional fees unchanged)
Before: "(the Processing Fee in Section 6.3 continues to apply as the Processing Fee described here)."
After: "(the Processing Fee described here applies to professional Sellers; Section 6.3 applies only to individual Sellers)."

### 7.2
Before: "Advantage settles the Seller's net proceeds, being the hammer price less the payment processing fee in Section 6.3 and any other fees or adjustments described in this Agreement."
After: "Advantage settles the Seller's net proceeds. For an individual Seller, net proceeds are the sold price less only the adjustments described in this Agreement (Sections 6.4, 6.6 and 6.6A). For a professional Seller, net proceeds are the hammer price less the fees in Section 6.7 and those adjustments."

### 7.4
Before: "For an individual Seller, whose seller commission is currently 0% (Section 6.1), net proceeds are reduced by the payment processing fee and any other applicable deductions described in this Agreement rather than by a seller commission."
After: "For an individual Seller, net proceeds are not reduced by any seller fee or payment processing fee (Sections 6.1 and 6.3), only by the adjustments described in Section 7.2."

### 5.3 and 10.3 (wording only)
"final hammer prices" and "including hammer prices" become "final sold prices" and "including sold prices".

### Unchanged
6.7 to 6.9 fees (Professional: 4% platform fee plus 3% processing on the hammer price; Storefront 5% Website Sale / 9% Marketplace Sale), Sections 1 to 4, 8, 9, 11 to 15, 16 (governing law, see section 2 item 5), 17, 18, and the signature block. "Hammer price" stays in the professional sections, where it is the defined technical term.

## 4. Summary comparison

| Section | v4 (published) | v5 (proposed) |
|---|---|---|
| Party | Advantage Auction Company, LLC d/b/a Advantage.Bid ("Advantage", "AAC") | ADVANTAGE.BID LLC, a New Jersey limited liability company ("Advantage.Bid", "Advantage") |
| 6.1 | 0% commission; future commission possible | Zero Seller Fees: no listing, selling, platform or processing fee; 100% of sold price; ongoing |
| 6.2 | 18% premium kept by "Advantage Auction Company" | Same 18%, kept by Advantage.Bid, never deducted from the seller |
| 6.3 | Seller pays 3% processing | Advantage.Bid pays standard processing |
| 6.4 | Optional marketing paid if chosen | Same, stated as outside Zero Seller Fees |
| 6.5 | Prospective changes | Frozen per auction at publication; prospective changes with 30 days' notice |
| 6.6 | Recovery for seller cancellation or withdrawal | Same, plus "no processing fee on completed sales" |
| 6.6A | none | Taxes, shipping, refunds, chargebacks |
| 7.2 / 7.4 | Hammer price less 3% | Sold price less listed adjustments only |
| 6.7 to 6.9, AP addendum fees | unchanged | unchanged |

## 4A. Other active legal documents: entity consistency (identity only)
| Document | Entity text today | Proposed (not applied) |
|---|---|---|
| Privacy Policy (`public/privacy.html`) | "Advantage.Bid" only; contact block "Advantage.Bid" | Opening: "Advantage.Bid, operated by ADVANTAGE.BID LLC, a New Jersey limited liability company ("Advantage.Bid," ...)"; contact block "Advantage.Bid (ADVANTAGE.BID LLC)". No other change. |
| Buyer Terms page (`public/buyer-terms.html`) | Renders the current `buyer_terms` version from the database | Follows Terms v5 when published |
| Terms page (`public/terms.html`) | "operated by Advantage.Bid"; Texas / Harris County | Mirror Terms v5 when published |
| Auction Partner addendum | "Advantage Auction Company, LLC d/b/a Advantage.Bid" | ADVANTAGE.BID LLC line (item 4 above); New Jersey governing law to match, when next published |
| Data deletion page | No entity text | No change |
| Public pages and code | No "Advantage Auction Company" on public pages; admin-only "AAC" labels | Brand project TODO 006 |
The mailing address 2205 Ogden Hwy, Adrian, MI appears in the Terms and Privacy contact blocks. It is a legitimate mailing address (owner, 2026-11-16) and is not an entity statement; left unchanged.

## 5. Terms of Service revisions (buyer and general terms, v4 to v5)
1. **Operator entity:** the opening paragraph and Section 3 name ADVANTAGE.BID LLC, a New Jersey limited liability company, as the operator; Section 3 describes the nationwide online auction and estate sale marketplace.
2. **Seller fees cross-reference (Section 3):** "The fees sellers pay are set out in the Seller Agreement and on Advantage.Bid's pricing pages; they do not change the amounts buyers pay under these Terms."
3. **Governing law and venue (Section 45):** New Jersey law, Hudson County, New Jersey courts (owner preference, subject to counsel).
4. **Contact block (Section 47):** "Advantage.Bid (ADVANTAGE.BID LLC)".
5. **No change for buyers:** buyer's premium, taxes and Schedule A fees are unchanged; the premium and taxes stay disclosed at registration, on the lot page and at checkout.

## 6. Public pricing qualification (for approval)
Shown on or directly beside the claim on pricing and seller pages (not required inside the BD banner image itself, which links to the page carrying it):
> Zero Seller Fees applies to individual sellers hosting their own online auctions, on completed sales. Refunds, chargebacks, optional services you choose and seller-caused cancellations are handled as described in the Seller Agreement. Professional Seller, Auction Partner and Storefront pricing is separate.

Claim notes: "No Credit Card Processing Fees" is true for completed sales (6.3), qualified only by 6.6 seller-caused cancellation or withdrawal recovery. "Keep 100% of Sold Price" is true before refunds, chargebacks, chosen optional services and 6.6 amounts; sales tax is never seller money. The buyer's premium is not advertised in seller promotions and stays disclosed to buyers.

## 7. Recommendations on the questions asked
- **Notice period for future pricing changes:** 30 days, by email and on the Platform (6.5). Changes never affect published auctions.
- **Chargebacks and refunds:** the sold-price amount follows the money (a refund or lost chargeback reduces that sale's proceeds); Advantage.Bid bears its own processing and dispute fees on individual auctions. This matches the current system: a payout is held while a dispute is open.
- **Optional paid services:** outside Zero Seller Fees, charged only when chosen (6.4).
- **Existing seller acceptance:** required at the seller's next new listing or storefront publication, in the app, without email; earlier agreements remain valid for auctions already published.

## 8. Decisions still needed (owner or counsel; not decided here)
1. Counsel approval of Seller Agreement v5, Terms v5 and the Privacy Policy identity line, and the effective date. **Counsel and owner.**
2. Confirm New Jersey law and Hudson County venue (owner preference) and the Terms' class-action and jury waivers under New Jersey law. **Counsel.**
3. Confirm the 18.3 transition clause, and whether an assignment of existing v4 agreements to ADVANTAGE.BID LLC is also needed. **Counsel.**
4. The 30-day notice period and method (owner approved; counsel to confirm). **Counsel.**
5. Whether "No Credit Card Processing Fees" needs a stronger qualifier because of 6.6. **Counsel.**
6. Dispute fee allocation: owner decided Advantage.Bid absorbs standard dispute fees on individual auctions, subject to 6.6 (in 6.6A). **Decided.**
7. Whether 6.6A is wanted or the existing text suffices. **Counsel.**
8. Existing v4 sellers whose auctions were frozen at 3% keep those terms; any goodwill adjustment is a separate financial decision and is not proposed.
9. The seller-caused refund cost-recovery clause stays off and unpublished. **Owner and counsel.**

## 9. Activation rehearsal (staging only, 2026-12-10)
`scripts/staging-agreement-v5-rehearsal.js`, 18 of 18 checks passed on the staging database (test Stripe key; emails and PDF uploads stubbed; nothing sent). It published the v5 body as a new template version the same way the production script does, then verified: earlier versions, agreements and signatures unchanged; existing individual seller asked to accept and a new listing held (409 AGREEMENT_REQUIRED) until accepted; admin override still available and audited; acceptance pinned to v5 with signature and review timestamps, a content hash and an audit trail; the seller's earlier signed agreement unchanged; the seller's published auction kept its frozen pricing (v2_separated, platform 0, processing 0, premium 18%); no published, active or closed auction's pricing changed anywhere; a new individual seller signs v5 directly; a professional seller is asked the same way and keeps storefront eligibility after accepting; Auction Partner addendum agreements untouched. Two wording-only edits (5.3, 10.3) were made after the run.

## 10. Accounting note (for the owner's accountant, not legal)
Stripe cost on individual auctions is an Advantage.Bid operating expense, recorded per payment (`payments.stripe_fee_cents`) and summed by the economics endpoint; refund and dispute fee effects are not in that figure. Use the IRS name form "ADVANTAGE BID LLC" on federal filings.
