-- Candidate mutable V1 projection state. Apply only through the approved schema-owner path.
-- No receipts, immutable audit tables, owner evidence or ledger records are modified.
BEGIN;
CREATE SCHEMA IF NOT EXISTS crm_release;
CREATE TABLE IF NOT EXISTS crm_release.owned_since_pin (
  company_id uuid NOT NULL,
  organization_id text NOT NULL,
  lead_id text NOT NULL CHECK (lead_id ~ '^lead_\w+$'),
  owner_event_id text NOT NULL CHECK (owner_event_id ~ '^ev_\w+$'),
  owner_id text NOT NULL CHECK (owner_id ~ '^user_\w+$'),
  assigned_at timestamptz NOT NULL,
  first_call_activity_id text CHECK (first_call_activity_id ~ '^acti_\w+$'),
  PRIMARY KEY(company_id,organization_id,lead_id,owner_event_id)
);
CREATE TABLE IF NOT EXISTS crm_release.owned_since_action (
  company_id uuid NOT NULL,
  organization_id text NOT NULL,
  plan_digest text NOT NULL CHECK (plan_digest ~ '^[a-f0-9]{64}$'),
  pilot_id text NOT NULL CHECK (length(pilot_id)>0),
  lead_id text NOT NULL,
  owner_event_id text NOT NULL,
  plan jsonb NOT NULL,
  approval_reference text NOT NULL CHECK (length(approval_reference)>0),
  state text NOT NULL CHECK (state IN ('intent','verified','recovery')),
  intended_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  verified_at timestamptz,
  recovery_reason text,
  PRIMARY KEY(company_id,organization_id,plan_digest),
  FOREIGN KEY(company_id,organization_id,lead_id,owner_event_id)
    REFERENCES crm_release.owned_since_pin(company_id,organization_id,lead_id,owner_event_id)
);
CREATE INDEX IF NOT EXISTS owned_since_pilot_writes ON crm_release.owned_since_action(company_id,organization_id,pilot_id);
CREATE INDEX IF NOT EXISTS owned_since_unresolved ON crm_release.owned_since_action(company_id,organization_id,lead_id)
  WHERE state IN ('intent','recovery');
ALTER TABLE crm_release.owned_since_pin ENABLE ROW LEVEL SECURITY;
ALTER TABLE crm_release.owned_since_pin FORCE ROW LEVEL SECURITY;
ALTER TABLE crm_release.owned_since_action ENABLE ROW LEVEL SECURITY;
ALTER TABLE crm_release.owned_since_action FORCE ROW LEVEL SECURITY;
DO $policies$
BEGIN
  IF NOT EXISTS (SELECT FROM pg_policies WHERE schemaname='crm_release' AND tablename='owned_since_pin' AND policyname='owned_since_pin_tenant') THEN
    CREATE POLICY owned_since_pin_tenant ON crm_release.owned_since_pin
      USING (company_id=nullif(current_setting('app.company_id',true),'')::uuid AND organization_id=current_setting('app.close_organization_id',true))
      WITH CHECK (company_id=nullif(current_setting('app.company_id',true),'')::uuid AND organization_id=current_setting('app.close_organization_id',true));
  END IF;
  IF NOT EXISTS (SELECT FROM pg_policies WHERE schemaname='crm_release' AND tablename='owned_since_action' AND policyname='owned_since_action_tenant') THEN
    CREATE POLICY owned_since_action_tenant ON crm_release.owned_since_action
      USING (company_id=nullif(current_setting('app.company_id',true),'')::uuid AND organization_id=current_setting('app.close_organization_id',true))
      WITH CHECK (company_id=nullif(current_setting('app.company_id',true),'')::uuid AND organization_id=current_setting('app.close_organization_id',true));
  END IF;
END;
$policies$;
CREATE OR REPLACE FUNCTION crm_release.protect_owned_since_pin() RETURNS trigger LANGUAGE plpgsql AS $body$
BEGIN
  IF (NEW.company_id,NEW.organization_id,NEW.lead_id,NEW.owner_event_id,NEW.owner_id,NEW.assigned_at)
     IS DISTINCT FROM (OLD.company_id,OLD.organization_id,OLD.lead_id,OLD.owner_event_id,OLD.owner_id,OLD.assigned_at)
     OR (OLD.first_call_activity_id IS NOT NULL AND NEW.first_call_activity_id IS DISTINCT FROM OLD.first_call_activity_id) THEN
    RAISE EXCEPTION 'first_call_identity_is_pinned';
  END IF;
  RETURN NEW;
END;
$body$;
DROP TRIGGER IF EXISTS owned_since_pin_identity ON crm_release.owned_since_pin;
CREATE TRIGGER owned_since_pin_identity BEFORE UPDATE ON crm_release.owned_since_pin
  FOR EACH ROW EXECUTE FUNCTION crm_release.protect_owned_since_pin();
GRANT USAGE ON SCHEMA crm_release TO st_gateway_writer;
GRANT SELECT,INSERT ON crm_release.owned_since_pin,crm_release.owned_since_action TO st_gateway_writer;
GRANT UPDATE(first_call_activity_id) ON crm_release.owned_since_pin TO st_gateway_writer;
GRANT UPDATE(state,verified_at,recovery_reason) ON crm_release.owned_since_action TO st_gateway_writer;
COMMIT;
