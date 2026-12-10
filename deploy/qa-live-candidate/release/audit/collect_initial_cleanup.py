"""Current-source capture for a read-only initial cleanup. No provider write path."""
import argparse
from datetime import datetime, time as day_time, timezone
import hashlib
import json
import os
from pathlib import Path
import sys
from zoneinfo import ZoneInfo

from collect_owned_since_full import (Reader, RELEASE, COMPANY, ORG, OWNER, LEAD_FIELDS,
    MEETING_FIELDS, connection, load_credentials, now, pages, query_scope, save, search_rows)

SOURCE = 'cf_HyxM8Psr8ZjrabqeR8hqAf4XtTArArHaAyHRvsrCwm1'
ORIGIN = 'cf_FI1V2Zw8M0aoSg7yJKJo0wb8NbRU8LafnkgHrpLcfYA'
OVERRIDE = 'cf_6PnYz6aaAkLzHMU3Faxz7kFurBEfadqlfGiBgfhjaVC'
TASK_FIELDS = ['id', 'organization_id', 'lead_id', '_type', 'is_complete', 'is_dateless',
    'date', 'date_created', 'date_updated', 'assigned_to']


def ownership(output, suffix, ids):
    with connection() as conn:
        conn.execute('set transaction isolation level repeatable read read only')
        conn.execute("select set_config('app.company_id',%s,true),set_config('app.close_organization_id',%s,true)", (COMPANY, ORG))
        identity = conn.execute("""select current_database() database,current_user runtime_role,
            current_setting('transaction_read_only') read_only,current_setting('transaction_isolation') isolation,transaction_timestamp() captured_at,
            txid_current_snapshot() source_snapshot""").fetchone()
        if identity['read_only'] != 'on': raise RuntimeError('read_only_required')
        proofs = conn.execute("""select lead_id,owner_id,event_id,since_at,verified_at,updated_at
            from app.close_owner_since_current where company_id=%s and lead_id=any(%s) order by lead_id""", (COMPANY, ids)).fetchall()
        pending = conn.execute("""select distinct lead_id from app.close_owner_since_queue where company_id=%s
            and lead_id=any(%s) and (completed_at is null or error_code is not null)""", (COMPANY, ids)).fetchall()
        scan = conn.execute('select scanned_through from app.close_owner_since_scan where company_id=%s', (COMPANY,)).fetchall()
        pins = conn.execute("""select lead_id,owner_event_id,first_call_activity_id from crm_release.owned_since_pin
            where company_id=%s and organization_id=%s and lead_id=any(%s)""", (COMPANY, ORG, ids)).fetchall()
        roster = conn.execute("""select u.display_name,u.status,u.sales_team_lane,a.provider_user_id
            from app.company_users u join app.company_user_provider_accounts a
            on a.company_id=u.company_id and a.company_user_id=u.id
            where u.company_id=%s and a.provider='close' and a.source_domain='crm'
            order by a.provider_user_id""", (COMPANY,)).fetchall()
        shared = conn.execute("select exists(select 1 from pg_namespace where nspname='crm_workflow_control') present").fetchone()
    result = {'identity': identity, 'proofs': proofs, 'pending': pending, 'scan': scan,
        'pins': pins, 'roster': roster, 'shared_control_schema_present': shared['present'], 'ledger_queries': 0}
    save(output/('ownership-'+suffix+'.json'), result)
    return result


def capture_leads(reader, closers):
    query = query_scope(closers)
    before = reader.count(query)
    if before > 8000: raise RuntimeError('closer_scope_needs_partitioning')
    fields = LEAD_FIELDS + ['custom.'+SOURCE, 'custom.'+ORIGIN, 'custom.'+OVERRIDE, 'opportunities']
    rows = list(search_rows(reader, query, fields))
    after = reader.count(query)
    if len({row['id'] for row in rows}) != len(rows) or len(rows) != before or before != after:
        raise RuntimeError('closer_census_changed_during_capture')
    for row in rows:
        if not isinstance(row.get('opportunities'), list): raise RuntimeError('complete_deal_array_required')
        scrubbed = []
        for deal in row['opportunities']:
            if deal.get('lead_id', row['id']) != row['id'] or deal.get('organization_id', ORG) != ORG:
                raise RuntimeError('foreign_deal')
            scrubbed.append({**{key: deal.get(key) for key in ['id', 'user_id', 'pipeline_id', 'status_id', 'status_type', 'date_updated']},
                'lead_id': row['id'], 'organization_id': ORG})
        row['opportunities'] = scrubbed
        row['_cleanup_observed_at'] = now()
    return {'finished_at': now(), 'native_count_before': before, 'native_count_after': after, 'rows': rows}


def capture_tasks(reader, output, lower, suffix):
    tasks = []
    seen = set()
    started = now()
    for page in range(1000):
        result = reader.read('/task/', params={'is_complete': 'false', 'date__gte': lower,
            '_fields': ','.join(TASK_FIELDS), '_limit': 100, '_skip': len(tasks), '_order_by': 'date'})
        if not isinstance(result.get('data'), list) or type(result.get('has_more')) is not bool:
            raise RuntimeError('task_pagination_unverified')
        for task in result['data']:
            if task.get('organization_id') != ORG or not task.get('id') or task['id'] in seen or task.get('is_complete') is not False:
                raise RuntimeError('task_scope_or_identity_unverified')
            seen.add(task['id'])
            tasks.append(task)
        if not result['has_more']: break
        if not result['data']: raise RuntimeError('empty_task_continuation')
    else: raise RuntimeError('task_page_limit')
    save(output/('tasks-'+suffix+'.json'), {'started_at': started, 'finished_at': now(),
        'date_on_or_after': lower, 'all_task_types': True, 'complete': True, 'rows': tasks,
        'source': 'GET /task/?is_complete=false&date__gte=<Chicago day start>; terminal has_more=false',
        'date_only_policy': 'Hold today and later; timed tasks block at or after preview asOf. Undated tasks are outside future-task rule.'})
    return tasks


def capture(output, audit):
    baseline = json.loads((audit/'baseline.json').read_text())
    reader = Reader(output, 'cleanup')
    try:
        started = now()
        closers = baseline['closerIds']
        initial = capture_leads(reader, closers)
        save(output/'leads-start.json', initial)
        ids = sorted(row['id'] for row in initial['rows'])
        ownership(output, 'start', ids)
        statuses = {kind: reader.read('/status/'+kind+'/') for kind in ['lead', 'opportunity']}
        save(output/'statuses.json', statuses)
        sys.path.insert(0, str(RELEASE.parent))
        from update_field import classify_meeting
        classifier = hashlib.sha256(b''.join((RELEASE.parent/name).read_bytes() for name in ['update_field.py', 'lane2_roster.py'])).hexdigest()
        coverage = []
        with (output/'meetings.jsonl').open('x') as handle:
            for offset in range(0, len(ids), 50):
                batch = ids[offset:offset+50]
                meetings = pages(reader, '/activity/meeting/', batch, MEETING_FIELDS)
                for meeting in meetings:
                    meeting['attendees'] = [{key: attendee.get(key) for key in ['user_id', 'is_organizer', 'status']}
                        for attendee in (meeting.get('attendees') or []) if attendee.get('user_id')]
                    meeting['salesCallTier'] = classify_meeting(meeting)[0]
                    handle.write(json.dumps(meeting, separators=(',', ':'))+'\n')
                coverage.extend(batch)
                handle.flush()
                if offset % 1000 == 0:
                    print(json.dumps({'phase': 'fresh_calendars', 'covered': min(offset+50, len(ids)), 'total': len(ids)}), flush=True)
        save(output/'calendar-coverage.json', {'lead_ids': coverage, 'complete': True,
            'finished_at': now(), 'classification_sha256': classifier})
        local = datetime.now(timezone.utc).astimezone(ZoneInfo('America/Chicago'))
        lower = datetime.combine(local.date(), day_time(), tzinfo=ZoneInfo('America/Chicago')).astimezone(timezone.utc).isoformat()
        tasks = capture_tasks(reader, output, lower, 'start')
        print(json.dumps({'phase': 'future_task_scan', 'org_tasks_today_or_later': len(tasks)}), flush=True)
        closing = capture_leads(reader, closers)
        save(output/'leads-end.json', closing)
        all_ids = sorted(set(ids) | {row['id'] for row in closing['rows']})
        final_ownership = ownership(output, 'end', all_ids)
        capture_tasks(reader, output, lower, 'end')
        save(output/'capture.json', {'started_at': started, 'finished_at': now(), 'prior_audit': str(audit),
            'prior_audit_summary_sha256': hashlib.sha256((audit/'audit-summary.json').read_bytes()).hexdigest(),
            'companyId': COMPANY, 'organizationId': ORG, 'closerIds': closers,
            'calendar_closer_roster_verified': sorted(closers) == sorted(row['provider_user_id'] for row in final_ownership['roster']
                if row['status']=='active' and row['sales_team_lane']==1),
            'initial_leads': len(ids), 'closing_leads': len(closing['rows']), 'read_only': True,
            'productionWrites': 0, 'activation': False, 'ledgerQueries': 0, 'ledgerMutations': 0})
        print(json.dumps({'phase': 'capture_complete', 'closer_leads': len(closing['rows']), 'production_writes': 0}), flush=True)
    finally:
        save(output/'http-trace.json', reader.trace)


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('--output', required=True)
    parser.add_argument('--audit', required=True)
    parser.add_argument('--closing-refresh', action='store_true')
    args = parser.parse_args()
    os.umask(0o077)
    load_credentials()
    directory = Path(args.output)
    if args.closing_refresh:
        baseline = json.loads((Path(args.audit)/'baseline.json').read_text())
        reader = Reader(directory, 'closing-refresh')
        try:
            closing = capture_leads(reader, baseline['closerIds'])
            save(directory/'leads-final.json', closing)
            ownership(directory, 'final', sorted(row['id'] for row in closing['rows']))
            lower = json.loads((directory/'tasks-end.json').read_text())['date_on_or_after']
            capture_tasks(reader, directory, lower, 'final')
            print(json.dumps({'phase': 'closing_refresh_complete', 'leads': len(closing['rows']), 'production_writes': 0}), flush=True)
        finally:
            save(directory/'closing-refresh-http-trace.json', reader.trace)
    else:
        directory.mkdir(parents=True, mode=0o700, exist_ok=False)
        capture(directory, Path(args.audit))
