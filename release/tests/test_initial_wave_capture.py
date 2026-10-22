import sys
import unittest
from datetime import datetime, timezone
from pathlib import Path
sys.path.insert(0,str(Path(__file__).resolve().parents[1]/'audit'))
from collect_initial_wave import due, census, SINCE, OWNER

class CaptureTests(unittest.TestCase):
    def test_boundary_and_utc_normalization(self):
        at=datetime(2026,10,22,18,tzinfo=timezone.utc)
        self.assertTrue(due({'custom.'+SINCE:'2026-09-22T18:00:00Z'},at))
        self.assertTrue(due({'custom.'+SINCE:'2026-09-22T18:00:00'},at))
        self.assertFalse(due({'custom.'+SINCE:'2026-09-22T18:00:01Z'},at))
    def test_missing_or_invalid_date_not_due(self):
        for raw in [None,'','bad','2026-09-31T00:00:00Z']:
            self.assertFalse(due({'custom.'+SINCE:raw},datetime.now(timezone.utc)))
    def reader(self,counts=(1,1),rows=None):
        class Fake:
            def __init__(self):self.counts=iter(counts)
            def count(self,query):return next(self.counts)
            def read(self,*args,**kwargs):return {'data':rows if rows is not None else [{'id':'lead_one','organization_id':'orga_Qwbx9tyUrl7Jdjurg9xJ8N6w1MN4PD2NQOgIhd8r7rC','custom.'+OWNER:'user_closer'}],'cursor':None}
        return Fake()
    def test_complete_census(self):
        self.assertEqual(len(census(self.reader(),['user_closer'])['rows']),1)
    def test_census_change_rejected(self):
        with self.assertRaisesRegex(RuntimeError,'census_changed'):census(self.reader((1,2)),['user_closer'])
    def test_foreign_owner_rejected(self):
        with self.assertRaisesRegex(RuntimeError,'foreign_owner'):census(self.reader(),['user_other'])

if __name__=='__main__':unittest.main()
