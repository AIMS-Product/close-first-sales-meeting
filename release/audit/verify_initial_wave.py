"""Independent offline check of the saved initial-wave preview and exact proposed payloads."""
import argparse
from datetime import datetime, timedelta, timezone
import hashlib
import json
from pathlib import Path
from zoneinfo import ZoneInfo

from collect_initial_wave import OWNER, SINCE, BATCH, EXCLUSION


def instant(raw):
    if not isinstance(raw,str): return None
    try:
        value=datetime.fromisoformat(raw.replace('Z','+00:00'))
        return value if value.tzinfo else value.replace(tzinfo=timezone.utc)
    except ValueError: return None


def validate(directory):
    read=lambda name:json.loads((directory/name).read_text())
    capture=read('capture.json');summary=read('summary.json');rows=read('screening.json')
    leads={r['id']:r for r in read('leads-end.json')['rows']}
    tasks=read('tasks-wave.json')['rows'];meetings=read('meetings.json')['rows']
    as_of=instant(capture['asOf']);assert as_of
    today=as_of.astimezone(ZoneInfo('America/Chicago')).date().isoformat()
    assert len(rows)==len(leads)==summary['currentCloserLeads']
    candidate_count=0
    for row in rows:
        lead=leads[row['leadId']]
        if row['decision']!='candidate':
            assert row['proposed'] is None
            continue
        candidate_count+=1
        since=instant(lead.get('custom.'+SINCE));assert since and as_of-since>=timedelta(days=30)
        assert lead.get('custom.'+EXCLUSION)!='Yes'
        for meeting in meetings:
            if meeting.get('lead_id')!=row['leadId'] or meeting.get('status')=='canceled':continue
            start,end=instant(meeting.get('starts_at')),instant(meeting.get('ends_at'))
            assert start and start<as_of
            assert end is None or end<=as_of
        for task in tasks:
            if task.get('lead_id')!=row['leadId'] or task.get('is_complete') is True:continue
            due=task.get('date')
            if not due:continue
            if len(due)==10:assert due<today
            else:assert instant(due) and instant(due)<as_of
        proposal=row['proposed'];change=proposal['lead'];episode=proposal['durableEpisode']
        owner=lead['custom.'+OWNER]
        assert change['before']=={'custom.'+OWNER:owner,'custom.'+BATCH:lead.get('custom.'+BATCH)}
        expected=' '.join(str(v) for v in [lead.get('custom.'+BATCH),f"[STL1 lane1_release {row['releaseId']}]",f"[STH1 qa {row['releaseId']}]" ] if v)
        assert change['after']=={'custom.'+OWNER:summary['qaRepId'],'custom.'+BATCH:expected}
        assert episode['originalCloserId']==owner and episode['originalOwnedSince']==lead.get('custom.'+SINCE)
        assert episode['bookingExcludedCloserIds']==[owner] and episode['qaRepId']==summary['qaRepId']
        assert episode['qaHold']=={'owner':'qa','reason':'qa','releaseId':row['releaseId']}
        assert episode['qaDeadline'] is None and proposal['executable'] is False
        assert proposal['statusWrites']==proposal['opportunityWrites']==proposal['ownedSinceWrites']==[]
    assert candidate_count==summary['candidates']
    assert summary['productionWrites']==0 and summary['activation'] is False
    for name,digest in read('preview-manifest.json')['files'].items():
        assert hashlib.sha256((directory/name).read_bytes()).hexdigest()==digest
    result={'independentOfflineValidation':True,'candidatePayloadsChecked':candidate_count,
        'allScreenedRecords':len(rows),'productionWrites':0,'activation':False}
    output=directory/'independent-validation.json'
    with output.open('x') as handle:json.dump(result,handle,indent=2);handle.write('\n')
    print(json.dumps(result))


if __name__=='__main__':
    parser=argparse.ArgumentParser(description=__doc__);parser.add_argument('capture_directory')
    args=parser.parse_args();validate(Path(args.capture_directory))
