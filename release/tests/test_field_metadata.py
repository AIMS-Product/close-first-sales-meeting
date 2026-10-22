import copy
from datetime import datetime, timedelta, timezone
import json
from pathlib import Path
import sys
import tempfile
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from field_metadata import read_field_metadata


class FieldMetadataTest(unittest.TestCase):
    def setUp(self):
        self.at = datetime(2026, 10, 22, 19, 0, tzinfo=timezone.utc)
        self.fields = {'owner': 'cf_owner', 'since': 'cf_since'}
        self.org = 'orga_test'
        self.definitions = {key: {'id': field, 'organization_id': self.org} for key, field in self.fields.items()}
        self.statuses = {key: [{'id': 'stat_' + key, 'organization_id': self.org}] for key in ('lead', 'opportunity')}
        self.calls = []

    def get(self, path):
        self.calls.append(path)
        if path.startswith('/custom_field/'):
            return copy.deepcopy(next(row for row in self.definitions.values() if row['id'] in path))
        return {'data': copy.deepcopy(self.statuses[path.split('/')[2]])}

    def cache(self):
        return {'organizationId': self.org, 'fields': self.fields,
                'definitions': self.definitions, 'statuses': self.statuses,
                'metadataCapturedAt': (self.at - timedelta(seconds=20)).isoformat()}

    def read(self, cache):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / 'raw.json'
            path.write_text(json.dumps(cache))
            return read_field_metadata(self.get, self.fields, self.org, path, lambda: self.at)

    def test_reads_fresh_native_metadata_by_default(self):
        definitions, statuses, stamp, source = read_field_metadata(self.get, self.fields, self.org, at=lambda: self.at)
        self.assertEqual(len(self.calls), 4)
        self.assertEqual(definitions, self.definitions)
        self.assertEqual(statuses, self.statuses)
        self.assertEqual(stamp, self.at.isoformat())
        self.assertEqual(source['mode'], 'fresh_native_metadata')

    def test_reuses_only_metadata_and_never_renews_its_timestamp(self):
        cached = self.cache()
        cached['rows'] = [{'lead': {'id': 'must_not_be_reused'}}]
        definitions, statuses, stamp, source = self.read(cached)
        self.assertEqual(self.calls, [])
        self.assertEqual((definitions, statuses), (self.definitions, self.statuses))
        self.assertEqual(stamp, cached['metadataCapturedAt'])
        self.assertEqual(len(source['sha256']), 64)
        self.assertEqual(source['mode'], 'reused_native_metadata')
        self.assertNotIn('rows', source)

    def test_rejects_stale_future_naive_foreign_missing_or_malformed_cache(self):
        for kind in ('stale', 'future', 'naive', 'foreign', 'fields', 'definition', 'status', 'empty', 'malformed'):
            with self.subTest(kind=kind):
                cached = copy.deepcopy(self.cache())
                if kind == 'stale': cached['metadataCapturedAt'] = (self.at - timedelta(seconds=31)).isoformat()
                if kind == 'future': cached['metadataCapturedAt'] = (self.at + timedelta(seconds=1)).isoformat()
                if kind == 'naive': cached['metadataCapturedAt'] = '2026-10-22T19:00:00'
                if kind == 'foreign': cached['organizationId'] = 'orga_other'
                if kind == 'fields': cached['fields']['owner'] = 'cf_other'
                if kind == 'definition': cached['definitions']['since']['organization_id'] = 'orga_other'
                if kind == 'status': cached['statuses']['lead'][0]['organization_id'] = 'orga_other'
                if kind == 'empty': cached['statuses']['opportunity'] = []
                if kind == 'malformed': cached['metadataCapturedAt'] = 'invalid'
                self.calls = []
                _, _, stamp, source = self.read(cached)
                self.assertEqual(len(self.calls), 4)
                self.assertEqual(stamp, self.at.isoformat())
                self.assertEqual(source['mode'], 'fresh_native_metadata')
                self.assertTrue(source['cacheRejectedReason'])

    def test_chain_keeps_original_time_and_expires(self):
        cached = self.cache()
        _, _, stamp, _ = self.read(cached)
        self.at += timedelta(seconds=11)
        cached['metadataCapturedAt'] = stamp
        self.read(cached)
        self.assertEqual(len(self.calls), 4)

    def test_fails_closed_on_invalid_native_metadata(self):
        self.statuses['lead'][0]['organization_id'] = 'orga_other'
        with self.assertRaisesRegex(ValueError, 'contract unverified'):
            read_field_metadata(self.get, self.fields, self.org, at=lambda: self.at)

if __name__ == '__main__':
    unittest.main()
