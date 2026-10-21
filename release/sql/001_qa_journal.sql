-- Candidate CRM control state only. Do not run against production before approval.
CREATE SCHEMA IF NOT EXISTS crm_release;
CREATE TABLE IF NOT EXISTS crm_release.episode (
  company_id uuid NOT NULL,
  organization_id text NOT NULL,
  lead_id text NOT NULL,
  owner_event_id text NOT NULL,
  release_id text NOT NULL,
  policy_version text NOT NULL,
  plan jsonb NOT NULL,
  plan_digest text NOT NULL,
  original_closer_id text NOT NULL,
  owner_since timestamptz NOT NULL,
  qa_entered_at timestamptz NOT NULL,
  qa_deadline timestamptz NOT NULL,
  state text NOT NULL CHECK (state IN ('pending','qa','recovery')),
  completed integer NOT NULL DEFAULT 0,
  recovery_reason text,
  PRIMARY KEY (company_id, organization_id, release_id),
  UNIQUE (company_id, organization_id, lead_id, owner_event_id),
  UNIQUE (company_id, organization_id, lead_id),
  CHECK (qa_deadline > qa_entered_at)
);
CREATE TABLE IF NOT EXISTS crm_release.action (
  company_id uuid NOT NULL,
  organization_id text NOT NULL,
  release_id text NOT NULL,
  action_index integer NOT NULL,
  expected_change jsonb NOT NULL,
  status text NOT NULL CHECK (status IN ('intent','verified')),
  intended_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  verified_at timestamptz,
  PRIMARY KEY (company_id, organization_id, release_id, action_index),
  FOREIGN KEY (company_id, organization_id, release_id)
    REFERENCES crm_release.episode(company_id, organization_id, release_id)
);
-- No historical inserts, ledger writes, grants, schedules or triggers.
