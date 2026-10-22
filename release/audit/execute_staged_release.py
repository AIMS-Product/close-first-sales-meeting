"""Execute only the exact user-approved initial Dom staging batch; no schedules or ledger writes."""
import argparse
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, time as day_time, timezone
import fcntl
import hashlib
import json
import os
from pathlib import Path
import subprocess
import threading
import time
from zoneinfo import ZoneInfo
import requests
from collect_owned_since_full import (Reader, COMPANY, ORG, OWNER, BATCH, MEETING_FIELDS,
    connection, load_credentials, now, pages, save, search_rows)
from collect_initial_wave import EXCLUSION
from collect_initial_cleanup import capture_tasks

ROOT = Path(__file__).resolve().parents[1]
PREVIEW = ROOT/'evidence/owner-clear-3900-preview-20261022'
EXECUTION = ROOT/'evidence/staged-release-dom-execution-20261022'
DIGEST = '3a5c0528e02648f4496dc704a2e809c22de318f6323550f0e007adf7c61b717c'
DOM = 'user_hqv8aEy844FqW29HDFof8hPyBiJx1XBxaDkdUtqc1Qp'
FIELDS = ['id', 'organization_id', 'display_name', 'custom.'+OWNER, 'custom.'+BATCH, 'custom.'+EXCLUSION]


def js_hash(value):
    return hashlib.sha256(json.dumps(value, ensure_ascii=False, separators=(',', ':')).encode()).hexdigest()


def load_approved():
    manifest = json.loads((PREVIEW/'staged-manifest.json').read_text())
    for name, expected in manifest['files'].items():
        if Path(name).name != name or hashlib.sha256((PREVIEW/name).read_bytes()).hexdigest() != expected:
            raise RuntimeError('approved_preview_integrity_changed')
    approval = json.loads((PREVIEW/'staged-approval.json').read_text())
    plans = json.loads((PREVIEW/'staged-plans.json').read_text())
    if approval.get('approved') is not True or approval.get('batchDigest') != DIGEST or len(plans) != 3900:
        raise RuntimeError('exact_batch_approval_required')
    if js_hash([p['digest'] for p in plans]) != DIGEST or len({p['leadId'] for p in plans}) != 3900:
        raise RuntimeError('approved_batch_scope_changed')
    for plan in plans:
        content = {key: value for key, value in plan.items() if key != 'digest'}
        if js_hash(content) != plan['digest'] or plan['organizationId'] != ORG or plan['after'].get('custom.'+OWNER) != DOM:
            raise RuntimeError('approved_plan_integrity_changed')
        if set(plan['after']) != {'custom.'+OWNER, 'custom.'+BATCH}:
            raise RuntimeError('two_field_payload_required')
    return plans


def exact_leads(reader, ids):
    query = {'type': 'and', 'queries': [{'type': 'object_type', 'object_type': 'lead'},
        {'type': 'or', 'queries': [{'type': 'id', 'value': lead_id} for lead_id in ids]}]}
    rows = list(search_rows(reader, query, FIELDS))
    if len(rows) != len(ids) or {r['id'] for r in rows} != set(ids) or any(r.get('organization_id') != ORG for r in rows):
        raise RuntimeError('native_lead_scope_incomplete')
    return {r['id']: r for r in rows}


def matches(lead, fields):
    return lead.get('organization_id') == ORG and all(lead.get(key) == value for key, value in fields.items())


class Journal:
    def __init__(self, path):
        self.path, self.lock, self.events = path, threading.Lock(), []
        if path.exists():
            for line in path.read_text().splitlines():
                record = json.loads(line)
                if record['batchDigest'] != DIGEST: raise RuntimeError('journal_batch_mismatch')
                self.events.append(record)

    def append(self, event, **data):
        record = {'at': now(), 'batchDigest': DIGEST, 'event': event, **data}
        with self.lock:
            descriptor = os.open(self.path, os.O_WRONLY | os.O_CREAT | os.O_APPEND, 0o600)
            with os.fdopen(descriptor, 'a') as stream:
                stream.write(json.dumps(record, separators=(',', ':'))+'\n')
                stream.flush()
                os.fsync(stream.fileno())
            self.events.append(record)

    def states(self):
        states = {}
        for event in self.events:
            if event.get('leadId') and event['event'] in ('intent', 'verified', 'recovery', 'skipped', 'retryable'):
                states[event['leadId']] = event['event']
        return states


class Native:
    def __init__(self):
        self.lock, self.next_at, self.local = threading.Lock(), 0, threading.local()
        self.cooldown_until = 0

    def request(self, method, path, **kwargs):
        while True:
            with self.lock:
                start = max(self.next_at, self.cooldown_until, time.monotonic())
                wait = max(0, start-time.monotonic())
                self.next_at = start+0.30
            time.sleep(wait)
            with self.lock:
                if time.monotonic() >= self.cooldown_until: break
        if not hasattr(self.local, 'session'):
            self.local.session = requests.Session()
            self.local.session.auth = (os.environ['CLOSE_API_KEY'], '')
        response = self.local.session.request(method, 'https://api.close.com/api/v1'+path, timeout=30, **kwargs)
        if response.status_code == 429:
            try: delay = max(1, float(response.headers.get('retry-after', '60')))
            except ValueError: delay = 60
            with self.lock: self.cooldown_until = max(self.cooldown_until, time.monotonic()+delay)
        return response


def write_one(plan, journal, native, fresh_at):
    """One PUT attempt at most, with exact before-value checks and durable original closer."""
    lead_id = plan['leadId']
    if (datetime.now(timezone.utc)-datetime.fromisoformat(fresh_at)).total_seconds() > 60:
        return {'leadId': lead_id, 'outcome': 'refresh_required'}
    try:
        response = native.request('GET', '/lead/'+lead_id+'/', params={'_fields': ','.join(FIELDS)})
        response.raise_for_status()
        lead = response.json()
        if (datetime.now(timezone.utc)-datetime.fromisoformat(fresh_at)).total_seconds() > 60:
            return {'leadId': lead_id, 'outcome': 'refresh_required'}
        if lead.get('id') != lead_id or not matches(lead, plan['before']) or lead.get('custom.'+EXCLUSION) == 'Yes':
            journal.append('skipped', leadId=lead_id, reason='before_value_or_manual_exclusion_changed')
            return {'leadId': lead_id, 'outcome': 'skipped'}
    except (requests.RequestException, ValueError):
        return {'leadId': lead_id, 'outcome': 'read_failed'}
    journal.append('intent', leadId=lead_id, planDigest=plan['digest'], originalCloserId=plan['originalCloserId'],
        originalCloserName=plan['originalCloserName'], before=plan['before'], after=plan['after'])
    try:
        response = native.request('PUT', '/lead/'+lead_id+'/', json=plan['after'])
        journal.append('put_response', leadId=lead_id, status=response.status_code,
            responseSha256=hashlib.sha256(response.content).hexdigest(),
            rateLimit=response.headers.get('ratelimit'), retryAfter=response.headers.get('retry-after'))
        if not response.ok:
            journal.append('recovery', leadId=lead_id, reason='non_2xx_put_outcome')
            return {'leadId': lead_id, 'outcome': 'uncertain'}
        return {'leadId': lead_id, 'outcome': 'put_sent'}
    except requests.RequestException:
        journal.append('recovery', leadId=lead_id, reason='put_network_outcome_unknown')
        return {'leadId': lead_id, 'outcome': 'uncertain'}


def preflight(plans, directory, reader):
    ids = [p['leadId'] for p in plans]
    leads = exact_leads(reader, ids)
    meetings = pages(reader, '/activity/meeting/', ids, MEETING_FIELDS)
    local = datetime.now(timezone.utc).astimezone(ZoneInfo('America/Chicago'))
    lower = datetime.combine(local.date(), day_time(), tzinfo=ZoneInfo('America/Chicago')).astimezone(timezone.utc).isoformat()
    tasks = capture_tasks(reader, directory, lower, 'execution')
    with connection() as conn:
        conn.execute("select set_config('app.company_id',%s,true),set_config('app.close_organization_id',%s,true)", (COMPANY, ORG))
        proofs = conn.execute('select lead_id,owner_id,event_id,since_at from app.close_owner_since_current where company_id=%s and lead_id=any(%s)', (COMPANY, ids)).fetchall()
    closer_ids = json.loads((PREVIEW/'capture.json').read_text())['closerIds']
    as_of = now()
    save(directory/'preflight.json', {'asOf': as_of, 'organizationId': ORG, 'plans': plans,
        'leads': list(leads.values()), 'meetings': meetings, 'tasks': tasks, 'proofs': proofs,
        'closerIds': closer_ids, 'exclusionFieldId': EXCLUSION, 'meetingsComplete': True,
        'tasksComplete': True, 'productionWrites': 0})
    result = subprocess.run(['node', '--import', 'tsx', str(ROOT/'audit/check_staged_chunk.ts'), str(directory)],
        cwd=ROOT, capture_output=True, text=True, timeout=30)
    if result.returncode:
        raise RuntimeError('chunk_policy_check_failed:'+result.stderr[-1200:])
    checks = json.loads((directory/'checks.json').read_text())
    return checks


def verify_after(reader, journal, plans):
    if not plans: return 0
    leads = exact_leads(reader, [p['leadId'] for p in plans])
    unresolved = 0
    for plan in plans:
        lead = leads[plan['leadId']]
        if matches(lead, plan['after']):
            journal.append('verified', leadId=plan['leadId'], planDigest=plan['digest'],
                independentLeadSha256=js_hash(lead))
        else:
            unresolved += 1
            journal.append('recovery', leadId=plan['leadId'], reason='independent_readback_mismatch')
    return unresolved


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--mode', choices=['preview', 'apply', 'readback'], required=True)
    parser.add_argument('--limit', type=int, default=5)
    args = parser.parse_args()
    if not 1 <= args.limit <= 3900: raise RuntimeError('invalid_write_limit')
    os.umask(0o077)
    EXECUTION.mkdir(mode=0o700, exist_ok=True)
    with (EXECUTION/'execution.lock').open('a') as lock:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        plans = load_approved()
        load_credentials()
        journal = Journal(EXECUTION/'journal.jsonl')
        prior = journal.states()
        if args.mode != 'readback' and any(s in ('intent','recovery') for s in prior.values()):
            raise RuntimeError('prior_staged_write_requires_read_only_reconciliation')
        run = EXECUTION/('run-'+datetime.now(timezone.utc).strftime('%Y%m%dT%H%M%S%f'))
        run.mkdir(mode=0o700)
        reader, native = Reader(run, 'execution'), Native()
        # Current Close membership is the assigner's own active-user source.
        response = native.request('GET', '/organization/'+ORG+'/')
        response.raise_for_status()
        members = response.json().get('memberships', [])
        if not any((m.get('user_id') or (m.get('user') or {}).get('id')) == DOM for m in members):
            raise RuntimeError('dom_current_membership_unverified')
        try:
            if args.mode == 'readback':
                for offset in range(0, len(plans), 100):
                    group = plans[offset:offset+100]
                    leads = exact_leads(reader, [p['leadId'] for p in group])
                    save(run/('leads-'+str(offset)+'.json'), list(leads.values()))
                    for p in group:
                        if p['leadId'] in prior and prior[p['leadId']] in ('intent','verified','recovery') and matches(leads[p['leadId']], p['after']):
                            journal.append('verified', leadId=p['leadId'], planDigest=p['digest'], independentLeadSha256=js_hash(leads[p['leadId']]))
                        elif prior.get(p['leadId']) == 'verified':
                            journal.append('recovery', leadId=p['leadId'], reason='final_readback_mismatch')
                tom = exact_leads(reader, ['lead_W1Lz4jzRbJB9VY3Ngclo6xlx5bUVSKH0iDVSPP10Q9F'])
                save(run/'manual-exclusion-readback.json', tom)
            else:
                pending = [p for p in plans if p['leadId'] not in prior or prior[p['leadId']]=='retryable'][:args.limit]
                # An explicitly rejected 429 is reconciled to retryable only after a
                # direct GET proves the approved before image. Never repeat an unknown write.
                intended_ids = {e['leadId'] for e in journal.events if e['event']=='intent'}
                if len(intended_ids|{p['leadId'] for p in pending})>3900:
                    raise RuntimeError('approved_write_budget_exceeded')
                for offset in range(0, len(pending), 50):
                    group = pending[offset:offset+50]
                    directory = run/('chunk-'+str(offset).zfill(4)); directory.mkdir(mode=0o700)
                    checks = preflight(group, directory, reader)
                    clear = {r['leadId'] for r in checks['results'] if r['clear']}
                    if args.mode == 'preview':
                        print(json.dumps({'mode':'preview','checked':len(group),'clear':len(clear),'productionWrites':0}),flush=True)
                        continue
                    for row in checks['results']:
                        if not row['clear']: journal.append('skipped', leadId=row['leadId'], reason=row['reasons'])
                    allowed = [p for p in group if p['leadId'] in clear]
                    with ThreadPoolExecutor(max_workers=4) as workers:
                        outcomes = list(workers.map(lambda p:write_one(p,journal,native,checks['asOf']),allowed))
                    save(directory/'outcomes.json', outcomes)
                    sent = {r['leadId'] for r in outcomes if r['outcome'] in ('put_sent','uncertain')}
                    unresolved = verify_after(reader,journal,[p for p in allowed if p['leadId'] in sent])
                    states = journal.states()
                    print(json.dumps({'mode':'apply','verified':sum(s=='verified' for s in states.values()),
                        'skipped':sum(s=='skipped' for s in states.values()),'unresolved':sum(s in ('intent','recovery') for s in states.values()),
                        'remaining':3900-len(states)}),flush=True)
                    if unresolved or any(r['outcome'] in ('read_failed','refresh_required') for r in outcomes):
                        raise RuntimeError('chunk_requires_reconciliation_or_fresh_read')
            states = journal.states()
            summary = {'mode':args.mode,'finishedAt':now(),'approved':3900,'batchDigest':DIGEST,
                'verified':sum(s=='verified' for s in states.values()),'skipped':sum(s=='skipped' for s in states.values()),
                'unresolved':sum(s in ('intent','recovery') for s in states.values()),'remaining':3900-len(states),
                'putAttempts':sum(e['event']=='intent' for e in journal.events),'ledgerMutations':0,
                'recurringActivation':False,'runDirectory':str(run)}
            save(run/'summary.json',summary)
            print(json.dumps(summary),flush=True)
        finally:
            save(run/'http-trace.json',reader.trace)


if __name__ == '__main__': main()
