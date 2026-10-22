"""Inspect deployed assignment source and schedules; never invoke or alter jobs."""
import argparse
import base64
from datetime import datetime, timezone
import hashlib
import json
import os
from pathlib import Path
import sys
from urllib.request import Request, urlopen

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT/'milestone0'))
from collect_inventory import call, dotenv, gh, PROJECT


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--output', type=Path, required=True)
    out = parser.parse_args().output
    os.umask(0o077)
    out.mkdir(parents=True, mode=0o700, exist_ok=False)
    def save(name, value):
        (out/name).write_text(json.dumps(value, indent=2)+'\n')
    commit = gh('commits/main')
    revision = commit['sha']
    save('source-revision.json', {'revision': revision})
    tree = gh('git/trees/'+revision+'?recursive=1')
    if tree.get('truncated'): raise RuntimeError('source_tree_incomplete')
    present = {row['path'] for row in tree['tree']}
    paths = ['assign_lane2_leads.py', 'assign_setter_leads.py', 'assign_tlg_leads.py',
        'assign_ppa_leads.py', 'lane2_state.py', 'sync_lead_owner_to_opp.py']
    workflows = gh('actions/workflows')['workflows']
    paths += [r['path'] for r in workflows if any(s in r['path'] for s in ['assign', 'master', 'lane2_state'])]
    sources = []
    for path in dict.fromkeys(paths):
        if path not in present:
            sources.append({'path': path, 'present': False})
            continue
        raw = gh('contents/'+path+'?ref='+revision)
        data = base64.b64decode(raw['content'])
        target = out/'source'/path
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_bytes(data)
        text = data.decode()
        sources.append({'path': path, 'present': True, 'sha256': hashlib.sha256(data).hexdigest(),
            'mentionsReleasePrefix': 'Released - ' in text,
            'mentionsSharedHold': any(s in text for s in ['workflow_holds', 'STH1', 'crm_workflow_control'])})
    workspace = Path('/Users/dellis2/Desktop/Repos/Stephen Close')
    credentials = dotenv(workspace/'.env')
    request = Request('https://api.cron-job.org/jobs', headers={'Authorization': 'Bearer '+credentials['CRON_API_KEY']})
    with urlopen(request, timeout=30) as response:
        jobs = json.load(response)['jobs']
    catalog = json.loads((workspace/'local_automation_catalog.json').read_text())
    scope = [r for r in catalog['jobs'] if r['repo']=='close-first-sales-meeting']
    job_ids = {r['id'] for r in scope}
    schedules = [{key: r.get(key) for key in ['jobId', 'title', 'enabled', 'lastStatus', 'lastExecution', 'schedule']}
        for r in jobs if r['jobId'] in job_ids]
    railway = json.loads(call(['/opt/homebrew/bin/railway', 'status', '--project', PROJECT,
        '--environment', 'production', '--json']))
    services = []
    for edge in railway['environments']['edges']:
        env = edge['node']
        if env['name'] != 'production': continue
        for edge2 in env['serviceInstances']['edges']:
            service = edge2['node']
            if not any(s in service.get('serviceName', '').lower() for s in ['assign', 'owner', 'close', 'hot']): continue
            dep = service.get('latestDeployment') or {}
            services.append({**{k: service.get(k) for k in ['serviceId', 'serviceName', 'startCommand', 'cronSchedule', 'nextCronRunAt']},
                'deployment': {k: dep.get(k) for k in ['id', 'status', 'createdAt']}})
    result = {'capturedAt': datetime.now(timezone.utc).isoformat(), 'revision': revision,
        'sources': sources, 'cronJobs': schedules,
        'localCatalogSteps': [{k:r.get(k) for k in ['id', 'title', 'enabled', 'steps']} for r in scope],
        'railwayServices': services, 'productionWrites': 0, 'jobsInvoked': 0}
    save('inspection.json', result)
    save('manifest.json', {'files': {str(p.relative_to(out)): hashlib.sha256(p.read_bytes()).hexdigest()
        for p in sorted(out.rglob('*')) if p.is_file()}})
    print(json.dumps({'revision': revision, 'sources': sources, 'cronJobs': schedules, 'railwayServices': services}, indent=2))


if __name__ == '__main__': main()
