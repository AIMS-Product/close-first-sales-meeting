"""Read only structured pilot events; never persist raw dependency logs or variables."""
import argparse,json,subprocess
from pathlib import Path
parser=argparse.ArgumentParser();parser.add_argument('--deployment',required=True);parser.add_argument('--output',required=True)
a=parser.parse_args();out=Path(a.output)
if out.exists():raise RuntimeError('new_event_evidence_path_required')
p=subprocess.run(['/opt/homebrew/bin/railway','logs',a.deployment,'--service','65aa6834-caaa-436a-9ed3-a4b18809d5a6',
 '--project','36a4904d-3a53-455c-8a21-dd9a3a8ceb6e','--environment','production','--lines','100','--json'],capture_output=True,text=True,timeout=40)
if p.returncode:raise RuntimeError('pilot_events_unavailable')
events=[]
for line in p.stdout.splitlines():
 try:row=json.loads(line)
 except json.JSONDecodeError:continue
 event=row
 if not row.get('event'):
  try:event=json.loads(row.get('message',''))
  except (json.JSONDecodeError,TypeError):continue
 if isinstance(event,dict) and str(event.get('event','')).startswith('recurring_'):
  events.append({k:event[k] for k in ['event','at','mode','policyDigest','configurationDigest','results','code'] if k in event})
out.write_text(json.dumps(events,indent=2)+'\n')
print(json.dumps({'events':events,'count':len(events)}))
