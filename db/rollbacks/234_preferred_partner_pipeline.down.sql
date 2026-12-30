-- Rollback for 234_preferred_partner_pipeline.sql (reviewed; run only with owner approval). Drops only what 234 added.
BEGIN;
DROP TABLE IF EXISTS founding_partner_notes;
ALTER TABLE founding_partners DROP CONSTRAINT IF EXISTS chk_fp_active_needs_exemption_approval;
ALTER TABLE founding_partners DROP CONSTRAINT IF EXISTS chk_fp_pipeline_stage;
ALTER TABLE founding_partners
  DROP COLUMN IF EXISTS last_activity_at, DROP COLUMN IF EXISTS assigned_offer, DROP COLUMN IF EXISTS territory,
  DROP COLUMN IF EXISTS seller_category, DROP COLUMN IF EXISTS follow_up_date, DROP COLUMN IF EXISTS pipeline_stage,
  DROP COLUMN IF EXISTS exemption_approval_note, DROP COLUMN IF EXISTS exemption_approved_by, DROP COLUMN IF EXISTS exemption_approved_at;
COMMIT;
