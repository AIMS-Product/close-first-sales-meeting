"""Proposed committed replacement for the inline base64 Railway start command.

Reconstructed from the described behaviour of the live inline wrapper (not its
exact bytes): diff against the decoded original before adopting. It adds only
the STEELTRAP_DB_BACKEND switch (via workflow_holds.database_target); the
preflight reads and the worker entry point are otherwise unchanged.
Proposed start command: python -I -B /app/close_status_start.py
"""
import os
import sys

sys.path.insert(0, '/app')
from workflow_holds import PostgresStore, database_target  # noqa: E402

assert os.environ.get('WORKFLOW_HOLD_BACKEND') == 'postgres'
assert os.environ.get('WORKFLOW_HOLDS_REQUIRED') == '1'


def preflight():
    import psycopg
    from psycopg.rows import dict_row
    conninfo, target = database_target()
    with psycopg.connect(conninfo, **target, row_factory=dict_row,
                         options='-c default_transaction_read_only=on -c statement_timeout=10000') as connection:
        with connection.transaction():
            connection.execute('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY')
            tenant = connection.execute(
                "select value from crm_workflow_control.workflow_meta where key='tenant'").fetchone()
            if not tenant or tenant['value'] != PostgresStore.TENANT:
                raise SystemExit('workflow tenant mismatch')
            connection.execute(
                "select distinct lead_id from crm_workflow_control.workflow_write where state='uncertain'").fetchall()


if __name__ == '__main__':
    preflight()
    import close_status_cycle as worker
    import close_status_maintenance  # noqa: F401  (preview, imported by the live wrapper)
    import close_status_policy  # noqa: F401
    raise SystemExit(worker.main())
