"""Read only the previously proposed date-correction IDs. Never expands scope."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import sys

RELEASE=Path(__file__).resolve().parents[1]
sys.path.insert(0,str(RELEASE/'audit'))
from collect_owned_since_full import Reader, RELEASE, ORG, OWNER, SINCE, BATCH, LEAD_FIELDS, MEETING_FIELDS, load_credentials, now, pages, save, search_rows
from collect_initial_cleanup import ownership, SOURCE, ORIGIN, OVERRIDE
from read_historical_worker import read_proof


def leads(reader,ids):
    found={}
    fields=LEAD_FIELDS+['custom.'+SOURCE,'custom.'+ORIGIN,'custom.'+OVERRIDE,'opportunities']
    for offset in range(0,len(ids),100):
        batch=ids[offset:offset+100]
        query={'type':'and','queries':[{'type':'object_type','object_type':'lead'},
            {'type':'or','queries':[{'type':'id','value':lead_id} for lead_id in batch]}]}
        for row in search_rows(reader,query,fields):
            if row['id'] not in batch or row['id'] in found or not isinstance(row.get('opportunities'),list):
                raise RuntimeError('native_lead_scope_or_deal_coverage_unverified')
            scrub=[]
            for deal in row.pop('opportunities'):
                if deal.get('lead_id',row['id'])!=row['id'] or deal.get('organization_id',ORG)!=ORG:
                    raise RuntimeError('foreign_native_opportunity')
                scrub.append({**{key:deal.get(key) for key in ['id','user_id','pipeline_id','status_id','status_type','date_updated']},
                    'lead_id':row['id'],'organization_id':ORG})
            found[row['id']]={'lead':row,'deals':scrub}
    return found


def refresh(output,previous):
    manifest=json.loads((previous.parent/'manifest.json').read_text())
    if hashlib.sha256(previous.read_bytes()).hexdigest()!=manifest['files']['preview.json']:
        raise RuntimeError('prior_proposal_hash_changed')
    packet=json.loads(previous.read_text())
    ids=sorted(row['leadId'] for row in packet['proposals'])
    if not ids or len(ids)>2000 or len(ids)!=len(set(ids)):raise RuntimeError('bounded_existing_proposals_required')
    output.mkdir(parents=True,mode=0o700,exist_ok=False)
    reader=Reader(output,'historical-refresh')
    started=now()
    try:
        worker=read_proof()
        save(output/'worker-proof.json',worker)
        initial=leads(reader,ids)
        save(output/'leads-start.json',initial)
        ownership(output,'start',ids)
        fields={'owner':OWNER,'since':SINCE,'batch':BATCH,'override':OVERRIDE,'source':SOURCE,'origin':ORIGIN}
        definitions={key:reader.read('/custom_field/lead/'+field+'/') for key,field in [('owner',OWNER),('since',SINCE)]}
        statuses={key:reader.read('/status/'+key+'/')['data'] for key in ['lead','opportunity']}
        sys.path.insert(0,str(RELEASE.parent))
        from update_field import classify_meeting
        classification=hashlib.sha256(b''.join((RELEASE.parent/name).read_bytes() for name in ['update_field.py','lane2_roster.py'])).hexdigest()
        meetings={}
        covered=set()
        for offset in range(0,len(ids),50):
            batch=ids[offset:offset+50]
            for meeting in pages(reader,'/activity/meeting/',batch,MEETING_FIELDS):
                meeting['attendees']=[{key:attendee.get(key) for key in ['user_id','is_organizer','status']}
                    for attendee in (meeting.get('attendees') or []) if attendee.get('user_id')]
                meeting['salesCallTier']=classify_meeting(meeting)[0]
                meetings.setdefault(meeting['lead_id'],[]).append(meeting)
            covered.update(batch)
            if offset%500==0:print(json.dumps({'phase':'calendar_refresh','covered':min(offset+50,len(ids)),'boundedScope':len(ids)}),flush=True)
        save(output/'meetings.json',meetings)
        final=leads(reader,ids)
        save(output/'leads-end.json',final)
        controls=ownership(output,'end',ids)
        proofs={row['lead_id']:row for row in controls['proofs']}
        pending={row['lead_id'] for row in controls['pending']}
        roster=[row for row in controls['roster'] if row['status']=='active' and row['sales_team_lane']==1]
        closer_ids=[row['provider_user_id'] for row in roster]
        if not closer_ids or len(closer_ids)!=len(set(closer_ids)):raise RuntimeError('closer_roster_unverified')
        captured=now()
        raw_rows=[]
        missing=[]
        for lead_id in ids:
            if lead_id not in initial or lead_id not in final or lead_id not in proofs:
                missing.append(lead_id);continue
            proof={**proofs[lead_id],'ownership_unfinished':lead_id in pending}
            raw_rows.append({'lead':initial[lead_id]['lead'],'fresh':final[lead_id]['lead'],'proof':proof,
                'deals':final[lead_id]['deals'],'meetings':meetings.get(lead_id,[]),'capturedAt':captured,
                'meetingsComplete':lead_id in covered,'dealsComplete':True})
        raw={'companyId':worker['companyId'],'organizationId':ORG,'fields':fields,'definitions':definitions,'statuses':statuses,
            'closerIds':closer_ids,'closerRoster':roster,'databaseIdentity':controls['identity'],
            'ownershipScanAt':controls['scan'][0]['scanned_through'] if controls['scan'] else None,
            'historicalWorkerProof':worker,'firstCallEvidence':True,'firstCallClassificationSha256':classification,
            'httpTrace':[{'method':'POST' if row['method']=='POST_SEARCH' else row['method'],'path':row['path'],
                'http_status':row['status']} for row in reader.trace],
            'closeMutationRequests':0,'databaseDataWrites':0,'historyRequests':0,'rows':raw_rows}
        save(output/'raw.json',raw)
        save(output/'capture.json',{'startedAt':started,'finishedAt':captured,'requestedLeadIds':ids,'missingSourceLeadIds':missing,
            'sourceProposal':str(previous.resolve()),'sourceProposalSha256':hashlib.sha256(previous.read_bytes()).hexdigest(),
            'captured':len(raw_rows),'productionWrites':0,'ledgerMutations':0,'scopeExpanded':False})
        print(json.dumps({'phase':'complete','requested':len(ids),'captured':len(raw_rows),'missingSource':len(missing),'productionWrites':0}),flush=True)
    finally:save(output/'http-trace.json',reader.trace)


if __name__=='__main__':
    parser=argparse.ArgumentParser()
    parser.add_argument('--previous',type=Path,required=True)
    parser.add_argument('--output',type=Path,required=True)
    args=parser.parse_args()
    os.umask(0o077)
    load_credentials()
    refresh(args.output,args.previous)
