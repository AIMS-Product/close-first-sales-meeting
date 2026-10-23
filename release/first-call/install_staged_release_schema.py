"""Install only reviewed mutable release journal; reuse existing schema-owner auth."""
import argparse
import hashlib
import json
import os
from datetime import datetime, timezone
from pathlib import Path
from install_date_schema import owner_connection, COMPANY, ORG

RELATION = 'crm_release.staged_release_action'

def catalog(conn):
    table = conn.execute("""select pg_get_userbyid(relowner) owner,relrowsecurity rls,
        relforcerowsecurity forced from pg_class where oid=to_regclass(%s)""", (RELATION,)).fetchone()
    policies = conn.execute("""select policyname,qual,with_check from pg_policies
        where schemaname='crm_release' and tablename='staged_release_action'""").fetchall()
    role = conn.execute("select rolsuper,rolbypassrls from pg_roles where rolname='st_gateway_writer'").fetchone()
    privileges = None
    if table:
        privileges = conn.execute("""select
          has_table_privilege('st_gateway_writer',%s,'SELECT') can_read,
          has_table_privilege('st_gateway_writer',%s,'INSERT') can_insert,
          has_table_privilege('st_gateway_writer',%s,'UPDATE') broad_update,
          has_table_privilege('st_gateway_writer',%s,'DELETE') can_delete,
          has_column_privilege('st_gateway_writer',%s,'state','UPDATE') state_update,
          has_column_privilege('st_gateway_writer',%s,'verified_at','UPDATE') verified_update""",
          (RELATION,)*6).fetchone()
    return dict(table=table, policies=policies, role=role, privileges=privileges)

def valid(c):
    p=c['privileges'];t=c['table'];role=c['role']
    return (t and t['owner']=='dom@aimanagingservices.com' and t['rls'] and t['forced']
        and len(c['policies'])==1 and c['policies'][0]['policyname']=='staged_release_tenant'
        and role and not role['rolsuper'] and not role['rolbypassrls']
        and p and p['can_read'] and p['can_insert'] and p['state_update'] and p['verified_update']
        and not p['broad_update'] and not p['can_delete'])

def main():
    parser=argparse.ArgumentParser()
    parser.add_argument('--mode',required=True,choices=['rehearse','apply'])
    parser.add_argument('--expect-sha256',required=True)
    parser.add_argument('--output',required=True)
    a=parser.parse_args();out=Path(a.output)
    if out.exists() or not out.parent.is_dir(): raise RuntimeError('new_evidence_path_required')
    sql=(Path(__file__).resolve().parents[1]/'sql/004_staged_release_journal.sql').read_bytes()
    sha=hashlib.sha256(sql).hexdigest()
    if sha!=a.expect_sha256: raise RuntimeError('reviewed_journal_sql_changed')
    # The checked-in candidate has a single explicit transaction; keep it controlled here.
    source=sql.decode();start=source.index('BEGIN;')+len('BEGIN;')
    source=source[start:source.rindex('COMMIT;')]
    os.umask(0o077)
    with owner_connection() as conn:
        conn.execute('select pg_advisory_lock(hashtextextended(%s,0))',(COMPANY+'/'+ORG,))
        try:
            before=catalog(conn)
            if before['table']: raise RuntimeError('existing_journal_requires_independent_review')
            with conn.transaction(force_rollback=a.mode=='rehearse'):
                conn.execute(source)
                during=catalog(conn)
                if not valid(during): raise RuntimeError('journal_role_or_rls_unverified')
            after=catalog(conn)
            if (a.mode=='apply' and not valid(after)) or (a.mode=='rehearse' and after['table']):
                raise RuntimeError('journal_commit_or_rollback_unverified')
            report=dict(capturedAt=datetime.now(timezone.utc).isoformat(),mode=a.mode,
                sqlSha256=sha,before=before,during=during,after=after,
                committedTables=int(a.mode=='apply'),closeWrites=0,ledgerWrites=0,sharedHoldChanges=0)
            out.write_text(json.dumps(report,indent=2)+'\n')
            print(json.dumps(dict(mode=a.mode,verified=True,committedTables=report['committedTables'],closeWrites=0,ledgerWrites=0)))
        finally:conn.execute('select pg_advisory_unlock(hashtextextended(%s,0))',(COMPANY+'/'+ORG,))
if __name__=='__main__':main()
