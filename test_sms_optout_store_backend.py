import os
import sys
import types
import unittest
from unittest.mock import MagicMock, patch

import sms_optout_store

LAKEBASE = {"LAKEBASE_HOST": "h", "LAKEBASE_DATABASE": "d", "LAKEBASE_USER": "u",
            "LAKEBASE_PASSWORD": "p", "LAKEBASE_SSLROOTCERT": "/ca.pem"}


def fake_psycopg():
    module = types.ModuleType("psycopg")
    module.connect = MagicMock()
    rows = types.ModuleType("psycopg.rows")
    rows.dict_row = object()
    return module, rows


class BackendTest(unittest.TestCase):
    def connect(self, env):
        psycopg, rows = fake_psycopg()
        with patch.dict(os.environ, env, clear=True), \
                patch.dict(sys.modules, {"psycopg": psycopg, "psycopg.rows": rows}):
            sms_optout_store.connect()
        return psycopg.connect

    def assert_session(self, connect):
        executed = [call.args for call in connect.return_value.execute.call_args_list]
        self.assertEqual(executed, [("SET statement_timeout='10s'",),
                                    ("SELECT set_config('app.company_id',%s,false)", (sms_optout_store.COMPANY,))])

    def test_default_is_lakebase_unchanged(self):
        connect = self.connect(LAKEBASE)
        args, kwargs = connect.call_args
        self.assertEqual(args, ("",))
        self.assertEqual({k: kwargs[k] for k in ("host", "port", "dbname", "user", "sslmode", "sslrootcert",
                                                 "connect_timeout", "autocommit")},
                         {"host": "h", "port": "5432", "dbname": "d", "user": "u", "sslmode": "verify-full",
                          "sslrootcert": "/ca.pem", "connect_timeout": 20, "autocommit": True})
        self.assert_session(connect)

    def test_neon_uses_url(self):
        connect = self.connect({"STEELTRAP_DB_BACKEND": "neon",
                                "STEELTRAP_NEON_URL": "postgresql://x/y?sslmode=require"})
        args, kwargs = connect.call_args
        self.assertEqual(args, ("postgresql://x/y?sslmode=require",))
        self.assertNotIn("host", kwargs)
        self.assertNotIn("sslrootcert", kwargs)
        self.assert_session(connect)

    def test_bad_flag_and_missing_url_fail(self):
        with self.assertRaises(RuntimeError):
            self.connect({**LAKEBASE, "STEELTRAP_DB_BACKEND": "databricks"})
        with self.assertRaises(RuntimeError):
            self.connect({"STEELTRAP_DB_BACKEND": "neon"})


if __name__ == "__main__":
    unittest.main()
