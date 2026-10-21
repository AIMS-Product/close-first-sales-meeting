"""QA-owned IPC adapter to the shared owner's PostgreSQL store and tenant fence.

No Close calls, DDL, hold expiry-clear or hold removal operation exists here.
"""
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import sys


def main():
    module_path, expected_hash, tenant, database, test_socket = sys.argv[1:]
    path = Path(module_path).resolve()
    if hashlib.sha256(path.read_bytes()).hexdigest() != expected_hash:
        raise ValueError('shared_module_hash_mismatch')
    spec = importlib.util.spec_from_file_location('shared_workflow_holds', path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    if tenant != module.PostgresStore.TENANT:
        raise ValueError('shared_tenant_mismatch')
    if test_socket:
        import psycopg
        if not test_socket.startswith('/private/tmp/lane1-qa-pg-') or database != 'postgres':
            raise ValueError('local_test_database_required')
        connection = psycopg.connect(host=test_socket, port=55439, dbname='postgres',
            user=os.environ['USER'], autocommit=True,
            options='-c search_path=crm_workflow_control -c statement_timeout=30000 -c lock_timeout=30000')
        store = module.PostgresStore(connection)
    else:
        if os.environ.get('LAKEBASE_DATABASE') != database:
            raise ValueError('shared_database_scope_mismatch')
        os.environ['WORKFLOW_HOLD_BACKEND'] = 'postgres'
        store = module.open_store()
    try:
        identity = store.raw.execute('SELECT current_database() AS database').fetchone()
        if identity['database'] != database:
            raise ValueError('shared_database_scope_mismatch')
        with store.serialized():
            print(json.dumps({'locked': True, 'backend': 'postgres', 'tenant': tenant, 'database': database}), flush=True)
            for line in sys.stdin:
                command = json.loads(line)
                operation = command.get('operation')
                lead_id = command.get('lead_id')
                if operation == 'close':
                    print(json.dumps({'closed': True}), flush=True)
                    return
                if not isinstance(lead_id, str) or not lead_id.startswith('lead_'):
                    raise ValueError('invalid_hold_lead')
                if operation == 'acquire_qa':
                    if store.holds(lead_id) or store.uncertain(lead_id):
                        raise ValueError('existing_hold_or_uncertain_write')
                    store.acquire(lead_id, 'qa', command['release_id'], command['entered_at'], command['deadline'],
                        {'original_closer_id': command['original_closer_id'], 'source': command['source'],
                         'entry_source': command['entry_source'], 'represented_person': command['represented_person']})
                    print(json.dumps({'acquired': True}), flush=True)
                elif operation == 'read':
                    print(json.dumps({'holds': store.holds(lead_id),
                                      'uncertainWrites': len(store.uncertain(lead_id))}), flush=True)
                else:
                    raise ValueError('unsupported_bridge_operation')
    finally:
        store.close()


if __name__ == '__main__':
    try:
        main()
    except Exception as error:
        # Do not emit provider details, connection strings or credentials over IPC.
        safe = str(error) if isinstance(error, ValueError) else 'shared_store_unavailable'
        print(json.dumps({'error': safe}), flush=True)
        sys.exit(1)
