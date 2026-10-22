"""Read-only Lakebase corroboration for exactly the saved initial-wave candidates."""
import argparse
import hashlib
import json
import os
from pathlib import Path
from collect_owned_since_full import COMPANY, ORG, connection, load_credentials, save


def collect(capture,output):
    rows=json.loads((capture/'screening.json').read_text());ids=sorted(r['leadId'] for r in rows if r['decision']=='candidate')
    if not ids or len(ids)!=len(set(ids)):raise RuntimeError('exact_candidate_scope_required')
    with connection() as conn:
        conn.execute('set transaction isolation level repeatable read read only')
        conn.execute("select set_config('app.company_id',%s,true),set_config('app.close_organization_id',%s,true)",(COMPANY,ORG))
        identity=conn.execute("select current_database() database,current_user runtime_role,current_setting('transaction_read_only') read_only,transaction_timestamp() captured_at,txid_current_snapshot() snapshot").fetchone()
        if identity['read_only']!='on':raise RuntimeError('read_only_required')
        owners=conn.execute("select lead_id,owner_id,event_id,since_at,verified_at,updated_at from app.close_owner_since_current where company_id=%s and lead_id=any(%s) order by lead_id",(COMPANY,ids)).fetchall()
        actions=conn.execute("select lead_id,owner_event_id,state,verified_at,plan_digest,plan from crm_release.owned_since_action where company_id=%s and organization_id=%s and lead_id=any(%s) order by lead_id,intended_at",(COMPANY,ORG,ids)).fetchall()
        serving=conn.execute("select lead_id,canonical_subject_id,owner_id,owner_name,first_held_meeting_at,upcoming_meeting_at,next_task_due_at,generated_at,source_freshness_json from serving.leads_pipeline_current where company_id=%s and lead_id=any(%s) order by lead_id",(COMPANY,ids)).fetchall()
        facts=conn.execute("""select m.id,m.provider_subject_id,m.canonical_subject_id,m.meeting_id,m.meeting_kind,m.meeting_status,
            m.meeting_at,m.meeting_occurrence_at,m.meeting_date,m.meeting_time_basis,m.booked_at,m.canceled_at,m.rescheduled_at,
            m.provider_user_id,m.closer_provider_user_id,m.meeting_title,m.source_refs,m.generated_at,m.meeting_source_watermark_at
            from semantic.meeting_fact m where m.company_id=%s and m.source_domain='crm' and m.provider='close'
            and (m.provider_subject_id=any(%s) or m.canonical_subject_id in
                (select canonical_subject_id from serving.leads_pipeline_current where company_id=%s and lead_id=any(%s)))
            order by m.provider_subject_id,m.meeting_at,m.id""",(COMPANY,ids,COMPANY,ids)).fetchall()
    save(output/'lakebase-current.json',{'identity':identity,'leadIds':ids,'owners':owners,'actions':actions,'serving':serving,'meetingFacts':facts,
        'candidateScreeningSha256':hashlib.sha256((capture/'screening.json').read_bytes()).hexdigest(),
        'sourceScope':'Exact saved candidate IDs only; current mutable ownership/journal and serving/semantic projections; no immutable ledger reads or writes',
        'productionWrites':0,'ledgerMutations':0})
    print(json.dumps({'candidates':len(ids),'ownershipRows':len(owners),'dateJournalRows':len(actions),'servingRows':len(serving),'meetingFacts':len(facts),'productionWrites':0}))


if __name__=='__main__':
    parser=argparse.ArgumentParser(description=__doc__);parser.add_argument('--capture',required=True);parser.add_argument('--output',required=True)
    args=parser.parse_args();os.umask(0o077);output=Path(args.output);output.mkdir(parents=True,mode=0o700,exist_ok=False)
    load_credentials();collect(Path(args.capture),output)
