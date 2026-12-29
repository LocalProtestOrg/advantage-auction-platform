-- Rollback for 233_command_center.sql (reviewed; run only with owner approval). Drops only the Command Center tables.
BEGIN;
DROP TABLE IF EXISTS cc_scenarios;
DROP TABLE IF EXISTS cc_expenses;
DROP TABLE IF EXISTS cc_goals;
DROP TABLE IF EXISTS cc_content_calendar;
DROP TABLE IF EXISTS cc_budget_alert_log;
DROP TABLE IF EXISTS cc_budgets;
DROP TABLE IF EXISTS cc_campaign_assets;
DROP TABLE IF EXISTS cc_assets;
DROP TABLE IF EXISTS cc_campaigns;
DROP TABLE IF EXISTS cc_integration_state;
DROP TABLE IF EXISTS cc_metric_snapshots;
DROP TABLE IF EXISTS cc_seller_registration_alerts;
COMMIT;
