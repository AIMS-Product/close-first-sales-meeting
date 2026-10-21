-- Candidate only. Separate review/install with existing authorized migration credentials.
-- Existing role only. No account creation and no audit-ledger grants.
BEGIN;
GRANT USAGE ON SCHEMA crm_release TO st_gateway_writer;
GRANT SELECT ON crm_release.schema_meta TO st_gateway_writer;
GRANT SELECT, INSERT ON crm_release.pilot TO st_gateway_writer;
GRANT SELECT, INSERT ON crm_release.episode, crm_release.action TO st_gateway_writer;
GRANT UPDATE(state,completed,recovery_reason,qa_confirmed_at) ON crm_release.episode TO st_gateway_writer;
GRANT UPDATE(status,verified_at) ON crm_release.action TO st_gateway_writer;
COMMIT;
