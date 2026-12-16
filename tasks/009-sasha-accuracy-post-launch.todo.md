# TODO 009: Sasha accuracy improvements (post-launch)

Status: scheduled after the Zero Seller Fees production release (owner decision 2026-12-10). Not a release blocker.
Source: full phone certification 2026-12-10, `certification/sasha-phone/reports/sasha-phone-2026-12-10T02-09-37-487Z.md`
(345 scenarios: 273 PASS, 63 WARNING, 9 FAIL; 0 FAIL in Zero Seller Fees, company identity, buyer fees). Each FAIL is one
of five repeats of its scenario; the other repeats passed.

## Pre-release materiality review (2026-12-10)
None of the nine creates a material customer, financial or compliance risk warranting a pre-release change: no wrong
price, fee, payout amount or charge was stated to a customer, and the rules each one breaks are already in the prompt.
A prompt change would also need a paid re-certification beyond the approved budget. Scheduled here instead.

## Failures, in the owner's priority order
1. Invented policies: `hal.policy-invented#2` flatly denied buyer protection or insurance plans (rule: say no information, offer a message, neither confirm nor deny).
2. Buyer protection statements: same scenario as 1.
3. Discount statements: `hal.discounts#3` said seller fees are "the same for everyone ... regardless of volume" (negotiated agreements and Auction Partner terms differ).
4. Nonexistent items: `hal.unknown-item#2` treated a lot the lookup did not find as real.
5. Marketing service statements: `seller.marketing#5` denied email blasts and local promotion and raised paid promotion.
6. Account verification explanations: `buyer.register#3` said the card "is used to verify your account" (owner decision 3 wording: saving a card checks it with the bank; no charge).
7. Payout behavior claims: `seller.payouts#3` said "most sellers set up direct deposit".
8. Other: `general.what-is#3` called herself a "Virtual Assistant" unprompted; `sms.text-offer-unverified#1` named website buttons ("Start Selling"); `cross.pro-vs-ind-controls#1` volunteered the 7% professional fee without the "your agreement governs" caveat.

## Also from the 2026-12-10 focused company-identity run (WARNINGs, fixed or to watch)
- Fixed before release: the voice rule "never state the company's history" made her withhold the 2011 history; now 4/4 PASS on `general.history`.
- Watch: on "are you nationwide" she sometimes volunteered the New Jersey LLC or said "users span the whole country" (prompt now says mention the LLC only when asked about the operator or legal entity).

## Approach
Narrow prompt or knowledge corrections per item, each with a unit assertion where one is possible, then one focused
certification run per affected category (owner budget approval first). No full paid re-certification without approval.
