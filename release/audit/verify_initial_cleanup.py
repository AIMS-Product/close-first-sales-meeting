"""Independent saved-cohort checks plus bounded native deal/task parity reads."""
import argparse
from collections import Counter
from datetime import datetime, timedelta
import json
from pathlib import Path
from zoneinfo import ZoneInfo

from collect_owned_since_full import Reader, ORG, load_credentials, now, save


def instant(value):
    return datetime.fromisoformat(value.replace('Z', '+00:00'))


def main(root, native):
    summary=json.loads((root/'preview-summary.json').read_text())
    rows=json.loads((root/'screening.json').read_text())
    pilot=json.loads((root/'bounded-preview.json').read_text())['rows']
    final=json.loads((root/'leads-final.json').read_text())
    proof=json.loads((root/'ownership-final.json').read_text())
    tasks=json.loads((root/'tasks-final.json').read_text())
    leads={row['id']:row for row in final['rows']}
    proofs={row['lead_id']:row for row in proof['proofs']}
    checks=[]
    def checked(name, condition):
        if not condition: raise RuntimeError(name)
        checks.append(name)
    checked('unique native closer coverage and counts',len(rows)==len(leads)==final['native_count_before']==final['native_count_after']==summary['evaluated'])
    checked('exclusive disposition totals',dict(Counter(row['disposition'] for row in rows))==summary['dispositions'])
    checked('zero activation and provider or ledger writes',summary['productionActivation'] is False and summary['productionWrites']==summary['ledgerMutations']==0)
    checked('bounded examples only',len(pilot)<=5 and len({row['leadId'] for row in pilot})==len(pilot))
    as_of=instant(summary['asOf'])
    candidates=[row for row in rows if row['disposition']=='screened_candidate']
    for row in candidates:
        clock=row['cleanupClock']
        assert row['assignmentVerified'] and not row['blockedReasons'] and not row['heldReasons']
        assert proofs[row['leadId']]['owner_id']==row['ownerId']
        assert instant(clock['anchor'])+timedelta(days=30)==instant(clock['releaseAt'])<=as_of
        if clock['basis']=='verified_first_call':
            assert row['firstCallClock']['state']=='verified' and clock['anchor']==row['firstCallClock']['scheduledAt']
        else:
            assert clock['basis']=='continuous_ownership_no_first_booking'
            assert row['firstCallClock']['state']=='awaiting_first_booking'
            assert instant(clock['anchor'])==instant(row['genuineAssignedAt'])
        assert len(row['proposedChanges'])==3 and row['executable'] is False
        assert not row['futureTasks']
        target=next(deal for deal in row['nativeDeals'] if deal['id']==row['targetDealId'])
        assert target['user_id']==row['ownerId'] and target['status_type'] in ('active','lost')
        assert all(deal['status_type']!='won' for deal in row['nativeDeals'])
        assert all(deal['id']==target['id'] or deal['status_type']!='active' for deal in row['nativeDeals'])
        assert row['originalCloserCapture']['originalCloserId']==row['ownerId']
        assert row['originalCloserCapture']['bookingExcludedCloserIds']==[row['ownerId']]
        for change in row['proposedChanges']:
            assert change['kind']=='lead' or change['id']==target['id']
        batch_change=row['proposedChanges'][0]
        batch_field=next(iter(batch_change['after']))
        assert batch_change['before'][batch_field]==row['currentBatch']
        if row['currentBatch']: assert batch_change['after'][batch_field].startswith(row['currentBatch']+' ')
        assert row['persistentReleaseMarker'] in batch_change['after'][batch_field]
        assert row['hold']['owner']=='qa' and row['qaDeadline'] is None and row['activationGates']
    checked('all candidates independently satisfy clock, target, protections, preservation and nonexecution',True)
    checked('canceled and ambiguous first calls never use fallback',all(row['cleanupClock']['anchor'] is None for row in rows
        if row['firstCallClock']['state'] in ('unknown','awaiting_replacement')))
    checked('pilot examples are screened candidates with mapped call representation',all(row in candidates and row['representedPerson'] for row in pilot))
    checked('all native tasks are incomplete and tenant scoped',all(task['is_complete'] is False and task['organization_id']==ORG for task in tasks['rows']))
    native_checks=[]
    if native:
        load_credentials()
        reader=Reader(root,'independent-cleanup')
        sample={row['leadId']:row for row in pilot}
        for row in rows:
            if row['futureTasks'] and len(sample)<10: sample[row['leadId']]=row
        try:
            for lead_id,row in sample.items():
                native_tasks=[]
                for page in range(30):
                    result=reader.read('/task/',params={'lead_id':lead_id,'is_complete':'false','_limit':100,
                        '_skip':len(native_tasks),'_fields':'id,organization_id,lead_id,is_complete,date,is_dateless,_type'})
                    assert isinstance(result.get('data'),list) and type(result.get('has_more')) is bool
                    assert all(task['lead_id']==lead_id and task['organization_id']==ORG for task in result['data'])
                    native_tasks.extend(result['data'])
                    if not result['has_more']: break
                    assert result['data']
                else: raise RuntimeError('native_task_sample_incomplete')
                today=as_of.astimezone(ZoneInfo('America/Chicago')).date().isoformat()
                def future(task):
                    value=task.get('date')
                    if not value:return False
                    return value>=today if len(value)==10 else instant(value)>=as_of
                actual={task['id'] for task in native_tasks if future(task)}
                expected={task['id'] for task in row['futureTasks']}
                assert actual==expected, 'independent_future_task_parity_failed'
                deal_match=None
                if lead_id in {item['leadId'] for item in pilot}:
                    deals=[]
                    for page in range(30):
                        result=reader.read('/opportunity/',params={'lead_id':lead_id,'_limit':100,'_skip':len(deals),
                            '_fields':'id,organization_id,lead_id,user_id,pipeline_id,status_id,status_type'})
                        assert isinstance(result.get('data'),list) and type(result.get('has_more')) is bool
                        assert all(deal['lead_id']==lead_id and deal['organization_id']==ORG for deal in result['data'])
                        deals.extend(result['data'])
                        if not result['has_more']: break
                        assert result['data']
                    else: raise RuntimeError('native_deal_sample_incomplete')
                    fields=['id','user_id','pipeline_id','status_id','status_type']
                    select=lambda records:sorted(({key:record.get(key) for key in fields} for record in records),key=lambda item:item['id'])
                    deal_match=select(deals)==select(row['nativeDeals'])
                    assert deal_match, 'independent_deal_parity_failed'
                native_checks.append({'leadId':lead_id,'futureTaskIdsMatch':True,'allIncompleteTasksRead':len(native_tasks),
                    'futureTasks':len(actual),'pilotDealMatch':deal_match})
        finally:save(root/'independent-http-trace.json',reader.trace)
        checked('bounded exact-lead future-task and pilot-deal native parity',len(native_checks)==10)
    task_leads={row['leadId'] for row in rows if row['futureTasks']}
    save(root/'validation.json',{'verified_at':now(),'checks':checks,'nativeSamples':native_checks,
        'candidateCount':len(candidates),'taskProtectedCloserLeads':len(task_leads),'productionWrites':0,'ledgerMutations':0})
    print(json.dumps({'checks_passed':len(checks),'native_task_checks':len(native_checks),
        'native_pilot_deal_checks':sum(item['pilotDealMatch'] is True for item in native_checks),
        'task_protected_closer_leads':len(task_leads),'production_writes':0}))


if __name__=='__main__':
    parser=argparse.ArgumentParser()
    parser.add_argument('directory',type=Path)
    parser.add_argument('--native-sample',action='store_true')
    args=parser.parse_args()
    main(args.directory,args.native_sample)
