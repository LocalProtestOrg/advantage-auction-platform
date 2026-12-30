# Command Center roadmap and visitor-data audit

Owner requirements of 2026-12-29. Nothing below is built yet unless marked. None of it may delay the current marketing campaign. Google reporting connection is today's immediate priority.

## Permanent rules (owner, 2026-12-29)
- All Command Center statistics are private and admin-only. No public counters are authorized. Any public statistic needs a separate explicit owner decision and a reviewed public endpoint (see `docs/architecture/command-center.md`).
- Unknown, unavailable and zero are three different things and are shown differently. Missing history is never estimated.
- The Command Center never increases ad spend, changes a live campaign or publishes an advertisement. Recommendations are advice for the owner to act on.

## Visitor-data audit (read-only, production, 2026-12-29)
Question: are the first-party visitor counts (about 5,600 in 30 days, almost all "new", geography unknown) real people?

Findings, 30 days of `page_view` events:
- 5,656 visitor ids for 5,756 page views; 5,636 visitor ids (99.6%) appear exactly once. Only 2 ids were seen on more than one day.
- 1,143 distinct network hashes; 567 of them carry 4 or more different visitor ids each (one network, many "new visitors").
- 549 minutes in which one network produced 3 or more page views, each under a fresh visitor id.
- Traffic is flat around the clock (300+ "visitors" an hour at 3 AM Eastern), not a daytime curve.
- 99.9% carry no referrer, no campaign tag and no consent record (only 9 consent records, 5 referrers, 9 campaign-tagged visits). Landing pages are spread almost evenly over the home page, search, event and auction pages.
- Paid spend stopped on 2026-09-29, so this is not advertising traffic.
- Campaign-tagged landings (the only ones the platform classifies by browser type) show 5 of 11 as crawlers in the last 30 days, so crawlers do run the page tracker.
- Geography is empty by design: location is recorded only when a page supplies it, never from the visitor's address.
- The tracker does not store the browser identity, so individual visits cannot be classified after the fact.

Conclusion: the count is best read as "page loads that ran the tracker with fresh browser storage", not as people. It very likely includes search-engine and other automated visits that run scripts. We cannot say how many real people it contains and will not estimate it. About 15 visitors in 30 days carry a human signal (consent choice, referrer or campaign tag).

History is preserved: nothing was deleted or changed.

### Proposed follow-up (not started)
1. Record the browser class of each page view going forward (the platform already has the classifier used for campaign touches), additive column, no change to history.
2. Show "Visitors (all recorded)" next to "Visitors with human signals" and a clearly labelled "likely automated" figure for new data only; older data stays unclassified, shown as unknown.
3. Treat Google Analytics (which filters known bots) as the reference once connected, and explain any gap on the page.

## Traffic and acquisition intelligence (requested)
Per website (www.advantage.bid and bid.advantage.bid) without adding people twice; organic search, paid, social, direct and referrals; geography by country, state and metro; top and landing pages; search queries; campaign, ad and creative performance; seller registrations and activation; buyer registrations and purchases. Most arrives with the Google connection (one analytics property covers both sites and is split by website). Search Console supplies queries. Ad and creative detail needs read-only ad-account reporting (future).

## Marketing budget intelligence (requested, future)
- Cost per acquired seller, by industry.
- Cost per activated seller.
- Cost per acquired buyer.
- Revenue by campaign and seller category.
- Return on advertising expenditure.
- Weekly and monthly performance summaries.
- Recommendations for reallocating the approved budget, each labelled "reliable trend" or "insufficient data" with the sample size, never auto-applied.
- Integration with the financial and growth calculator.
Guardrails: no autonomous spend increase, campaign change or ad publishing. Needs: campaign tags on registrations (attribution fix deployed), ad spend ingestion, and enough conversions to be meaningful.

## Google reporting connection (status 2026-12-30)
Confirmed configuration (none of this is secret):
- Google Analytics property ID 547790466; measurement ID G-JM5JYGNJ6H (one property covers www.advantage.bid and bid.advantage.bid; the Command Center splits it by website).
- Search Console property `sc-domain:advantage.bid` (domain ownership verified by DNS TXT record; covers both sites). The Command Center reads it through `GSC_SITE`, shows the property total as the combined figure and each website as a page-filtered view, never summed.
- Both Google reporting APIs are enabled. A dedicated read-only reporting service account exists and is enabled. Its key is stored in Railway production (`GOOGLE_REPORTING_CREDENTIALS_JSON`); it has never been printed, logged or committed. `GA4_PROPERTY_ID` is set in production.
- Token test (2026-12-30): Google issues access tokens for both read-only scopes (`analytics.readonly`, `webmasters.readonly`) with the stored key.

**External blocker.** Google Analytics ("This email doesn't match a Google Account") and Search Console ("Failed to add user, email not found") both reject the service account when granting it property access. This matches a service-account recognition problem other Google users report for December 2026. Until access can be granted, the Command Center shows setup status instead of Google numbers.

Owner decisions (2026-12-30):
- Preserve the integration and key. Do not regenerate the key, grant extra permissions or change production authentication.
- Retry adding the service account for 48 hours (copy the address from Google Cloud, do not type it).
- If it still fails, prepare a read-only OAuth fallback on a separate branch for review: read-only scopes only, limited to the approved Advantage.Bid properties, refresh token kept in Railway, existing service-account path preserved. Not deployed and no authentication change without owner approval. Known cost: while the consent screen is in testing, Google expires refresh tokens after about 7 days.
- This must not delay advertising, marketing or recruitment work.
