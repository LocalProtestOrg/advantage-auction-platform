'use strict';
// Owner rules 2026-12-10: business responsibility principle and auction shipping eligibility (CLAUDE.md).
const facts = require('../src/services/sasha/knowledge/platformFacts');

describe('Sasha knowledge: responsibility principle and auction shipping eligibility', () => {
  const t = JSON.stringify(facts.getFacts('all'));

  test('individual sellers are local pickup only, with no admin-approval exception', () => {
    expect(t).toMatch(/Online auctions by Individual Sellers are local pickup only and never offer shipping/);
    expect(t).not.toMatch(/Individual Sellers do not offer shipping unless/);
  });

  test('auction shipping is limited to approved, verified professional auction houses and estate sale companies', () => {
    expect(t).toMatch(/only approved, verified professional auction houses and estate sale companies may be granted/);
  });

  test('Sasha never promises insurance, delivery guarantees, premises responsibility or refunds at Advantage.Bid expense', () => {
    expect(t).toMatch(/Never promise or imply that Advantage\.Bid insures items, guarantees delivery, is responsible for the property or pickup site of a seller, pays refunds out of its own pocket/);
  });
});
