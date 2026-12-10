import importlib.util
import os
import sys
import types
import unittest
from pathlib import Path
from unittest.mock import MagicMock, patch

ROOT = Path(__file__).resolve().parents[1]
LAKEBASE = {'LAKEBASE_HOST': 'h', 'LAKEBASE_DATABASE': 'd', 'LAKEBASE_USER': 'u',
            'LAKEBASE_PASSWORD': 'p', 'LAKEBASE_SSLROOTCERT': '/ca.pem'}
NEON = {'STEELTRAP_DB_BACKEND': 'neon', 'STEELTRAP_NEON_URL': 'postgresql://n/db?sslmode=require'}


def load(path):
    psycopg = types.ModuleType('psycopg'); psycopg.connect = MagicMock()
    rows = types.ModuleType('psycopg.rows'); rows.dict_row = object()
    with patch.dict(sys.modules, {'psycopg': psycopg, 'psycopg.rows': rows}):
        sys.path.insert(0, str(path.parent)); sys.path.insert(0, str(ROOT))
        try:
            spec = importlib.util.spec_from_file_location(path.stem + '_under_test', path)
            module = importlib.util.module_from_spec(spec); spec.loader.exec_module(module)
        finally:
            del sys.path[:2]
    return module, psycopg


class DatabaseTargetTest(unittest.TestCase):
    def check(self, module):
        with patch.dict(os.environ, LAKEBASE, clear=True):
            self.assertEqual(module.database_target(), ('', {
                'host': 'h', 'dbname': 'd', 'user': 'u', 'password': 'p',
                'sslmode': 'verify-full', 'sslrootcert': '/ca.pem'}))
        with patch.dict(os.environ, {**LAKEBASE, **NEON}, clear=True):
            self.assertEqual(module.database_target(), (NEON['STEELTRAP_NEON_URL'], {}))
        for env in ({**LAKEBASE, 'STEELTRAP_DB_BACKEND': 'databricks'}, {'STEELTRAP_DB_BACKEND': 'neon'}):
            with patch.dict(os.environ, env, clear=True), self.assertRaises(RuntimeError):
                module.database_target()

    def test_read_qa_sample(self):
        self.check(load(ROOT / 'read_qa_sample.py')[0])

    def test_owned_since_connection_keeps_read_only_options_on_neon(self):
        module, psycopg = load(ROOT / 'audit' / 'collect_owned_since_full.py')
        self.check(module)
        with patch.dict(os.environ, NEON, clear=True):
            module.connection()
        args, kwargs = module.psycopg.connect.call_args
        self.assertEqual(args, (NEON['STEELTRAP_NEON_URL'],))
        self.assertEqual(kwargs['options'], '-c default_transaction_read_only=on -c statement_timeout=30000')
        self.assertNotIn('host', kwargs)

    def test_qa_lifecycle_workflow_holds(self):
        self.check(load(ROOT.parent / 'qa-lifecycle' / 'workflow_holds.py')[0])


if __name__ == '__main__':
    unittest.main()
