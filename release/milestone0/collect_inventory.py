"""Read deployment metadata and bounded source files. Never runs a CRM job."""
import argparse
import base64
from datetime import datetime, timezone
import hashlib
import json
import os
import re
from pathlib import Path
import subprocess
from urllib.parse import urlparse
from urllib.request import Request, urlopen

ROOT = Path('/Users/dellis2/Desktop/Repos/Stephen Close')
REPO = 'AIMS-Product/close-first-sales-meeting'
PROJECT = '36a4904d-3a53-455c-8a21-dd9a3a8ceb6e'
ENVIRONMENT = 'a4814962-cf90-46bd-aa12-74b7482246be'
SCRIPTS = [
    'sync_lead_owner_to_opp.py', 'sync_opp_lead_status.py', 'lane2_state.py',
    'assign_lane2_leads.py', 'assign_setter_leads.py', 'assign_tlg_leads.py',
    'assign_ppa_leads.py', 'vp_end_release.py', 'update_lane2_reassignment.py',
    'update_lost_deals.py', 'update_sales_lane.py', 'no_show_recovery.py',
    'outcome_sync.py', 'create_lane2_views.py', 'update_funnel_name.py',
    'update_followups.py', 'update_field.py', 'lane2_roster.py',
    'close_status_policy.py', 'close_status_cycle.py', 'close_status_apply_batch.py',
]


def call(arguments):
    result = subprocess.run(arguments, capture_output=True, text=True, timeout=60)
    if result.returncode:
        raise RuntimeError('read_command_failed:' + arguments[0])
    return result.stdout


def gh(path):
    return json.loads(call(['/opt/homebrew/bin/gh', 'api', 'repos/' + REPO + '/' + path]))


def dotenv(path):
    values = {}
    for line in path.read_text().splitlines():
        if '=' in line and not line.lstrip().startswith('#'):
            key, value = line.split('=', 1)
            values[key.strip()] = value.strip().strip('\"\'')
    return values


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--output', required=True)
    args = parser.parse_args()
    os.umask(0o077)
    output = Path(args.output)
    output.mkdir(parents=True, exist_ok=False, mode=0o700)
    source = output / 'source'
    source.mkdir(mode=0o700)
    report = {'captured_at': datetime.now(timezone.utc).isoformat(), 'production_writes': 0,
              'crm_history_requests': 0, 'jobs_invoked': 0}
    commit = gh('commits/main')
    report['github'] = {'repository': REPO, 'revision': commit['sha'], 'commit_at': commit['commit']['committer']['date']}
    workflows = gh('actions/workflows')['workflows']
    report['github']['workflows'] = [{key: row[key] for key in ('id', 'name', 'path', 'state')} for row in workflows]
    tree = gh('git/trees/' + commit['sha'] + '?recursive=1')
    if tree.get('truncated'):
        raise ValueError('Source tree incomplete')
    paths = {row['path'] for row in tree['tree']}
    report['sources'] = []
    wanted = SCRIPTS + [row['path'] for row in workflows if any(
        word in row['path'] for word in ('assign_', 'sync_', 'lane2_state', 'outcome', 'no-show', 'create_lane2', 'reassignment', 'lost-deals'))]
    for path in dict.fromkeys(wanted):
        row = {'path': path, 'present': path in paths}
        if row['present']:
            raw = gh('contents/' + path + '?ref=' + commit['sha'])
            contents = base64.b64decode(raw['content'])
            text = contents.decode()
            target = source / path
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_bytes(contents)
            row.update({'sha256': hashlib.sha256(contents).hexdigest(),
                        'mentions_shared_hold_contract': any(marker in text for marker in ('workflow_holds', 'WORKFLOW_HOLD_DB', 'STH1')),
                        'has_uncommented_schedule_key': any(re.match(r'^\s*schedule\s*:', line) for line in text.splitlines()),
                        'has_uncommented_dispatch_key': any(re.match(r'^\s*workflow_dispatch\s*:', line) for line in text.splitlines())})
        report['sources'].append(row)
    catalog = json.loads((ROOT / 'local_automation_catalog.json').read_text())
    report['local_catalog'] = {'captured_at': catalog['captured_at'], 'jobs': [
        {key: job.get(key) for key in ('id', 'title', 'repo', 'enabled', 'steps', 'native_schedule')}
        for job in catalog['jobs'] if job['repo'] == 'close-first-sales-meeting']}
    runner = (ROOT / 'run_local_automations.py').read_bytes()
    report['local_runner'] = {'path': str(ROOT / 'run_local_automations.py'), 'sha256': hashlib.sha256(runner).hexdigest(),
                              'broad_run_excluded_job_ids': [8606197, 8606201, 8606198]}
    roots = sorted((Path('/private/tmp/stephen-close-local-runs/checkouts')).iterdir(), key=lambda p: p.stat().st_mtime, reverse=True)
    checkouts = [path / 'close-first-sales-meeting' for path in roots if (path / 'close-first-sales-meeting/.git').exists()]
    if checkouts:
        checkout = checkouts[0]
        report['latest_local_checkout'] = {'path': str(checkout), 'revision': call(['git', '-C', str(checkout), 'rev-parse', 'HEAD']).strip()}
    report['local_job_log_presence'] = []
    for job in report['local_catalog']['jobs']:
        logs = sorted(Path('/private/tmp/stephen-close-local-runs').glob('*-' + str(job['id']) + '-step*.log'),
                      key=lambda p: p.stat().st_mtime, reverse=True)
        report['local_job_log_presence'].append({'job_id': job['id'], 'latest_log': str(logs[0]) if logs else None,
                                                 'note': 'Invocation evidence only; does not certify success.'})
    credentials = dotenv(ROOT / '.env')
    request = Request('https://api.cron-job.org/jobs', headers={'Authorization': 'Bearer ' + credentials['CRON_API_KEY']})
    with urlopen(request, timeout=30) as response:
        cron = json.load(response)
    relevant_ids = {job['id'] for job in report['local_catalog']['jobs']}
    report['live_cron_jobs'] = []
    for job in cron['jobs']:
        if job['jobId'] in relevant_ids:
            target = urlparse(job.get('url', ''))
            # Never persist request headers, bodies, URL query credentials, or authentication.
            report['live_cron_jobs'].append({**{key: job.get(key) for key in
                ('jobId', 'title', 'enabled', 'lastStatus', 'lastExecution', 'lastHttpStatus', 'schedule')},
                'target_host': target.hostname, 'target_path': target.path if target.hostname == 'api.github.com' else None})
    raw = json.loads(call(['/opt/homebrew/bin/railway', 'status', '--project', PROJECT, '--environment', 'production', '--json']))
    report['railway'] = {'project_id': raw['id'], 'project_name': raw['name'], 'environments': []}
    for edge in raw['environments']['edges']:
        environment = edge['node']
        if environment['id'] != ENVIRONMENT:
            continue
        services = []
        for item in environment['serviceInstances']['edges']:
            service = item['node']
            deployment = service.get('latestDeployment') or {}
            metadata = deployment.get('meta') or {}
            services.append({key: service.get(key) for key in
                ('serviceId', 'serviceName', 'startCommand', 'cronSchedule', 'nextCronRunAt', 'numReplicas')})
            services[-1]['deployment'] = {key: deployment.get(key) for key in ('id', 'status', 'createdAt', 'deploymentStopped', 'instances')}
            services[-1]['deployment'].update({'source_message': metadata.get('cliMessage'), 'image_digest': metadata.get('imageDigest'),
                                               'volume_mounts': metadata.get('volumeMounts')})
        volumes = []
        for item in environment['volumeInstances']['edges']:
            volume = item['node']
            volumes.append({key: volume.get(key) for key in ('id', 'serviceId', 'mountPath', 'state', 'sizeMB')})
        report['railway']['environments'].append({'id': environment['id'], 'name': environment['name'], 'services': services, 'volumes': volumes})
    for name, value in [('inventory.json', report)]:
        (output / name).write_text(json.dumps(value, indent=2))
    print(json.dumps({'captured': True, 'revision': commit['sha'], 'sources': len(report['sources']),
                      'cron_jobs': len(report['live_cron_jobs']), 'railway_services': len(services),
                      'production_writes': 0, 'jobs_invoked': 0}))


if __name__ == '__main__':
    main()
