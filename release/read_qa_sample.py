"""Bounded current-state evidence only. No event history or mutation capability."""
import argparse
from datetime import datetime, timezone
import hashlib
import json
import os
from pathlib import Path
import sys

import psycopg
from psycopg.rows import dict_row
import requests

COMPANY = '88a28173-2a61-4cbb-92ea-f6b8be4592f3'
ORG = 'orga_Qwbx9tyUrl7Jdjurg9xJ8N6w1MN4PD2NQOgIhd8r7rC'
FIELDS = {
    'owner': 'cf_gOfS9pFwext58oberEegLyix8hZzeHrxhCZOVh3P3rd',
    'since': 'cf_2tuoNM0K9ND9na49hMsj02KI7732MuKSiFX2thJuIgU',
    'source': 'cf_HyxM8Psr8ZjrabqeR8hqAf4XtTArArHaAyHRvsrCwm1',
    'origin': 'cf_FI1V2Zw8M0aoSg7yJKJo0wb8NbRU8LafnkgHrpLcfYA',
    'batch': 'cf_IruzyS5PO4dZsOKGQSYb4r7PhOEpw1C82FN17ZlmkQy',
    'override': 'cf_6PnYz6aaAkLzHMU3Faxz7kFurBEfadqlfGiBgfhjaVC',
}
SQL = '''select o.lead_id,o.owner_id,o.event_id,o.since_at,o.verified_at,
 exists(select 1 from app.close_owner_since_queue q where q.company_id=o.company_id and q.lead_id=o.lead_id
        and (q.completed_at is null or q.error_code is not null)) ownership_unfinished
 from app.close_owner_since_current o
 where o.company_id=%s and o.owner_id=any(%s)
 order by abs(extract(epoch from (o.since_at + interval '30 days' - current_timestamp))),o.lead_id
 limit %s'''


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--output', required=True)
    parser.add_argument('--limit', type=int, default=5)
    args = parser.parse_args()
    if not 1 <= args.limit <= 5:
        parser.error('Limit must be 1 through 5')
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

    with psycopg.connect(host=os.environ['LAKEBASE_HOST'], dbname=os.environ['LAKEBASE_DATABASE'],
                         user=os.environ['LAKEBASE_USER'], password=os.environ['LAKEBASE_PASSWORD'],
                         sslmode='verify-full', sslrootcert=os.environ.get('LAKEBASE_SSLROOTCERT') or requests.certs.where(),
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
            closers = connection.execute('''select a.provider_user_id from app.company_users u
              join app.company_user_provider_accounts a on a.company_id=u.company_id and a.company_user_id=u.id
              where u.company_id=%s and u.status='active' and u.sales_team_lane=1
              and a.provider='close' and a.source_domain='crm' order by a.provider_user_id''', (COMPANY,)).fetchall()
            ids = [row['provider_user_id'] for row in closers]
            if not ids or len(ids) != len(set(ids)):
                raise ValueError('Authoritative closer roster missing or ambiguous')
            proofs = connection.execute(SQL, (COMPANY, ids, args.limit)).fetchall()
            scan = connection.execute('select scanned_through from app.close_owner_since_scan where company_id=%s',
                                      (COMPANY,)).fetchone()
    definitions = {key: get('/custom_field/lead/' + field + '/') for key, field in FIELDS.items()}
    for key, field in definitions.items():
        if field.get('organization_id') != ORG or field.get('id') != FIELDS[key]:
            raise ValueError('Field scope mismatch')
    status = {kind: get('/status/' + kind + '/')['data'] for kind in ('lead', 'opportunity')}
    evidence = []
    requested_fields = 'id,organization_id,status_id,date_created,date_updated,' + ','.join('custom.' + field for field in FIELDS.values())
    for proof in proofs:
        lead_id = proof['lead_id']
        lead = get('/lead/' + lead_id + '/', {'_fields': requested_fields})
        if lead.get('id') != lead_id or lead.get('organization_id') != ORG:
            raise ValueError('Lead scope mismatch')
        meetings = pages('/activity/meeting/', {'lead_id': lead_id, '_fields': 'id,organization_id,lead_id,status,starts_at,ends_at,source'})
        deals = pages('/opportunity/', {'lead_id': lead_id, '_fields': 'id,organization_id,lead_id,user_id,pipeline_id,status_id,status_type'})
        fresh = get('/lead/' + lead_id + '/', {'_fields': requested_fields})
        if fresh.get('id') != lead_id or fresh.get('organization_id') != ORG:
            raise ValueError('Fresh lead scope mismatch')
        evidence.append({'proof': proof, 'lead': lead, 'fresh': fresh, 'meetings': meetings, 'deals': deals,
                         'dealsComplete': True, 'meetingsComplete': True,
                         'capturedAt': datetime.now(timezone.utc).isoformat()})
    output = {'companyId': COMPANY, 'organizationId': ORG, 'fields': FIELDS, 'definitions': definitions,
              'statuses': status, 'closerIds': ids, 'databaseIdentity': identity,
              'ownershipQuerySha256': hashlib.sha256(SQL.encode()).hexdigest(), 'rows': evidence,
              'ownershipScanAt': scan['scanned_through'] if scan else None,
              'httpTrace': trace, 'closeMutationRequests': 0, 'databaseDataWrites': 0,
              'historyRequests': 0, 'scope': 'at most five current owner intervals closest to 30 days; exact-lead operational queue protection; diagnostic only'}
    root.joinpath('raw.json').write_text(json.dumps(output, default=str, indent=2))
    print(json.dumps({'sampled': len(evidence), 'closeGetRequests': len(trace), 'closeMutations': 0,
                      'databaseDataWrites': 0, 'historyRequests': 0}))


if __name__ == '__main__':
    main()
