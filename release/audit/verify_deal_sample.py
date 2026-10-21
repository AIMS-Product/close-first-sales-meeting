"""Independent exact-lead deal reads to verify the full audit's embedded deal source."""
import argparse
import json
from pathlib import Path
import runpy


def main():
    parser=argparse.ArgumentParser()
    parser.add_argument('directory',type=Path)
    args=parser.parse_args()
    root=args.directory
    api=runpy.run_path(str(Path(__file__).with_name('collect_owned_since_full.py')))
    api['load_credentials']()
    reader=api['Reader'](root,'independent-deals')
    def lines(name): return [json.loads(line) for line in (root/name).read_text().splitlines()]
    closing=json.loads((root/'closing-details-coverage.json').read_text())
    replaced=set(closing['lead_ids'])
    rows=[row for row in lines('native-opportunities.jsonl') if row['lead_id'] not in replaced]+lines('closing-opportunities.jsonl')
    grouped={}
    for row in rows:grouped.setdefault(row['lead_id'],[]).append(row)
    coverage=json.loads((root/'details-coverage.json').read_text())['lead_ids']
    selected={lead for lead,items in grouped.items() if len(items)>1}
    selected.update(sorted({row['lead_id'] for row in rows if row['status_type']=='won'})[:10])
    selected.update(sorted(set(coverage)-set(grouped))[:5])
    previous=Path(__file__).resolve().parents[1]/'evidence/owned-since-pilot-20261021-before/raw.json'
    selected.update(row['lead']['id'] for row in json.loads(previous.read_text())['rows'])
    keys=['id','user_id','pipeline_id','status_id','status_type']
    results=[]
    for index,lead in enumerate(sorted(selected)):
        native=api['pages'](reader,'/opportunity/',[lead],['id','organization_id','lead_id',*keys[1:]])
        project=lambda items:sorted([{key:row.get(key) for key in keys} for row in items],key=lambda row:row['id'])
        results.append({'leadId':lead,'matches':project(native)==project(grouped.get(lead,[])),
            'expected':project(grouped.get(lead,[])),'native':project(native)})
        if index%20==0:print(json.dumps({'phase':'independent_deals','checked':index+1,'of':len(selected)}),flush=True)
    api['save'](root/'independent-deal-check.json',{'checked_leads':len(results),
        'matching_leads':sum(row['matches'] for row in results),'mismatches':[row for row in results if not row['matches']],
        'results':results,'production_writes':0})
    api['save'](root/'independent-deals-http-trace.json',reader.trace)
    print(json.dumps({'checked_leads':len(results),'matching_leads':sum(row['matches'] for row in results),'production_writes':0}))
    if not all(row['matches'] for row in results):raise RuntimeError('independent_deal_source_changed_or_mismatched')


if __name__=='__main__':main()
