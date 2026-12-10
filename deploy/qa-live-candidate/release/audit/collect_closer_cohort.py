"""Current native all-closer snapshot. Read-only; no event history or apply mode."""
import argparse
from collections import defaultdict
import hashlib
import json
import os
from pathlib import Path
import sys
from collect_owned_since_full import (Reader,COMPANY,ORG,OWNER,MEETING_FIELDS,connection,
    load_credentials,now,pages,query_scope,search_rows,deal_search,save)
from collect_initial_wave import roster
sys.path.insert(0,str(Path(__file__).resolve().parents[1]))
from read_qa_sample import FIELDS
from field_metadata import read_field_metadata

MAX_COHORT_LEADS=8000
LEAD_FIELDS=['id','organization_id','display_name','date_created','date_updated','status_id']+[
    'custom.'+field for field in FIELDS.values()]

class CohortReader(Reader):
    def __init__(self,output):
        super().__init__(output,'closer-cohort',metadata_fields=FIELDS.values())
        self.completed_reads=[]

    def read(self,path,params=None,body=None):
        start=len(self.trace)
        result=super().read(path,params,body)
        attempts=self.trace[start:]
        if not attempts or attempts[-1]['status']!=200 or len({a['request_sha256'] for a in attempts})!=1:
            raise RuntimeError('logical_read_completion_unverified')
        self.completed_reads.append({'method':'POST' if body is not None else 'GET','path':path,'http_status':200,
            'requestSha256':attempts[-1]['request_sha256'],'attemptStart':start,'attemptCount':len(attempts)})
        return result

def current_census(reader,closers):
    query=query_scope(closers);before=reader.count(query)
    if before>MAX_COHORT_LEADS:raise RuntimeError('cohort_population_limit')
    rows=list(search_rows(reader,query,LEAD_FIELDS));after=reader.count(query)
    if before!=len(rows) or after!=before or len({r['id'] for r in rows})!=len(rows):
        raise RuntimeError('cohort_census_changed')
    if any(r.get('custom.'+OWNER) not in closers for r in rows):raise RuntimeError('cohort_foreign_owner')
    return rows

def control_snapshot(ids):
    with connection() as db:
        db.execute('set transaction isolation level repeatable read read only')
        db.execute("select set_config('app.company_id',%s,true),set_config('app.close_organization_id',%s,true)",(COMPANY,ORG))
        identity=db.execute("select current_database() database,current_user reader_role,current_setting('transaction_read_only') read_only,current_setting('transaction_isolation') isolation,transaction_timestamp() captured_at").fetchone()
        if identity['read_only']!='on' or identity['isolation']!='repeatable read':raise RuntimeError('read_only_snapshot_required')
        proofs=db.execute('''select o.lead_id,o.owner_id,o.event_id,o.since_at,o.verified_at,
          exists(select 1 from app.close_owner_since_queue q where q.company_id=o.company_id
            and q.lead_id=o.lead_id and (q.completed_at is null or q.error_code is not null)) ownership_unfinished
          from app.close_owner_since_current o where o.company_id=%s and o.lead_id=any(%s)''',(COMPANY,ids)).fetchall()
        pins=db.execute('''select p.lead_id,p.owner_event_id,p.first_call_activity_id from crm_release.owned_since_pin p
          join app.close_owner_since_current o on o.company_id=p.company_id and o.lead_id=p.lead_id and o.event_id=p.owner_event_id
          where p.company_id=%s and p.organization_id=%s and p.lead_id=any(%s) and p.first_call_activity_id is not null''',(COMPANY,ORG,ids)).fetchall()
        date_pending=db.execute('''select distinct lead_id from crm_release.owned_since_action
          where company_id=%s and organization_id=%s and lead_id=any(%s) and state in ('intent','recovery')''',(COMPANY,ORG,ids)).fetchall()
        scan=db.execute('select scanned_through from app.close_owner_since_scan where company_id=%s',(COMPANY,)).fetchone()
    return {'identity':identity,'proofs':proofs,'pins':pins,'scanAt':scan['scanned_through'] if scan else None,'dateUnresolvedLeadIds':[r['lead_id'] for r in date_pending]}

def assemble_rows(start,end,proofs,meetings,deals,captured_at):
    start_map={r['id']:r for r in start};proof_map={r['lead_id']:r for r in proofs}
    if len(start_map)!=len(start) or len(proof_map)!=len(proofs):raise RuntimeError('duplicate_cohort_identity')
    meeting_map=defaultdict(list);deal_map=defaultdict(list)
    allowed=set(start_map)
    for objects,target in [(meetings,meeting_map),(deals,deal_map)]:
        seen=set()
        for obj in objects:
            if obj.get('lead_id') not in allowed or obj.get('organization_id')!=ORG or obj.get('id') in seen:
                raise RuntimeError('cohort_detail_scope_or_identity_mismatch')
            seen.add(obj.get('id'));target[obj['lead_id']].append(obj)
    rows=[];new_ids=[]
    for fresh in end:
        lead_id=fresh['id']
        if lead_id not in start_map:new_ids.append(lead_id);continue
        proof=proof_map.get(lead_id,{'lead_id':lead_id,'owner_id':None,'event_id':None,'since_at':None,'verified_at':None,'ownership_unfinished':True})
        rows.append({'lead':start_map[lead_id],'fresh':fresh,'proof':proof,
            'meetings':meeting_map[lead_id],'deals':deal_map[lead_id],
            'meetingsComplete':True,'dealsComplete':True,'capturedAt':captured_at})
    return rows,{'enteredDuringCapture':new_ids,'leftDuringCapture':sorted(allowed-{r['id'] for r in end})}

def capture(output):
    source_paths=[Path(__file__),Path(__file__).with_name('collect_owned_since_full.py'),Path(__file__).with_name('collect_initial_wave.py'),Path(__file__).with_name('collect_initial_cleanup.py')]
    source_hashes={p.name:hashlib.sha256(p.read_bytes()).hexdigest() for p in source_paths}
    started=now();first=roster()
    if len(first['closerIds'])!=8:raise RuntimeError('exact_eight_active_closers_required')
    reader=CohortReader(output)
    try:
        definitions,statuses,metadata_at,metadata_source=read_field_metadata(reader.read,FIELDS,ORG)
        start=current_census(reader,first['closerIds']);ids=sorted(r['id'] for r in start)
        save(output/'leads-start.json',start)
        meetings=[];deals=[]
        for offset in range(0,len(ids),50):
            batch=ids[offset:offset+50]
            meetings+=pages(reader,'/activity/meeting/',batch,MEETING_FIELDS)
            # Comma-list opportunity requests are not complete. Reuse verified embedded arrays.
            deals+=deal_search(reader,batch)
            if offset%250==0:print(json.dumps({'phase':'cohort_current_details','covered':min(offset+50,len(ids)),'total':len(ids)}),flush=True)
        end=current_census(reader,first['closerIds']);last=roster()
        if last['closerIds']!=first['closerIds']:raise RuntimeError('closer_roster_changed')
        control=control_snapshot([r['id'] for r in end]);captured=now()
        rows,drift=assemble_rows(start,end,control['proofs'],meetings,deals,captured)
        classifier=hashlib.sha256(b''.join((Path(__file__).resolve().parents[2]/name).read_bytes() for name in ['update_field.py','lane2_roster.py'])).hexdigest()
        trace=reader.completed_reads
        raw={'collectorSourceFiles':source_hashes,'companyId':COMPANY,'organizationId':ORG,'fields':FIELDS,'definitions':definitions,'metadataCapturedAt':metadata_at,
            'metadataSource':metadata_source,'statuses':statuses,'closerIds':first['closerIds'],
            'closerRoster':[r for r in first['rows'] if r['provider_user_id'] in first['closerIds']],
            'databaseIdentity':control['identity'],'ownershipScanAt':control['scanAt'],'ownershipPins':control['pins'],
            'rows':rows,'dateUnresolvedLeadIds':control['dateUnresolvedLeadIds'],'httpTrace':trace,'httpAttempts':reader.trace,'closeMutationRequests':0,'databaseDataWrites':0,'historyRequests':0,
            'firstCallEvidence':True,'firstCallClassificationSha256':classifier,
            'population':{'startedAt':started,'capturedAt':captured,'startCount':len(start),'endCount':len(end),
                'evaluatedCount':len(rows),'maximumLeads':MAX_COHORT_LEADS,'complete':not any(drift.values()),**drift}}
        save(output/'raw.json',raw)
        save(output/'capture-summary.json',{'closers':8,'currentLeads':len(end),'evaluated':len(rows),'meetings':len(meetings),'deals':len(deals),**drift,'closeWrites':0,'sqlWrites':0,'historyRequests':0})
        print(json.dumps({'phase':'cohort_complete','leads':len(end),'evaluated':len(rows),'writes':0}),flush=True)
    finally:save(output/'http-trace.json',reader.trace)

if __name__=='__main__':
    p=argparse.ArgumentParser(description=__doc__);p.add_argument('--output',required=True);a=p.parse_args()
    os.umask(0o077);out=Path(a.output);out.mkdir(parents=True,mode=0o700,exist_ok=False)
    database=['STEELTRAP_NEON_URL'] if os.environ.get('STEELTRAP_DB_BACKEND')=='neon' else ['LAKEBASE_HOST','LAKEBASE_DATABASE','LAKEBASE_USER','LAKEBASE_PASSWORD']
    if not all(os.environ.get(k) for k in ['CLOSE_API_KEY',*database]):
        load_credentials()
    capture(out)
