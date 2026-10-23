import json
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch,Mock
sys.path.insert(0,str(Path(__file__).resolve().parents[1]/'audit'))
from collect_closer_cohort import assemble_rows,CohortReader,ORG,OWNER

class CohortCaptureTest(unittest.TestCase):
    def lead(self,identity='lead_one'):
        return {'id':identity,'organization_id':ORG,'custom.'+OWNER:'user_closer'}
    def test_missing_proof_is_held_not_fabricated(self):
        lead=self.lead();rows,drift=assemble_rows([lead],[lead],[],[],[],'2026-10-23T15:00:00Z')
        self.assertIsNone(rows[0]['proof']['since_at']);self.assertIsNone(rows[0]['proof']['event_id'])
        self.assertTrue(rows[0]['proof']['ownership_unfinished']);self.assertFalse(any(drift.values()))
    def test_new_or_departed_leads_have_explicit_coverage_drift(self):
        rows,drift=assemble_rows([self.lead()],[self.lead('lead_new')],[],[],[],'2026-10-23T15:00:00Z')
        self.assertEqual(rows,[]);self.assertEqual(drift,{'enteredDuringCapture':['lead_new'],'leftDuringCapture':['lead_one']})
    def test_foreign_or_duplicate_calendar_identity_is_rejected(self):
        lead=self.lead();meeting={'id':'acti_one','lead_id':lead['id'],'organization_id':ORG}
        for objects in [[meeting,meeting],[{**meeting,'lead_id':'lead_foreign'}],[{**meeting,'organization_id':'orga_foreign'}]]:
            with self.subTest(objects=objects),self.assertRaisesRegex(RuntimeError,'cohort_detail_scope_or_identity_mismatch'):
                assemble_rows([lead],[lead],[],objects,[],'2026-10-23T15:00:00Z')
    @patch('collect_owned_since_full.time.sleep')
    def test_rate_limit_attempts_are_retained_and_only_success_completes_read(self,_sleep):
        with tempfile.TemporaryDirectory() as directory,patch.dict('os.environ',{'CLOSE_API_KEY':'fixture'}):
            reader=CohortReader(Path(directory));data={'data':[],'has_more':False}
            limited=Mock(status_code=429,headers={'retry-after':'1'},content=b'limited')
            success=Mock(status_code=200,headers={},content=json.dumps(data).encode(),ok=True)
            success.json.return_value=data
            reader.session.get=Mock(side_effect=[limited,success])
            self.assertEqual(reader.read('/activity/meeting/',{'lead_id':'lead_one'}),data)
            self.assertEqual([a['status'] for a in reader.trace],[429,200])
            self.assertEqual(len(reader.completed_reads),1);self.assertEqual(reader.completed_reads[0]['attemptCount'],2)
            self.assertEqual(reader.trace[0]['request_sha256'],reader.trace[1]['request_sha256'])
    def test_unknown_metadata_or_mutation_endpoint_is_denied(self):
        with tempfile.TemporaryDirectory() as directory,patch.dict('os.environ',{'CLOSE_API_KEY':'fixture'}):
            reader=CohortReader(Path(directory))
            with self.assertRaisesRegex(RuntimeError,'audit_read_endpoint_denied'):
                reader.read('/custom_field/lead/cf_unreviewed/')
            with self.assertRaisesRegex(RuntimeError,'audit_read_endpoint_denied'):
                reader.read('/activity/meeting/',body={'write':True})
            self.assertEqual(reader.trace,[]);self.assertEqual(reader.completed_reads,[])

if __name__=='__main__':unittest.main()
