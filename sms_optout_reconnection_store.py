"""Append-only reconnection receipts and separate, tenant-scoped review queue."""
import hashlib
import json
from uuid import uuid4

from sms_optout_store import COMPANY, ORG, Store
from sms_optout_reconnection_policy import RULE_VERSION

TERMINAL_KINDS = ('restored', 'superseded', 'review_required', 'review_dismissed')


def source_digest(source):
    stable = {name: source.get(name) for name in
              ('id', 'lead_id', 'contact_id', 'date_created', 'activity_at', 'note', 'text', 'remote_phone', 'direction')}
    if 'calendly' in source:
        stable['calendly'] = source['calendly']
    return hashlib.sha256(json.dumps(stable, sort_keys=True).encode()).hexdigest()


class ReconnectionStore(Store):
    def signal(self, source, kind, phone, receipt=None):
        from sms_optout_reconnections import activity_time
        digest = source_digest(source)
        self.execute("""INSERT INTO app.sms_reconnection_signals
          (company_id,activity_id,organization_id,lead_id,contact_id,phone,signal_kind,
           signal_at,source_text,source_sha256,source_receipt,rule_version)
          VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s::jsonb,%s) ON CONFLICT DO NOTHING""",
          (COMPANY, source['id'], ORG, source['lead_id'], source.get('contact_id'), phone,
           kind, activity_time(source), source.get('note') or source.get('text') or '', digest,
           json.dumps({'source': source, **(receipt or {})}, default=str), RULE_VERSION))
        row = self.get_signal(source['id'])
        if row['source_sha256'] != digest or row['lead_id'] != source['lead_id'] or row['phone'] != phone:
            raise RuntimeError('Reconnection source changed; human review required')
        return row

    def get_signal(self, activity_id):
        return self.execute("""SELECT * FROM app.sms_reconnection_signals
          WHERE company_id=%s AND activity_id=%s""", (COMPANY, activity_id)).fetchone()

    def action(self, activity_id, kind, reason, *, source_at, details=None):
        event_key = (activity_id or source_at.isoformat()) + ':' + kind
        self.execute("""INSERT INTO app.sms_reconnection_actions
          (id,company_id,event_key,activity_id,kind,reason,actor,source_at,details)
          VALUES (%s,%s,%s,%s,%s,%s,'sms-reconnection-cron',%s,%s::jsonb) ON CONFLICT DO NOTHING""",
          (uuid4(), COMPANY, event_key, activity_id, kind, reason, source_at, json.dumps(details or {}, default=str)))

    def acted(self, activity_id, kind):
        return bool(self.execute("""SELECT 1 FROM app.sms_reconnection_actions
          WHERE company_id=%s AND activity_id=%s AND kind=%s""", (COMPANY, activity_id, kind)).fetchone())

    def pending_reconnections(self):
        return self.execute("""SELECT s.* FROM app.sms_reconnection_signals s WHERE s.company_id=%s
          AND EXISTS (SELECT 1 FROM app.sms_reconnection_actions a WHERE a.company_id=s.company_id
            AND a.activity_id=s.activity_id AND a.kind='qualification_intent')
          AND NOT EXISTS(SELECT 1 FROM app.sms_reconnection_actions done WHERE done.company_id=s.company_id
            AND done.activity_id=s.activity_id AND done.kind=ANY(%s)) ORDER BY s.signal_at""",
          (COMPANY, list(TERMINAL_KINDS))).fetchall()

    def last_reconnection_scan(self):
        return self.execute("""SELECT max(source_at) AS scanned_until FROM app.sms_reconnection_actions
          WHERE company_id=%s AND kind='scan_completed'""", (COMPANY,)).fetchone()['scanned_until']

    def reconnection_reviews(self):
        return self.execute("""SELECT * FROM app.sms_reconnection_review_current
          WHERE company_id=%s ORDER BY signal_at""", (COMPANY,)).fetchall()
