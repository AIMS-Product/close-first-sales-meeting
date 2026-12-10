"""Lakebase or Neon evidence, using the existing company identity and verified TLS."""
import contextlib
import hashlib
import json
import os
from uuid import uuid4

COMPANY = "88a28173-2a61-4cbb-92ea-f6b8be4592f3"
ORG = "orga_Qwbx9tyUrl7Jdjurg9xJ8N6w1MN4PD2NQOgIhd8r7rC"


def connection_target():
    """(conninfo, kwargs) for STEELTRAP_DB_BACKEND: lakebase (default) or neon."""
    backend = os.environ.get("STEELTRAP_DB_BACKEND") or "lakebase"
    if backend == "neon":
        url = os.environ.get("STEELTRAP_NEON_URL")
        if not url:
            raise RuntimeError("STEELTRAP_NEON_URL is required when STEELTRAP_DB_BACKEND=neon")
        return url, {}
    if backend != "lakebase":
        raise RuntimeError("STEELTRAP_DB_BACKEND must be lakebase or neon")
    import requests
    return "", dict(
        host=os.environ["LAKEBASE_HOST"], port=os.environ.get("LAKEBASE_PORT", "5432"),
        dbname=os.environ["LAKEBASE_DATABASE"], user=os.environ["LAKEBASE_USER"],
        password=os.environ["LAKEBASE_PASSWORD"], sslmode="verify-full",
        sslrootcert=os.environ.get("LAKEBASE_SSLROOTCERT") or requests.certs.where())


def connect():
    import psycopg
    from psycopg.rows import dict_row
    conninfo, target = connection_target()
    connection = psycopg.connect(conninfo, **target,
        connect_timeout=20, autocommit=True, row_factory=dict_row)
    connection.execute("SET statement_timeout='10s'")
    connection.execute("SELECT set_config('app.company_id',%s,false)", (COMPANY,))
    return connection


class Store:
    def __init__(self, connection):
        self.connection = connection

    def execute(self, sql, params=()):
        return self.connection.execute(sql, params)

    def now(self):
        return self.execute("SELECT clock_timestamp() AS now").fetchone()["now"]

    @contextlib.contextmanager
    def phone_lock(self, phone):
        name = COMPANY + "|sms-optout|" + phone
        self.execute("SELECT pg_advisory_lock(hashtextextended(%s,0))", (name,))
        try:
            yield
        finally:
            self.execute("SELECT pg_advisory_unlock(hashtextextended(%s,0))", (name,))

    def message(self, evidence):
        digest = hashlib.sha256(json.dumps({key: evidence[key] for key in
            ("activity_id", "lead_id", "phone", "message", "message_at")},
            sort_keys=True).encode()).hexdigest()
        self.execute("""INSERT INTO app.sms_optout_messages
          (company_id,activity_id,organization_id,lead_id,phone,message,message_at,
           classification,reason,rule_version,content_sha256)
          VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s) ON CONFLICT DO NOTHING""",
          (COMPANY, evidence["activity_id"], ORG, evidence["lead_id"], evidence["phone"],
           evidence["message"], evidence["message_at"], evidence["classification"],
           evidence["reason"], evidence["rule_version"], digest))
        row = self.execute("SELECT * FROM app.sms_optout_messages WHERE company_id=%s AND activity_id=%s",
                           (COMPANY, evidence["activity_id"])).fetchone()
        if row["content_sha256"] != digest or row["rule_version"] != evidence["rule_version"]:
            raise RuntimeError("Provider evidence changed; human review required")
        return row

    def event(self, kind, event_key, *, evidence=None, phone=None, actor="sms-optout-cron",
              reason="Verified explicit inbound opt-out", blocked=None, cutoff=None,
              sequence_subscription_id=None, opportunity_id=None):
        evidence = evidence or {}
        self.execute("""INSERT INTO app.sms_optout_actions
          (id,company_id,event_key,kind,activity_id,phone,lead_id,actor,reason,
           blocked_number_id,blocked_at,source_cutoff,sequence_subscription_id,opportunity_id)
          VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s) ON CONFLICT DO NOTHING""",
          (uuid4(), COMPANY, event_key, kind, evidence.get("activity_id"),
           phone or evidence.get("phone"), evidence.get("lead_id"), actor, reason,
           (blocked or {}).get("id"), (blocked or {}).get("date_created"),
           cutoff or evidence.get("message_at"), sequence_subscription_id, opportunity_id))

    def has_event(self, event_key):
        return bool(self.execute("SELECT 1 FROM app.sms_optout_actions WHERE company_id=%s AND event_key=%s",
                                 (COMPANY, event_key)).fetchone())

    def cutoff(self, phone):
        return self.execute("""SELECT max(source_cutoff) AS cutoff FROM app.sms_optout_actions
          WHERE company_id=%s AND phone=%s AND kind IN
          ('unblock_intent','unblock_verified','unblock_observed')""", (COMPANY, phone)).fetchone()["cutoff"]

    def prior_block(self, phone):
        return self.execute("""SELECT * FROM app.sms_optout_actions WHERE company_id=%s AND phone=%s
          AND kind IN ('block_verified','block_observed') ORDER BY recorded_at DESC,id DESC LIMIT 1""",
          (COMPANY, phone)).fetchone()

    def approved(self):
        return self.execute("""SELECT m.* FROM app.sms_optout_messages m WHERE m.company_id=%s
          AND EXISTS(SELECT 1 FROM app.sms_optout_actions a WHERE a.company_id=m.company_id
            AND a.activity_id=m.activity_id AND a.kind='review_approved')
          AND NOT EXISTS(SELECT 1 FROM app.sms_optout_actions a WHERE a.company_id=m.company_id
            AND a.activity_id=m.activity_id AND a.kind IN ('review_applied','review_dismissed'))""",
          (COMPANY,)).fetchall()

    def pending(self):
        return self.execute("""SELECT m.* FROM app.sms_optout_messages m WHERE m.company_id=%s
          AND EXISTS(SELECT 1 FROM app.sms_optout_actions a WHERE a.company_id=m.company_id
            AND a.activity_id=m.activity_id AND a.kind IN ('block_intent','dnc_intent','sms_optout_intent',
              'workflow_remove_intent','dual_dnc_intent','opportunity_dnc_intent')
            AND NOT EXISTS(SELECT 1 FROM app.sms_optout_actions v WHERE v.company_id=a.company_id
              AND v.event_key=replace(a.event_key,':intent',':verified')))
          AND NOT EXISTS(SELECT 1 FROM app.sms_optout_actions u WHERE u.company_id=m.company_id
            AND u.phone=m.phone AND u.kind IN ('unblock_intent','unblock_verified','unblock_observed')
            AND u.source_cutoff>=m.message_at)""", (COMPANY,)).fetchall()

    def pending_workflow_removals(self, lead_id):
        return self.execute("""SELECT a.* FROM app.sms_optout_actions a
          WHERE a.company_id=%s AND a.lead_id=%s AND a.kind='workflow_remove_intent'
          AND NOT EXISTS(SELECT 1 FROM app.sms_optout_actions v WHERE v.company_id=a.company_id
            AND v.event_key=replace(a.event_key,':intent',':verified'))""",
          (COMPANY, lead_id)).fetchall()

    def pending_opportunity_dnc(self, lead_id):
        return self.execute("""SELECT a.* FROM app.sms_optout_actions a
          WHERE a.company_id=%s AND a.lead_id=%s AND a.kind='opportunity_dnc_intent'
          AND NOT EXISTS(SELECT 1 FROM app.sms_optout_actions v WHERE v.company_id=a.company_id
            AND v.event_key=replace(a.event_key,':intent',':verified'))""",
          (COMPANY, lead_id)).fetchall()

    def get_message(self, activity_id):
        return self.execute("SELECT * FROM app.sms_optout_messages WHERE company_id=%s AND activity_id=%s",
                            (COMPANY, activity_id)).fetchone()

    def rows(self, kind):
        # Relation names are closed choices; all tenant values remain parameters.
        relation = {"review": "sms_optout_review_current", "audit": "sms_optout_audit_log"}[kind]
        return self.execute(f"SELECT * FROM app.{relation} WHERE company_id=%s ORDER BY recorded_at",
                            (COMPANY,)).fetchall()

    def confirmation_candidates(self, field_id):
        return self.execute("""SELECT DISTINCT ON (m.lead_id,m.phone) m.*
          FROM app.sms_optout_messages m WHERE m.company_id=%s
          AND m.lead_id IS NOT NULL AND m.phone IS NOT NULL
          AND EXISTS(SELECT 1 FROM app.sms_optout_actions a WHERE a.company_id=m.company_id
            AND a.activity_id=m.activity_id AND a.kind IN ('block_verified','block_observed'))
          AND NOT EXISTS(SELECT 1 FROM app.sms_optout_actions v WHERE v.company_id=m.company_id
            AND v.lead_id=m.lead_id AND v.phone=m.phone AND v.kind='sms_optout_verified'
            AND split_part(v.event_key,':',2)=%s)
          ORDER BY m.lead_id,m.phone,m.message_at DESC,m.activity_id DESC""",
          (COMPANY, field_id)).fetchall()
