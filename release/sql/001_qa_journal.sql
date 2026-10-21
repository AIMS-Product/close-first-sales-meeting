-- Candidate only. Install through the approved migration path, never at worker startup.
-- Mutable CRM control state; no immutable audit ledger access, inserts or backfill.
BEGIN;
CREATE SCHEMA IF NOT EXISTS crm_release;
CREATE TABLE IF NOT EXISTS crm_release.schema_meta (key text PRIMARY KEY, value text NOT NULL);
INSERT INTO crm_release.schema_meta VALUES ('version','2') ON CONFLICT DO NOTHING;
CREATE TABLE IF NOT EXISTS crm_release.pilot (
 company_id uuid NOT NULL, organization_id text NOT NULL, pilot_id text NOT NULL,
 maximum_admissions integer NOT NULL CHECK(maximum_admissions BETWEEN 1 AND 10),
 maximum_close_writes integer NOT NULL CHECK(maximum_close_writes BETWEEN 3 AND 30),
 PRIMARY KEY(company_id,organization_id,pilot_id)
);
CREATE TABLE IF NOT EXISTS crm_release.episode (
 company_id uuid NOT NULL, organization_id text NOT NULL, lead_id text NOT NULL,
 owner_event_id text NOT NULL, release_id text NOT NULL, pilot_id text NOT NULL,
 policy_version text NOT NULL, plan jsonb NOT NULL, plan_digest text NOT NULL, approval_reference text NOT NULL,
 original_closer_id text NOT NULL, owner_since timestamptz NOT NULL,
 qa_entered_at timestamptz NOT NULL, qa_deadline timestamptz NOT NULL, qa_confirmed_at timestamptz,
 state text NOT NULL CHECK(state IN ('pending','qa','recovery')),
 completed integer NOT NULL DEFAULT 0 CHECK(completed BETWEEN 0 AND 3), recovery_reason text,
 PRIMARY KEY(company_id,organization_id,release_id),
 UNIQUE(company_id,organization_id,lead_id,owner_event_id),
 UNIQUE(company_id,organization_id,lead_id),
 FOREIGN KEY(company_id,organization_id,pilot_id) REFERENCES crm_release.pilot(company_id,organization_id,pilot_id),
 CHECK(qa_deadline > qa_entered_at)
);
CREATE TABLE IF NOT EXISTS crm_release.action (
 company_id uuid NOT NULL, organization_id text NOT NULL, release_id text NOT NULL,
 action_index integer NOT NULL CHECK(action_index BETWEEN 0 AND 2), expected_change jsonb NOT NULL,
 status text NOT NULL CHECK(status IN ('intent','verified')),
 intended_at timestamptz NOT NULL DEFAULT clock_timestamp(), verified_at timestamptz,
 PRIMARY KEY(company_id,organization_id,release_id,action_index),
 FOREIGN KEY(company_id,organization_id,release_id) REFERENCES crm_release.episode(company_id,organization_id,release_id)
);
ALTER TABLE crm_release.pilot ENABLE ROW LEVEL SECURITY;
ALTER TABLE crm_release.pilot FORCE ROW LEVEL SECURITY;
ALTER TABLE crm_release.episode ENABLE ROW LEVEL SECURITY;
ALTER TABLE crm_release.episode FORCE ROW LEVEL SECURITY;
ALTER TABLE crm_release.action ENABLE ROW LEVEL SECURITY;
DO $$ BEGIN
 IF NOT EXISTS(SELECT FROM pg_policies WHERE schemaname='crm_release' AND tablename='pilot' AND policyname='tenant') THEN
  CREATE POLICY tenant ON crm_release.pilot USING(company_id::text=current_setting('app.company_id',true)
   AND organization_id=current_setting('app.close_organization_id',true)) WITH CHECK(company_id::text=current_setting('app.company_id',true)
   AND organization_id=current_setting('app.close_organization_id',true));
 END IF;
 IF NOT EXISTS(SELECT FROM pg_policies WHERE schemaname='crm_release' AND tablename='episode' AND policyname='tenant') THEN
  CREATE POLICY tenant ON crm_release.episode USING(company_id::text=current_setting('app.company_id',true)
   AND organization_id=current_setting('app.close_organization_id',true)) WITH CHECK(company_id::text=current_setting('app.company_id',true)
   AND organization_id=current_setting('app.close_organization_id',true));
 END IF;
 IF NOT EXISTS(SELECT FROM pg_policies WHERE schemaname='crm_release' AND tablename='action' AND policyname='tenant') THEN
  CREATE POLICY tenant ON crm_release.action USING(company_id::text=current_setting('app.company_id',true)
   AND organization_id=current_setting('app.close_organization_id',true)) WITH CHECK(company_id::text=current_setting('app.company_id',true)
   AND organization_id=current_setting('app.close_organization_id',true));
 END IF;
END $$;
ALTER TABLE crm_release.action FORCE ROW LEVEL SECURITY;
COMMIT;
