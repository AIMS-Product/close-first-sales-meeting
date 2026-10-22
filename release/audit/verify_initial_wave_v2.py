"""Independent offline clock and protection check of every full-cohort V2 screening row."""
import argparse
from collections import Counter,defaultdict
from datetime import datetime,timezone
import hashlib
import json
from pathlib import Path
from zoneinfo import ZoneInfo
from collect_initial_wave import OWNER,EXCLUSION


def moment(raw):
    if not isinstance(raw,str):return None
    try:
        value=datetime.fromisoformat(raw.replace('Z','+00:00'))
        return value if value.tzinfo else value.replace(tzinfo=timezone.utc)
    except ValueError:return None


def verify(directory):
    read=lambda n:json.loads((directory/n).read_text())
    capture=read('capture.json');rows=read('screening.json');as_of=moment(capture['asOf']);assert as_of
    today=as_of.astimezone(ZoneInfo('America/Chicago')).date().isoformat()
    leads={r['id']:r for r in read('leads-end.json')['rows']};owners={r['lead_id']:r for r in read('ownership-end.json')['proofs']}
    meetings=defaultdict(list);tasks=defaultdict(list)
    for r in read('meetings.json')['rows']:meetings[r['lead_id']].append(r)
    for r in read('tasks-v2.json')['rows']:tasks[r.get('lead_id')].append(r)
    assert len(rows)==len(leads)==len(set(r['leadId'] for r in rows))
    outcomes=Counter();missing_ownership=0
    for row in rows:
        lead=leads[row['leadId']];owner=lead['custom.'+OWNER];proof=owners.get(row['leadId']);matching=[]
        if proof and proof['owner_id']==owner:
            assigned=moment(proof['since_at']);assert assigned
            for m in meetings[row['leadId']]:
                participants=set(m.get('users') or [])|{a.get('user_id') for a in (m.get('attendees') or [])}
                start=moment(m.get('starts_at'))
                if owner in participants and start and start>=assigned:matching.append(start)
            expected_anchor=min(matching) if matching else assigned
            assert moment(row['clockAnchor'])==expected_anchor
            assert abs(row['ageDays']-(as_of-expected_anchor).total_seconds()/86400)<0.000001
        else:
            assert row['clockAnchor'] is None;missing_ownership+=1
        reasons=set()
        if row['clockAnchor'] and (as_of-moment(row['clockAnchor'])).total_seconds()<30*86400:reasons.add('under_30_days')
        if lead.get('custom.'+EXCLUSION)=='Yes':reasons.add('approved_release_exclusion')
        for m in meetings[row['leadId']]:
            if m.get('status')=='canceled':continue
            start,end=moment(m.get('starts_at')),moment(m.get('ends_at'))
            if start and (start>=as_of or (end and start<as_of<end)):reasons.add('upcoming_or_in_progress_meeting')
        for task in tasks[row['leadId']]:
            if task.get('is_complete') is True or not task.get('date'):continue
            raw=task['date']
            if (len(raw)==10 and raw>=today) or (len(raw)!=10 and moment(raw) and moment(raw)>=as_of):reasons.add('upcoming_task')
        assert reasons==set(row['reasons']),(row['leadId'],reasons,row['reasons'])
        expected='excluded' if reasons else 'unresolved' if row['clockAnchor'] is None else 'candidate'
        assert row['decision']==expected,(row['leadId'],expected,row['decision'])
        assert row['releaseExecutable'] is False;outcomes[expected]+=1
    summary=read('summary.json')
    assert summary['productionWrites']==0 and summary['releaseActivation'] is False
    for name,digest in read('preview-manifest.json')['files'].items():assert hashlib.sha256((directory/name).read_bytes()).hexdigest()==digest
    result={'independentValidation':True,'leadsChecked':len(rows),'outcomes':dict(outcomes),'missingCurrentOwnershipRows':missing_ownership,'productionWrites':0,'releaseActivation':False}
    with (directory/'independent-validation.json').open('x') as f:json.dump(result,f,indent=2);f.write('\n')
    print(json.dumps(result))


if __name__=='__main__':
    parser=argparse.ArgumentParser(description=__doc__);parser.add_argument('capture_directory');args=parser.parse_args();verify(Path(args.capture_directory))
