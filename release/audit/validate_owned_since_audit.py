"""Offline source/coverage checks for the saved audit; never connects to production."""
import argparse
import csv
from datetime import datetime, timedelta
import hashlib
import json
from pathlib import Path


def main():
    parser=argparse.ArgumentParser()
    parser.add_argument('directory',type=Path)
    args=parser.parse_args()
    root=args.directory
    read=lambda name:json.loads((root/name).read_text())
    summary=read('audit-summary.json')
    audit=read('closer-date-audit.json')
    packet=read('proposed-date-corrections.json')
    counts=read('close-reconciled.json')
    native=read('native-count-discrepancy.json')
    independent=read('independent-deal-check.json')
    by_id={row['leadId']:row for row in audit}
    assert len(audit)==len(by_id)==counts['final_closer_count']==5165
    assert sum(summary['dateActions'].values())==5165
    assert sum(rep['leads'] for rep in summary['perCloser'])==5165
    assert len(packet['proposals'])==summary['proposedDateCorrections']==3466
    assert not packet['executableChanges'] and not packet['backlogAdmissions']
    assert all(not row['executable'] for row in audit+packet['proposals'])
    assert independent['matching_leads']==independent['checked_leads']==54 and not independent['mismatches']
    assert native['count_before']==native['count_after']==1014
    assert len(set(native['lead_ids']))==native['complete_paginated_ids']==1013
    assert native['count_gap']==1 and native['terminal_cursor_reached'] and not native['closer_scope_affected']
    known={row['leadId'] for row in audit}
    assert native['ownerId'] not in {row['ownerId'] for row in audit}
    evidence=[]
    for name in ['meetings.jsonl','closing-meetings.jsonl']:
        evidence.extend(json.loads(line) for line in (root/name).read_text().splitlines())
    closing_ids=set(read('closing-details-coverage.json')['lead_ids'])
    meetings={}
    for name in ['meetings.jsonl','closing-meetings.jsonl']:
        for line in (root/name).read_text().splitlines():
            row=json.loads(line)
            if name=='meetings.jsonl' and row['lead_id'] in closing_ids:continue
            assert row['id'] not in meetings
            meetings[row['id']]=row
    for proposal in packet['proposals']:
        row=by_id[proposal['leadId']]
        assert row['assignmentVerified'] and row['clockState']!='unknown'
        assert not row['heldReasons']
        assert not {'won_deal','protected_lead_status'} & set(row['protectionReasons'])
        assert proposal['fieldId']=='cf_2tuoNM0K9ND9na49hMsj02KI7732MuKSiFX2thJuIgU'
        assert proposal['before']==row['currentOwnedSince']
        assert proposal['after']==row['proposedOwnedSince']
        if proposal['after'] is not None:
            meeting=meetings[proposal['firstCallActivityId']]
            assert meeting['lead_id']==proposal['leadId']
            start=datetime.fromisoformat(meeting['starts_at'].replace('Z','+00:00'))
            after=datetime.fromisoformat(proposal['after'].replace('Z','+00:00'))
            assignment=datetime.fromisoformat(proposal['genuineAssignedAt'].replace('Z','+00:00'))
            assert start==after and after>=assignment
            due=datetime.fromisoformat(proposal['releaseAt'].replace('Z','+00:00'))
            assert due==after+timedelta(days=30)
        else:assert proposal['clockState'] in ['awaiting_first_booking','awaiting_replacement']
    with (root/'all-owner-date-census.csv').open() as handle:
        census=list(csv.DictReader(handle))
    assert len(census)==len({row['leadId'] for row in census})==summary['censusAtFinish']==67329
    assert summary['nativeClosingDatePopulationCount']-len(census)==1
    assert sum(row['isActiveCloser']=='true' for row in census)==5165
    assert set(row['leadId'] for row in census if row['isActiveCloser']=='true')==known
    check={'status':'passed_with_documented_native_non_closer_count_discrepancy','closer_coverage_verified':5165,
        'actual_date_records_verified':67329,'supported_recommendations_verified':3466,
        'independent_deal_reads_verified':54,'native_non_closer_count_discrepancy':1,
        'checks':['unique scoped source IDs','complete closer/calendar/deal coverage','per-closer and category totals',
            'exact existing field before/after','verified ownership before proposals','native appointment/date identity',
            '30-day arithmetic','won/protected exclusion','unset-clock states','no executable/backlog actions',
            'independent native deal parity','isolated inactive-owner count discrepancy'],
        'production_writes':0,'ledger_mutations':0}
    with (root/'validation.json').open('x') as handle:json.dump(check,handle,indent=2);handle.write('\n')
    files={path.name:hashlib.sha256(path.read_bytes()).hexdigest() for path in sorted(root.iterdir())
        if path.is_file() and path.name!='manifest.json'}
    source=Path(__file__).resolve().parent
    manifest={'read_only':True,'close_business_mutations':0,'ledger_mutations':0,
        'source_files':{path.name:hashlib.sha256(path.read_bytes()).hexdigest() for path in sorted(source.iterdir()) if path.suffix in ['.py','.ts']},
        'files':files,'untraced_close_count_requests':1,
        'untraced_count_receipt':'all_leads_created_before_cutoff in close-reconciled.json; one count response was persisted without a body hash',
        'scope_limit':'One native count-only discrepancy for inactive owner William Nowak; no unseen ID invented. Active-closer census reconciles exactly.'}
    with (root/'manifest.json').open('x') as handle:json.dump(manifest,handle,indent=2);handle.write('\n')
    print(json.dumps(check))


if __name__=='__main__':main()
