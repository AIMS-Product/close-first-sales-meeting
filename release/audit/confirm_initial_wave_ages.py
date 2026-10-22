"""Confirm every saved candidate's clock from read-only Lakebase plus retained/current calendar evidence."""
import argparse
from collections import Counter, defaultdict
import csv
from datetime import datetime, timezone
import hashlib
import html
import json
from pathlib import Path


def moment(raw):
    if not isinstance(raw,str):return None
    try:
        value=datetime.fromisoformat(raw.replace('Z','+00:00'))
        return value if value.tzinfo else value.replace(tzinfo=timezone.utc)
    except ValueError:return None


def bucket(days):
    if days is None:return 'unresolved'
    if days<30:return 'under_30'
    if days<60:return '30-59'
    if days<90:return '60-89'
    if days<180:return '90-179'
    return '180+'


def calendar_signature(rows):
    return sorted((r['id'],r.get('status'),moment(r.get('starts_at') or r.get('startsAt'))) for r in rows)


def decide_clock(row,proof,actions,prior,meetings,as_of):
    """Never substitute a global first-held date or claim an ambiguous clock is confirmed."""
    if not proof or proof['owner_id']!=row['ownerId']:
        return {'state':'review','basis':'lakebase_owner_missing_or_changed','anchor':None}
    same_stint=prior and prior['ownerId']==row['ownerId'] and prior['ownershipEventId']==proof['event_id']
    matching=[a for a in actions if a['state']=='verified' and a['owner_event_id']==proof['event_id']
        and a['plan']['ownerId']==row['ownerId'] and moment(a['plan']['after'])==moment(row['ownedSince'])]
    if len(matching)>1:return {'state':'review','basis':'multiple_verified_date_plans','anchor':None}
    if matching:
        anchor=matching[0]['plan']['after'];activity_id=matching[0]['plan']['firstCallActivityId'];basis='lakebase_verified_first_meeting_journal'
    elif same_stint and prior['firstCallClock']['state']=='verified':
        anchor=prior['firstCallClock']['scheduledAt'];activity_id=prior['firstCallClock']['activityId'];basis='retained_first_meeting_current_calendar_and_lakebase_stint'
    elif same_stint and prior['firstCallClock']['state']=='awaiting_first_booking':
        if moment(row['ownedSince'])!=moment(proof['since_at']) or calendar_signature(prior['meetings'])!=calendar_signature(meetings):
            return {'state':'review','basis':'ownership_fallback_or_calendar_changed','anchor':None}
        anchor=proof['since_at'];basis='approved_no_first_booking_continuous_ownership_fallback';activity_id=None
    else:
        state=prior['firstCallClock']['state'] if same_stint else 'stint_or_prior_evidence_missing'
        return {'state':'review','basis':state,'anchor':None}
    if activity_id:
        selected=[m for m in meetings if m['id']==activity_id]
        if len(selected)!=1 or selected[0].get('status')=='canceled' or moment(selected[0].get('starts_at'))!=moment(anchor):
            return {'state':'review','basis':'first_meeting_changed_missing_or_canceled','anchor':None}
    parsed=moment(anchor)
    if parsed is None or parsed<moment(proof['since_at']):return {'state':'review','basis':'clock_before_current_stint_or_invalid','anchor':None}
    age=(as_of-parsed).total_seconds()/86400
    return {'state':'confirmed_30_plus' if age>=30 else 'under_30_verified_first_meeting','basis':basis,
        'anchor':parsed.isoformat(),'ageDays':age,'ageBucket':bucket(age),'firstMeetingId':activity_id}


def confirm(capture,lakebase,prior_path):
    read=lambda path:json.loads(path.read_text())
    raw=read(capture/'screening.json');candidates=[r for r in raw if r['decision']=='candidate']
    database=read(lakebase/'lakebase-current.json');as_of=moment(read(capture/'capture.json')['asOf'])
    assert database['identity']['read_only']=='on' and database['productionWrites']==0
    assert database['candidateScreeningSha256']==hashlib.sha256((capture/'screening.json').read_bytes()).hexdigest()
    assert sorted(r['leadId'] for r in candidates)==database['leadIds']
    prior={r['leadId']:r for r in read(prior_path)}
    owners={r['lead_id']:r for r in database['owners']};serving={r['lead_id']:r for r in database['serving']}
    assert len(owners)==len(database['owners']) and len(serving)==len(database['serving'])
    actions=defaultdict(list);meetings=defaultdict(list);facts=defaultdict(list)
    for row in database['actions']:actions[row['lead_id']].append(row)
    for row in read(capture/'meetings.json')['rows']:meetings[row['lead_id']].append(row)
    canonical={r['canonical_subject_id']:r['lead_id'] for r in database['serving']}
    for row in database['meetingFacts']:facts[row.get('provider_subject_id') or canonical.get(row['canonical_subject_id'])].append(row)
    results=[]
    for row in candidates:
        identity=row['leadId'];proof=owners.get(identity)
        clock=decide_clock(row,proof,actions[identity],prior.get(identity),meetings[identity],as_of)
        compatible_facts=[f for f in facts[identity] if f.get('meeting_id')==clock.get('firstMeetingId') and
            moment(f.get('meeting_occurrence_at') or f.get('meeting_at'))==moment(clock.get('anchor'))] if clock.get('firstMeetingId') else []
        result={'leadId':identity,'name':row['name'],'ownerId':row['ownerId'],'ownerName':row['ownerName'],
            'recordedOwnedSince':row['ownedSince'],'recordedAgeDays':row['ageDays'],'recordedAgeBucket':bucket(row['ageDays']),
            'lakebaseOwnerId':proof['owner_id'] if proof else None,'lakebaseOwnershipEventId':proof['event_id'] if proof else None,
            'lakebaseContinuousOwnershipSince':proof['since_at'] if proof else None,'lakebaseServingPresent':identity in serving,
            'lakebaseSemanticMatchingFirstMeetingRows':len(compatible_facts),'clock':clock,
            'dateFieldCorrectionNeeded':clock.get('anchor') is not None and moment(clock['anchor'])!=moment(row['ownedSince']),
            'releaseWritesAuthorized':False}
        results.append(result)
    confirmed=[r for r in results if r['clock']['state']=='confirmed_30_plus']
    review=[r for r in results if r['clock']['state']=='review']
    young=[r for r in results if r['clock']['state']=='under_30_verified_first_meeting']
    summary={'asOf':as_of.isoformat(),'lakebaseReadAt':database['identity']['captured_at'],'rawFieldCandidates':len(results),
        'lakebaseOwnerMatches':sum(r['lakebaseOwnerId']==r['ownerId'] for r in results),
        'lakebaseServingMatches':sum(r['lakebaseServingPresent'] for r in results),
        'recordedFieldAgeBuckets':dict(Counter(r['recordedAgeBucket'] for r in results)),
        'confirmed30Plus':len(confirmed),'confirmedClockAgeBuckets':dict(Counter(r['clock']['ageBucket'] for r in confirmed)),
        'confirmedByBasis':dict(Counter(r['clock']['basis'] for r in confirmed)),
        'unresolvedClockReview':len(review),'reviewReasons':dict(Counter(r['clock']['basis'] for r in review)),
        'verifiedFirstMeetingUnder30':len(young),'under30Leads':[{'leadId':r['leadId'],'name':r['name'],'closer':r['ownerName'],'firstMeeting':r['clock']['anchor'],'firstMeetingAgeDays':r['clock']['ageDays']} for r in young],
        'additionalDateCorrectionsIdentified':sum(r['dateFieldCorrectionNeeded'] for r in results),
        'scopeExpanded':False,'productionWrites':0,'ledgerMutations':0,'releaseActivation':False,
        'limitations':['This validates a fixed snapshot, not permission to release. Refresh native owner/date/meeting/task/exclusion before execution.',
            'First-held meeting projection is global; it is not used as the current-stint scheduled-first-meeting clock.',
            'Current Lakebase ownership proof confirms assignment, not first booking. No-booking fallback also requires retained complete calendar evidence unchanged in the current capture.',
            'Unknown and canceled-without-replacement clocks remain unresolved. They are not silently converted to ownership fallback.',
            'The 196 newly identified date corrections are proposals only; the prior 1484 approval was not expanded.']}
    def write(name,value):
        with (lakebase/name).open('x') as handle:json.dump(value,handle,indent=2);handle.write('\n')
    write('age-confirmation.json',results);write('age-summary.json',summary)
    with (lakebase/'age-confirmation.csv').open('x',newline='') as handle:
        writer=csv.writer(handle);writer.writerow(['lead_id','name','closer','recorded_owned_since','recorded_age_bucket','lakebase_ownership_since','verified_clock_anchor','verified_age_days','verified_age_bucket','clock_state','clock_basis','date_correction_needed'])
        for r in results:writer.writerow([r['leadId'],r['name'],r['ownerName'],r['recordedOwnedSince'],r['recordedAgeBucket'],r['lakebaseContinuousOwnershipSince'],r['clock'].get('anchor'),r['clock'].get('ageDays'),r['clock'].get('ageBucket'),r['clock']['state'],r['clock']['basis'],r['dateFieldCorrectionNeeded']])
    keep={r['leadId'] for r in confirmed};write('confirmed-preview.json',[r for r in candidates if r['leadId'] in keep][:5])
    write('date-corrections-proposed.json',[{'leadId':r['leadId'],'ownerId':r['ownerId'],'before':r['recordedOwnedSince'],'after':r['clock']['anchor'],'firstMeetingId':r['clock'].get('firstMeetingId'),'approved':False} for r in results if r['dateFieldCorrectionNeeded']])
    page='''<!doctype html><html lang="en"><meta charset="utf-8"><title>Initial wave — Lakebase age confirmation</title><style>body{font:16px system-ui;margin:40px;max-width:1100px;color:#172033}pre{white-space:pre-wrap;overflow-wrap:anywhere;padding:18px;background:#f3f5f7}table{border-collapse:collapse}td,th{padding:10px;border-bottom:1px solid #ddd;text-align:left}</style><h1>Lakebase age confirmation — no release writes</h1>'''
    page+=f"<p>All {len(results):,} raw candidates checked. <b>{len(confirmed):,} supported at 30+ days</b>; {len(review):,} unresolved; {len(young)} verified first meetings under 30 days.</p>"
    page+='<h2>Confirmed clock age buckets</h2><pre>'+html.escape(json.dumps(summary['confirmedClockAgeBuckets'],indent=2))+'</pre><h2>Evidence bases</h2><pre>'+html.escape(json.dumps(summary['confirmedByBasis'],indent=2))+'</pre><h2>Under 30 days by verified first meeting</h2><pre>'+html.escape(json.dumps(summary['under30Leads'],indent=2))+'</pre><h2>Unresolved clocks</h2><pre>'+html.escape(json.dumps(summary['reviewReasons'],indent=2))+'</pre><h2>Limits and next steps</h2><ul>'+''.join('<li>'+html.escape(s)+'</li>' for s in summary['limitations'])+'</ul><p>QA: Osheana. Calendar, shared assigner integration and release approval remain open. Five proposed supported handoffs are in confirmed-preview.json; per-lead ages and evidence are in age-confirmation.csv / .json.</p>'
    with (lakebase/'age-preview.html').open('x') as handle:handle.write(page)
    write('age-manifest.json',{'candidateScreeningSha256':database['candidateScreeningSha256'],'productionWrites':0,
        'sourceFiles':{str(p):hashlib.sha256(p.read_bytes()).hexdigest() for p in [Path(__file__),prior_path]},
        'files':{p.name:hashlib.sha256(p.read_bytes()).hexdigest() for p in sorted(lakebase.iterdir()) if p.is_file()}})
    print(json.dumps(summary,indent=2))


if __name__=='__main__':
    parser=argparse.ArgumentParser(description=__doc__);parser.add_argument('--capture',required=True);parser.add_argument('--lakebase',required=True);parser.add_argument('--prior',required=True)
    args=parser.parse_args();confirm(Path(args.capture),Path(args.lakebase),Path(args.prior))
