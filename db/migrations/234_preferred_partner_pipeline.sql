-- 234_preferred_partner_pipeline.sql
-- Preferred Business Partner Program (owner decisions 2026-12-30). ADDITIVE / IDEMPOTENT. Reuses founding_partners (185).
--
-- 1. An EXPLICIT, individual exemption approval. NULL by default for every record, including the 8 existing prospects, so no
--    record can have its platform fee waived or be sent an invitation until the owner approves THAT company in Admin.
--    A database check makes an 'active' record without it impossible (NOT VALID: no existing row is rewritten or rejected).
-- 2. Recruitment pipeline: stage (12), follow-up date, seller category, territory, assigned offer, last activity.
-- 3. founding_partner_notes: dated, attributed contact notes (calls, emails, decisions).
-- Nothing here changes a price, a fee, a seller, an auction or a notification. Prospects are never counted as registered sellers.

BEGIN;

ALTER TABLE founding_partners
  ADD COLUMN IF NOT EXISTS exemption_approved_at   timestamptz,
  ADD COLUMN IF NOT EXISTS exemption_approved_by   uuid REFERENCES users(id),
  ADD COLUMN IF NOT EXISTS exemption_approval_note text,
  ADD COLUMN IF NOT EXISTS pipeline_stage          text NOT NULL DEFAULT 'prospect_identified',
  ADD COLUMN IF NOT EXISTS follow_up_date          date,
  ADD COLUMN IF NOT EXISTS seller_category         text,
  ADD COLUMN IF NOT EXISTS territory               text,
  ADD COLUMN IF NOT EXISTS assigned_offer          text,
  ADD COLUMN IF NOT EXISTS last_activity_at        timestamptz;

ALTER TABLE founding_partners DROP CONSTRAINT IF EXISTS chk_fp_pipeline_stage;
ALTER TABLE founding_partners ADD CONSTRAINT chk_fp_pipeline_stage CHECK (pipeline_stage IN (
  'prospect_identified','contacted','follow_up_required','interested','invitation_approved','invitation_sent',
  'account_claimed','onboarding_completed','first_event_published','first_sale_completed','actively_participating','inactive_or_declined'));

ALTER TABLE founding_partners DROP CONSTRAINT IF EXISTS chk_fp_active_needs_exemption_approval;
ALTER TABLE founding_partners ADD CONSTRAINT chk_fp_active_needs_exemption_approval
  CHECK (status <> 'active' OR (exemption_approved_at IS NOT NULL AND exemption_approved_by IS NOT NULL)) NOT VALID;

CREATE TABLE IF NOT EXISTS founding_partner_notes (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  founding_partner_id uuid NOT NULL REFERENCES founding_partners(id) ON DELETE CASCADE,
  author_user_id      uuid REFERENCES users(id),
  kind                text NOT NULL DEFAULT 'note' CHECK (kind IN ('note','call','email','research','decision')),
  outcome             text,
  body                text NOT NULL CHECK (length(btrim(body)) >= 2),
  follow_up_date      date,
  created_at          timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_fpn_partner ON founding_partner_notes (founding_partner_id, created_at DESC);

COMMIT;
