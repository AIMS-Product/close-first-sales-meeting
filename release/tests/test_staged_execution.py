import json
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import Mock, patch
import requests

sys.path.insert(0,str(Path(__file__).resolve().parents[1]/'audit'))
from execute_staged_release import Journal, Native, ORG, OWNER, BATCH, DOM, EXCLUSION, write_one, now, load_approved


class StagedExecutionTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.journal = Journal(Path(self.temp.name)/'journal.jsonl')
        self.plan = {'leadId':'lead_one','digest':'a'*64,'originalCloserId':'user_scott',
            'originalCloserName':'Scott Seymour','before':{'custom.'+OWNER:'user_scott','custom.'+BATCH:None},
            'after':{'custom.'+OWNER:DOM,'custom.'+BATCH:'Released - Scott Seymour'}}
        self.lead = {'id':'lead_one','organization_id':ORG,**self.plan['before']}

    def response(self,data,status=200):
        response=requests.Response();response.status_code=status
        response._content=json.dumps(data).encode()
        return response

    def test_exact_approved_batch_digest_and_payloads(self):
        self.assertEqual(len(load_approved()),3900)

    def test_durable_original_closer_before_exact_two_field_put(self):
        def request(method,path,**kwargs):
            if method=='GET':return self.response(self.lead)
            self.assertEqual(self.journal.states()['lead_one'],'intent')
            self.assertEqual(kwargs['json'],self.plan['after'])
            self.assertEqual(len(kwargs['json']),2)
            return self.response({})
        native=Mock();native.request.side_effect=request
        self.assertEqual(write_one(self.plan,self.journal,native,now())['outcome'],'put_sent')
        self.assertEqual([c.args[0] for c in native.request.call_args_list],['GET','PUT'])
        self.assertEqual(Journal(self.journal.path).states()['lead_one'],'intent')

    def test_changed_owner_or_batch_or_manual_exclusion_never_writes(self):
        for key,value in [('custom.'+OWNER,'user_changed'),('custom.'+BATCH,'new batch'),('custom.'+EXCLUSION,'Yes')]:
            native=Mock();native.request.return_value=self.response({**self.lead,key:value})
            self.assertEqual(write_one(self.plan,self.journal,native,now())['outcome'],'skipped')
            self.assertEqual(native.request.call_count,1)

    def test_timeout_after_put_goes_to_recovery_without_retry(self):
        native=Mock();native.request.side_effect=[self.response(self.lead),requests.Timeout()]
        self.assertEqual(write_one(self.plan,self.journal,native,now())['outcome'],'uncertain')
        self.assertEqual(self.journal.states()['lead_one'],'recovery')
        self.assertEqual(native.request.call_count,2)

    def test_non_2xx_put_is_not_retried(self):
        native=Mock();native.request.side_effect=[self.response(self.lead),self.response({},429)]
        self.assertEqual(write_one(self.plan,self.journal,native,now())['outcome'],'uncertain')
        self.assertEqual(native.request.call_count,2)

    def test_failed_pre_write_read_has_no_intent(self):
        native=Mock();native.request.side_effect=requests.Timeout()
        self.assertEqual(write_one(self.plan,self.journal,native,now())['outcome'],'read_failed')
        self.assertFalse(self.journal.events)

    def test_stale_protection_snapshot_does_not_read_or_write(self):
        native=Mock()
        self.assertEqual(write_one(self.plan,self.journal,native,'2020-01-01T00:00:00+00:00')['outcome'],'refresh_required')
        native.request.assert_not_called()

    def test_rate_limit_waits_before_next_request_and_never_retries_inside_transport(self):
        clock=[100.0]
        limited=self.response({},429);limited.headers['retry-after']='2'
        session=Mock();session.request.side_effect=[limited,self.response({})]
        native=Native();native.local.session=session
        with patch('execute_staged_release.time.monotonic',side_effect=lambda:clock[0]), \
             patch('execute_staged_release.time.sleep',side_effect=lambda duration:clock.__setitem__(0,clock[0]+duration)):
            self.assertEqual(native.request('PUT','/lead/lead_one/').status_code,429)
            self.assertEqual(session.request.call_count,1)
            self.assertEqual(native.request('GET','/lead/lead_one/').status_code,200)
            self.assertGreaterEqual(clock[0],102.0)


if __name__=='__main__':unittest.main()
