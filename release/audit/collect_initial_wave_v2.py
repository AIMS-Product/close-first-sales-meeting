"""Current native full-closer census and protections for V2. Read-only; no apply mode."""
import argparse
from datetime import datetime, time as day_time, timezone
import hashlib
import json
import os
from pathlib import Path
from zoneinfo import ZoneInfo
from collect_owned_since_full import Reader, COMPANY, ORG, MEETING_FIELDS, connection, load_credentials, now, pages, save
from collect_initial_wave import roster, census, EXCLUSION
from collect_initial_cleanup import capture_tasks


def ownership(output, suffix, ids):
    with connection() as conn:
        conn.execute('set transaction isolation level repeatable read read only')
        conn.execute("select set_config('app.company_id',%s,true),set_config('app.close_organization_id',%s,true)",(COMPANY,ORG))
        identity=conn.execute("select current_database() database,current_user runtime_role,current_setting('transaction_read_only') read_only,transaction_timestamp() captured_at,txid_current_snapshot() snapshot").fetchone()
        if identity['read_only']!='on':raise RuntimeError('read_only_required')
        proofs=conn.execute('select lead_id,owner_id,event_id,since_at,verified_at from app.close_owner_since_current where company_id=%s and lead_id=any(%s) order by lead_id',(COMPANY,ids)).fetchall()
        pins=conn.execute('select lead_id,owner_event_id,first_call_activity_id from crm_release.owned_since_pin where company_id=%s and organization_id=%s and lead_id=any(%s) order by lead_id,owner_event_id',(COMPANY,ORG,ids)).fetchall()
    result={'identity':identity,'proofs':proofs,'pins':pins,'ledgerQueries':0}
    save(output/('ownership-'+suffix+'.json'),result)
    return result


def capture(output):
    sources=[Path(__file__),Path(__file__).with_name('collect_initial_wave.py'),Path(__file__).with_name('collect_initial_cleanup.py'),Path(__file__).with_name('collect_owned_since_full.py')]
    save(output/'source-manifest.json',{'sourceFiles':{str(p):hashlib.sha256(p.read_bytes()).hexdigest() for p in sources}})
    reader=Reader(output,'initial-wave-v2')
    try:
        started=now();first_roster=roster();save(output/'roster-start.json',first_roster)
        response=reader.session.get('https://api.close.com/api/v1/custom_field/lead/'+EXCLUSION+'/',timeout=45)
        response.raise_for_status();definition=response.json()
        if definition.get('organization_id')!=ORG or definition.get('name')!='Approved_Release_Exclusion' or definition.get('type')!='choices' or definition.get('choices')!=['Yes'] or definition.get('accepts_multiple_values') is not False:raise RuntimeError('exclusion_definition_changed')
        save(output/'exclusion-definition.json',definition)
        start=census(reader,first_roster['closerIds']);save(output/'leads-start.json',start)
        ids=sorted(r['id'] for r in start['rows']);ownership(output,'start',ids)
        print(json.dumps({'phase':'closer_census','leads':len(ids),'closers':len(first_roster['closerIds'])}),flush=True)
        meetings=[]
        for offset in range(0,len(ids),50):
            meetings+=pages(reader,'/activity/meeting/',ids[offset:offset+50],MEETING_FIELDS)
            if offset%500==0:print(json.dumps({'phase':'current_meetings','covered':min(offset+50,len(ids)),'total':len(ids)}),flush=True)
        save(output/'meetings.json',{'lead_ids':ids,'rows':meetings,'complete':True,'finishedAt':now()})
        local=datetime.now(timezone.utc).astimezone(ZoneInfo('America/Chicago'))
        lower=datetime.combine(local.date(),day_time(),tzinfo=ZoneInfo('America/Chicago')).astimezone(timezone.utc).isoformat()
        capture_tasks(reader,output,lower,'v2')
        final=census(reader,first_roster['closerIds']);save(output/'leads-end.json',final)
        all_ids=sorted(set(ids)|{r['id'] for r in final['rows']});ownership(output,'end',all_ids)
        last_roster=roster();save(output/'roster-end.json',last_roster)
        if last_roster['closerIds']!=first_roster['closerIds']:raise RuntimeError('roster_changed')
        save(output/'capture.json',{'startedAt':started,'asOf':now(),'companyId':COMPANY,'organizationId':ORG,
            'closerIds':first_roster['closerIds'],'exclusionFieldId':EXCLUSION,'policy':'first_scheduled_closer_meeting.v2',
            'productionWrites':0,'releaseActivation':False,'ledgerQueries':0,'ledgerMutations':0,'eventHistoryQueries':0,
            'scope':'All current active Lane 1 closer leads, regardless of recorded Owned Since, status or deal.'})
        print(json.dumps({'phase':'capture_complete','currentCloserLeads':len(final['rows']),'meetingObjects':len(meetings),'productionWrites':0}),flush=True)
    finally:save(output/'http-trace.json',reader.trace)
    save(output/'capture-manifest.json',{'files':{p.name:hashlib.sha256(p.read_bytes()).hexdigest() for p in sorted(output.glob('*.json'))}})


if __name__=='__main__':
    parser=argparse.ArgumentParser(description=__doc__);parser.add_argument('--output',required=True);args=parser.parse_args()
    os.umask(0o077);directory=Path(args.output);directory.mkdir(parents=True,mode=0o700,exist_ok=False)
    load_credentials();capture(directory)
