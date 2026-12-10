'use strict';

/**
 * Zero Seller Fees (owner decision 2026-12-09): individual sellers keep 100% of the hammer price; Advantage.Bid
 * absorbs the actual card-processing cost. Professional auction, Auction Partner and storefront pricing are unchanged.
 */
const fs = require('fs');
const path = require('path');
const read = (...p) => fs.readFileSync(path.join(__dirname, '..', ...p), 'utf8');
process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-secret-min-32-chars-aaaaaaaaaaaaaaaa';

const billing = require('../src/services/billingTermsService');
const engine = require('../src/services/settlementEngine');

describe('individual v2 settlement with the frozen 0 processing rate', () => {
  const ind = (h, bp, bps = 0) => billing.settlement({ sellerType: 'private', hammerCents: h, buyerPremiumCents: bp, processingFeeBps: bps, pricingModel: 'v2_separated' });
  test('seller receives 100% of the hammer; buyer premium unchanged at 18%', () => {
    const s = ind(10000, 1800);
    expect(s.processing_fee_cents).toBe(0);
    expect(s.platform_fee_cents).toBe(0);
    expect(s.seller_payout_cents).toBe(10000);
    expect(s.buyer_total_cents).toBe(11800);
    expect(s.advantage_revenue_cents).toBe(1800); // 100% of the buyer premium; processing cost is Advantage's expense
  });
  test('a $1 lot pays the seller the full $1', () => {
    expect(ind(100, 18).seller_payout_cents).toBe(100);
  });
  test('an auction frozen BEFORE the change keeps its 3% (previously published auctions are unchanged)', () => {
    const s = ind(10000, 1800, 300);
    expect(s.processing_fee_cents).toBe(300);
    expect(s.seller_payout_cents).toBe(9700);
  });
  test('professional pricing is unchanged: 4% + 3%', () => {
    const s = billing.settlement({ sellerType: 'auction_house', hammerCents: 10000, buyerPremiumCents: 1500, platformFeeBps: 400, processingFeeBps: 300, pricingModel: 'v2_separated' });
    expect(s.platform_fee_cents).toBe(400);
    expect(s.processing_fee_cents).toBe(300);
    expect(s.seller_payout_cents).toBe(10000 + 1500 - 400 - 300);
  });
});

describe('settlement workbench: actual Stripe cost still recorded, not deducted', () => {
  const base = { grossSalesCents: 10000, buyerPaymentsExpectedCents: 11800, buyerPaymentsCollectedCents: 11800, refundsCents: 0, marketingDeductionCents: 0, adjustments: [], sellerType: 'private', sellerPlatformFeeBps: 0, stripeFeeCents: 372, advantagePremiumCollectedCents: 1800, pricingModel: 'v2_separated', processingFeeBps: 0 };
  test('individual: nothing deducted; actual Stripe cost kept for reconciliation', () => {
    const t = engine.computeSettlementTotals(base);
    expect(t.credit_card_processing_fee_cents).toBe(0);
    expect(t.actual_stripe_cost_cents).toBe(372);
    expect(t.net_seller_proceeds_cents).toBe(11800 - 1800); // hammer; the buyer premium is Advantage's
  });
});

describe('pricing configuration', () => {
  jest.resetModules();
  jest.doMock('../src/services/configService', () => ({ get: jest.fn().mockResolvedValue(null), setPlatformConfig: jest.fn() }));
  const svc = require('../src/services/pricingConfigService');
  afterAll(() => jest.dontMock('../src/services/configService'));
  test('individual processing defaults to 0; the professional rate stays 3%', async () => {
    expect(await svc.currentIndividualProcessingBps()).toBe(0);
    expect(await svc.currentProcessingBps()).toBe(300);
    const p = await svc.getPricing();
    expect(p.auction.individual.total_seller_deduction_bps).toBe(0);
    expect(p.auction.professional.total_seller_deduction_bps).toBe(700);
  });
  test('Super Admin can edit it (audited route, range checked); it is frozen at publish by seller type', () => {
    expect(read('src', 'routes', 'adminPricing.js')).toMatch(/pricing\.auction\.individual\.processing_fee_bps/);
    expect(read('src', 'services', 'auctionService.js')).toMatch(/isPro \? await pricingConfig\.currentProcessingBps\(\) : await pricingConfig\.currentIndividualProcessingBps\(\)/);
  });
});

describe('public copy no longer says individual sellers pay a 3% processing fee', () => {
  const pages = ['start-selling', 'how-sellers-get-paid', 'seller-faq', 'how-it-works', 'seller-pilot', 'downsizing-liquidation', 'after-estate-sale'];
  test.each(pages)('%s', (name) => {
    const html = read('public', name + '.html');
    expect(html).not.toMatch(/Individual sellers pay no platform fee/i);
    expect(html).not.toMatch(/Payment processing fee \(3%\)/i);
    expect(html).not.toMatch(/only (a )?(seller-side )?deduction/i);
  });
  test('zero seller fees headline is on the individual funnel pages and uses no em dashes', () => {
    for (const n of ['start-selling', 'how-sellers-get-paid', 'seller-faq']) {
      const html = read('public', n + '.html');
      expect(html).toMatch(/zero seller fees/i);
    }
    const start = read('public', 'start-selling.html');
    expect(start).toMatch(/ZERO SELLER FEES/);
    expect(read('src', 'lib', 'marketingBrandLanguage.js')).not.toMatch(/\{\{processing_pct\}\}.*individual|individual.*\{\{processing_pct\}\}/);
  });
  test('professional pages still state their 4% + 3%', () => {
    expect(read('public', 'professional-sellers.html')).toMatch(/3% payment processing/);
    const faq = read('public', 'faq.html');
    expect(faq).toMatch(/4% Advantage.Bid platform fee and a 3% payment processing fee/);
    expect(faq).toMatch(/individual sellers, there are zero seller fees/);
  });
});

describe('admin economics visibility', () => {
  const r = read('src', 'routes', 'adminPricing.js');
  test('read-only economics endpoint is permission-gated and reports premium, actual Stripe cost and net', () => {
    expect(r).toMatch(/router\.get\('\/zero-fee-economics', requirePermission\('seller_platform_fee\.view'\)/);
    expect(r).toMatch(/gross_buyer_premium_cents/);
    expect(r).toMatch(/actual_processing_expense_cents/);
    expect(r).toMatch(/net_platform_revenue_cents/);
    expect(r).toMatch(/payments_without_recorded_fee/);
  });
});

describe('admin rate cannot silently contradict the public Zero Seller Fees claims', () => {
  jest.resetModules();
  const setCfg = jest.fn();
  jest.doMock('../src/services/configService', () => ({ get: jest.fn().mockResolvedValue(null), setPlatformConfig: setCfg }));
  const svc = require('../src/services/pricingConfigService');
  afterAll(() => jest.dontMock('../src/services/configService'));
  const K = 'pricing.auction.individual.processing_fee_bps';
  test('a rate above 0 is refused (409) without the explicit acknowledgement; nothing is written', async () => {
    await expect(svc.setBps(K, 300)).rejects.toMatchObject({ status: 409, code: 'PUBLIC_CLAIMS_CONFLICT' });
    expect(setCfg).not.toHaveBeenCalled();
  });
  test('acknowledged change is allowed; 0 never needs acknowledgement; the professional key is unaffected', async () => {
    await svc.setBps(K, 300, { acknowledgePublicClaims: true });
    await svc.setBps(K, 0);
    await svc.setBps('pricing.auction.processing_fee_bps', 350);
    expect(setCfg).toHaveBeenCalledTimes(3);
  });
  test('route passes the flag, audits it, and a public read-only endpoint reports whether the claim is currently true', () => {
    expect(read('src', 'routes', 'adminPricing.js')).toMatch(/acknowledge_public_claims/);
    expect(read('src', 'routes', 'adminPricing.js')).toMatch(/zero_seller_fees_active/);
    expect(read('src', 'routes', 'public.js')).toMatch(/'\/pricing\/individual-seller'/);
  });
});

describe('consumer-facing Zero Seller Fees copy', () => {
  const pages = ['start-selling', 'how-sellers-get-paid', 'seller-faq', 'faq', 'how-it-works', 'seller-pilot', 'seller-settlements', 'downsizing-liquidation', 'after-estate-sale'];
  test('no sentence promising individual sellers zero fees or 100% uses "hammer price"', () => {
    for (const p of pages) {
      const html = read('public', p + '.html').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
      for (const sentence of html.split(/(?<=[.!?])\s+/)) {
        if (/zero seller fees|keep 100%/i.test(sentence)) expect({ p, bad: /hammer/i.test(sentence) }).toEqual({ p, bad: false });
      }
    }
  });
  test('every stylesheet link in the sales pages is a real URL (no stray replacement tokens)', () => {
    for (const p of pages) expect(read('public', p + '.html')).not.toMatch(/\$1[A-Za-z]/);
  });
});

describe('Sasha company identity facts', () => {
  const facts = require('../src/services/sasha/knowledge/platformFacts');
  test('states nationwide, 2006 experience, the 2011 former business, the 2026 LLC and the ongoing no-expiry pricing', () => {
    const t = JSON.stringify(facts.getFacts ? facts.getFacts('company') : {});
    expect(t).toMatch(/nationwide online auction and estate sale marketplace/);
    expect(t).toMatch(/not limited to Houston, Jersey City/);
    expect(t).toMatch(/dates back to 2006/);
    expect(t).not.toMatch(/experience dates back to 2011/);
    expect(t).toMatch(/Advantage Auction Company was established in Houston, Texas, in 2011/);
    expect(t).toMatch(/Never name any previous or current employer, other auction house or affiliated business/);
    expect(t).toMatch(/not a temporary promotion and has no set end date/);
    expect(t).toMatch(/ADVANTAGE.BID LLC, a New Jersey limited liability company formed in 2026; neither 2011 nor 2026 is when our experience began/);
    expect(t).not.toMatch(/\b\d{2}-\d{7}\b/);   // never an EIN-shaped number
    expect(t).not.toMatch(/\bAI\b/);
  });
});
