'use strict';

/**
 * Owner decisions 1 and 2 (2026-09-27): public fee and buyer's premium wording must match what the platform
 * actually does, so neither the website nor Sasha repeats outdated statements.
 *   1. Individual sellers: no platform fee, a 3% payment processing fee on the hammer price (exact, not "about").
 *      No "at launch". Professional auctions: the standard 4% platform fee plus a separate 3%
 *      processing fee may be stated, always with the Professional Seller agreement governing (owner direction 2026-11-06,
 *      replacing the 2026-09-27 "no standard % advertised" rule).
 *   2. Buyer-facing premium wording is neutral about who receives it; the worked example is 18% and labelled
 *      as an example.
 */

const fs = require('fs');
const path = require('path');
const PUB = path.join(__dirname, '..', 'public');
// Copy only: styles and scripts removed so CSS values cannot trip the checks.
const read = (f) => fs.readFileSync(path.join(PUB, f), 'utf8')
  .replace(/<style[\s\S]*?<\/style>/gi, ' ').replace(/<script[\s\S]*?<\/script>/gi, ' ');

const SELLER_PAGES = ['faq.html', 'how-it-works.html', 'how-sellers-get-paid.html', 'seller-faq.html', 'seller-pilot.html', 'start-selling.html', 'professional-sellers.html'];
const BUYER_PAGES = ['buyer-faq.html', 'how-to-buy.html', 'faq.html'];

describe('Decision 1: seller fee wording', () => {
  test.each(SELLER_PAGES)('%s has no "at launch", no approximate processing fee and no unqualified "no seller platform fee"', (f) => {
    // the owner-approved storefront commission statement (2026-11-19) is the only place "Roughly 3%" may appear
    const html = require('./helpers/approvedStorefrontCommissionCopy').withoutApproved(read(f));
    expect(html).not.toMatch(/at launch/i);
    expect(html).not.toMatch(/approximate(ly)? 3%|about 3%|~\s*3%|roughly 3%/i);
    expect(html).not.toMatch(/no seller platform fee/i);
  });
  // Owner-approved wording (2026-11-07): "Just 7% Total Seller Fees", always with the 4% platform + 3% processing breakdown.
  test.each(SELLER_PAGES)('%s states professional auction fees as 7% total with the 4% platform + 3% processing breakdown', (f) => {
    const html = read(f).replace(/<[^>]+>/g, '');
    expect(html).not.toMatch(/7\s*%\s*commission/i);
    if (/\b7\s*%\s*total|\b4\s*%\s*(Advantage\.Bid\s+)?(platform|software)/i.test(html)) {
      expect([f, /just 7% total/i.test(html)]).toEqual([f, true]);
      expect([f, /4% Advantage\.Bid platform fee and a 3% payment processing fee/i.test(html)]).toEqual([f, true]);
    }
  });
  test('the Professional Sellers page and FAQ lead with the 7% total', () => {
    expect(read('professional-sellers.html')).toMatch(/<div class="fee">Just 7% Total Seller Fees<\/div>/);
    expect(read('professional-sellers.html')).toMatch(/No monthly subscription fees\. No listing fees\./);
    expect(read('faq.html')).toMatch(/<b>just 7% total<\/b>/);
  });
  test('fee pages state the individual fee exactly and point professionals to their agreement', () => {
    for (const f of ['faq.html', 'how-sellers-get-paid.html', 'seller-faq.html', 'start-selling.html', 'how-it-works.html']) {
      const html = read(f);
      expect([f, /zero seller fees/i.test(html)]).toEqual([f, true]);   // Zero Seller Fees (owner decision 2026-12-09)
      expect([f, /Professional Seller agreement/.test(html)]).toEqual([f, true]);
    }
  });
  test('the professional seller-create hint no longer states a fixed 4% fee', () => {
    const html = read('seller-create.html');
    expect(html).not.toMatch(/4% platform\/software fee/);
    expect(html).toMatch(/platform\/software fee is set in your Professional Seller agreement/);
  });
  test('search and share descriptions for how-sellers-get-paid match the page', () => {
    const raw = fs.readFileSync(path.join(PUB, 'how-sellers-get-paid.html'), 'utf8');
    const metas = raw.match(/<meta[^>]+(description|keywords)[^>]*>/gi).join('\n');
    expect(metas).not.toMatch(/at launch|approximate/i);
    expect(metas).toMatch(/Zero seller fees for individual sellers/);
  });
  test('worked payout examples show no deduction: payout equals the hammer total', () => {
    const html = read('how-sellers-get-paid.html');
    for (const hammer of ['1,350', '2,480', '4,920']) {
      expect(html).toContain('$' + hammer);
    }
    expect(html).not.toContain('Payment processing fee (3%)');
  });
});

describe('Decision 2: buyer premium wording', () => {
  test.each(BUYER_PAGES)('%s does not say who receives the premium and has no 15%% example', (f) => {
    const html = read(f);
    expect(html).not.toMatch(/goes to Advantage\.Bid as a platform fee/i);
    expect(html).not.toMatch(/premium is 15%|15% buyer/i);
    expect(html).not.toMatch(/premium[^.]{0,40}marketplace fee|marketplace fee added to your winning bid/i);
  });
  test('the buyer FAQ example is 18%, before tax, and labelled as an example', () => {
    const html = read('buyer-faq.html');
    expect(html).toMatch(/For example, if your winning bid is \$100 and the buyer premium is 18%, your total is \$118 before any applicable sales tax\./);
    expect(html).toMatch(/This is only an example/);
  });
});
