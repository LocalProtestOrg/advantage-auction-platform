# 007: Zero Seller Fees financial sustainability review (RECURRING, internal)

Owner directive 2026-12-09. Zero Seller Fees stays as long as it is financially sustainable: no expiry, no automatic increase, no automatic pricing changes. Any change is an explicit Super Admin business decision.

Monitor monthly: completed auctions; average total sold price per auction; total marketplace sales; gross buyer premium revenue; actual Stripe processing expense; actual Stripe Connect expense (do not present estimates as contracted rates without verification); refund-related expense; dispute and chargeback expense; advertising; hosting and infrastructure; other operating expense; monthly operating profit; profit per auction; customer acquisition cost; revenue and profit margins.

Foundation: `GET /api/admin/pricing/zero-fee-economics` (gross buyer premium collected, actual Stripe cost, net, `payments_without_recorded_fee`, `complete`). It omits refund and dispute fee effects and other expenses, so it is NOT full profitability. Incomplete Stripe fee data must stay clearly flagged.

Proposal to prepare: fold these metrics into the future Admin SEO and Growth Dashboard or a financial reporting dashboard.
If margins tighten, evaluate first: operational efficiencies, combined-payment savings, advertising effectiveness, negotiated processing rates; only then consider seller fees.

## Metric list confirmed by the owner (2026-12-10)
Monthly completed auctions; average total sold price per auction; total marketplace sales; gross buyer premium revenue; actual Stripe processing expenses; actual Stripe Connect expenses; refund and dispute expenses; advertising; hosting and infrastructure; other operating expenses; monthly operating profit; profit per auction; customer acquisition cost; effective revenue and profit margins. Reuse GET /api/admin/pricing/zero-fee-economics for the platform figures; the operating-expense lines come from the owner's books. Intention: keep Zero Seller Fees as long as financially sustainable; no expiry, no automatic change.
