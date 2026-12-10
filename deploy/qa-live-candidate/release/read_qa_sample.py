"""Bounded current-state evidence only. No event history or mutation capability."""
import argparse
from datetime import datetime, timezone
import hashlib
import json
import os
from pathlib import Path
import re
import sys

import psycopg
from psycopg.rows import dict_row
import requests
from field_metadata import read_field_metadata

COMPANY = '88a28173-2a61-4cbb-92ea-f6b8be4592f3'
ORG = 'orga_Qwbx9tyUrl7Jdjurg9xJ8N6w1MN4PD2NQOgIhd8r7rC'
FIELDS = {
    'owner': 'cf_gOfS9pFwext58oberEegLyix8hZzeHrxhCZOVh3P3rd',
    'since': 'cf_2tuoNM0K9ND9na49hMsj02KI7732MuKSiFX2thJuIgU',
    'source': 'cf_HyxM8Psr8ZjrabqeR8hqAf4XtTArArHaAyHRvsrCwm1',
    'origin': 'cf_FI1V2Zw8M0aoSg7yJKJo0wb8NbRU8LafnkgHrpLcfYA',
    'batch': 'cf_IruzyS5PO4dZsOKGQSYb4r7PhOEpw1C82FN17ZlmkQy',
    'override': 'cf_6PnYz6aaAkLzHMU3Faxz7kFurBEfadqlfGiBgfhjaVC',
    'exclusion': 'cf_dOgbJRRRYimvIh9POsEsQpGhX7rI3Dm8gz0RheQeL73',
}
SQL = '''select o.lead_id,o.owner_id,o.event_id,o.since_at,o.verified_at,
 exists(select 1 from app.close_owner_since_queue q where q.company_id=o.company_id and q.lead_id=o.lead_id
        and (q.completed_at is null or q.error_code is not null)) ownership_unfinished
 from app.close_owner_since_current o
 where o.company_id=%s and o.owner_id=any(%s)
 order by abs(extract(epoch from (o.since_at + interval '30 days' - current_timestamp))),o.lead_id
 limit %s'''


# shortcut: duplicated in audit/collect_owned_since_full.py and read_qa_sample.py (separate image dirs); drop the Lakebase branch at cutover.
def database_target():
    """psycopg (conninfo, kwargs) for STEELTRAP_DB_BACKEND: lakebase (default) or neon (STEELTRAP_NEON_URL)."""
    backend = os.environ.get('STEELTRAP_DB_BACKEND') or 'lakebase'
    if backend == 'neon':
        url = os.environ.get('STEELTRAP_NEON_URL')
        if not url: raise RuntimeError('STEELTRAP_NEON_URL is required when STEELTRAP_DB_BACKEND=neon')
        return url, {}
    if backend != 'lakebase': raise RuntimeError('STEELTRAP_DB_BACKEND must be lakebase or neon')
    return '', dict(host=os.environ['LAKEBASE_HOST'], dbname=os.environ['LAKEBASE_DATABASE'],
        user=os.environ['LAKEBASE_USER'], password=os.environ['LAKEBASE_PASSWORD'],
        sslmode='verify-full', sslrootcert=os.environ.get('LAKEBASE_SSLROOTCERT') or requests.certs.where())


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--output', required=True)
    parser.add_argument('--limit', type=int, default=5)
    parser.add_argument('--sample-from', help='Reuse an existing bounded sample; never expands its lead scope')
    parser.add_argument('--lead-id', help='Read one exact pilot lead')
    parser.add_argument('--first-call', action='store_true', help='Include native calendar identity and closer evidence')
    parser.add_argument('--metadata-cache-from', help='Reuse only native field/status definitions for at most 30 seconds')
    args = parser.parse_args()
    if not 1 <= args.limit <= 5:
        parser.error('Limit must be 1 through 5')
    sample_ids = None
    if args.lead_id:
        if args.sample_from or not re.fullmatch(r'lead_\w+', args.lead_id):
            parser.error('One valid exact lead or one existing bounded sample required')
        sample_ids = [args.lead_id]
    if args.sample_from:
        previous = json.loads(Path(args.sample_from).read_text())
        sample_ids = [row['lead']['id'] for row in previous['rows']]
        if (previous.get('companyId') != COMPANY or previous.get('organizationId') != ORG
                or not 1 <= len(sample_ids) <= args.limit or len(set(sample_ids)) != len(sample_ids)
                or any(not isinstance(identity, str) or not re.fullmatch(r'lead_\w+', identity) for identity in sample_ids)):
            parser.error('Existing bounded company/organization sample required')
    classify = None
    classification_hash = None
    if args.first_call:
        sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
        from update_field import classify_meeting
        classify = classify_meeting
        classification_hash = hashlib.sha256(b''.join(
            (Path(__file__).resolve().parent.parent / name).read_bytes()
            for name in ('update_field.py', 'lane2_roster.py'))).hexdigest()
    os.umask(0o077)
    root = Path(args.output)
    root.mkdir(mode=0o700, parents=True, exist_ok=False)
    trace = []
    session = requests.Session()
    session.auth = (os.environ['CLOSE_API_KEY'], '')

    def get(path, params=None):
        if not path.startswith(('/lead/', '/opportunity/', '/activity/meeting/', '/status/', '/custom_field/lead/')):
            raise ValueError('Read endpoint denied')
        response = session.get('https://api.close.com/api/v1' + path, params=params, timeout=30)
        trace.append({'method': 'GET', 'path': path, 'http_status': response.status_code})
        response.raise_for_status()
        return response.json()

    def pages(path, params):
        rows, ids = [], set()
        for page in range(20):
            result = get(path, dict(params, _limit=100, _skip=len(rows)))
            if not isinstance(result.get('data'), list) or type(result.get('has_more')) is not bool:
                raise ValueError('Read completeness unknown')
            for row in result['data']:
                if row['id'] in ids or row.get('organization_id') != ORG:
                    raise ValueError('Duplicate or foreign source')
                ids.add(row['id'])
                if 'lead_id' in row and row['lead_id'] != params.get('lead_id'):
                    raise ValueError('Foreign lead source')
            rows.extend(result['data'])
            if not result['has_more']:
                return rows
            if not result['data']:
                raise ValueError('Empty continued page')
        raise ValueError('Bounded read incomplete')

    conninfo, target = database_target()
    with psycopg.connect(conninfo, **target,
                         connect_timeout=20, row_factory=dict_row,
                         options='-c default_transaction_read_only=on -c statement_timeout=15000') as connection:
        with connection.transaction():
            connection.execute('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY')
            connection.execute("select set_config('app.company_id',%s,true)", (COMPANY,))
            identity = connection.execute('''select current_database() database,current_user reader_role,
              current_setting('transaction_read_only') read_only,current_setting('transaction_isolation') isolation,
              transaction_timestamp() captured_at,txid_current_snapshot() source_snapshot''').fetchone()
            if identity['read_only'] != 'on' or identity['isolation'] != 'repeatable read':
                raise ValueError('Read-only snapshot required')
            closers = connection.execute('''select a.provider_user_id,u.display_name from app.company_users u
              join app.company_user_provider_accounts a on a.company_id=u.company_id and a.company_user_id=u.id
              where u.company_id=%s and u.status='active' and u.sales_team_lane=1
              and a.provider='close' and a.source_domain='crm' order by a.provider_user_id''', (COMPANY,)).fetchall()
            ids = [row['provider_user_id'] for row in closers]
            if not ids or len(ids) != len(set(ids)):
                raise ValueError('Authoritative closer roster missing or ambiguous')
            query = SQL
            params = (COMPANY, ids, args.limit)
            if sample_ids is not None:
                query = SQL.replace('order by abs', 'and o.lead_id=any(%s)\n order by abs')
                params = (COMPANY, ids, sample_ids, args.limit)
            proofs = connection.execute(query, params).fetchall()
            if sample_ids is not None and {row['lead_id'] for row in proofs} != set(sample_ids):
                raise ValueError('Sample ownership changed; bounded sample requires review')
            scan = connection.execute('select scanned_through from app.close_owner_since_scan where company_id=%s',
                                      (COMPANY,)).fetchone()
    definitions, status, metadata_at, metadata_source = read_field_metadata(
        get, FIELDS, ORG, args.metadata_cache_from)
    evidence = []
    requested_fields = 'id,display_name,organization_id,status_id,date_created,date_updated,' + ','.join('custom.' + field for field in FIELDS.values())
    for proof in proofs:
        lead_id = proof['lead_id']
        lead = get('/lead/' + lead_id + '/', {'_fields': requested_fields})
        if lead.get('id') != lead_id or lead.get('organization_id') != ORG:
            raise ValueError('Lead scope mismatch')
        meeting_fields = 'id,organization_id,lead_id,status,starts_at,ends_at,source'
        if args.first_call:
            meeting_fields += ',title,user_id,users,attendees,date_created,date_updated,provider_calendar_event_id,provider_calendar_type,calendar_event_uids'
        meetings = pages('/activity/meeting/', {'lead_id': lead_id, '_fields': meeting_fields})
        if classify is not None:
            for meeting in meetings:
                meeting['salesCallTier'] = classify(meeting)[0]
        deals = pages('/opportunity/', {'lead_id': lead_id, '_fields': 'id,organization_id,lead_id,user_id,pipeline_id,status_id,status_type'})
        fresh = get('/lead/' + lead_id + '/', {'_fields': requested_fields})
        if fresh.get('id') != lead_id or fresh.get('organization_id') != ORG:
            raise ValueError('Fresh lead scope mismatch')
        evidence.append({'proof': proof, 'lead': lead, 'fresh': fresh, 'meetings': meetings, 'deals': deals,
                         'dealsComplete': True, 'meetingsComplete': True,
                         'capturedAt': datetime.now(timezone.utc).isoformat()})
    output = {'companyId': COMPANY, 'organizationId': ORG, 'fields': FIELDS, 'definitions': definitions,
              'metadataCapturedAt': metadata_at, 'metadataSource': metadata_source,
              'statuses': status, 'closerIds': ids, 'closerRoster': closers, 'databaseIdentity': identity,
              'ownershipQuerySha256': hashlib.sha256(query.encode()).hexdigest(), 'rows': evidence,
              'ownershipScanAt': scan['scanned_through'] if scan else None,
              'httpTrace': trace, 'closeMutationRequests': 0, 'databaseDataWrites': 0,
              'historyRequests': 0, 'firstCallEvidence': args.first_call,
              'firstCallClassificationSha256': classification_hash,
              'scope': 'at most five existing sample leads' if sample_ids is not None else 'at most five current owner intervals closest to 30 days; exact-lead operational queue protection; diagnostic only'}
    root.joinpath('raw.json').write_text(json.dumps(output, default=str, indent=2))
    print(json.dumps({'sampled': len(evidence), 'closeGetRequests': len(trace), 'closeMutations': 0,
                      'databaseDataWrites': 0, 'historyRequests': 0}))


if __name__ == '__main__':
    main()
