-- Candidate only: install via the existing authorized schema-owner path after cutover approval.
-- Mutable workflow journal only; no immutable ledger, ownership proof, or shared SMS hold changes.
BEGIN;
CREATE TABLE IF NOT EXISTS crm_release.staged_release_action (
  company_id uuid NOT NULL,
  organization_id text NOT NULL,
  lead_id text NOT NULL CHECK (lead_id ~ '^lead_\w+$'),
  plan_digest text NOT NULL CHECK (plan_digest ~ '^[a-f0-9]{64}$'),
  automation_id text NOT NULL,
  original_closer_id text NOT NULL CHECK (original_closer_id ~ '^user_\w+$'),
  plan jsonb NOT NULL,
  approval_reference text NOT NULL,
  state text NOT NULL CHECK (state IN ('intent','verified','recovery')),
  intended_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  verified_at timestamptz,
  PRIMARY KEY(company_id,organization_id,lead_id),
  UNIQUE(company_id,organization_id,plan_digest)
);
ALTER TABLE crm_release.staged_release_action ENABLE ROW LEVEL SECURITY;
ALTER TABLE crm_release.staged_release_action FORCE ROW LEVEL SECURITY;
DO $policy$
BEGIN
  IF NOT EXISTS (SELECT FROM pg_policies WHERE schemaname='crm_release' AND tablename='staged_release_action' AND policyname='staged_release_tenant') THEN
    CREATE POLICY staged_release_tenant ON crm_release.staged_release_action
      USING(company_id=nullif(current_setting('app.company_id',true),'')::uuid
        AND organization_id=current_setting('app.close_organization_id',true))
      WITH CHECK(company_id=nullif(current_setting('app.company_id',true),'')::uuid
        AND organization_id=current_setting('app.close_organization_id',true));
  END IF;
END;
$policy$;
GRANT USAGE ON SCHEMA crm_release TO st_gateway_writer;
GRANT SELECT,INSERT ON crm_release.staged_release_action TO st_gateway_writer;
GRANT UPDATE(state,verified_at) ON crm_release.staged_release_action TO st_gateway_writer;
COMMIT;
