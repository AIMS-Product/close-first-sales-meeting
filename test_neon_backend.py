import os
import sys
import types
import unittest
from unittest.mock import MagicMock, patch

import workflow_holds

LAKEBASE = {'LAKEBASE_HOST': 'h', 'LAKEBASE_DATABASE': 'd', 'LAKEBASE_USER': 'u',
            'LAKEBASE_PASSWORD': 'p', 'LAKEBASE_SSLROOTCERT': '/ca.pem'}
NEON = {'STEELTRAP_DB_BACKEND': 'neon', 'STEELTRAP_NEON_URL': 'postgresql://n/db?sslmode=require'}


def fake_psycopg():
    module = types.ModuleType('psycopg')
    module.connect = MagicMock()
    rows = types.ModuleType('psycopg.rows')
    rows.dict_row = object()
    return {'psycopg': module, 'psycopg.rows': rows}


class DatabaseTargetTest(unittest.TestCase):
    def test_default_is_lakebase_verify_full(self):
        with patch.dict(os.environ, LAKEBASE, clear=True):
            conninfo, target = workflow_holds.database_target()
        self.assertEqual(conninfo, '')
        self.assertEqual(target, {'host': 'h', 'dbname': 'd', 'user': 'u', 'password': 'p',
                                  'sslmode': 'verify-full', 'sslrootcert': '/ca.pem'})

    def test_neon_uses_url_only(self):
        with patch.dict(os.environ, {**LAKEBASE, **NEON}, clear=True):
            self.assertEqual(workflow_holds.database_target(), (NEON['STEELTRAP_NEON_URL'], {}))

    def test_bad_flag_and_missing_url_fail(self):
        for env in ({**LAKEBASE, 'STEELTRAP_DB_BACKEND': 'databricks'}, {'STEELTRAP_DB_BACKEND': 'neon'}):
            with patch.dict(os.environ, env, clear=True), self.assertRaises(RuntimeError):
                workflow_holds.database_target()

    def test_open_store_keeps_session_options_on_neon(self):
        modules = fake_psycopg()
        with patch.dict(os.environ, {**NEON, 'WORKFLOW_HOLD_BACKEND': 'postgres'}, clear=True), \
                patch.dict(sys.modules, modules), patch.object(workflow_holds, 'PostgresStore') as store:
            workflow_holds.open_store()
        args, kwargs = modules['psycopg'].connect.call_args
        self.assertEqual(args, (NEON['STEELTRAP_NEON_URL'],))
        self.assertTrue(kwargs['autocommit'])
        self.assertEqual(kwargs['options'],
                         '-c search_path=crm_workflow_control -c statement_timeout=30000 -c lock_timeout=30000')
        self.assertNotIn('host', kwargs)
        store.assert_called_once()


if __name__ == '__main__':
    unittest.main()
