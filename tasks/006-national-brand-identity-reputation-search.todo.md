# 006: National Brand Identity, Reputation & Search Visibility (HIGH PRIORITY, post-launch)

Owner directive 2026-12-09. Starts immediately after the Zero Seller Fees production deployment is verified. May run alongside marketing and customer acquisition. Must not delay the Zero Seller Fees release. Needs owner approval of the prioritized plan before build.

Background: Google generated answers called Advantage.Bid a small regional marketplace in Houston and Jersey City, quoted unsupported average selling prices ($18, later $24 per item) and unfavorable MaxSold comparisons with no verified data. Google did already show our Zero Seller Fees offering.

Official sites: https://www.advantage.bid and https://bid.advantage.bid (one consistent organization identity across both).
Official description: "Advantage.Bid is a nationwide online auction and estate sale marketplace serving individuals, families and professional sellers throughout the United States." Experience dates back to 2011. Mission: "When life changes, Advantage helps." Slogan: "GET THE ADVANTAGE". Advantage Auction Company is the former identity (Houston, since 2011): keep it as history, never as the current brand.

## Phases
1. Company identity audit: BD and Railway pages, About, FAQs, seller pages, legal docs, Sasha knowledge, metadata, structured data, canonical URLs, sitemaps, organization identifiers, social profiles and the rebranding announcement, directory listings and backlinks. List every reference that describes Advantage Auction Company as the current business. Verify the legal entity and DBA before touching contracts.
2. Nationwide positioning: individuals can host their own auctions anywhere in the US (local pickup, subject to real eligibility); do not imply buyer density, completed auctions, offices or shipping that are not verified/approved; review existing content before adding pages.
3. Competitive page `/advantage-bid-vs-maxsold` ("Advantage.Bid vs. MaxSold | Compare Online Auction Seller Fees"): verify current MaxSold pricing and terms from authoritative sources first; compare commissions, listing and processing fees, buyer premiums, seller control, tools, local discovery, proceeds under identical gross sales; optional earnings calculator labelled illustrative; no unsupported claims about higher prices or sell-through; no unnecessary criticism.
4. Verified performance statistics ("Auction Insights" page proposal): completed auctions, items offered and sold, average AND median sold price (never confuse or substitute), sell-through, seller earnings, geography, active buyers. Reuse the SEO and Growth Dashboard and existing reporting; definitions and periods stated; individual vs professional separated; exclude tests, cancellations, invalid and staging data; keep historical professional auction results (any $35 average claim needs records and attribution) separate from current marketplace data. No fabricated statistics.
5. External brand authority: press releases, educational articles, genuine seller stories and reviews, professional partner mentions, industry publications, YouTube, Facebook, Instagram, LinkedIn, directories and legitimate backlinks. No fake reviews, testimonials, artificial activity or misleading endorsements.
6. Search and reputation monitoring: Google (incl. generated answers), Gemini, ChatGPT, Bing/Copilot, Perplexity. Track: what is Advantage.Bid, nationwide?, legitimate?, seller fees?, MaxSold alternatives, no-seller-fee platforms, sell an entire estate online, host my own auction. Record inaccuracies, cited sources, changes, corrective actions. Content changes do not guarantee changes in third-party answers.

Deliver: prioritized implementation plan for owner approval after the release.

## Confirmed legal entity (owner, 2026-12-10)
- Current entity: ADVANTAGE.BID LLC, New Jersey LLC formed November 17, 2026 (IRS form: "ADVANTAGE BID LLC", federal filings only). Public brand: Advantage.Bid. No separate registered trade name.
- History (corrected 2026-12-10): auction industry experience since 2006; Advantage Auction Company established in Houston, Texas, in 2011; rebrand to Advantage.Bid announced publicly. Keep the history; never present 2011 or 2026 as the start of the company's experience, and never present historical auction results as current Advantage.Bid marketplace statistics.
- Never publish the EIN, registration or tax certificate numbers, or the owner's personal details.
- Phase 1 starting inventory: Auction Partner addendum entity line (proposed fix in docs/legal/zero-seller-fees-legal-revisions-draft-2026-12.md); admin-only "AAC" labels (moderation, invoices placeholder "AAC-", seller dashboard comment); code comment in src/lib/tenantContext.js; governing-law choice (Michigan in the Seller Agreement, Texas in the Terms) is a counsel item; Stripe account display name "Advantage Auction Co." (owner checklist in the release report); BD pages, metadata, structured data, social profiles and business listings.
- Starts immediately after the verified production deployment; coordinate with the SEO and Growth Dashboard initiative.

## Requirement added 2026-12-10 (owner): machine-readable company information audit
Audit llms.txt and llms-full.txt (if present), robots.txt, XML sitemaps, Organization structured data, metadata, canonical URLs, About Us content, business directory listings, social profiles, historical rebranding announcements, existing company descriptions and search indexing, across www.advantage.bid, bid.advantage.bid and any other Advantage.Bid-controlled domain or subdomain. Determine with evidence whether outdated descriptions, geographic references, pricing or the former name could be contributing to incorrect search or generated search answers (do not assume llms.txt is the cause; document what is found and where). Then make the public record consistent:
- Current identity: Advantage.Bid, operated by ADVANTAGE.BID LLC, a New Jersey limited liability company.
- Auction industry experience since 2006; Advantage Auction Company established in Houston in 2011 (history kept, never erased).
- Current model: nationwide online auction and estate sale marketplace serving individuals, families and professional sellers throughout the United States; never characterized as a regional Houston auction company.
High priority immediately after the verified production deployment; does not delay the release.

## PERMANENT company history and brand separation rule (owner, 2026-12-10)
Three distinct milestones, never conflated: auction industry experience since **2006**; Advantage Auction Company established **2011** (Houston); ADVANTAGE.BID LLC formed in New Jersey on **November 17, 2026**.
Approved public wording: "With auction industry experience dating back to 2006."
Never identify or reference any previous or current employer, other auction house or affiliated business when describing Advantage.Bid's professional experience. Applies to public communications, Sasha, website content, metadata, structured data, llms.txt, press releases, advertising, social media and marketing materials. The phase 1 audit must find and correct any "since 2011" experience claim and any such third-party reference.
