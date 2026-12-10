"""Read-only Close date audit. Reuses existing clock classification and ownership evidence."""
import argparse
from datetime import datetime, timezone
import hashlib
import json
import os
from pathlib import Path
import runpy
import sys
import time

import psycopg
from psycopg.rows import dict_row
import requests

RELEASE = Path(__file__).resolve().parents[1]
WORKSPACE = Path('/Users/dellis2/Desktop/Repos/Stephen Close')
STEELTRAP = Path('/Users/dellis2/Desktop/Repos/SteelTrapAuditLog')
COMPANY = '88a28173-2a61-4cbb-92ea-f6b8be4592f3'
ORG = 'orga_Qwbx9tyUrl7Jdjurg9xJ8N6w1MN4PD2NQOgIhd8r7rC'
OWNER = 'cf_gOfS9pFwext58oberEegLyix8hZzeHrxhCZOVh3P3rd'
SINCE = 'cf_2tuoNM0K9ND9na49hMsj02KI7732MuKSiFX2thJuIgU'
BATCH = 'cf_IruzyS5PO4dZsOKGQSYb4r7PhOEpw1C82FN17ZlmkQy'
LEAD_FIELDS = ['id','organization_id','display_name','date_created','date_updated','status_id','status_label',
    'custom.'+OWNER,'custom.'+SINCE,'custom.'+BATCH,
    'custom.cf_LFdYEQ6bsgp49YjZzefypDmdVx8iwuakWDSLPLpVrBq',
    'custom.cf_JsJZIVh7QDcFQBXr4cTRBxf1AkREpLdsKiZB4AEJ8Xh',
    'custom.cf_aJlNlilQZIgLLuhcymNN8fiOzewnFxrbWjLZFPmsucO']
MEETING_FIELDS = ['id','organization_id','lead_id','status','starts_at','ends_at','source','title',
    'user_id','users','attendees','date_created','date_updated','provider_calendar_event_id',
    'provider_calendar_type','calendar_event_uids','is_recurring']


def now():
    return datetime.now(timezone.utc).isoformat()


def save(path, value):
    if path.exists():
        raise RuntimeError('existing_audit_evidence_must_not_be_overwritten')
    path.write_text(json.dumps(value, indent=2, default=str)+'\n')


def load_credentials():
    loader = runpy.run_path(str(RELEASE/'milestone0/collect_inventory.py'))['dotenv']
    for source in (WORKSPACE/'.env',STEELTRAP/'.env'):
        for key,value in loader(source).items():
            if key=='CLOSE_API_KEY' or key.startswith('LAKEBASE_'):
                os.environ[key]=value


class Reader:
    def __init__(self, output, phase, metadata_fields=()):
        self.session=requests.Session()
        self.session.auth=(os.environ['CLOSE_API_KEY'],'')
        self.output=output
        self.phase=phase
        self.trace=[]
        self.next_at=0
        self.metadata_fields=tuple(metadata_fields)

    def read(self,path,params=None,body=None):
        allowed=('/data/search/','/activity/meeting/','/opportunity/','/task/','/status/lead/','/status/opportunity/',
            '/custom_field/lead/'+OWNER+'/','/custom_field/lead/'+SINCE+'/') + tuple(
                '/custom_field/lead/'+field+'/' for field in self.metadata_fields)
        if path not in allowed or (body is not None and path!='/data/search/'):
            raise RuntimeError('audit_read_endpoint_denied')
        for attempt in range(7):
            time.sleep(max(0,self.next_at-time.monotonic()))
            self.next_at=time.monotonic()+0.3
            try:
                response=(self.session.post('https://api.close.com/api/v1'+path,json=body,timeout=45)
                    if body is not None else self.session.get('https://api.close.com/api/v1'+path,params=params,timeout=45))
            except requests.RequestException:
                if attempt==6: raise RuntimeError('close_read_network_failure') from None
                time.sleep(attempt+1)
                continue
            self.trace.append({'at':now(),'method':'POST_SEARCH' if body is not None else 'GET','path':path,
                'request_sha256':hashlib.sha256(json.dumps({'params':params,'body':body},sort_keys=True).encode()).hexdigest(),
                'status':response.status_code,'response_sha256':hashlib.sha256(response.content).hexdigest()})
            if response.status_code==429 or response.status_code>=500:
                time.sleep(min(30,max(1,float(response.headers.get('retry-after',2)))))
                continue
            if not response.ok:
                save(self.output/(self.phase+'-http-error.json'),{'status':response.status_code,'path':path,
                    'body':response.text[:1500]})
                raise RuntimeError('close_audit_http_'+str(response.status_code))
            result=response.json()
            if not isinstance(result,dict): raise RuntimeError('invalid_close_read')
            return result
        raise RuntimeError('close_read_retries_exhausted')

    def count(self,query):
        result=self.read('/data/search/',body={'query':query,'results_limit':0,'include_counts':True})
        total=result.get('count',{}).get('total')
        if not isinstance(total,int) or total<0: raise RuntimeError('native_count_unverified')
        return total


def query_scope(closers=None):
    condition=({'type':'reference','reference_type':'user','object_ids':closers} if closers is not None else {'type':'exists'})
    owner={'type':'field_condition','field':{'type':'custom_field','custom_field_id':OWNER},'condition':condition}
    if closers is not None: return {'type':'and','queries':[{'type':'object_type','object_type':'lead'},owner]}
    since={'type':'field_condition','field':{'type':'custom_field','custom_field_id':SINCE},'condition':{'type':'exists'}}
    return {'type':'and','queries':[{'type':'object_type','object_type':'lead'},{'type':'or','queries':[owner,since]}]}


# shortcut: duplicated in audit/collect_owned_since_full.py and read_qa_sample.py (separate image dirs); drop the Lakebase branch at cutover.
def database_target():
    """psycopg (conninfo, kwargs) for STEELTRAP_DB_BACKEND: lakebase (default) or neon (STEELTRAP_NEON_URL)."""
    backend = os.environ.get('STEELTRAP_DB_BACKEND') or 'lakebase'
    if backend == 'neon':
        url = os.environ.get('STEELTRAP_NEON_URL')
        if not url: raise RuntimeError('STEELTRAP_NEON_URL is required when STEELTRAP_DB_BACKEND=neon')
        return url, {}
    if backend != 'lakebase': raise RuntimeError('STEELTRAP_DB_BACKEND must be lakebase or neon')
    return '', dict(host=os.environ['LAKEBASE_HOST'], dbname=os.environ['LAKEBASE_DATABASE'],
        user=os.environ['LAKEBASE_USER'], password=os.environ['LAKEBASE_PASSWORD'],
        sslmode='verify-full', sslrootcert=os.environ.get('LAKEBASE_SSLROOTCERT') or requests.certs.where())


def connection():
    conninfo, target = database_target()
    return psycopg.connect(conninfo, **target,
        connect_timeout=20,row_factory=dict_row,
        options='-c default_transaction_read_only=on -c statement_timeout=30000')


def baseline(output,reader):
    with connection() as conn:
        conn.execute('set transaction isolation level repeatable read read only')
        conn.execute("select set_config('app.company_id',%s,true),set_config('app.close_organization_id',%s,true)",(COMPANY,ORG))
        identity=conn.execute("""select current_database() database,current_user runtime_role,
            current_setting('transaction_read_only') read_only,current_setting('transaction_isolation') isolation,
            transaction_timestamp() captured_at,txid_current_snapshot() source_snapshot""").fetchone()
        if identity['read_only']!='on': raise RuntimeError('read_only_database_required')
        roster=conn.execute("""select u.id::text company_user_id,u.display_name,u.status,u.sales_team_lane,
            a.provider_user_id from app.company_users u join app.company_user_provider_accounts a
            on a.company_id=u.company_id and a.company_user_id=u.id
            where u.company_id=%s and a.provider='close' and a.source_domain='crm' order by a.provider_user_id""",(COMPANY,)).fetchall()
        proofs=conn.execute("""with unfinished as (select distinct lead_id from app.close_owner_since_queue
            where company_id=%s and (completed_at is null or error_code is not null))
            select o.lead_id,o.owner_id,o.event_id,o.since_at,o.verified_at,o.updated_at,
            (u.lead_id is not null) ownership_unfinished from app.close_owner_since_current o
            left join unfinished u on u.lead_id=o.lead_id where o.company_id=%s order by o.lead_id""",(COMPANY,COMPANY)).fetchall()
        scan=conn.execute('select scanned_through from app.close_owner_since_scan where company_id=%s',(COMPANY,)).fetchall()
        pins=conn.execute('select lead_id,owner_event_id,first_call_activity_id from crm_release.owned_since_pin where company_id=%s and organization_id=%s',(COMPANY,ORG)).fetchall()
        serving_schema=conn.execute("""select table_schema,column_name from information_schema.columns
            where table_name='leads_pipeline_current' and table_schema in ('serving','app') order by table_schema,ordinal_position""").fetchall()
    save(output/'steeltrap-current-ownership.json',{'identity':identity,'proofs':proofs,'scan':scan,'pins':pins,
        'serving_schema':serving_schema})
    closers=[r['provider_user_id'] for r in roster if r['status']=='active' and r['sales_team_lane']==1]
    if not closers or len(closers)!=len(set(closers)): raise RuntimeError('active_closer_roster_unverified')
    fields={name:reader.read('/custom_field/lead/'+field+'/') for name,field in [('owner',OWNER),('since',SINCE)]}
    for name,field in fields.items():
        if field.get('organization_id')!=ORG or field.get('type')!=('user' if name=='owner' else 'datetime'):
            raise RuntimeError('close_field_contract_changed')
    counts={'all_org_leads':reader.count({'type':'object_type','object_type':'lead'}),
        'owner_or_since_populated':reader.count(query_scope()),'active_closer_owned':reader.count(query_scope(closers))}
    statuses={kind:reader.read('/status/'+kind+'/') for kind in ['lead','opportunity']}
    prior=STEELTRAP/'output/close-owner-since-readonly-20261020'
    manifest=json.loads((prior/'manifest.json').read_text())
    evidence=prior/'ownership-evidence.json'
    prior_hash=hashlib.sha256(evidence.read_bytes()).hexdigest()
    if prior_hash!=manifest['files']['ownership-evidence.json']: raise RuntimeError('prior_ownership_evidence_hash_changed')
    save(output/'baseline.json',{'started_at':now(),'companyId':COMPANY,'organizationId':ORG,'roster':roster,'closerIds':closers,
        'counts':counts,'definitions':fields,'statuses':statuses,'prior_ownership_evidence':str(evidence),
        'prior_ownership_evidence_sha256':prior_hash,'prior_backfill_summary':json.loads((STEELTRAP/'output/close-owner-since-backfill-20261020/summary.json').read_text()),
        'ownership_control_rows':len(proofs),'read_only':True,'mutation_requests':0,'history_requests':0})
    print(json.dumps({'phase':'baseline','counts':counts,'ownership_control_rows':len(proofs),'closers':len(closers),'production_writes':0}),flush=True)


def moment(field,lower,upper=None):
    condition={'type':'moment_range','on_or_after':{'type':'fixed_utc','value':lower}}
    if upper is not None: condition['before']={'type':'fixed_utc','value':upper}
    return {'type':'field_condition','field':{'type':'regular_field','object_type':'lead','field_name':field},'condition':condition}


def search_rows(reader,query,fields):
    cursor=None
    seen=set()
    for page in range(50):
        payload={'query':query,'_fields':{'lead':fields},'_limit':200,
            'sort':[{'direction':'asc','field':{'type':'regular_field','object_type':'lead','field_name':'date_created'}}]}
        if cursor is not None: payload['cursor']=cursor
        result=reader.read('/data/search/',body=payload)
        if not isinstance(result.get('data'),list) or 'cursor' not in result:
            raise RuntimeError('search_completeness_unverified')
        for row in result['data']:
            if row.get('organization_id')!=ORG or not str(row.get('id','')).startswith('lead_'):
                raise RuntimeError('foreign_lead_source')
            yield row
        cursor=result['cursor']
        if cursor is None: return
        if not result['data'] or cursor in seen: raise RuntimeError('search_cursor_did_not_advance')
        seen.add(cursor)
    raise RuntimeError('search_partition_exceeded_page_limit')


def inventory(output,reader):
    baseline_data=json.loads((output/'baseline.json').read_text())
    started=now()
    cutoff=baseline_data['started_at']
    upper=int(datetime.fromisoformat(cutoff).timestamp()*1000)+1
    partitions=[]
    rows={}
    def stamp(ms): return datetime.fromtimestamp(ms/1000,timezone.utc).isoformat(timespec='milliseconds')
    partial=output/'leads.partial.jsonl'
    if partial.exists() or (output/'leads.jsonl').exists(): raise RuntimeError('inventory_already_started')
    with partial.open('x') as handle:
        def visit(lower,high):
            query={'type':'and','queries':[query_scope(),moment('date_created',stamp(lower),stamp(high))]}
            count=reader.count(query)
            if count>8000:
                if high-lower<2: raise RuntimeError('unpartitionable_close_inventory')
                middle=(lower+high)//2
                visit(lower,middle)
                visit(middle,high)
                return
            actual=0
            for row in search_rows(reader,query,LEAD_FIELDS) if count else []:
                if row['id'] in rows: raise RuntimeError('duplicate_census_lead')
                row['_audit_observed_at']=now()
                rows[row['id']]=True
                actual+=1
                handle.write(json.dumps(row,separators=(',',':'))+'\n')
                if len(rows)%5000==0:
                    handle.flush()
                    print(json.dumps({'phase':'inventory','captured_leads':len(rows)}),flush=True)
            partitions.append({'created_on_or_after':stamp(lower),'created_before':stamp(high),'count_before':count,'captured':actual})
        visit(0,upper)
    partial.rename(output/'leads.jsonl')
    summary={'started_at':started,'finished_at':now(),'created_before':stamp(upper),'captured':len(rows),
        'partitions':partitions,'count_mismatch_partitions':sum(p['count_before']!=p['captured'] for p in partitions),
        'native_scope':'Any current Lead Owner or Current Owner Since value; all other records counted separately',
        'production_writes':0,'history_requests':0}
    save(output/'inventory.json',summary)
    print(json.dumps({'phase':'inventory_complete','captured':len(rows),'partitions':len(partitions),'count_mismatch_partitions':summary['count_mismatch_partitions']}),flush=True)


def pages(reader,path,lead_ids,fields):
    rows=[]
    seen=set()
    for page in range(500):
        result=reader.read(path,params={'lead_id':','.join(lead_ids),'_fields':','.join(fields),'_limit':100,'_skip':len(rows)})
        if not isinstance(result.get('data'),list) or type(result.get('has_more')) is not bool:
            raise RuntimeError('activity_pagination_incomplete')
        for row in result['data']:
            if row.get('organization_id')!=ORG or row.get('lead_id') not in lead_ids or row.get('id') in seen:
                raise RuntimeError('activity_scope_or_identity_mismatch')
            seen.add(row['id'])
        rows.extend(result['data'])
        if not result['has_more']: return rows
        if not result['data']: raise RuntimeError('empty_continued_activity_page')
    raise RuntimeError('activity_page_limit')


def deal_search(reader,lead_ids):
    query={'type':'and','queries':[{'type':'object_type','object_type':'lead'},
        {'type':'or','queries':[{'type':'id','value':identity} for identity in lead_ids]}]}
    found=set()
    deals=[]
    for lead in search_rows(reader,query,['id','organization_id','opportunities']):
        if lead['id'] not in lead_ids or lead['id'] in found or not isinstance(lead.get('opportunities'),list):
            raise RuntimeError('embedded_deal_scope_or_completeness_unverified')
        found.add(lead['id'])
        for deal in lead['opportunities']:
            if deal.get('lead_id',lead['id'])!=lead['id'] or deal.get('organization_id',ORG)!=ORG:
                raise RuntimeError('foreign_embedded_deal')
            selected={key:deal.get(key) for key in ['id','user_id','pipeline_id','status_id','status_type','date_updated']}
            selected.update({'lead_id':lead['id'],'organization_id':ORG,'audit_source':'native_lead_embedded_opportunity'})
            deals.append(selected)
    if found!=set(lead_ids): raise RuntimeError('native_deal_lead_batch_incomplete')
    return deals


def opportunity_inventory(output,reader):
    data=json.loads((output/'baseline.json').read_text())
    ids=sorted(row['id'] for row in (json.loads(line) for line in (output/'leads.jsonl').read_text().splitlines())
        if row.get('custom.'+OWNER) in set(data['closerIds']))
    count=0
    seen=set()
    with (output/'native-opportunities.jsonl').open('x') as handle:
        for offset in range(0,len(ids),100):
            for deal in deal_search(reader,ids[offset:offset+100]):
                if deal['id'] in seen: raise RuntimeError('duplicate_native_deal')
                seen.add(deal['id'])
                count+=1
                handle.write(json.dumps(deal,separators=(',',':'))+'\n')
            handle.flush()
            if offset%1000==0: print(json.dumps({'phase':'opportunities','covered_leads':min(offset+100,len(ids)),'deals':count}),flush=True)
    save(output/'opportunity-coverage.json',{'captured_at':now(),'lead_ids':ids,'deals':count,'complete':True,
        'source':'Complete native opportunities arrays from exact-ID lead searches',
        'supersedes':'Initial bulk /opportunity/ reads treated a comma list as a single lead ID; their empty responses are not completeness evidence.'})
    print(json.dumps({'phase':'opportunities_complete','covered_leads':len(ids),'deals':count}),flush=True)


def details(output,reader,extra=False,closing=False):
    data=json.loads((output/'baseline.json').read_text())
    closers=set(data['closerIds'])
    leads=[json.loads(line) for line in (output/'leads.jsonl').read_text().splitlines()]
    lead_map={row['id']:row for row in leads}
    prefix=''
    if extra:
        changes=json.loads((output/('close-reconciled.json' if closing else 'close-changed-during-audit.json')).read_text())['rows']
        lead_map.update({row['id']:row for row in changes})
        changed_ids={row['id'] for row in changes}
        prefix='closing-' if closing else 'extra-'
    else: changed_ids=set(lead_map)
    ids=sorted(row['id'] for row in lead_map.values() if row['id'] in changed_ids and row.get('custom.'+OWNER) in closers)
    sys.path.insert(0,str(RELEASE.parent))
    from update_field import classify_meeting
    classifier_hash=hashlib.sha256(b''.join((RELEASE.parent/name).read_bytes() for name in ['update_field.py','lane2_roster.py'])).hexdigest()
    counts={'meetings':0,'opportunities':0}
    coverage=[]
    paths={kind:output/(prefix+kind+'.partial.jsonl') for kind in counts}
    if any(path.exists() or (output/(prefix+kind+'.jsonl')).exists() for kind,path in paths.items()):
        raise RuntimeError('detail_collection_already_started')
    with paths['meetings'].open('x') as meetings_out,paths['opportunities'].open('x') as deals_out:
        for offset in range(0,len(ids),50):
            batch=ids[offset:offset+50]
            captured=now()
            meetings=pages(reader,'/activity/meeting/',batch,MEETING_FIELDS)
            deals=deal_search(reader,batch)
            for meeting in meetings:
                meeting['attendees']=[{key:attendee.get(key) for key in ['user_id','is_organizer','status']}
                    for attendee in (meeting.get('attendees') or []) if attendee.get('user_id')]
                meeting['salesCallTier']=classify_meeting(meeting)[0]
                meetings_out.write(json.dumps(meeting,separators=(',',':'))+'\n')
            for deal in deals: deals_out.write(json.dumps(deal,separators=(',',':'))+'\n')
            counts['meetings']+=len(meetings)
            counts['opportunities']+=len(deals)
            coverage.append({'lead_ids':batch,'started_at':captured,'finished_at':now(),'meetings_complete':True,
                'deals_complete':True,'meetings':len(meetings),'opportunities':len(deals)})
            if offset%500==0:
                print(json.dumps({'phase':'details','covered_leads':min(offset+50,len(ids)),**counts}),flush=True)
            meetings_out.flush()
            deals_out.flush()
    for kind,path in paths.items(): path.rename(output/(prefix+kind+'.jsonl'))
    save(output/(prefix+'details-coverage.json'),{'finished_at':now(),'lead_ids':ids,'coverage':coverage,'counts':counts,
        'classification_sha256':classifier_hash,'production_writes':0,'history_requests':0})
    print(json.dumps({'phase':'details_complete','covered_leads':len(ids),**counts}),flush=True)


def final_refresh(output,reader):
    initial=json.loads((output/'inventory.json').read_text())
    query={'type':'and','queries':[{'type':'object_type','object_type':'lead'},
        moment('date_created','1970-01-01T00:00:00Z',initial['created_before']),
        moment('date_updated',initial['started_at'])]}
    count=reader.count(query)
    if count>8000: raise RuntimeError('large_audit_delta_requires_partitioned_review')
    delta=[]
    for row in search_rows(reader,query,LEAD_FIELDS) if count else []:
        row['_audit_observed_at']=now()
        delta.append(row)
    save(output/'close-changed-during-audit.json',{'started_at':initial['started_at'],'finished_at':now(),
        'count_before':count,'rows':delta,'count_after':reader.count(query),
        'final_owner_or_since_count':reader.count({'type':'and','queries':[query_scope(),
            moment('date_created','1970-01-01T00:00:00Z',initial['created_before'])]}),
        'final_closer_count':reader.count({'type':'and','queries':[query_scope(json.loads((output/'baseline.json').read_text())['closerIds']),
            moment('date_created','1970-01-01T00:00:00Z',initial['created_before'])]})})
    with connection() as conn:
        conn.execute('set transaction isolation level repeatable read read only')
        conn.execute("select set_config('app.company_id',%s,true),set_config('app.close_organization_id',%s,true)",(COMPANY,ORG))
        prior=json.loads((output/'steeltrap-current-ownership.json').read_text())
        changed=conn.execute("""select lead_id,owner_id,event_id,since_at,verified_at,updated_at
            from app.close_owner_since_current where company_id=%s and updated_at>=%s order by lead_id""",
            (COMPANY,prior['identity']['captured_at'])).fetchall()
        pending=conn.execute("""select distinct lead_id from app.close_owner_since_queue where company_id=%s
            and (completed_at is null or error_code is not null)""",(COMPANY,)).fetchall()
        scan=conn.execute('select scanned_through from app.close_owner_since_scan where company_id=%s',(COMPANY,)).fetchall()
        serving_error=None
        try:
            with conn.transaction():
                serving=conn.execute("""select lead_id,owner_id,generated_at,source_refs->'ownerTransferAge' as ownership,
                    source_watermark_end_at from serving.leads_pipeline_current where company_id=%s
                    and source_refs ? 'ownerTransferAge' order by lead_id""",(COMPANY,)).fetchall()
        except (psycopg.errors.InsufficientPrivilege,psycopg.errors.QueryCanceled):
            serving=[]
            serving_error='serving_supplement_unavailable_under_existing_reader'
    save(output/'steeltrap-final-supplement.json',{'captured_at':now(),'ownership_changes':changed,
        'unfinished_leads':pending,'scan':scan,'serving_ownership':serving,'serving_error':serving_error,'read_only':True,'ledger_queries':0})
    print(json.dumps({'phase':'final_refresh','changed_close_leads':len(delta),'changed_ownership_controls':len(changed),
        'steeltrap_serving_rows':len(serving),'production_writes':0}),flush=True)


def reconcile(output,reader):
    inventory_data=json.loads((output/'inventory.json').read_text())
    baseline_data=json.loads((output/'baseline.json').read_text())
    original={row['id']:row for row in (json.loads(line) for line in (output/'leads.jsonl').read_text().splitlines())}
    scope=moment('date_created','1970-01-01T00:00:00Z',inventory_data['created_before'])
    query={'type':'and','queries':[{'type':'object_type','object_type':'lead'},scope,
        moment('date_updated',inventory_data['started_at'])]}
    attempts=[]
    for attempt in range(3):
        expected=reader.count(query)
        if expected>8000: raise RuntimeError('audit_delta_too_large')
        rows=list(search_rows(reader,query,LEAD_FIELDS)) if expected else []
        merged=dict(original)
        merged.update({row['id']:row for row in rows})
        scoped={identity:row for identity,row in merged.items() if row.get('custom.'+OWNER) is not None or row.get('custom.'+SINCE) is not None}
        native=reader.count({'type':'and','queries':[query_scope(),scope]})
        native_closers=reader.count({'type':'and','queries':[query_scope(baseline_data['closerIds']),scope]})
        actual_closers=sum(row.get('custom.'+OWNER) in set(baseline_data['closerIds']) for row in scoped.values())
        attempts.append({'attempt':attempt+1,'delta_count_before':expected,'delta_rows':len(rows),
            'captured_census':len(scoped),'native_census':native,'captured_closers':actual_closers,'native_closers':native_closers})
        if native==len(scoped) and native_closers==actual_closers: break
    if native!=len(scoped) or native_closers!=actual_closers:
        save(output/'reconciliation-gap.json',{'attempts':attempts})
        raise RuntimeError('full_census_reconciliation_gap')
    save(output/'close-reconciled.json',{'started_at':inventory_data['started_at'],'finished_at':now(),'rows':rows,
        'attempts':attempts,'final_owner_or_since_count':native,'final_closer_count':native_closers,
        'all_leads_created_before_cutoff':reader.count({'type':'and','queries':[{'type':'object_type','object_type':'lead'},scope]})})
    print(json.dumps({'phase':'reconciled','census':native,'closers':native_closers,'attempts':len(attempts)}),flush=True)


def membership(output,reader):
    inventory_data=json.loads((output/'inventory.json').read_text())
    baseline_data=json.loads((output/'baseline.json').read_text())
    upper=inventory_data['created_before']
    scope=moment('date_created','1970-01-01T00:00:00Z',upper)
    original={row['id']:row for row in (json.loads(line) for line in (output/'leads.jsonl').read_text().splitlines())}
    delta_query={'type':'and','queries':[{'type':'object_type','object_type':'lead'},scope,
        moment('date_updated',inventory_data['started_at'])]}
    delta=list(search_rows(reader,delta_query,LEAD_FIELDS))
    merged=dict(original)
    changes={row['id']:row for row in delta}
    merged.update(changes)
    def scoped_rows():return {key:row for key,row in merged.items() if row.get('custom.'+OWNER) is not None or row.get('custom.'+SINCE) is not None}
    repairs=[]
    def owner_condition(ids,negate=False):
        return {'type':'field_condition','negate':negate,'field':{'type':'custom_field','custom_field_id':OWNER},
            'condition':{'type':'reference','reference_type':'user','object_ids':ids}}
    def query_for(condition):return {'type':'and','queries':[query_scope(),scope,condition]}
    def fetch_partitioned(condition):
        found=[]
        def visit(low,high):
            lo=datetime.fromtimestamp(low/1000,timezone.utc).isoformat(timespec='milliseconds')
            hi=datetime.fromtimestamp(high/1000,timezone.utc).isoformat(timespec='milliseconds')
            query={'type':'and','queries':[query_scope(),condition,moment('date_created',lo,hi)]}
            count=reader.count(query)
            if count>8000:
                mid=(low+high)//2
                if mid==low:raise RuntimeError('unpartitionable_membership_group')
                visit(low,mid);visit(mid,high)
            elif count:found.extend(search_rows(reader,query,LEAD_FIELDS))
        visit(0,int(datetime.fromisoformat(upper).timestamp()*1000))
        return found
    def repair(ids,condition,known_ids):
        native_rows=fetch_partitioned(condition)
        native_ids={row['id'] for row in native_rows}
        removed=known_ids-native_ids
        for row in native_rows:merged[row['id']]=row;changes[row['id']]=row
        if removed:
            lookup={'type':'and','queries':[{'type':'object_type','object_type':'lead'},
                {'type':'or','queries':[{'type':'id','value':identity} for identity in sorted(removed)]}]}
            returned=list(search_rows(reader,lookup,LEAD_FIELDS))
            for row in returned:merged[row['id']]=row;changes[row['id']]=row
            if {row['id'] for row in returned}!=removed:raise RuntimeError('deleted_membership_requires_review')
        repairs.append({'owners':ids,'native_rows':len(native_rows),'added':sorted(native_ids-known_ids),'departed':sorted(removed)})
    owners=sorted({row.get('custom.'+OWNER) for row in scoped_rows().values() if isinstance(row.get('custom.'+OWNER),str)})
    residual=owner_condition(owners,True)
    residual_known={key for key,row in scoped_rows().items() if row.get('custom.'+OWNER) not in owners}
    if reader.count(query_for(residual))!=len(residual_known):repair(['unowned_or_unknown'],residual,residual_known)
    def locate(ids):
        condition=owner_condition(ids)
        known={key for key,row in scoped_rows().items() if row.get('custom.'+OWNER) in ids}
        if reader.count(query_for(condition))==len(known):return
        if len(ids)==1:repair(ids,condition,known);return
        middle=len(ids)//2
        locate(ids[:middle]);locate(ids[middle:])
    locate(owners)
    scoped=scoped_rows()
    native=reader.count({'type':'and','queries':[query_scope(),scope]})
    native_closers=reader.count({'type':'and','queries':[query_scope(baseline_data['closerIds']),scope]})
    actual_closers=sum(row.get('custom.'+OWNER) in set(baseline_data['closerIds']) for row in scoped.values())
    if native!=len(scoped) or native_closers!=actual_closers:
        save(output/'membership-gap.json',{'repairs':repairs,'native':native,'captured':len(scoped),
            'native_closers':native_closers,'captured_closers':actual_closers,'changed_rows':list(changes.values())})
        raise RuntimeError('native_membership_not_reconciled')
    save(output/'close-reconciled.json',{'started_at':inventory_data['started_at'],'finished_at':now(),
        'rows':list(changes.values()),'membership_repairs':repairs,'final_owner_or_since_count':native,
        'final_closer_count':native_closers,'all_leads_created_before_cutoff':reader.count({'type':'and','queries':[{'type':'object_type','object_type':'lead'},scope]})})
    print(json.dumps({'phase':'membership_reconciled','census':native,'closers':native_closers,'membership_groups_refreshed':len(repairs)}),flush=True)


def main():
    parser=argparse.ArgumentParser()
    parser.add_argument('--output',required=True)
    parser.add_argument('--phase',choices=['baseline','inventory','details','opportunities','final','extra','reconcile','membership','closing-details'],required=True)
    args=parser.parse_args()
    os.umask(0o077)
    load_credentials()
    output=Path(args.output)
    if args.phase=='baseline': output.mkdir(mode=0o700,parents=True,exist_ok=False)
    elif not (output/'baseline.json').is_file(): raise RuntimeError('existing_audit_baseline_required')
    reader=Reader(output,args.phase)
    try:
        if args.phase in ('extra','closing-details'): details(output,reader,extra=True,closing=args.phase=='closing-details')
        else: {'baseline':baseline,'inventory':inventory,'details':details,'opportunities':opportunity_inventory,'final':final_refresh,'reconcile':reconcile,'membership':membership}[args.phase](output,reader)
    finally:
        save(output/(args.phase+'-http-trace.json'),reader.trace)


if __name__=='__main__': main()
