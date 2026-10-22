"""Read-only, secret-scrubbed proof for the pinned owner-change-only worker."""
import argparse
from datetime import datetime, timezone
import hashlib
import json
import os
from pathlib import Path
import subprocess

WORKER_REPO=Path('/Users/dellis2/Desktop/Repos/Stephen Close/.worktrees/first-call-owned-since/SteelTrapAuditLog')
BASE='01024fa90f37748e032b95d405df5267a7f36678'
DEPLOYMENT='0f48aa2a-5720-4384-9b5f-451f04ece144'
IMAGE='sha256:1d9c704f77b391786bd9a698289b724cceceba8de411da516fea3e282deac21c'
START='2026-10-20T16:25:44.539116Z'
CLASSIFIER='fb5e80b1b9ea344159f8326c295ec6806127234ae9c799fbc7ce450d6b55229f'
EXPECTED={'CLOSE_OWNER_SINCE_COMPANY_ID':'88a28173-2a61-4cbb-92ea-f6b8be4592f3',
    'CLOSE_OWNER_SINCE_ORG_ID':'orga_Qwbx9tyUrl7Jdjurg9xJ8N6w1MN4PD2NQOgIhd8r7rC',
    'CLOSE_OWNER_SINCE_OWNER_FIELD_ID':'cf_gOfS9pFwext58oberEegLyix8hZzeHrxhCZOVh3P3rd',
    'CLOSE_OWNER_SINCE_FIELD_ID':'cf_2tuoNM0K9ND9na49hMsj02KI7732MuKSiFX2thJuIgU',
    'CLOSE_OWNER_SINCE_ENABLED':'true','CLOSE_OWNER_SINCE_APPLY':'true'}


def cli(arguments):
    scope=['--project','36a4904d-3a53-455c-8a21-dd9a3a8ceb6e','--environment','production',
        '--service','0b219e51-dfb6-495c-ba7f-9b614cead291']
    result=subprocess.run(['/opt/homebrew/bin/railway',*arguments,*scope,'--json'],
        capture_output=True,text=True,timeout=25)
    if result.returncode:raise RuntimeError('historical_worker_metadata_unavailable')
    return json.loads(result.stdout)


def read_proof():
    deployments=cli(['deployment','list','--limit','3'])
    current=deployments[0]
    if current['id']!=DEPLOYMENT or current['status']!='SUCCESS' or current['meta'].get('imageDigest')!=IMAGE:
        raise RuntimeError('historical_worker_deployment_changed')
    command=current['meta'].get('serviceManifest',{}).get('deploy',{}).get('startCommand')
    if command!='npm run gateway:close-owner-since-worker -- --apply':
        raise RuntimeError('historical_worker_command_changed')
    variables=cli(['variable','list'])
    if any(variables.get(key)!=value for key,value in EXPECTED.items()):
        raise RuntimeError('historical_worker_configuration_changed')
    actual=datetime.fromisoformat(variables['CLOSE_OWNER_SINCE_START_AT'].replace('Z','+00:00'))
    if actual!=datetime.fromisoformat(START.replace('Z','+00:00')):raise RuntimeError('historical_worker_activation_changed')
    path='services/steeltrap-gateway/src/ownership/ownerSincePolicy.ts'
    source=subprocess.check_output(['git','show',BASE+':'+path],cwd=WORKER_REPO,text=True)
    classifier=source[source.index('export function classifyOwnerChange('):]
    if hashlib.sha256(classifier.encode()).hexdigest()!=CLASSIFIER:raise RuntimeError('historical_classifier_source_changed')
    closing=cli(['deployment','list','--limit','1'])[0]
    if closing['id']!=DEPLOYMENT or closing['status']!='SUCCESS' or closing['meta'].get('imageDigest')!=IMAGE:
        raise RuntimeError('historical_worker_changed_during_proof')
    return {'companyId':EXPECTED['CLOSE_OWNER_SINCE_COMPANY_ID'],'organizationId':EXPECTED['CLOSE_OWNER_SINCE_ORG_ID'],
        'ownerFieldId':EXPECTED['CLOSE_OWNER_SINCE_OWNER_FIELD_ID'],'sinceFieldId':EXPECTED['CLOSE_OWNER_SINCE_FIELD_ID'],
        'deploymentId':current['id'],'imageDigest':IMAGE,'startAt':START,'classifierSha256':CLASSIFIER,
        'capturedAt':datetime.now(timezone.utc).isoformat(),'enabled':True,'apply':True}


if __name__=='__main__':
    parser=argparse.ArgumentParser()
    parser.add_argument('--output')
    args=parser.parse_args()
    os.umask(0o077)
    proof=read_proof()
    if args.output:
        with Path(args.output).open('x') as handle:json.dump(proof,handle,indent=2);handle.write('\n')
    print(json.dumps(proof))
