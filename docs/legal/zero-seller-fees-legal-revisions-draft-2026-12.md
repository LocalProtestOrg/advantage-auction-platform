# Zero Seller Fees: proposed legal revisions (DRAFT FOR COUNSEL REVIEW, NOT PUBLISHED)

Status: **draft only. Nothing here is published, seeded or active.** The published Seller Agreement (version 4) and Terms still state a 3% payment processing fee for individual sellers (Seller Agreement sections 6.3, 7.2, 7.4). Public pages and Sasha will state Zero Seller Fees when the release is deployed, so these revisions must be approved and published (as Seller Agreement version 5) before or together with the production release. That timing is an owner and counsel decision.

Source of truth for current text: `docs/seller-agreement-v1-content.md` (the content source for the published agreement) and `docs/legal/terms-of-service-v4.md`.

## A. Seller Agreement, individual sellers

### 6.3 Payment processing fee (replace)
Current: "The Seller is responsible for a payment processing fee of 3%, reflecting card and payment processing costs on the sale. This fee may be deducted from the Seller's proceeds and is itemized on the Seller's settlement statement."

Proposed:
> 6.3 **No seller fees on completed sales.** For an auction that Advantage publishes for an individual Seller, Advantage does not charge the Seller a listing fee, a selling fee, a platform fee or a payment processing fee, and does not deduct them from the Seller's proceeds. The Seller receives 100% of the sold price of each completed sale, subject only to the adjustments described in this Agreement (including refunds, chargebacks, optional marketing packages the Seller chooses, and amounts described in Section 6.6). The Buyer's Premium in Section 6.2 is paid by the buyer. Advantage bears the card and payment processing costs of the sale.

### 6.5 Terms of record (add one sentence)
> The seller fee terms that apply to an auction are those in effect when Advantage publishes that auction, and they do not change for that auction afterward. Advantage may change the terms that apply to auctions published after it gives the Seller notice.

(This reflects what the system does: the rate is frozen on the auction at publication; Zero Seller Fees has no end date, and any later change is prospective and Super Admin controlled.)

### 7.2 Settlement (replace)
Current: "...net proceeds, being the hammer price less the payment processing fee in Section 6.3 and any other fees or adjustments described in this Agreement."
Proposed: "...net proceeds, being the sold price less any adjustments described in this Agreement."

### 7.4 Taxes and net proceeds (replace the clause)
Current: "...net proceeds are reduced by the payment processing fee and any other applicable deductions..."
Proposed: "For an individual Seller, whose seller commission and payment processing fee are each 0% (Sections 6.1 and 6.3), net proceeds are not reduced by a seller fee, but may be reduced by the other adjustments described in this Agreement."

### 6.1 and consumer-facing sections
Use "sold price" for individual sellers throughout (owner direction: no "hammer price" in consumer-facing material). Sections 6.7 to 6.9 (professional sellers: 4% platform fee plus 3% payment processing fee on the hammer price; Storefront 5% / 9%) are unchanged and may keep the technical term.

### Marketing bullets that must match the agreement
"ZERO SELLER FEES. No Listing Fees. No Selling Fees. No Credit Card Processing Fees. Keep 100% of Sold Price." Footnote text is in `docs/marketing/zero-seller-fees-bd-copy-and-seo.md`.

## B. Questions for counsel

1. **"No Credit Card Processing Fees" versus seller-caused cost recovery.** Section 6.6 (cancellation or withdrawal) and the not-yet-approved seller-caused refund clause (`docs/legal/seller-caused-refund-cost-recovery-clause-draft.md`, Storefront scope, switched off) would let Advantage recover processing cost in defined seller-fault cases. Recommend the qualifier "on completed sales" in every public claim (already in the footnote) and a decision on whether auction cancellation recovery may reference processing cost at all.
2. **Chargebacks and disputes.** The platform holds the seller payout while a dispute is open (verified on staging). Confirm the Agreement allows reversal of a payout, or recovery of the disputed amount, from a seller whose buyer wins a dispute, and that Stripe's dispute fee is borne by Advantage under zero fees or recovered only in seller-fault cases.
3. **Refunds.** Stripe does not return its processing fee on a refund. Confirm Advantage absorbs it for ordinary refunds (current implementation) and the Agreement does not suggest otherwise.
4. **Version and acceptance.** Publish as Seller Agreement v5. Decide whether existing sellers must re-accept or are notified (the change is favorable to sellers; the pricing is applied by the system regardless). Existing signed v4 terms say 3%: confirm Advantage may waive a fee without amending (recommended wording in 6.5 above).
5. **Auctions already published.** They keep their original frozen terms (still 3% where it applied). Confirm there is no concern with different rates across auctions of one seller, or whether a goodwill adjustment is wanted (not implemented; would be a financial decision).
6. **Auction Partner addendum and professional sellers.** No change proposed. Confirm no clause cross-references 6.3 for professional sellers (Section 6.7 stands alone).
7. **Advertising substantiation.** "Keep 100% of Sold Price" is accurate for completed sales before tax, refunds and adjustments, and the 18% buyer premium is separately disclosed on the same pages. Confirm the qualifier wording is sufficient.

## C. Terms of Service (buyer terms)
No revision required. Buyer fees (buyer's premium, taxes, buyer-side processing and administrative fees) are unchanged. The Zero Seller Fees program concerns seller deductions only. Counsel may wish to add one cross-reference sentence in the "Fees" section: "Seller fees are described in the Seller Agreement."

## D. Accounting and CPA decisions (not legal, flagged for the owner's accountant)
1. Stripe processing cost on individual auctions is now an Advantage operating expense. It is recorded per payment (`payments.stripe_fee_cents`) and summed by `GET /api/admin/pricing/zero-fee-economics` (gross buyer premium, actual cost, net).
2. Confirm presentation: gross buyer premium as revenue and Stripe cost as cost of revenue (recommended), not netted against seller proceeds.
3. Refund and dispute fee effects are not in that endpoint (stated in its note); the accountant should decide how they are reported.
4. Sales tax treatment is unchanged (collected from buyers, held in reserve, remitted; never part of seller proceeds).
5. Seller payment reporting (for example, 1099-K handled by Stripe Connect) is unchanged.
