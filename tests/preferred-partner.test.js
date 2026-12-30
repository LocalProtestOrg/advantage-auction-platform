'use strict';

/**
 * Preferred Business Partner Program: exclusivity (owner decision 2026-12-30).
 * The fee exemption is individual, invitation-only and OFF by default. These tests prove that no ordinary route (a normal
 * professional registration, an individual seller registration, an existing prospect, an unapproved invitation, a campaign
 * referral) can reach it, and that the pipeline never counts a prospect as a registered seller.
 */

const fs = require('fs');
const path = require('path');
const ROOT = path.join(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

// ── a tiny in-memory db for the approval / pipeline service ──────────────────────────────────────
const mockDb = { fps: new Map(), notes: [], audits: [] };
jest.mock('../src/db', () => ({ query: jest.fn(async (sql, p = []) => mockHandle(String(sql).replace(/\s+/g, ' ').trim(), p)) }));
jest.mock('../src/services/auditService', () => ({ logEvent: jest.fn(async (_c, e) => { mockDb.audits.push(e.eventType); }) }));
function mockHandle(s, p) {
  const rows = (r) => ({ rows: r, rowCount: r.length });
  if (/^SELECT \* FROM founding_partners WHERE id = \$1/.test(s)) { const r = mockDb.fps.get(p[0]); return rows(r ? [{ ...r }] : []); }
  if (/^UPDATE founding_partners SET exemption_approved_at = now\(\)/.test(s)) {
    const r = mockDb.fps.get(p[0]); if (!r || r.exemption_approved_at) return rows([]);
    Object.assign(r, { exemption_approved_at: new Date(), exemption_approved_by: p[1], exemption_approval_note: p[2] }); return rows([{ ...r }]);
  }
  if (/^UPDATE founding_partners SET exemption_approved_at = NULL/.test(s)) {
    const r = mockDb.fps.get(p[0]); if (!r || (r.status === 'active' && !r.fee_restored_at)) return rows([]);
    Object.assign(r, { exemption_approved_at: null, exemption_approved_by: null }); return rows([{ ...r }]);
  }
  if (/^UPDATE founding_partners SET (pipeline_stage|follow_up_date|seller_category|territory|assigned_offer)/.test(s)) {
    const r = mockDb.fps.get(p[0]); const m = s.match(/SET (.*) WHERE/)[1].split(', ');
    m.forEach((part) => { const mm = part.match(/^(\w+) = \$(\d+)$/); if (mm) r[mm[1]] = p[Number(mm[2]) - 1]; }); return rows([{ ...r }]);
  }
  if (/^INSERT INTO founding_partner_notes/.test(s)) { const n = { id: 'n' + (mockDb.notes.length + 1), founding_partner_id: p[0], kind: p[2], outcome: p[3], body: p[4], follow_up_date: p[5] }; mockDb.notes.push(n); return rows([n]); }
  if (/^UPDATE founding_partners SET last_activity_at = now\(\), follow_up_date/.test(s)) return rows([]);
  return rows([]);
}
const pp = require('../src/services/acquisition/preferredPartnerService');

beforeEach(() => {
  mockDb.audits = []; mockDb.notes = [];
  mockDb.fps = new Map([
    ['new', { id: 'new', status: 'prospect', exemption_approved_at: null, pipeline_stage: 'prospect_identified', display_name: 'Seven One', market: 'ny_tristate' }],
    ['legacy', { id: 'legacy', status: 'prospect', exemption_approved_at: null, approved_by: 'older-admin', pipeline_stage: 'prospect_identified', display_name: 'Existing Prospect', market: 'ny_tristate' }],
    ['active', { id: 'active', status: 'active', fee_applied_at: new Date(), fee_restored_at: null, exemption_approved_at: new Date(), display_name: 'A', market: 'ny_tristate' }],
  ]);
});

describe('individual approval is the only way in', () => {
  test('the database default is NOT approved, and an active record without approval is impossible', () => {
    const sql = read('db/migrations/234_preferred_partner_pipeline.sql');
    expect(sql).toMatch(/exemption_approved_at\s+timestamptz,/);              // nullable, no default
    expect(sql).not.toMatch(/exemption_approved_at[^,\n]*DEFAULT/i);
    expect(sql).toMatch(/CHECK \(status <> 'active' OR \(exemption_approved_at IS NOT NULL AND exemption_approved_by IS NOT NULL\)\)/);
  });
  test('an existing prospect (one of the eight) is not approved and cannot move to an invitation stage', async () => {
    await expect(pp.setPipeline('legacy', { pipeline_stage: 'invitation_approved' }, { actorId: 'admin' })).rejects.toMatchObject({ code: 'APPROVAL_REQUIRED' });
    await expect(pp.setPipeline('legacy', { pipeline_stage: 'invitation_sent' }, { actorId: 'admin' })).rejects.toMatchObject({ code: 'APPROVAL_REQUIRED' });
    // ordinary relationship stages are fine without approval, and "declined" is always allowed
    await expect(pp.setPipeline('legacy', { pipeline_stage: 'contacted' }, { actorId: 'admin' })).resolves.toBeTruthy();
    await expect(pp.setPipeline('legacy', { pipeline_stage: 'inactive_or_declined' }, { actorId: 'admin' })).resolves.toBeTruthy();
  });
  test('approval needs an actor and a written reason, is one company at a time, and is audited', async () => {
    await expect(pp.approveExemption('new', { note: 'Owner approved after call' })).rejects.toMatchObject({ code: 'ACTOR_REQUIRED' });
    await expect(pp.approveExemption('new', { actorId: 'owner', note: '' })).rejects.toMatchObject({ code: 'NOTE_REQUIRED' });
    const row = await pp.approveExemption('new', { actorId: 'owner', note: 'Owner approved after telephone call' });
    expect(row.exemption_approved_by).toBe('owner');
    expect(mockDb.fps.get('legacy').exemption_approved_at).toBeNull();        // nobody else was touched
    expect(mockDb.audits).toContain('founding_partner.exemption_approved');
    await expect(pp.approveExemption('new', { actorId: 'owner', note: 'Owner approved again' })).rejects.toMatchObject({ code: 'ALREADY_APPROVED' });
  });
  test('approval cannot be withdrawn while the fee waiver is applied; restore the fee first', async () => {
    await expect(pp.revokeExemption('active', { actorId: 'owner' })).rejects.toMatchObject({ code: 'FEE_APPLIED' });
  });
  test('the approval, pipeline and notes routes are Super Admin only (manage_journey)', () => {
    const src = read('src/routes/adminFoundingPartners.js');
    for (const r of ["'/:id/approve-exemption'", "'/:id/revoke-exemption'", "'/:id/pipeline'", "'/:id/notes', idParam, manage"]) expect(src).toContain(r);
    expect(src).toMatch(/router\.post\('\/:id\/approve-exemption', idParam, manage/);
    expect(src).toMatch(/router\.patch\('\/:id\/pipeline', idParam, manage/);
  });
});

describe('no ordinary path can reach the exemption', () => {
  const writers = () => {
    const out = [];
    const walk = (dir) => fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true }).forEach((e) => {
      const rel = path.posix.join(dir, e.name);
      if (e.isDirectory()) return walk(rel);
      if (!rel.endsWith('.js')) return;
      if (/SET\s+platform_fee_bps\s*=/i.test(read(rel).replace(/\s+/g, ' '))) out.push(rel);
    });
    walk('src'); return out.sort();
  };
  test('only three places can write a seller\'s platform fee: Moderation (admin), the program service and a signed pricing agreement', () => {
    const w = writers().filter((f) => !/settlementEngine|auctionService/.test(f));   // those two write the frozen per-auction/payout snapshot, not the seller rate
    expect(w).toEqual(['src/routes/admin.js', 'src/services/acquisition/foundingPartnerService.js', 'src/services/sellerPricingAgreementService.js']);
  });
  test('normal professional registration, individual registration and admin-created sellers never set a fee or touch the program', () => {
    for (const f of ['src/routes/sellers.js', 'src/services/adminMemberService.js']) {
      const src = read(f);
      expect(src).not.toMatch(/founding_partners|foundingPartner|preferredPartner|exemption_approved/);
      for (const m of src.matchAll(/INSERT INTO seller_profiles[^`]*`/g)) expect(m[0]).not.toMatch(/platform_fee_bps/);
    }
  });
  test('campaign, attribution, referral and analytics code never reads or writes the program', () => {
    for (const f of ['src/routes/analytics.js', 'src/services/attributionService.js', 'src/services/conversionService.js']) {
      let src = ''; try { src = read(f); } catch (_) { continue; }
      expect(src).not.toMatch(/founding_partners|foundingPartner|preferredPartner|exemption_approved|platform_fee_bps/);
    }
  });
  test('a prospect record is not a seller: the pipeline code never inserts a user or a seller profile', () => {
    const src = read('src/services/acquisition/preferredPartnerService.js');
    expect(src).not.toMatch(/INSERT INTO (users|seller_profiles|organizations)/i);
    expect(src).not.toMatch(/sellerRegistrationAlert|notifyAfterCommit|sendSms|sendEmail/);   // preparing or editing a prospect never alerts
  });
  test('the pricing exemption wording stays out of public pages and Sasha\'s general guidance', () => {
    for (const f of ['public/index.html', 'public/become-professional-seller.html', 'public/start-selling.html', 'public/professional-sellers.html', 'src/services/sasha/tools.js']) {
      let src = ''; try { src = read(f); } catch (_) { continue; }
      expect(src).not.toMatch(/Preferred Business Partner|exemption_approved/i);
    }
  });
});

describe('pipeline and notes', () => {
  test('twelve stages in the owner\'s order', () => {
    expect(pp.STAGE_KEYS).toEqual(['prospect_identified', 'contacted', 'follow_up_required', 'interested', 'invitation_approved', 'invitation_sent',
      'account_claimed', 'onboarding_completed', 'first_event_published', 'first_sale_completed', 'actively_participating', 'inactive_or_declined']);
  });
  test('bad stage, bad date and empty note are refused; a call note records the follow-up', async () => {
    await expect(pp.setPipeline('new', { pipeline_stage: 'vip' }, { actorId: 'a' })).rejects.toMatchObject({ code: 'INVALID_STAGE' });
    await expect(pp.setPipeline('new', { follow_up_date: '01/05/2027' }, { actorId: 'a' })).rejects.toMatchObject({ code: 'INVALID_DATE' });
    await expect(pp.addNote('new', { actorId: 'a', body: ' ' })).rejects.toMatchObject({ code: 'NOTE_REQUIRED' });
    const n = await pp.addNote('new', { actorId: 'a', kind: 'call', body: 'Spoke with owner; call back Thursday', followUpDate: '2027-01-07' });
    expect(n).toMatchObject({ kind: 'call', follow_up_date: '2027-01-07' });
  });
});

describe('seller registration alerts and the partner claim path', () => {
  test('a seller account is created in exactly three places, and each one fires the alert after commit', () => {
    const sellers = read('src/routes/sellers.js'); const admin = read('src/services/adminMemberService.js');
    expect((sellers.match(/INSERT INTO seller_profiles/g) || []).length).toBe(2);
    expect((admin.match(/INSERT INTO seller_profiles/g) || []).length).toBe(1);
    expect((sellers.match(/sellerRegistrationAlertService'\)\.notifyAfterCommit/g) || []).length).toBe(2);
    expect(admin).toMatch(/sellerRegistrationAlertService'\)\.notifyAfterCommit/);
  });
  test('claiming a listing and accepting an invitation create no seller account: the partner applies as a professional first, which alerts once', () => {
    for (const f of ['src/services/claimedListings/claimLinkService.js', 'src/services/auctionPartnerAgreementService.js', 'src/services/acquisition/foundingPartnerService.js']) {
      expect(read(f)).not.toMatch(/INSERT INTO seller_profiles/);
    }
    expect(read('src/services/auctionPartnerAgreementService.js')).toMatch(/PROFESSIONAL_PROFILE_REQUIRED/);
  });
  test('the alert is deduplicated per seller, so a retry or a second path cannot alert twice', () => {
    const svc = read('src/services/commandCenter/sellerRegistrationAlertService.js');
    expect(svc).toMatch(/registered:\$\{sellerProfileId\}/);
    expect(svc).toMatch(/ON CONFLICT \(dedup_key\) DO NOTHING/);
  });
});
