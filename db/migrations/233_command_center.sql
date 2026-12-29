-- 233_command_center.sql
-- Advantage.Bid Command Center (owner authorization 2026-12-29). Additive only: new tables, no change to any
-- existing table, row, price, payment, settlement or notification. Railway/this database stays the source of truth for
-- operational data; these tables hold only what the Command Center itself owns:
--
--   cc_seller_registration_alerts  one row per seller-registration event: dedup key, per-channel status, attempts,
--                                  last error. Holds NO phone number, email address or message text.
--   cc_metric_snapshots            daily aggregate snapshots (counts and cents only) for long-term growth history.
--   cc_integration_state           last attempt / last success / last error per integration, plus a cached payload for
--                                  the external reports (GA4, Search Console). Never holds a credential.
--   cc_campaigns                   campaign PLANNING records. Planning only: nothing here buys, publishes or spends.
--   cc_assets, cc_campaign_assets  marketing asset library (references to files that live elsewhere, e.g. R2) and links.
--   cc_budgets                     monthly planned / committed / actual budget lines by platform and campaign.
--   cc_budget_alert_log            one row per threshold crossing, so an alert is sent once.
--   cc_content_calendar            social/content calendar records, usable before any platform is connected.
--   cc_goals                       monthly revenue and profit goals.
--   cc_expenses                    manually recorded operating expenses (software and other) for the profit view.
--   cc_scenarios                   saved what-if scenarios for the Growth Calculator (never touches live pricing).
--
-- Rollback: db/rollbacks/233_command_center.down.sql (drops the tables above; no other table is affected).

BEGIN;

CREATE TABLE IF NOT EXISTS cc_seller_registration_alerts (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  dedup_key        text NOT NULL UNIQUE,
  seller_profile_id uuid NOT NULL,
  user_id          uuid,
  trigger          text NOT NULL CHECK (trigger IN ('registered','capability_added','admin_created','test')),
  seller_type      text,
  sms_status       text NOT NULL DEFAULT 'pending' CHECK (sms_status IN ('pending','sent','failed','skipped','disabled')),
  email_status     text NOT NULL DEFAULT 'pending' CHECK (email_status IN ('pending','sent','failed','skipped','disabled')),
  sms_attempts     integer NOT NULL DEFAULT 0,
  email_attempts   integer NOT NULL DEFAULT 0,
  last_error       text,
  sms_sent_at      timestamptz,
  email_sent_at    timestamptz,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_cc_sra_status ON cc_seller_registration_alerts (sms_status, email_status, created_at);

CREATE TABLE IF NOT EXISTS cc_metric_snapshots (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  snapshot_date  date NOT NULL,
  metric_key     text NOT NULL,
  scope          text NOT NULL DEFAULT 'all',
  value_numeric  numeric,
  meta           jsonb NOT NULL DEFAULT '{}'::jsonb,
  captured_at    timestamptz NOT NULL DEFAULT now(),
  UNIQUE (snapshot_date, metric_key, scope)
);

CREATE TABLE IF NOT EXISTS cc_integration_state (
  provider         text PRIMARY KEY,
  last_attempt_at  timestamptz,
  last_success_at  timestamptz,
  last_error       text,
  period_start     date,
  period_end       date,
  payload          jsonb,
  updated_at       timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS cc_campaigns (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name             text NOT NULL,
  category         text NOT NULL CHECK (category IN ('estate_sale_companies','auction_houses','storefront_sellers_artists','individual_sellers','buyer_acquisition','retargeting','brand_awareness')),
  objective        text,
  target_industry  text,
  target_audience  text,
  geography        text,
  channel          text,
  landing_page     text,
  utm_campaign     text,
  offer            text,
  start_date       date,
  end_date         date,
  budget_cents     bigint NOT NULL DEFAULT 0 CHECK (budget_cents >= 0),
  actual_spend_cents bigint NOT NULL DEFAULT 0 CHECK (actual_spend_cents >= 0),
  status           text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','planned','active','paused','completed','cancelled')),
  notes            text,
  created_by       uuid,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  CHECK (end_date IS NULL OR start_date IS NULL OR end_date >= start_date)
);
CREATE INDEX IF NOT EXISTS idx_cc_campaigns_status ON cc_campaigns (status, category);

CREATE TABLE IF NOT EXISTS cc_assets (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  kind         text NOT NULL CHECK (kind IN ('video','image_ad','social_graphic','ad_copy','email_copy','landing_page','offer')),
  title        text NOT NULL,
  storage_ref  text,
  body         text,
  notes        text,
  created_by   uuid,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS cc_campaign_assets (
  campaign_id  uuid NOT NULL REFERENCES cc_campaigns(id) ON DELETE CASCADE,
  asset_id     uuid NOT NULL REFERENCES cc_assets(id) ON DELETE CASCADE,
  linked_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (campaign_id, asset_id)
);

CREATE TABLE IF NOT EXISTS cc_budgets (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  month            date NOT NULL CHECK (month = date_trunc('month', month)::date),
  platform         text NOT NULL CHECK (platform IN ('total','meta','instagram','google_ads','tiktok','chatgpt_ads','email','organic_social','outreach','referral','other')),
  campaign_id      uuid REFERENCES cc_campaigns(id) ON DELETE CASCADE,
  planned_cents    bigint NOT NULL DEFAULT 0 CHECK (planned_cents >= 0),
  committed_cents  bigint NOT NULL DEFAULT 0 CHECK (committed_cents >= 0),
  actual_cents     bigint NOT NULL DEFAULT 0 CHECK (actual_cents >= 0),
  alert_threshold_pct integer NOT NULL DEFAULT 80 CHECK (alert_threshold_pct BETWEEN 1 AND 200),
  notes            text,
  updated_by       uuid,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_cc_budgets_line
  ON cc_budgets (month, platform, COALESCE(campaign_id, '00000000-0000-0000-0000-000000000000'::uuid));

CREATE TABLE IF NOT EXISTS cc_budget_alert_log (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  dedup_key   text NOT NULL UNIQUE,
  budget_id   uuid,
  month       date NOT NULL,
  threshold_pct integer NOT NULL,
  utilization_pct numeric,
  notified    boolean NOT NULL DEFAULT false,
  created_at  timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS cc_content_calendar (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  platform         text NOT NULL CHECK (platform IN ('facebook','instagram','tiktok','linkedin','youtube','other')),
  title            text NOT NULL,
  copy             text,
  media_ref        text,
  scheduled_at     timestamptz,
  campaign_id      uuid REFERENCES cc_campaigns(id) ON DELETE SET NULL,
  status           text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','proposed','approved','scheduled','published','failed','cancelled')),
  approved_by      uuid,
  approved_at      timestamptz,
  publish_status   text NOT NULL DEFAULT 'not_published' CHECK (publish_status IN ('not_published','published','failed')),
  published_url    text,
  failure_reason   text,
  created_by       uuid,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_cc_calendar_when ON cc_content_calendar (scheduled_at, status);

CREATE TABLE IF NOT EXISTS cc_goals (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  month        date NOT NULL CHECK (month = date_trunc('month', month)::date),
  metric       text NOT NULL CHECK (metric IN ('revenue','profit')),
  target_cents bigint NOT NULL CHECK (target_cents >= 0),
  updated_by   uuid,
  updated_at   timestamptz NOT NULL DEFAULT now(),
  UNIQUE (month, metric)
);

CREATE TABLE IF NOT EXISTS cc_expenses (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  month        date NOT NULL CHECK (month = date_trunc('month', month)::date),
  category     text NOT NULL CHECK (category IN ('software','marketing','other')),
  label        text NOT NULL,
  amount_cents bigint NOT NULL CHECK (amount_cents >= 0),
  created_by   uuid,
  created_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_cc_expenses_month ON cc_expenses (month, category);

CREATE TABLE IF NOT EXISTS cc_scenarios (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name        text NOT NULL,
  inputs      jsonb NOT NULL,
  created_by  uuid,
  created_at  timestamptz NOT NULL DEFAULT now()
);

COMMIT;
