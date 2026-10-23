"""Change only the bounded pilot's execution settings through the inspected native API."""
import argparse,json,os
from pathlib import Path
import requests
SERVICE='65aa6834-caaa-436a-9ed3-a4b18809d5a6';ENVIRONMENT='a4814962-cf90-46bd-aa12-74b7482246be'
parser=argparse.ArgumentParser();parser.add_argument('--schedule',choices=['off','pilot'],required=True);parser.add_argument('--output',required=True)
a=parser.parse_args();out=Path(a.output)
if out.exists():raise RuntimeError('new_settings_evidence_required')
u=json.loads((Path.home()/'.railway/config.json').read_text())['user']
s=requests.Session();s.headers['Authorization']='Bearer '+(u.get('token') or u.get('accessToken'))
def query(q,v):
 r=s.post('https://backboard.railway.com/graphql/v2',json={'query':q,'variables':v},timeout=30);r.raise_for_status();d=r.json()
 if d.get('errors'):raise RuntimeError('native_pilot_configuration_failed')
 return d['data']
read='query($env:String!,$service:String!){serviceInstance(environmentId:$env,serviceId:$service){id serviceId environmentId cronSchedule restartPolicyType startCommand builder dockerfilePath}}'
variables={'env':ENVIRONMENT,'service':SERVICE};before=query(read,variables)['serviceInstance']
if before['serviceId']!=SERVICE or before['environmentId']!=ENVIRONMENT:raise RuntimeError('pilot_service_identity_mismatch')
settings={'dockerfilePath':'/Dockerfile','startCommand':'node --import tsx src/release/runRecurringJob.ts','restartPolicyType':'NEVER','cronSchedule':None if a.schedule=='off' else '7,22,37,52 * * * *'}
# Exactly one known service/environment; no owner worker, HOT, gateway or shared settings.
changed=query('mutation($env:String!,$service:String!,$input:ServiceInstanceUpdateInput!){serviceInstanceUpdate(environmentId:$env,serviceId:$service,input:$input)}',{**variables,'input':settings})
after=query(read,variables)['serviceInstance']
if changed.get('serviceInstanceUpdate') is not True or any(after[k]!=v for k,v in settings.items()):raise RuntimeError('pilot_settings_readback_mismatch')
os.umask(0o077);out.write_text(json.dumps({'before':before,'after':after,'updated':settings,'serviceCount':1},indent=2)+'\n')
print(json.dumps({'verified':True,'settings':after}))
