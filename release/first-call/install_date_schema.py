"""Bounded installation of only the reviewed first-call date control schema."""
import argparse
from datetime import datetime, timezone
import hashlib
import json
import os
from pathlib import Path
import re
import subprocess

import psycopg
from psycopg.rows import dict_row
import requests

COMPANY = '88a28173-2a61-4cbb-92ea-f6b8be4592f3'
ORG = 'orga_Qwbx9tyUrl7Jdjurg9xJ8N6w1MN4PD2NQOgIhd8r7rC'
TABLES = ['owned_since_pin', 'owned_since_action']


def owner_connection():
    environment = dict(os.environ)
    environment.pop('DATABRICKS_TOKEN', None)
    environment.pop('DATABRICKS_PAT', None)

    def cli(arguments):
        result = subprocess.run(['/opt/homebrew/bin/databricks', *arguments,
            '--profile', 'DEFAULT', '-o', 'json'], env=environment,
            capture_output=True, text=True, timeout=60)
        if result.returncode:
            raise RuntimeError('existing_schema_owner_auth_failed')
        return json.loads(result.stdout)

    account = cli(['current-user', 'me'])
    if account.get('userName') != 'dom@aimanagingservices.com':
        raise RuntimeError('schema_owner_identity_mismatch')
    credential = cli(['postgres', 'generate-database-credential',
        'projects/steeltrap-staging/branches/production/endpoints/primary'])
    return psycopg.connect(
        host='ep-little-hat-d89b377l.database.us-east-2.cloud.databricks.com',
        dbname='databricks_postgres', user=account['userName'], password=credential['token'],
        sslmode='verify-full', sslrootcert=requests.certs.where(), connect_timeout=20,
        row_factory=dict_row, autocommit=True,
        options='-c statement_timeout=15000 -c lock_timeout=5000')


def catalog(connection):
    tables = connection.execute("""select c.relname,pg_get_userbyid(c.relowner) owner,
        c.relrowsecurity rls,c.relforcerowsecurity forced
        from pg_class c join pg_namespace n on n.oid=c.relnamespace
        where n.nspname='crm_release' and c.relname=any(%s) order by c.relname""", (TABLES,)).fetchall()
    policies = connection.execute("""select tablename,policyname,qual,with_check from pg_policies
        where schemaname='crm_release' and tablename=any(%s) order by tablename""", (TABLES,)).fetchall()
    runtime = connection.execute("""select rolname,rolsuper,rolbypassrls from pg_roles
        where rolname='st_gateway_writer'""").fetchone()
    privileges = []
    for row in tables:
        name = 'crm_release.' + row['relname']
        privileges.append(connection.execute("""select %s as relation,
            has_table_privilege('st_gateway_writer',%s,'SELECT') as can_read,
            has_table_privilege('st_gateway_writer',%s,'INSERT') as can_insert,
            has_table_privilege('st_gateway_writer',%s,'UPDATE') as broad_update,
            has_table_privilege('st_gateway_writer',%s,'DELETE') as can_delete""",
            (name, name, name, name, name)).fetchone())
    return {'tables': tables, 'policies': policies, 'runtime_role': runtime, 'privileges': privileges}


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--mode', required=True, choices=['rehearse', 'apply'])
    parser.add_argument('--expect-sha256', required=True)
    parser.add_argument('--output', required=True)
    args = parser.parse_args()
    output = Path(args.output)
    if output.exists() or not output.parent.is_dir():
        raise RuntimeError('new_existing_private_evidence_directory_required')
    migration = (Path(__file__).resolve().parent.parent / 'sql/003_owned_since_projection.sql').read_bytes()
    sha = hashlib.sha256(migration).hexdigest()
    if sha != args.expect_sha256:
        raise RuntimeError('reviewed_date_schema_bytes_changed')
    source = re.sub(r'^.*?\bBEGIN;\s*', '', migration.decode(), count=1, flags=re.S)
    source = re.sub(r'\s*COMMIT;\s*$', '', source)
    if re.search(r'\b(COMMIT|ROLLBACK)\s*;', source, re.I):
        raise RuntimeError('unexpected_nested_transaction')
    os.umask(0o077)
    with owner_connection() as connection:
        connection.execute('select pg_advisory_lock(hashtextextended(%s,0))', (COMPANY + '/' + ORG,))
        try:
            before = catalog(connection)
            if before['tables']:
                raise RuntimeError('existing_date_tables_require_independent_review')
            if connection.execute("select to_regnamespace('crm_workflow_control') as shared").fetchone()['shared'] is not None:
                raise RuntimeError('shared_control_installed_requires_integration')
            with connection.transaction(force_rollback=args.mode == 'rehearse'):
                connection.execute(source)
                after = catalog(connection)
                role = after['runtime_role']
                if (len(after['tables']) != 2 or len(after['policies']) != 2 or not role
                        or role['rolsuper'] or role['rolbypassrls']
                        or not all(row['rls'] and row['forced'] and row['owner'] == 'dom@aimanagingservices.com' for row in after['tables'])
                        or not all(row['can_read'] and row['can_insert'] and not row['broad_update'] and not row['can_delete'] for row in after['privileges'])):
                    raise RuntimeError('date_schema_permissions_or_rls_unverified')
            committed = catalog(connection)
            if len(committed['tables']) != (2 if args.mode == 'apply' else 0):
                raise RuntimeError('date_schema_commit_or_rollback_unverified')
            report = {'captured_at': datetime.now(timezone.utc).isoformat(), 'mode': args.mode,
                'sql_sha256': sha, 'before': before, 'during': after, 'readback': committed,
                'committed_schema_changes': 1 if args.mode == 'apply' else 0,
                'shared_schema_changes': 0, 'close_writes': 0, 'ledger_writes': 0}
            output.write_text(json.dumps(report, indent=2) + '\n')
            print(json.dumps({'mode': args.mode, 'verified': True, 'committed_tables': len(committed['tables']),
                'sql_sha256': sha, 'close_writes': 0, 'ledger_writes': 0}))
        finally:
            connection.execute('select pg_advisory_unlock(hashtextextended(%s,0))', (COMPANY + '/' + ORG,))


if __name__ == '__main__':
    main()
