"""Storage capability metadata in a forced read-only transaction; no schema/data writes."""
import argparse
from datetime import datetime, timezone
import json
import os
from pathlib import Path

import psycopg
from psycopg.rows import dict_row
import requests


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--output', required=True)
    args = parser.parse_args()
    os.umask(0o077)
    output = Path(args.output)
    if output.exists():
        raise ValueError('Refuse to overwrite evidence')
    with psycopg.connect(host=os.environ['LAKEBASE_HOST'], dbname=os.environ['LAKEBASE_DATABASE'],
                         user=os.environ['LAKEBASE_USER'], password=os.environ['LAKEBASE_PASSWORD'],
                         sslmode='verify-full', sslrootcert=os.environ.get('LAKEBASE_SSLROOTCERT') or requests.certs.where(),
                         connect_timeout=20, row_factory=dict_row,
                         options='-c default_transaction_read_only=on -c statement_timeout=15000') as connection:
        with connection.transaction():
            connection.execute('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY')
            connection.execute("select set_config('app.company_id',%s,true)", ('88a28173-2a61-4cbb-92ea-f6b8be4592f3',))
            identity = connection.execute('''select current_database() database,current_user reader_role,
              current_setting('transaction_read_only') read_only,current_setting('transaction_isolation') isolation,
              transaction_timestamp() captured_at,txid_current_snapshot() source_snapshot,
              has_database_privilege(current_user,current_database(),'CREATE') can_create_schema,
              has_schema_privilege(current_user,'app','USAGE') app_usage,
              has_schema_privilege(current_user,'app','CREATE') app_create''').fetchone()
            if identity['read_only'] != 'on' or identity['isolation'] != 'repeatable read':
                raise ValueError('Read-only transaction required')
            tls = connection.execute('select ssl,version,cipher from pg_stat_ssl where pid=pg_backend_pid()').fetchone()
            namespaces = connection.execute("select nspname from pg_namespace where nspname in ('app','crm_release','crm_workflow_control') order by nspname").fetchall()
            tables = connection.execute('''select n.nspname schema,c.relname name,c.relrowsecurity rls_enabled,
              c.relforcerowsecurity rls_forced,has_table_privilege(c.oid,'SELECT') can_select,
              has_table_privilege(c.oid,'INSERT') can_insert,has_table_privilege(c.oid,'UPDATE') can_update
              from pg_class c join pg_namespace n on n.oid=c.relnamespace
              where n.nspname='app' and c.relname in ('close_owner_since_current','close_owner_since_queue','close_owner_since_scan')
              order by c.relname''').fetchall()
            checkpoint = connection.execute('select scanned_through from app.close_owner_since_scan where company_id=%s', ('88a28173-2a61-4cbb-92ea-f6b8be4592f3',)).fetchone()
            columns = connection.execute("""select table_name,column_name,data_type from information_schema.columns
              where table_schema='app' and table_name in ('close_owner_since_current','close_owner_since_queue','close_owner_since_scan')
              order by table_name,ordinal_position""").fetchall()
    report = {'captured_at': datetime.now(timezone.utc).isoformat(), 'identity': identity, 'tls': tls,
              'namespaces': namespaces, 'ownership_scan_checkpoint': checkpoint, 'existing_ownership_control': tables, 'columns': columns,
              'database_data_writes': 0, 'schema_changes': 0, 'ledger_reads': 0, 'ledger_writes': 0,
              'note': 'Permission metadata is feasibility evidence, not proof of a deployed new store or authorization to create it.'}
    output.write_text(json.dumps(report, default=str, indent=2))
    print(json.dumps({'captured': True, 'read_only': identity['read_only'], 'tls': bool(tls and tls['ssl']),
                      'can_create_schema': identity['can_create_schema'], 'existing_control_tables': len(tables),
                      'schema_changes': 0, 'database_data_writes': 0}))


if __name__ == '__main__':
    main()
