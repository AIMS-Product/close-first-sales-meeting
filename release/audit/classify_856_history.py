"""Classify an exact 856-lead read-only history packet without inventing assignment dates."""
from collections import Counter,defaultdict
from datetime import datetime,timezone
import argparse
import csv
import hashlib
import html
import json
from pathlib import Path
from zoneinfo import ZoneInfo


def moment(raw):
    if not raw:return None
    value=datetime.fromisoformat(raw.replace('Z','+00:00'))
    return value if value.tzinfo else value.replace(tzinfo=timezone.utc)


def flag(value):return value is True or value=='true'


def classify(out):
    read=lambda n:json.loads((out/n).read_text())
    scope=read('scope.json');current=read('current.json');ids=set(scope['leadIds']);assert len(ids)==856
    native={r['id']:r for r in current['leads']};prior={r['leadId']:r for r in scope['rows']};as_of=moment(current['asOf'])
    coverage={r['lead_id']:r for r in read('coverage-rows.json')['rows']};states={r['lead_id']:r for r in read('owner-states-rows.json')['rows']}
    timeline=defaultdict(list)
    for row in read('timeline-rows.json')['rows']:timeline[row['lead_id']].append(row)
    assert set(native)==set(coverage)==set(states)==set(timeline)==ids
    bounds=read('history-bounds-rows.json')['rows'];history_start=min(moment(r['first_event_time']) for r in bounds)
    assert current['identity']['read_only']=='on' and current['productionWrites']==0
    result=[]
    for identity in sorted(ids):
        lead=native[identity];owner=lead['custom.cf_gOfS9pFwext58oberEegLyix8hZzeHrxhCZOVh3P3rd'];history=timeline[identity];count=coverage[identity];state=states[identity]
        assert owner==prior[identity]['ownerId']
        assert json.loads(state['all_observed_owners'])==[owner] and json.loads(state['all_payload_owners'])==[owner]
        assert int(state['owner_observation_missing'])==0 and int(state['event_rows'])==int(count['lead_events'])==int(count['owner_observations'])
        assert int(count['owner_change_signals'])==int(count['created_events'])==int(count['invalid_row_hashes'])==0
        first=[r for r in history if r['first_owner_rn']=='1'];last=[r for r in history if r['last_owner_rn']=='1'];assert len(first)==len(last)==1
        first,last=first[0],last[0];assert first['observed_owner']==last['observed_owner']==owner
        assert all(flag(r['row_hash_valid']) and not flag(r['assignment_signal']) and not flag(r['owner_field_change']) for r in history)
        assert all(r['provider_org_id']=='orga_Qwbx9tyUrl7Jdjurg9xJ8N6w1MN4PD2NQOgIhd8r7rC' for r in history)
        born=moment(lead['date_created']);known=moment(first['source_at']);age=(as_of-known).total_seconds()/86400
        assert born<history_start and known>=history_start and age>=30
        result.append({'leadId':identity,'name':lead['display_name'],'currentCloserId':owner,'currentCloser':prior[identity]['ownerName'],
            'classification':'pre_existing_owner_at_first_retained_event_exact_assignment_unrecorded',
            'leadCreatedAt':born.isoformat(),'leadPredatesAvailableHistory':True,'historyEvents':int(count['lead_events']),
            'firstKnownOwnedAt':known.isoformat(),'firstKnownOwnedEventId':first['provider_event_id'],'firstKnownOwnedSilverId':first['id'],
            'firstKnownOwnedHash':first['this_hash'],'firstKnownOwnedRowHashValid':True,'lastKnownOwnedAt':moment(last['source_at']).isoformat(),
            'lastKnownOwnedEventId':last['provider_event_id'],'allRetainedOwnerObservationsMatch':True,
            'recordedAssignmentOrTransferEvents':0,'exactAssignmentAt':None,'assignmentPredatesGlobalHistoryStart':'not_proven_from_absent_assignment_event',
            'ownerObservationAgeDays':age,'recordedOwnerSince':lead.get('custom.cf_2tuoNM0K9ND9na49hMsj02KI7732MuKSiFX2thJuIgU'),
            'crmWriteProposed':False,'releaseAuthorized':False})
    first_times=[moment(r['firstKnownOwnedAt']) for r in result]
    summary={'classified':len(result),'pinnedLedgerVersion':11739,'historyStartUTC':history_start.isoformat(),
        'historyStartPacific':history_start.astimezone(ZoneInfo('America/Los_Angeles')).isoformat(),
        'classificationCounts':dict(Counter(r['classification'] for r in result)),
        'currentOwnerMatches':len(result),'leadCreatedBeforeHistoryStart':len(result),'allOwnerObservationMatches':len(result),
        'datedAssignmentsRecovered':0,'recordedOwnerChanges':0,'conflictingOwners':0,'noHistory':0,
        'retainedEventsChecked':sum(r['historyEvents'] for r in result),
        'earliestFirstOwnerObservation':min(first_times).isoformat(),'latestFirstOwnerObservation':max(first_times).isoformat(),
        'minimumOwnerObservationAgeDays':min(r['ownerObservationAgeDays'] for r in result),'maximumOwnerObservationAgeDays':max(r['ownerObservationAgeDays'] for r in result),
        'firstObservationMonthsPacific':dict(Counter(moment(r['firstKnownOwnedAt']).astimezone(ZoneInfo('America/Los_Angeles')).strftime('%Y-%m') for r in result)),
        'byCloser':dict(Counter(r['currentCloser'] for r in result)),
        'productionWrites':0,'ledgerMutations':0,'releaseActivation':False,
        'conclusion':'All leads predate retained history; every retained owner observation matches current closer. Exact original assignment is unrecorded. Evidence supports long-standing observed ownership, but does not pinpoint assignment before the global April cutoff.',
        'limits':['First observed ownership is an observation/lower-bound fact, not a fabricated assignment event or exact Owned Since date.',
            'Absence of a recorded transition is not a guarantee that every historical source event was captured.',
            'Calendar/first-meeting and current meeting/task/manual protections still apply before release.',
            'No date-field or operational proof-table backfill is authorized or performed here.']}
    def write(name,value):
        with (out/name).open('x') as f:json.dump(value,f,indent=2);f.write('\n')
    write('classification.json',result);write('summary.json',summary)
    with (out/'classification.csv').open('x',newline='') as f:
        writer=csv.DictWriter(f,fieldnames=list(result[0]));writer.writeheader();writer.writerows(result)
    page='<!doctype html><html lang="en"><meta charset="utf-8"><title>856 lead ownership-history classification</title><style>body{font:16px system-ui;margin:40px}pre{white-space:pre-wrap;background:#f5f6f8;padding:18px}table{border-collapse:collapse;width:100%}td,th{text-align:left;padding:10px;border-bottom:1px solid #ddd}</style><h1>856 lead ownership-history classification</h1><p>Read-only. No dates or releases changed.</p><pre>'+html.escape(json.dumps(summary,indent=2))+'</pre><table><tr><th>Lead</th><th>Closer</th><th>First retained owner observation (UTC)</th><th>Observation age days</th><th>Recorded events</th></tr>'+''.join('<tr>'+''.join('<td>'+html.escape(str(v))+'</td>' for v in [r['name'],r['currentCloser'],r['firstKnownOwnedAt'],round(r['ownerObservationAgeDays'],1),r['historyEvents']])+'</tr>' for r in result)+'</table></html>'
    with (out/'report.html').open('x') as f:f.write(page)
    write('manifest.json',{'readOnly':True,'productionWrites':0,'ledgerMutations':0,'version':11739,
        'files':{p.name:hashlib.sha256(p.read_bytes()).hexdigest() for p in sorted(out.iterdir()) if p.is_file()},
        'sourceFiles':{str(p):hashlib.sha256(p.read_bytes()).hexdigest() for p in [Path(__file__),Path(__file__).with_name('read_856_history.py')]}})
    print(json.dumps(summary,indent=2))


if __name__=='__main__':
    parser=argparse.ArgumentParser(description=__doc__);parser.add_argument('evidence_directory');args=parser.parse_args();classify(Path(args.evidence_directory))
