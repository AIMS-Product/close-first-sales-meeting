"""Read-only protection/field refresh for the frozen 3,900-lead cleanup pool."""
import argparse
from datetime import datetime, time, timezone
import hashlib
import os
from pathlib import Path
from zoneinfo import ZoneInfo
from collect_owned_since_full import Reader, COMPANY, ORG, OWNER, BATCH, MEETING_FIELDS, load_credentials, now, pages, save, search_rows
from collect_initial_wave import EXCLUSION, FIELDS, roster
from collect_initial_cleanup import capture_tasks
from collect_initial_wave_v2 import ownership

ROOT = Path(__file__).resolve().parents[1]
POOL = ROOT / 'evidence/approved-initial-pool-3900-20261022/candidates.json'


def leads(reader, ids):
    result = []
    for offset in range(0, len(ids), 100):
        query = {'type': 'and', 'queries': [{'type': 'object_type', 'object_type': 'lead'},
            {'type': 'or', 'queries': [{'type': 'id', 'value': key} for key in ids[offset:offset+100]]}]}
        result += list(search_rows(reader, query, FIELDS))
    if len(result) != len(ids) or {row['id'] for row in result} != set(ids):
        raise RuntimeError('exact_pool_capture_incomplete')
    if any(row.get('organization_id') != ORG for row in result):
        raise RuntimeError('foreign_lead')
    return {'rows': result, 'finishedAt': now()}


def main():
    import json
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--output', required=True, type=Path)
    output = parser.parse_args().output
    os.umask(0o077)
    output.mkdir(parents=True, mode=0o700, exist_ok=False)
    pool = json.loads(POOL.read_text())
    ids = sorted(row['leadId'] for row in pool)
    if len(ids) != 3900 or len(set(ids)) != 3900:
        raise RuntimeError('frozen_pool_scope_changed')
    load_credentials()
    reader = Reader(output, 'owner-clear')
    try:
        started = now()
        start_roster = roster()
        save(output/'roster-start.json', start_roster)
        definitions = {}
        for name, field in [('owner', OWNER), ('batch', BATCH), ('exclusion', EXCLUSION)]:
            response = reader.session.get('https://api.close.com/api/v1/custom_field/lead/'+field+'/', timeout=45)
            response.raise_for_status()
            definition = response.json()
            if definition.get('organization_id') != ORG or definition.get('id') != field:
                raise RuntimeError('field_tenant_mismatch')
            definitions[name] = definition
        save(output/'definitions.json', definitions)
        save(output/'leads-start.json', leads(reader, ids))
        ownership(output, 'start', ids)
        meetings = []
        for offset in range(0, len(ids), 50):
            meetings += pages(reader, '/activity/meeting/', ids[offset:offset+50], MEETING_FIELDS)
            if offset % 500 == 0:
                print(json.dumps({'phase': 'meetings', 'covered': min(offset+50, len(ids)), 'total': len(ids)}), flush=True)
        save(output/'meetings.json', {'lead_ids': ids, 'rows': meetings, 'complete': True})
        local = datetime.now(timezone.utc).astimezone(ZoneInfo('America/Chicago'))
        lower = datetime.combine(local.date(), time(), tzinfo=ZoneInfo('America/Chicago')).astimezone(timezone.utc).isoformat()
        capture_tasks(reader, output, lower, 'clear')
        save(output/'leads-end.json', leads(reader, ids))
        ownership(output, 'end', ids)
        end_roster = roster()
        save(output/'roster-end.json', end_roster)
        if start_roster['closerIds'] != end_roster['closerIds']:
            raise RuntimeError('closer_roster_changed')
        save(output/'capture.json', {'startedAt': started, 'asOf': now(), 'companyId': COMPANY,
            'organizationId': ORG, 'closerIds': end_roster['closerIds'], 'leadIds': ids,
            'poolPath': str(POOL.relative_to(ROOT)), 'poolSha256': hashlib.sha256(POOL.read_bytes()).hexdigest(),
            'productionWrites': 0, 'activation': False, 'ledgerMutations': 0, 'historyQueries': 0})
    finally:
        save(output/'http-trace.json', reader.trace)
    save(output/'capture-manifest.json', {'files': {p.name: hashlib.sha256(p.read_bytes()).hexdigest()
        for p in sorted(output.glob('*.json'))}})
    print(json.dumps({'phase': 'complete', 'scope': len(ids), 'meetings': len(meetings), 'productionWrites': 0}))


if __name__ == '__main__':
    main()
