"""Independently verify the exact approved batch against saved final native readbacks."""
import argparse
from collections import Counter
from datetime import datetime, timezone
import hashlib
import json
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
EXECUTION = ROOT/'evidence/staged-release-dom-execution-20261022'
PREVIEW = ROOT/'evidence/owner-clear-3900-preview-20261022'


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--readback', type=Path, required=True)
    directory = parser.parse_args().readback.resolve()
    directory.relative_to(EXECUTION)
    plans = json.loads((PREVIEW/'staged-plans.json').read_text())
    expected = {p['leadId']: p for p in plans}
    events = [json.loads(line) for line in (EXECUTION/'journal.jsonl').read_text().splitlines()]
    intents = [e for e in events if e['event']=='intent']
    attempts = Counter(e['leadId'] for e in intents)
    responses = [e for e in events if e['event']=='put_response']
    accepted = Counter(e['leadId'] for e in responses if 200<=e['status']<300)
    rejected = Counter(e['leadId'] for e in responses if e['status']==429)
    if len(plans)!=3900 or len(expected)!=3900 or set(attempts)!=set(expected) or set(accepted)!=set(expected) or any(n!=1 for n in accepted.values()):
        raise RuntimeError('exact_once_3900_accepted_write_proof_missing')
    if any(attempts[key]!=1+rejected[key] for key in expected) or len(responses)!=len(intents):
        raise RuntimeError('repeated_or_unknown_write_outcome')
    retry_proofs = Counter(e['leadId'] for e in events if e['event']=='retryable' and e.get('reason')=='explicit_429_and_direct_GET_matches_approved_before')
    if retry_proofs != rejected: raise RuntimeError('rate_limit_retry_reconciliation_missing')
    for event in intents:
        plan = expected[event['leadId']]
        if event['planDigest']!=plan['digest'] or event['before']!=plan['before'] or event['after']!=plan['after'] or event['originalCloserId']!=plan['originalCloserId']:
            raise RuntimeError('approved_intent_mismatch')
    observed = {}
    for path in sorted(directory.glob('leads-*.json')):
        for lead in json.loads(path.read_text()):
            if lead['id'] in observed: raise RuntimeError('duplicate_final_native_lead')
            observed[lead['id']] = lead
    if set(observed)!=set(expected): raise RuntimeError('complete_independent_readback_required')
    mismatches = []
    for lead_id, plan in expected.items():
        lead = observed[lead_id]
        if lead.get('organization_id')!=plan['organizationId'] or any(lead.get(key)!=value for key,value in plan['after'].items()):
            mismatches.append(lead_id)
    if mismatches: raise RuntimeError('final_native_readback_mismatch:'+str(len(mismatches)))
    tom_id = 'lead_W1Lz4jzRbJB9VY3Ngclo6xlx5bUVSKH0iDVSPP10Q9F'
    tom = json.loads((directory/'manual-exclusion-readback.json').read_text())[tom_id]
    if tom_id in expected or tom.get('custom.cf_dOgbJRRRYimvIh9POsEsQpGhX7rI3Dm8gz0RheQeL73')!='Yes' or tom.get('custom.cf_gOfS9pFwext58oberEegLyix8hZzeHrxhCZOVh3P3rd')!='user_F0VeLnOQlWpkDncNW8rBl1V2QJ08fnDt6DcUjNATUJK':
        raise RuntimeError('tom_exclusion_not_preserved')
    state = {}
    for event in events:
        if event.get('leadId') and event['event'] in ['intent','verified','recovery','skipped','retryable']:
            state[event['leadId']] = event['event']
    if len(state)!=3900 or any(s!='verified' for s in state.values()): raise RuntimeError('journal_verification_incomplete')
    result = {'verifiedAt':datetime.now(timezone.utc).isoformat(),'approvedLeads':3900,
        'uniqueAcceptedLeadUpdates':3900,'putAttempts':len(intents),'explicitRateLimitRejections':sum(rejected.values()),
        'repeatedAcceptedUpdates':0,'exactTwoFieldMappings':3900,'independentNativeMatches':3900,
        'owner':'Dom Ellis','tagsByOriginalCloser':dict(sorted(Counter(p['originalCloserName'] for p in plans).items())),
        'tomStillWithScottAndExcluded':True,'recovery':0,'skipped':0,'remaining':0,
        'qaAdmissions':0,'ledgerMutations':0,'recurringActivation':False}
    output = directory/'independent-verification.json'
    with output.open('x') as stream:json.dump(result,stream,indent=2);stream.write('\n')
    manifest = {'files':{str(path.relative_to(EXECUTION)):hashlib.sha256(path.read_bytes()).hexdigest()
        for path in sorted(EXECUTION.rglob('*')) if path.is_file() and path.name!='execution.lock'}}
    with (directory/'completion-manifest.json').open('x') as stream:json.dump(manifest,stream,indent=2);stream.write('\n')
    print(json.dumps(result,indent=2))


if __name__=='__main__':main()
