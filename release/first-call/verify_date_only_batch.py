"""Final bounded readback: the approved date field, owner and mutable date journal."""
import argparse
import csv
from datetime import datetime, timezone
import hashlib
import json
import os
from pathlib import Path
import sys

RELEASE = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(RELEASE / 'audit'))
from collect_owned_since_full import Reader, connection, load_credentials, search_rows, COMPANY, ORG, OWNER, SINCE, now, save


def instant(value):
    return None if value is None else datetime.fromisoformat(str(value).replace('Z', '+00:00')).astimezone(timezone.utc)


def verify(batch_path, output):
    batch = json.loads(batch_path.read_text())
    body = {key: value for key, value in batch.items() if key != 'digest'}
    digest = hashlib.sha256(json.dumps(body, ensure_ascii=False, separators=(',', ':')).encode()).hexdigest()
    if digest != batch['digest'] or batch['companyId'] != COMPANY or batch['organizationId'] != ORG:
        raise RuntimeError('reviewed_batch_integrity_failed')
    corrections = batch['corrections']
    ids = [row['plan']['leadId'] for row in corrections]
    if len(ids) != 1484 or len(set(ids)) != len(ids):
        raise RuntimeError('exact_approved_scope_required')
    output.mkdir(mode=0o700, parents=True, exist_ok=False)
    with connection() as conn:
        conn.execute('set transaction isolation level repeatable read read only')
        conn.execute("select set_config('app.company_id',%s,true),set_config('app.close_organization_id',%s,true)", (COMPANY, ORG))
        identity = conn.execute("select current_user runtime_role,current_database() database,current_setting('transaction_read_only') read_only,transaction_timestamp() captured_at").fetchone()
        if identity['read_only'] != 'on': raise RuntimeError('read_only_verification_required')
        actions = conn.execute('select lead_id,pilot_id,state,plan,verified_at from crm_release.owned_since_action where company_id=%s and organization_id=%s and lead_id=any(%s)', (COMPANY, ORG, ids)).fetchall()
    expected = {row['plan']['pilotId']: row['plan'] for row in corrections}
    ours = [row for row in actions if row['pilot_id'] in expected]
    if len({row['lead_id'] for row in ours}) != len(ours): raise RuntimeError('duplicate_date_actions_require_review')
    action_by_lead = {row['lead_id']: row for row in ours}
    for row in ours:
        reviewed = expected[row['pilot_id']]
        stored = row['plan']
        keys = ['companyId', 'organizationId', 'pilotId', 'leadId', 'ownerId', 'ownerEventId', 'assignedAt', 'fieldId', 'before', 'after', 'firstCallActivityId', 'clockState', 'clockVersion', 'guardDigest']
        if any(stored[key] != reviewed[key] for key in keys) or set(stored) != set(reviewed):
            raise RuntimeError('stored_approved_plan_changed')
        ordered = {key: stored[key] for key in reviewed if key != 'digest'}
        if hashlib.sha256(json.dumps(ordered, ensure_ascii=False, separators=(',', ':')).encode()).hexdigest() != stored['digest']:
            raise RuntimeError('stored_plan_digest_unverified')
    save(output / 'journal-readback.json', {'identity': identity, 'actions': ours})
    reader = Reader(output, 'date-only-final')
    native = {}
    try:
        for offset in range(0, len(ids), 100):
            selected = ids[offset:offset + 100]
            query = {'type': 'and', 'queries': [{'type': 'object_type', 'object_type': 'lead'},
                     {'type': 'or', 'queries': [{'type': 'id', 'value': lead_id} for lead_id in selected]}]}
            for row in search_rows(reader, query, ['id', 'organization_id', 'custom.' + OWNER, 'custom.' + SINCE]):
                if row['id'] not in selected or row['id'] in native: raise RuntimeError('native_readback_scope_changed')
                native[row['id']] = row
    finally:
        save(output / 'http-trace.json', reader.trace)
    save(output / 'native-readback.json', {'capturedAt': now(), 'leads': native, 'closeWrites': 0})
    already_correct = set()
    for path in (RELEASE / 'evidence/current-owner-scan-20261022').glob('field-only*/results.json'):
        packet = json.loads(path.read_text())
        already_correct.update(row['leadId'] for row in packet.get('results', []) if row['state'] == 'already_correct')
    result_rows = []
    for item in corrections:
        plan = item['plan']; lead_id = plan['leadId']; row = native.get(lead_id, {})
        current = row.get('custom.' + SINCE, (row.get('custom') or {}).get(SINCE))
        owner = row.get('custom.' + OWNER, (row.get('custom') or {}).get(OWNER))
        action = action_by_lead.get(lead_id)
        result_rows.append({'leadId': lead_id, 'leadName': item['leadName'], 'ownerName': item['ownerName'],
            'before': plan['before'], 'approvedAfter': plan['after'], 'currentValue': current,
            'dateMatches': lead_id in native and instant(current) == instant(plan['after']),
            'ownerMatches': owner == plan['ownerId'],
            'journalState': action['state'] if action else 'already_correct' if lead_id in already_correct else 'missing',
            'verifiedAt': action['verified_at'] if action else None})
    with (output / 'results.csv').open('x', newline='') as handle:
        writer = csv.DictWriter(handle, fieldnames=list(result_rows[0])); writer.writeheader(); writer.writerows(result_rows)
    summary = {'at': now(), 'approvedBatchDigest': batch['digest'], 'approvedRecords': len(ids),
        'nativeRecords': len(native), 'nativeDateMatches': sum(row['dateMatches'] for row in result_rows),
        'nativeOwnerMatches': sum(row['ownerMatches'] for row in result_rows),
        'journalVerified': sum(row['journalState'] == 'verified' for row in result_rows),
        'alreadyCorrect': sum(row['journalState'] == 'already_correct' for row in result_rows),
        'unresolved': [row for row in result_rows if not row['dateMatches'] or not row['ownerMatches'] or row['journalState'] not in ('verified', 'already_correct')],
        'readRequests': len(reader.trace), 'fieldId': SINCE, 'productionWritesThisVerification': 0,
        'calendarDealTaskHistoryRequests': 0, 'ledgerMutations': 0, 'scopeExpanded': False}
    summary['complete'] = not summary['unresolved'] and len(native) == len(ids)
    save(output / 'summary.json', summary)
    manifest = {path.name: hashlib.sha256(path.read_bytes()).hexdigest() for path in sorted(output.iterdir()) if path.is_file()}
    save(output / 'manifest.json', {'batchDigest': batch['digest'], 'files': manifest})
    print(json.dumps({key: value for key, value in summary.items() if key != 'unresolved'}), flush=True)
    return 0 if summary['complete'] else 1


if __name__ == '__main__':
    parser = argparse.ArgumentParser(); parser.add_argument('--batch', type=Path, required=True); parser.add_argument('--output', type=Path, required=True)
    args = parser.parse_args(); os.umask(0o077); load_credentials(); raise SystemExit(verify(args.batch, args.output))
