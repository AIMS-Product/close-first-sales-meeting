import copy
import datetime as dt
from unittest.mock import Mock, patch
import unittest

import mark_sms_optouts_dnc as close
import sms_optout_reconnection_live as live
from sms_optout_reconnection_store import ReconnectionStore, source_digest
from sms_optout_store import ORG
from test_sms_optout_controls import MemoryStore
from test_sms_optout_reconnections import NOTE, CONTACT, LEAD, TARGET, PHONE, SIGNAL_AT, note_event, contact_event
from sms_optout_reconnection_policy import NEW_STATUS_ID, SMS_OPTOUT_FIELD

class MemoryReconnections(MemoryStore):
    def __init__(self):
        super().__init__()
        self.signals, self.actions = {}, []
        self.connection = Mock()
        self.connection.execute.return_value.fetchall.return_value = []
    def signal(self, source, kind, phone, receipt=None):
        digest = source_digest(source)
        if source['id'] not in self.signals:
            self.signals[source['id']] = {'activity_id':source['id'],'lead_id':source['lead_id'],
                'phone':phone,'signal_kind':kind,'signal_at':SIGNAL_AT,'source_sha256':digest,
                'source_receipt':{'source':copy.deepcopy(source),**(receipt or {})}}
        if self.signals[source['id']]['source_sha256'] != digest: raise RuntimeError('source changed')
        return self.signals[source['id']]
    def get_signal(self, activity_id): return self.signals.get(activity_id)
    def action(self, activity_id, kind, reason, **values):
        if not self.acted(activity_id,kind): self.actions.append({'activity_id':activity_id,'kind':kind,'reason':reason,**values})
    def acted(self, activity_id, kind): return any(a['activity_id']==activity_id and a['kind']==kind for a in self.actions)
    def pending_reconnections(self):
        return [s for s in self.signals.values() if self.acted(s['activity_id'],'qualification_intent')
                and not any(self.acted(s['activity_id'],k) for k in ('restored','review_required','superseded'))]
    def last_reconnection_scan(self): return None
    def reconnection_reviews(self): return [s for s in self.signals.values() if self.acted(s['activity_id'],'review_required')]

class FakeClose:
    key='fake'
    def __init__(self, store):
        self.store=store
        self.lead,self.contact,self.note=copy.deepcopy(LEAD),copy.deepcopy(CONTACT),copy.deepcopy(NOTE)
        self.blocks={PHONE:{'id':'block','phone':PHONE,'organization_id':ORG,'reason':close.BLOCK_REASON,
                           'date_created':(SIGNAL_AT-dt.timedelta(days=1)).isoformat()}}
        self.sms,self.writes=[],[]
        self.fail_field_once=self.fail_final_read_once=self.later_stop=False
        self.event_history_available=True
    def identity(self,path,object_id):
        if path=='/lead/':
            if self.fail_final_read_once and self.lead['status_id']==NEW_STATUS_ID:
                self.fail_final_read_once=False
                raise RuntimeError('lost readback')
            return copy.deepcopy(self.lead)
        if path=='/activity/note/': return copy.deepcopy(self.note)
        if path=='/contact/': return copy.deepcopy(self.contact)
        if path=='/status/lead/': return copy.deepcopy(TARGET)
        raise AssertionError(path)
    def rows(self,path,params=None):
        if path=='/blocked_phone_number/': return copy.deepcopy(list(self.blocks.values()))
        if path=='/activity/status_change/lead/':
            return [{'id':'dnc','new_status_id':close.DNC_STATUS_ID,'date_created':(SIGNAL_AT-dt.timedelta(days=1)).isoformat()}]
        if path=='/activity/sms/': return copy.deepcopy(self.sms)
        if path=='/activity/note/': return [copy.deepcopy(self.note)]
        if path=='/lead/': return [copy.deepcopy(self.lead)]
        raise AssertionError(path)
    def events(self,params):
        if not self.event_history_available:return []
        return [note_event()] if params['object_id']==NOTE['id'] else [contact_event()]
    def request(self,url,key,method='GET',payload=None):
        self.writes.append((method,url,payload))
        assert self.store.acted(NOTE['id'],'qualification_intent')
        assert self.store.cutoff(PHONE)==SIGNAL_AT
        if method=='DELETE':
            self.blocks.clear()
            return {}
        if method=='PUT' and payload=={'custom.'+SMS_OPTOUT_FIELD:'No'}:
            assert self.store.acted(NOTE['id'],'field_intent')
            if self.fail_field_once:
                self.fail_field_once=False
                raise RuntimeError('field transport unavailable')
            self.lead['custom'][SMS_OPTOUT_FIELD]='No'
            return self.lead
        if method=='PUT' and payload=={'status_id':NEW_STATUS_ID}:
            assert self.store.acted(NOTE['id'],'lead_intent')
            assert self.lead['custom'][SMS_OPTOUT_FIELD]=='No'
            self.lead['status_id']=NEW_STATUS_ID
            if self.later_stop:
                self.sms=[{'id':'sms_new_stop','lead_id':LEAD['id'],'organization_id':ORG,'direction':'inbound',
                    'text':'STOP','remote_phone':PHONE,'date_created':(SIGNAL_AT+dt.timedelta(minutes=1)).isoformat()}]
            return self.lead
        if method=='PUT' and payload=={'status_id':close.DNC_STATUS_ID}:
            assert self.store.acted(NOTE['id'],'hold_intent')
            self.lead['status_id']=close.DNC_STATUS_ID
            return self.lead
        raise AssertionError((method,url,payload))

class LiveRestorationTests(unittest.TestCase):
    def setUp(self):
        self.store=MemoryReconnections()
        self.client=FakeClose(self.store)
        request=patch.object(close,'request_json',side_effect=self.client.request)
        request.start();self.addCleanup(request.stop)
        field=patch.object(live,'validate_field');field.start();self.addCleanup(field.stop)
    def test_full_restoration_has_intents_and_source_time_cutoff(self):
        self.assertEqual(live.restore_qualification(self.store,self.client,NOTE['id']),'restored')
        self.assertEqual(self.client.lead['status_id'],NEW_STATUS_ID)
        self.assertEqual(self.client.lead['custom'][SMS_OPTOUT_FIELD],'No')
        self.assertFalse(self.client.blocks)
        self.assertEqual(self.store.cutoff(PHONE),SIGNAL_AT)
        self.assertTrue(self.store.acted(NOTE['id'],'restored'))
        self.assertEqual([r[0] for r in self.client.writes],['DELETE','PUT','PUT'])
        self.assertFalse(self.store.pending_reconnections())
    def test_booked_lead_unblocks_without_status_write(self):
        self.client.lead['status_id'] = 'stat_booked'
        self.assertEqual(live.restore_qualification(self.store,self.client,NOTE['id']),'restored')
        self.assertEqual(self.client.lead['status_id'],'stat_booked')
        self.assertFalse(self.client.blocks)
        self.assertEqual(self.store.cutoff(PHONE),SIGNAL_AT)
        self.assertEqual([r[0] for r in self.client.writes],['DELETE','PUT'])

    def test_booked_partial_restoration_retains_status_on_retry(self):
        self.client.lead['status_id'] = 'stat_booked'
        self.client.fail_field_once = True
        with self.assertRaises(RuntimeError):
            live.restore_qualification(self.store,self.client,NOTE['id'])
        self.assertEqual(live.restore_qualification(self.store,self.client,NOTE['id']),'restored')
        self.assertEqual(self.client.lead['status_id'],'stat_booked')
        self.assertEqual(sum(r[0]=='DELETE' for r in self.client.writes),1)

    def test_status_change_during_booked_recovery_requires_review(self):
        self.client.lead['status_id'] = 'stat_booked'
        self.client.fail_field_once = True
        with self.assertRaises(RuntimeError):
            live.restore_qualification(self.store,self.client,NOTE['id'])
        self.client.lead['status_id'] = 'stat_other'
        self.assertEqual(live.restore_qualification(self.store,self.client,NOTE['id']),'review_required')
        self.assertEqual(self.client.lead['status_id'],'stat_other')

    def test_dnc_recovery_does_not_overwrite_new_external_status(self):
        self.client.fail_field_once = True
        with self.assertRaises(RuntimeError):
            live.restore_qualification(self.store,self.client,NOTE['id'])
        self.client.lead['status_id'] = 'stat_booked'
        before = len(self.client.writes)
        self.assertEqual(live.restore_qualification(self.store,self.client,NOTE['id']),'review_required')
        self.assertEqual(self.client.lead['status_id'],'stat_booked')
        self.assertEqual(len(self.client.writes),before)

    def test_repeated_source_never_writes_twice(self):
        live.restore_qualification(self.store,self.client,NOTE['id']);before=len(self.client.writes)
        self.assertEqual(live.restore_qualification(self.store,self.client,NOTE['id']),'already_recorded')
        self.assertEqual(len(self.client.writes),before)
    def test_partial_unblock_recovers_without_second_delete(self):
        self.client.fail_field_once=True
        with self.assertRaises(RuntimeError):live.restore_qualification(self.store,self.client,NOTE['id'])
        self.assertEqual(len(self.store.pending_reconnections()),1)
        self.assertFalse(self.client.blocks)
        self.assertEqual(live.restore_qualification(self.store,self.client,NOTE['id']),'restored')
        self.assertEqual(sum(m=='DELETE' for m,_,_ in self.client.writes),1)
    def test_new_readback_recovers_after_source_event_retention(self):
        self.client.fail_final_read_once=True
        with self.assertRaises(RuntimeError):live.restore_qualification(self.store,self.client,NOTE['id'])
        self.assertEqual(self.client.lead['status_id'],NEW_STATUS_ID)
        self.client.event_history_available=False
        self.assertEqual(live.restore_qualification(self.store,self.client,NOTE['id']),'restored')
        self.assertEqual(sum(p=={'status_id':NEW_STATUS_ID} for _,_,p in self.client.writes),1)
    def test_database_failure_prevents_native_writes(self):
        with patch.object(self.store,'action',side_effect=RuntimeError('db down')):
            with self.assertRaises(RuntimeError):live.restore_qualification(self.store,self.client,NOTE['id'])
        self.assertFalse(self.client.writes)
    def test_newer_stop_before_start_prevents_restoration(self):
        self.client.sms=[{'id':'sms_stop','organization_id':ORG,'lead_id':LEAD['id'],'direction':'inbound','text':'STOP',
                         'date_created':(SIGNAL_AT+dt.timedelta(minutes=1)).isoformat()}]
        self.assertEqual(live.restore_qualification(self.store,self.client,NOTE['id']),'superseded')
        self.assertFalse(self.client.writes)
    def test_stop_during_new_write_restores_dnc(self):
        self.client.later_stop=True
        with patch.object(live,'repair_later_optout') as repair:
            self.assertEqual(live.restore_qualification(self.store,self.client,NOTE['id']),'superseded')
        self.assertEqual(self.client.lead['status_id'],close.DNC_STATUS_ID)
        self.assertFalse(self.store.acted(NOTE['id'],'restored'));repair.assert_called_once()
    def test_edited_pending_source_moves_to_review(self):
        self.client.fail_field_once=True
        with self.assertRaises(RuntimeError):live.restore_qualification(self.store,self.client,NOTE['id'])
        self.client.note['note']+='\nEdited';before=len(self.client.writes)
        self.assertEqual(live.restore_qualification(self.store,self.client,NOTE['id']),'review_required')
        self.assertEqual(len(self.client.writes),before)
    def test_other_status_is_preserved(self):
        self.client.lead['status_id']='stat_lost'
        self.assertEqual(live.restore_qualification(self.store,self.client,NOTE['id']),'restored')
        self.assertEqual(self.client.lead['status_id'],'stat_lost')
        self.assertFalse(any(p and 'status_id' in p for _,_,p in self.client.writes))
    def test_messages_are_only_queued(self):
        sms={'id':'acti_reconnect','lead_id':LEAD['id'],'organization_id':ORG,'text':'Please call me','remote_phone':PHONE,
             'date_created':SIGNAL_AT.isoformat(),'direction':'inbound'}
        self.client.identity=Mock(return_value=sms)
        live.queue_review(self.store,self.client,{'activity_id':sms['id'],'lead_id':LEAD['id'],'signal':'inbound_sms',
                          'signal_at':SIGNAL_AT.isoformat(),'reason':'possible_request_to_reconnect'})
        self.assertTrue(self.store.acted(sms['id'],'review_required'));self.assertFalse(self.client.writes)
    def test_dry_run_records_nothing(self):
        with patch.object(live,'preview',return_value={'window_utc':{},'summary':{'review':1},'rows':[]}):
            result=live.run_live(self.store,'fake',SIGNAL_AT,SIGNAL_AT+dt.timedelta(days=1))
        self.assertEqual(result['mode'],'dry_run');self.assertFalse(self.store.actions);self.assertFalse(self.client.writes)

class ReconnectionStoreTests(unittest.TestCase):
    def test_changed_source_is_rejected_and_queries_are_company_scoped(self):
        connection=Mock();store=ReconnectionStore(connection)
        connection.execute.return_value.fetchone.return_value={'source_sha256':'changed','lead_id':LEAD['id'],'phone':PHONE}
        with self.assertRaises(RuntimeError):store.signal(NOTE,'qualification_note',PHONE)
        for call in connection.execute.call_args_list:self.assertIn('company_id',call.args[0])
    def test_pending_excludes_reviews_and_actions_insert_only(self):
        connection=Mock();connection.execute.return_value.fetchall.return_value=[];store=ReconnectionStore(connection)
        self.assertEqual(store.pending_reconnections(),[])
        self.assertIn('review_required',connection.execute.call_args.args[1][1])
        store.action(NOTE['id'],'qualification_intent','verified',source_at=SIGNAL_AT)
        self.assertTrue(connection.execute.call_args.args[0].strip().startswith('INSERT'))

if __name__=='__main__':unittest.main()

class RunnerReconnectionTests(unittest.TestCase):
    def test_worker_uses_explicit_gate_and_keeps_logs_aggregate(self):
        import contextlib,io,json,subprocess
        import run_sms_optouts_dnc as runner
        normal={'window_utc':{},'sms_activities_scanned':0,'updated_leads':0,'number_actions':{},
            'unblockable_activity_count':0,'candidate_leads':0,'lead_actions':{},'clear_messages':0,'review_messages':0}
        reconnect={'mode':'live','window_utc':{},'actions':{},'pending_restorations':0,'review_queue':1,'private_name':'PRIVATE'}
        for apply in ('0','1'):
            output=io.StringIO()
            responses=[subprocess.CompletedProcess([],0,json.dumps(normal)),subprocess.CompletedProcess([],0,json.dumps(reconnect))]
            with patch.dict('os.environ',{'DNC_APPLY':apply,'DNC_RECONNECTIONS':'1'}),patch.object(runner.subprocess,'run',side_effect=responses) as run,contextlib.redirect_stdout(output):
                self.assertEqual(runner.main(),0)
            self.assertEqual(run.call_count,2)
            second=run.call_args_list[1].args[0]
            self.assertIn('reconnections-live',second)
            self.assertEqual('--apply' in second,apply=='1')
            self.assertNotIn('PRIVATE',output.getvalue())
