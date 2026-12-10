import copy
import unittest
from unittest.mock import patch
import sms_optout_controls as controls
from test_sms_optout_controls import MemoryStore,EVIDENCE

class WorkflowStore(MemoryStore):
    def pending_workflow_removals(self,lead_id):return []

class WorkflowRemovalTests(unittest.TestCase):
    def setUp(self):self.store=WorkflowStore()
    def test_only_active_subscriptions_are_removed_after_committed_intent(self):
        subscriptions={'active':{'id':'active','lead_id':EVIDENCE['lead_id'],'status':'active'},
                       'paused':{'id':'paused','lead_id':EVIDENCE['lead_id'],'status':'paused'}}
        writes=[]
        def request(url,key,method='GET',payload=None):
            if '/sequence_subscription/?' in url:return {'data':list(subscriptions.values()),'has_more':False}
            sid=url.rstrip('/').rsplit('/',1)[-1]
            if method=='DELETE':
                self.assertTrue(self.store.has_event('workflow-remove:'+EVIDENCE['activity_id']+':'+sid+':intent'))
                writes.append(sid);del subscriptions[sid];return {}
            if sid not in subscriptions:raise controls.close.CloseApiError(404,'GET',url)
            return copy.deepcopy(subscriptions[sid])
        with patch.object(controls.close,'request_json',side_effect=request):
            self.assertEqual(controls.remove_active_workflows(self.store,EVIDENCE,'fake'),1)
        self.assertEqual(writes,['active']);self.assertIn('paused',subscriptions)
        self.assertTrue(any(e['kind']=='workflow_remove_verified' for e in self.store.events))
    def test_pending_delete_is_reconciled_without_another_delete(self):
        intent={'sequence_subscription_id':'old','event_key':'old:intent'}
        def request(url,key,method='GET',payload=None):
            self.assertEqual(method,'GET')
            if '/sequence_subscription/?' in url:return {'data':[],'has_more':False}
            raise controls.close.CloseApiError(404,'GET',url)
        with patch.object(self.store,'pending_workflow_removals',return_value=[intent]),patch.object(controls.close,'request_json',side_effect=request):
            self.assertEqual(controls.remove_active_workflows(self.store,EVIDENCE,'fake'),0)
        self.assertTrue(self.store.has_event('old:verified'))
    def test_changed_lead_identity_cannot_be_deleted(self):
        rows=[{'id':'sub','lead_id':EVIDENCE['lead_id'],'status':'active'}]
        with patch.object(controls.close,'request_json',side_effect=[{'data':rows,'has_more':False},
                  {'id':'sub','lead_id':'other','status':'active'}]) as request:
            with self.assertRaises(ValueError):controls.remove_active_workflows(self.store,EVIDENCE,'fake')
        self.assertTrue(all(len(c.args)<3 or c.args[2]=='GET' for c in request.call_args_list))
    def test_database_failure_prevents_removal(self):
        rows=[{'id':'sub','lead_id':EVIDENCE['lead_id'],'status':'active'}]
        with patch.object(self.store,'event',side_effect=RuntimeError('db down')),patch.object(controls.close,'request_json',return_value={'data':rows,'has_more':False}) as request:
            with self.assertRaises(RuntimeError):controls.remove_active_workflows(self.store,EVIDENCE,'fake')
        request.assert_called_once()

if __name__=='__main__':unittest.main()
