"""Build a minimal deployment context, excluding credentials and customer evidence."""
import argparse
import hashlib
import json
from pathlib import Path
import shutil

parser=argparse.ArgumentParser()
parser.add_argument('--output',required=True)
a=parser.parse_args()
root=Path(__file__).resolve().parents[2];out=Path(a.output)
out.mkdir(mode=0o700,exist_ok=False)
files=['update_field.py','lane2_roster.py','release/package.json','release/read_qa_sample.py','release/field_metadata.py']
files += ['release/audit/'+name for name in ['collect_closer_cohort.py','collect_owned_since_full.py','collect_initial_wave.py','collect_initial_cleanup.py']]
if (root/'release/package-lock.json').exists():files.append('release/package-lock.json')
files += [str(p.relative_to(root)) for p in (root/'release/src').rglob('*.ts')]
manifest={}
for name in files:
 p=root/name;target=out/name;target.parent.mkdir(parents=True,exist_ok=True)
 shutil.copyfile(p,target);manifest[name]=hashlib.sha256(p.read_bytes()).hexdigest()
for name in ['Dockerfile','railway.toml','maintenance.railway.toml']:
 p=root/'release/deploy'/name;shutil.copyfile(p,out/name);manifest[name]=hashlib.sha256(p.read_bytes()).hexdigest()
(out/'source-manifest.json').write_text(json.dumps(manifest,indent=2)+'\n')
print(json.dumps({'output':str(out),'files':len(manifest),'credentials':0,'customerEvidenceFiles':0}))
