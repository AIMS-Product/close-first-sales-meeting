"""Targeted read-only SteelTrap history queries for the exact unresolved 856-lead scope."""
import argparse
import hashlib
import json
from pathlib import Path
import re
import subprocess
import time


def save(path,value):
    with path.open('x') as handle:json.dump(value,handle,indent=2);handle.write('\n')


def api(method,path,request=None):
    args=['databricks','api',method,path,'-p','steeltrap','-o','json']
    if request is not None:args+=['--json','@'+str(request)]
    result=subprocess.run(args,capture_output=True,text=True,timeout=60)
    if result.returncode:raise RuntimeError('existing_databricks_profile_request_failed: '+result.stderr[-700:])
    return json.loads(result.stdout)


def execute(out,name,statement,parameters):
    if not re.match(r'^\s*(SELECT|WITH)\b',statement,re.I) or ';' in statement:raise RuntimeError('select_only_required')
    if re.search(r'\b(insert|update|delete|merge|truncate|create|alter|drop|optimize|vacuum|restore|grant|revoke|call)\b',statement,re.I):raise RuntimeError('mutating_sql_denied')
    query=out/(name+'.sql');query.write_text(statement)
    request=out/(name+'-request.json');save(request,{'warehouse_id':'dbc96814fa92bd91','statement':statement,'parameters':parameters,'wait_timeout':'10s','on_wait_timeout':'CONTINUE','disposition':'INLINE','format':'JSON_ARRAY'})
    response=api('post','/api/2.0/sql/statements',request);identity=response['statement_id'];save(out/(name+'-submitted.json'),response)
    for index in range(150):
        if response.get('status',{}).get('state') not in ['PENDING','RUNNING']:break
        time.sleep(2);response=api('get','/api/2.0/sql/statements/'+identity)
        if index%10==0:print(json.dumps({'query':name,'statementId':identity,'status':response.get('status',{}).get('state')}),flush=True)
    save(out/(name+'-response.json'),response)
    if response.get('status',{}).get('state')!='SUCCEEDED':raise RuntimeError('read_only_history_query_failed: '+str(response.get('status')))
    columns=[x['name'] for x in response['manifest']['schema']['columns']];arrays=list(response.get('result',{}).get('data_array',[]))
    for index in range(1,int(response['manifest'].get('total_chunk_count',1))):
        chunk=api('get',f'/api/2.0/sql/statements/{identity}/result/chunks/{index}')
        save(out/(name+f'-chunk-{index}.json'),chunk);arrays+=chunk.get('data_array',chunk.get('result',{}).get('data_array',[]))
    if len(arrays)!=int(response['manifest']['total_row_count']) or response['manifest'].get('truncated'):raise RuntimeError('history_result_incomplete')
    rows=[dict(zip(columns,array)) for array in arrays]
    save(out/(name+'-rows.json'),{'statementId':identity,'sqlSha256':hashlib.sha256(statement.encode()).hexdigest(),'rows':rows,'complete':True,'productionWrites':0})
    print(json.dumps({'query':name,'rows':len(rows),'statementId':identity,'productionWrites':0}),flush=True)


def build(out):
    scope=json.loads((out/'scope.json').read_text());ids=scope['leadIds'];assert len(ids)==856 and all(re.fullmatch(r'lead_\w+',x) for x in ids)
    pin=json.loads((out/'pin-poll1.json').read_text());version=int(pin['result']['data_array'][0][0]);assert version==11739
    company='88a28173-2a61-4cbb-92ea-f6b8be4592f3';field='cf_gOfS9pFwext58oberEegLyix8hZzeHrxhCZOVh3P3rd'
    parameters=[{'name':'lead_ids','value':json.dumps(ids),'type':'STRING'},{'name':'company','value':company,'type':'STRING'}]
    ref=f'steeltrap_staging.silver_core.crm_event_ledger_by_company VERSION AS OF {version}'
    owner=lambda column: f"coalesce(get_json_object({column}, '$[\"custom.{field}\"]'),get_json_object({column}, '$.custom.{field}'),get_json_object({column}, '$.{field}'),get_json_object({column}, '$.raw_current_payload.custom.{field}'))"
    base=f"""WITH target AS (SELECT explode(from_json(:lead_ids,'ARRAY<STRING>')) AS lead_id), base AS (
SELECT l.id,l.provider_object_id AS lead_id,l.canonical_subject_id,l.provider_event_id,l.provider_org_id,
 l.canonical_event_type,l.provider_event_type,l.event_time,l.source_created_at,l.source_updated_at,l.observed_at,l.created_at,
 coalesce(l.source_updated_at,l.source_created_at,l.event_time) AS source_at,
 l.ingress_method,l.ingress_mode,l.history_capability,l.event_evidence_type,l.source_changed_fields,
 l.payload_hash,l.this_hash,l.prev_hash,l.hash_input_json,
 {owner('l.provider_data')} AS payload_owner,{owner('l.provider_previous_data')} AS previous_owner,
 coalesce(get_json_object(l.source_diff,'$[\"custom.{field}\"]'),get_json_object(l.source_diff,'$.{field}')) AS owner_diff,
 get_json_object(l.provider_data,'$.date_created') AS lead_created_at,
 get_json_object(l.provider_data,'$.id') AS payload_id
FROM {ref} l JOIN target ON l.canonical_subject_id=concat('close:lead:',target.lead_id)
WHERE l.company_id=:company AND l.source_domain='crm' AND l.provider='close' AND l.provider_object_type='lead'
), parsed AS (
SELECT *,get_json_object(owner_diff,'$.old') AS diff_old,get_json_object(owner_diff,'$.new') AS diff_new,
 coalesce(array_contains(json_object_keys(owner_diff),'old'),false) AS has_diff_old,
 coalesce(array_contains(json_object_keys(owner_diff),'new'),false) AS has_diff_new,
 coalesce(array_contains(source_changed_fields,'custom.{field}'),false) OR coalesce(array_contains(source_changed_fields,'{field}'),false) OR owner_diff IS NOT NULL AS owner_field_change
FROM base
)"""
    # Inspect all current owner observations as well as true transitions; return a bounded,
    # per-lead event timeline of ownership evidence rather than whole payload histories.
    query=base+""", ordered AS (
SELECT *,CASE WHEN has_diff_new THEN diff_new ELSE payload_owner END AS observed_owner,
 CASE WHEN canonical_event_type='crm.subject.created' THEN NULL WHEN has_diff_old THEN diff_old ELSE previous_owner END AS old_owner,
 CASE WHEN canonical_event_type='crm.subject.created' THEN true ELSE owner_field_change END AS assignment_signal
FROM parsed
), timeline AS (
SELECT *,row_number() OVER(PARTITION BY lead_id ORDER BY source_at,observed_at,id) AS first_rn,
 row_number() OVER(PARTITION BY lead_id ORDER BY source_at DESC,observed_at DESC,id DESC) AS last_rn,
 row_number() OVER(PARTITION BY lead_id ORDER BY CASE WHEN observed_owner IS NOT NULL THEN source_at END ASC NULLS LAST,observed_at,id) AS first_owner_rn,
 row_number() OVER(PARTITION BY lead_id ORDER BY CASE WHEN observed_owner IS NOT NULL THEN source_at END DESC NULLS LAST,observed_at DESC,id DESC) AS last_owner_rn
FROM ordered
)
SELECT lead_id,id,provider_event_id,provider_org_id,canonical_event_type,provider_event_type,
 cast(source_at AS STRING) source_at,cast(event_time AS STRING) event_time,cast(source_created_at AS STRING) source_created_at,
 cast(source_updated_at AS STRING) source_updated_at,cast(observed_at AS STRING) observed_at,cast(created_at AS STRING) ledger_created_at,
 payload_owner,previous_owner,diff_old,diff_new,has_diff_old,has_diff_new,owner_field_change,observed_owner,old_owner,assignment_signal,
 ingress_method,ingress_mode,history_capability,event_evidence_type,source_changed_fields,lead_created_at,payload_id,
 payload_hash,this_hash,prev_hash,CASE WHEN hash_input_json IS NULL THEN NULL ELSE sha2(hash_input_json,256)=this_hash END AS row_hash_valid,
 first_rn,last_rn,first_owner_rn,last_owner_rn
FROM timeline WHERE first_rn=1 OR last_rn=1 OR first_owner_rn=1 OR last_owner_rn=1 OR assignment_signal OR owner_field_change
ORDER BY lead_id,source_at,id"""
    coverage=base+"""
SELECT lead_id,count(*) AS lead_events,min(cast(source_at AS STRING)) first_source_at,max(cast(source_at AS STRING)) last_source_at,
 min(cast(observed_at AS STRING)) first_observed_at,max(cast(observed_at AS STRING)) last_observed_at,
 count_if(payload_owner IS NOT NULL OR has_diff_new) owner_observations,
 count_if(owner_field_change) owner_change_signals,count_if(canonical_event_type='crm.subject.created') created_events,
 sort_array(collect_set(canonical_event_type)) canonical_types,sort_array(collect_set(history_capability)) history_capabilities,
 sort_array(collect_set(ingress_method)) ingress_methods,
 count_if(hash_input_json IS NOT NULL AND NOT(sha2(hash_input_json,256)<=>this_hash)) invalid_row_hashes
FROM parsed GROUP BY lead_id ORDER BY lead_id"""
    bounds=f"""SELECT ingress_method,ingress_mode,history_capability,event_evidence_type,
 count(*) AS lead_events,min(cast(event_time AS STRING)) first_event_time,max(cast(event_time AS STRING)) last_event_time,
 min(cast(source_created_at AS STRING)) first_provider_created_at,min(cast(source_updated_at AS STRING)) first_provider_updated_at,
 min(cast(observed_at AS STRING)) first_observed_at,min(cast(created_at AS STRING)) first_ledger_created_at
FROM {ref}
WHERE company_id=:company AND source_domain='crm' AND provider='close' AND provider_object_type='lead'
GROUP BY ingress_method,ingress_mode,history_capability,event_evidence_type
ORDER BY first_event_time"""
    owner_states=base+"""
SELECT lead_id,sort_array(collect_set(payload_owner)) AS all_payload_owners,
 sort_array(collect_set(CASE WHEN has_diff_new THEN diff_new ELSE payload_owner END)) AS all_observed_owners,
 count_if(payload_owner IS NULL AND NOT has_diff_new) AS owner_observation_missing,
 count(*) AS event_rows FROM parsed GROUP BY lead_id ORDER BY lead_id"""
    return parameters,{'timeline':query,'coverage':coverage,'history-bounds':bounds,'owner-states':owner_states}


if __name__=='__main__':
    parser=argparse.ArgumentParser(description=__doc__);parser.add_argument('--output',required=True);parser.add_argument('--query',choices=['timeline','coverage','history-bounds','owner-states'],required=True);args=parser.parse_args()
    out=Path(args.output);params,queries=build(out);execute(out,args.query,queries[args.query],params)
