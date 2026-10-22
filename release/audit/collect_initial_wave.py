"""One-time initial-wave capture. No Close/Lakebase mutation methods or activation path."""
import argparse
from datetime import datetime, time as day_time, timedelta, timezone
import hashlib
import json
import os
from pathlib import Path
from zoneinfo import ZoneInfo

from collect_owned_since_full import (Reader, COMPANY, ORG, OWNER, SINCE, BATCH,
    connection, load_credentials, now, pages, query_scope, save, search_rows)
from collect_initial_cleanup import capture_tasks, SOURCE, ORIGIN

EXCLUSION = 'cf_dOgbJRRRYimvIh9POsEsQpGhX7rI3Dm8gz0RheQeL73'
FIELDS = ['id', 'organization_id', 'display_name', 'date_updated', 'status_id', 'status_label'] + [
    'custom.'+field for field in [OWNER, SINCE, BATCH, EXCLUSION, SOURCE, ORIGIN]]
MEETING_FIELDS = ['id', 'organization_id', 'lead_id', 'status', 'starts_at', 'ends_at', 'date_updated']


def roster():
    with connection() as conn:
        conn.execute('set transaction isolation level repeatable read read only')
        conn.execute("select set_config('app.company_id',%s,true),set_config('app.close_organization_id',%s,true)", (COMPANY, ORG))
        identity = conn.execute("select current_database() database,current_user runtime_role,current_setting('transaction_read_only') read_only,transaction_timestamp() captured_at").fetchone()
        if identity['read_only'] != 'on': raise RuntimeError('read_only_required')
        rows = conn.execute("""select u.display_name,u.status,u.sales_team_lane,a.provider_user_id
            from app.company_users u join app.company_user_provider_accounts a
            on a.company_id=u.company_id and a.company_user_id=u.id
            where u.company_id=%s and a.provider='close' and a.source_domain='crm'
            order by a.provider_user_id""", (COMPANY,)).fetchall()
    closers = [r['provider_user_id'] for r in rows if r['status']=='active' and r['sales_team_lane']==1]
    if not closers or len(set(closers)) != len(closers): raise RuntimeError('active_closer_roster_unverified')
    return {'identity': identity, 'rows': rows, 'closerIds': sorted(closers)}


def census(reader, closers):
    query = query_scope(closers)
    before = reader.count(query)
    if before > 8000: raise RuntimeError('scope_requires_partition')
    rows = list(search_rows(reader, query, FIELDS))
    after = reader.count(query)
    if before != len(rows) or before != after or len(set(r['id'] for r in rows)) != len(rows):
        raise RuntimeError('census_changed_during_capture_retry_in_new_directory')
    if any(r.get('custom.'+OWNER) not in closers for r in rows): raise RuntimeError('foreign_owner')
    return {'finished_at': now(), 'count_before': before, 'count_after': after, 'rows': rows}


def due(lead, as_of):
    try:
        raw = lead.get('custom.'+SINCE)
        parsed = datetime.fromisoformat(raw.replace('Z','+00:00'))
        if parsed.tzinfo is None: parsed = parsed.replace(tzinfo=timezone.utc)
        return parsed.tzinfo is not None and parsed <= as_of-timedelta(days=30)
    except (AttributeError, TypeError, ValueError): return False


def capture(output):
    source_hashes = {str(p):hashlib.sha256(p.read_bytes()).hexdigest() for p in [Path(__file__),Path(__file__).with_name('collect_initial_cleanup.py'),Path(__file__).with_name('collect_owned_since_full.py')]}
    save(output/'source-manifest.json', {'sourceFiles':source_hashes})
    reader = Reader(output, 'initial-wave')
    try:
        as_of = datetime.now(timezone.utc)
        response = reader.session.get('https://api.close.com/api/v1/custom_field/lead/'+EXCLUSION+'/', timeout=45)
        response.raise_for_status(); definition = response.json()
        if definition.get('organization_id') != ORG or definition.get('name') != 'Approved_Release_Exclusion' or definition.get('type') != 'choices' or definition.get('choices') != ['Yes'] or definition.get('accepts_multiple_values') is not False:
            raise RuntimeError('manual_exclusion_definition_changed')
        save(output/'exclusion-definition.json', definition)
        start_roster = roster(); save(output/'roster-start.json', start_roster)
        start = census(reader, start_roster['closerIds']); save(output/'leads-start.json', start)
        ids = sorted(lead['id'] for lead in start['rows'] if due(lead, as_of))
        save(output/'calendar-scope.json', {'lead_ids': ids, 'basis':'Current Owner Since at least 30 days at fixed asOf'})
        meetings = []
        # All meeting objects on the due subset ensure starts_at coverage even when
        # activity_at was edited. No event history, first-call reclassification or ledger reads.
        for offset in range(0, len(ids), 50):
            meetings += pages(reader, '/activity/meeting/', ids[offset:offset+50], MEETING_FIELDS)
            if offset % 500 == 0:
                print(json.dumps({'phase':'meeting_coverage','covered':min(offset+50,len(ids)),'total':len(ids)}), flush=True)
        save(output/'meetings.json', {'lead_ids':ids,'rows':meetings,'complete':True,'finished_at':now()})
        local = as_of.astimezone(ZoneInfo('America/Chicago'))
        lower = datetime.combine(local.date(), day_time(), tzinfo=ZoneInfo('America/Chicago')).astimezone(timezone.utc).isoformat()
        capture_tasks(reader, output, lower, 'wave')
        end = census(reader, start_roster['closerIds']); save(output/'leads-end.json', end)
        end_roster = roster(); save(output/'roster-end.json', end_roster)
        if end_roster['closerIds'] != start_roster['closerIds']: raise RuntimeError('closer_roster_changed')
        save(output/'capture.json', {'asOf':as_of.isoformat(),'finishedAt':now(),'companyId':COMPANY,
            'organizationId':ORG,'closerIds':start_roster['closerIds'],'exclusionFieldId':EXCLUSION,
            'policy':'initial-wave-current-owned-since-v1','productionWrites':0,'activation':False,
            'ledgerQueries':0,'ledgerMutations':0,'eventHistoryQueries':0,'calendarSnapshotAtomic':False})
        print(json.dumps({'phase':'capture_complete','closerLeads':len(end['rows']),'calendarCoveredLeads':len(ids),'meetings':len(meetings),'productionWrites':0}), flush=True)
    finally:
        save(output/'http-trace.json', reader.trace)


if __name__ == '__main__':
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--output',required=True)
    args=parser.parse_args()
    os.umask(0o077)
    output=Path(args.output);output.mkdir(parents=True,mode=0o700,exist_ok=False)
    load_credentials();capture(output)
    save(output/'capture-manifest.json',{'files':{p.name:hashlib.sha256(p.read_bytes()).hexdigest() for p in sorted(output.glob('*.json'))},
        'sourceFiles':json.loads((output/'source-manifest.json').read_text())['sourceFiles']})
