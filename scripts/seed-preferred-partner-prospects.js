#!/usr/bin/env node
/* Prepare the private Preferred Business Partner prospect records (owner decision 2026-12-30).
 *
 *   node scripts/seed-preferred-partner-prospects.js                 DRY RUN (default): prints what would be created. Touches nothing.
 *   node scripts/seed-preferred-partner-prospects.js --apply --actor-email <admin email>
 *
 * Creates ONLY private admin records: a sales prospect (reusing an existing one when the phone, website or name matches) and
 * a Founding/Preferred Partner prospect record around it with its pipeline fields and one research note. It creates NO user,
 * NO seller account, NO organization (so nothing public and nothing counted as registered), sends NOTHING and changes NO fee.
 * Approval for the fee exemption is NOT given here: the owner approves each business individually in Admin.
 * --apply refuses production unless CONFIRM_PREFERRED_PARTNER_SEED=yes. Run production only with the owner's approval. */
const fs = require('fs'); const path = require('path');
const APPLY = process.argv.includes('--apply');
const ai = process.argv.indexOf('--actor-email'); const ACTOR_EMAIL = ai > 0 ? process.argv[ai + 1] : null;
// The prospect details are third-party business contact information: they live in a PRIVATE local file that is never committed
// (scripts/data/ is git-ignored) and are loaded into the private admin records by this script. Override with --data <path>.
const di = process.argv.indexOf('--data');
const DATA_FILE = di > 0 ? process.argv[di + 1] : path.join(__dirname, 'data', 'preferred-partner-prospects.json');
if (!fs.existsSync(DATA_FILE)) { console.error('REFUSE: private prospect file not found: ' + DATA_FILE); process.exit(2); }
const data = JSON.parse(fs.readFileSync(DATA_FILE, 'utf8'));
const PROD_EP = 'ep-proud-leaf-an8pzkib';

(async () => {
  const sp = require('../src/services/salesProspectService');
  if (!APPLY) {
    console.log('DRY RUN. Nothing is written. ' + data.prospects.length + ' prospects:');
    for (const p of data.prospects) {
      const k = sp.dedupKeys(p);
      console.log('- ' + p.company_name + ' | ' + p.city + ', ' + p.state + ' | ' + p.business_phone + ' | ' + p.seller_category + ' | key phone ' + k.normalized_phone + ', domain ' + k.website_domain);
    }
    console.log('Re-run with --apply --actor-email <admin email> to create them (private records only).');
    return 0;
  }
  const url = process.env.DATABASE_URL || '';
  if (!url) { console.error('REFUSE: DATABASE_URL not set.'); return 2; }
  if (url.includes(PROD_EP) && process.env.CONFIRM_PREFERRED_PARTNER_SEED !== 'yes') { console.error('REFUSE: production needs CONFIRM_PREFERRED_PARTNER_SEED=yes (owner approval).'); return 2; }
  if (!ACTOR_EMAIL) { console.error('REFUSE: --actor-email is required (the administrator these records are attributed to).'); return 2; }
  const db = require('../src/db');
  const fpSvc = require('../src/services/acquisition/foundingPartnerService');
  const pp = require('../src/services/acquisition/preferredPartnerService');
  const actor = (await db.query(`SELECT id FROM users WHERE lower(email) = lower($1) AND role = 'admin'`, [ACTOR_EMAIL])).rows[0];
  if (!actor) { console.error('REFUSE: no administrator with that email.'); return 2; }
  const out = [];
  for (const p of data.prospects) {
    const n = sp.normalizeInput(p); const k = sp.dedupKeys(n);
    let prospect = await sp.findDuplicate(k, n); let reused = !!prospect;
    if (!prospect) prospect = await sp.createProspect({ ...p, contact_source: 'Public research 2026-12-30', source_url: p.source_url || p.website }, actor.id);
    const prospectId = prospect.id || (prospect.prospect && prospect.prospect.id);
    const existing = (await db.query(
      `SELECT fp.id FROM founding_partners fp JOIN company_identity_links l ON l.company_id = fp.company_id AND l.entity_type = 'sales_prospect' AND l.entity_id = $1
        WHERE fp.status <> 'ended'`, [String(prospectId)])).rows[0];
    let rec = existing ? { id: existing.id } : await fpSvc.designate({
      entityType: 'sales_prospect', entityId: String(prospectId), market: data.market, introPlatformFeeBps: 0, actorId: actor.id, isSuperAdmin: true,
      reason: 'Preferred Business Partner prospect (owner-recruited, individually approved only)',
      internalNote: 'Private prospect. Not approved, not invited, no fee change.' });
    await pp.setPipeline(rec.id, { pipeline_stage: 'prospect_identified', seller_category: p.seller_category, territory: p.territory, assigned_offer: data.offer }, { actorId: actor.id });
    const noteCount = (await db.query(`SELECT count(*)::int n FROM founding_partner_notes WHERE founding_partner_id = $1 AND kind = 'research'`, [rec.id])).rows[0].n;
    if (!noteCount) {
      await pp.addNote(rec.id, { actorId: actor.id, kind: 'research', outcome: 'public research 2026-12-30',
        body: ['Contact: ' + p.contact, 'Draft description (own wording, private): ' + p.description, 'Review before approving: ' + p.concerns, 'Events (internal reference): ' + p.events].join('\n\n') });
    }
    out.push({ business: p.company_name, prospect: reused ? 'reused' : 'created', record: existing ? 'already existed' : 'created' });
  }
  console.log(JSON.stringify(out, null, 2));
  return 0;
})().then((c) => process.exit(c)).catch((e) => { console.error('FAILED:', e.message); process.exit(1); });
