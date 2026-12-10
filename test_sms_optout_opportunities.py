import copy
import unittest
from unittest.mock import patch

import sms_optout_opportunities as opportunities
import sms_optout_controls as controls
from test_sms_optout_controls import MemoryStore, EVIDENCE, PHONE
from sms_optout_store import ORG


class OpportunityStore(MemoryStore):
    def pending_opportunity_dnc(self, lead_id):
        return [event for event in self.events if event['kind'] == 'opportunity_dnc_intent'
                and not self.has_event(event['event_key'].replace(':intent', ':verified'))]


def opportunity(identity, status_type='active'):
    return {'id': identity, 'lead_id': EVIDENCE['lead_id'], 'organization_id': ORG,
            'pipeline_id': opportunities.SALES_PIPELINE_ID, 'status_type': status_type,
            'status_id': 'stat_won' if status_type == 'won' else 'stat_lost'}


class OpportunityDncTests(unittest.TestCase):
    def setUp(self):
        self.store = OpportunityStore()
        self.rows = {row['id']: row for row in
                     [opportunity('first'), opportunity('second', 'lost'), opportunity('won', 'won')]}
        self.writes = []
        self.fail_readback = False
        self.target = {'id': opportunities.DNC_OPPORTUNITY_STATUS_ID, 'organization_id': ORG,
                       'pipeline_id': opportunities.SALES_PIPELINE_ID, 'type': 'active', 'label': '📵 Do Not Contact'}
        mock = patch.object(opportunities.close, 'request_json', side_effect=self.request)
        mock.start()
        self.addCleanup(mock.stop)

    def request(self, url, key, method='GET', payload=None):
        if '/status/opportunity/' in url:
            return self.target
        if '/opportunity/?' in url:
            return {'data': copy.deepcopy(list(self.rows.values())), 'has_more': False}
        identity = url.rstrip('/').rsplit('/', 1)[-1]
        if identity not in self.rows:
            raise opportunities.close.CloseApiError(404, 'GET', url)
        if method == 'PUT':
            self.assertTrue(any(event['opportunity_id'] == identity for event in self.store.pending_opportunity_dnc(EVIDENCE['lead_id'])))
            self.assertEqual(payload, {'status_id': opportunities.DNC_OPPORTUNITY_STATUS_ID})
            self.rows[identity].update(payload)
            self.rows[identity]['status_type'] = 'active'
            self.writes.append(identity)
        elif self.fail_readback and self.rows[identity]['status_id'] == opportunities.DNC_OPPORTUNITY_STATUS_ID:
            self.fail_readback = False
            raise RuntimeError('readback unavailable')
        return copy.deepcopy(self.rows[identity])

    def enforce(self):
        return opportunities.enforce_opportunity_dnc(self.store, EVIDENCE, 'fake')

    def test_all_non_won_opportunities_are_updated_and_won_is_preserved(self):
        self.assertEqual(self.enforce(), 2)
        self.assertEqual(self.writes, ['first', 'second'])
        self.assertEqual(self.rows['won']['status_id'], 'stat_won')
        self.assertFalse(self.store.pending_opportunity_dnc(EVIDENCE['lead_id']))
        self.assertEqual(self.enforce(), 0)
        self.assertEqual(len(self.writes), 2)

    def test_zero_opportunities_requires_no_writes(self):
        self.rows.clear()
        self.assertEqual(self.enforce(), 0)

    def test_interrupted_readback_recovers_without_duplicate_put(self):
        self.fail_readback = True
        with self.assertRaises(RuntimeError):
            self.enforce()
        self.assertEqual(len(self.store.pending_opportunity_dnc(EVIDENCE['lead_id'])), 1)
        self.enforce()
        self.assertEqual(self.writes, ['first', 'second'])
        self.assertFalse(self.store.pending_opportunity_dnc(EVIDENCE['lead_id']))

    def test_committed_intent_is_required_before_write(self):
        with patch.object(self.store, 'event', side_effect=RuntimeError('db unavailable')):
            with self.assertRaises(RuntimeError):
                self.enforce()
        self.assertFalse(self.writes)

    def test_wrong_tenant_lead_pipeline_or_unknown_type_fails_before_write(self):
        for changes in ({'organization_id': 'other'}, {'lead_id': 'other'},
                        {'pipeline_id': 'other'}, {'status_type': None}):
            with self.subTest(changes=changes):
                self.rows['first'] = {**opportunity('first'), **changes}
                with self.assertRaises(ValueError):
                    self.enforce()
        self.assertFalse(self.writes)

    def test_deal_won_after_listing_is_preserved(self):
        original = self.store.event
        def commit(kind, event_key, **values):
            original(kind, event_key, **values)
            if kind == 'opportunity_dnc_intent':
                self.rows[values['opportunity_id']].update(status_id='stat_won', status_type='won')
        with patch.object(self.store, 'event', side_effect=commit):
            self.assertEqual(self.enforce(), 0)
        self.assertFalse(self.writes)

    def test_pending_deleted_opportunity_is_resolved_without_write(self):
        self.store.event('opportunity_dnc_intent', 'old:intent', opportunity_id='deleted')
        self.enforce()
        self.assertTrue(self.store.has_event('old:verified'))

    def test_wrong_target_status_fails_before_write(self):
        self.target['pipeline_id'] = 'other'
        with self.assertRaises(ValueError):
            self.enforce()
        self.assertFalse(self.writes)

    def test_unknown_put_result_is_reconciled_without_duplicate_write(self):
        original = self.request
        failed = False
        def uncertain(url, key, method='GET', payload=None):
            nonlocal failed
            result = original(url, key, method, payload)
            if method == 'PUT' and not failed:
                failed = True
                raise RuntimeError('response lost after write')
            return result
        with patch.object(opportunities.close, 'request_json', side_effect=uncertain):
            with self.assertRaises(RuntimeError):
                self.enforce()
            self.enforce()
        self.assertEqual(self.writes, ['first', 'second'])
        self.assertFalse(self.store.pending_opportunity_dnc(EVIDENCE['lead_id']))

    def test_paginated_opportunity_discovery_includes_all_pages(self):
        rows = list(self.rows.values())
        pages = [{'data': rows[:1], 'has_more': True}, {'data': rows[1:], 'has_more': False}]
        with patch.object(opportunities.close, 'request_json', side_effect=pages) as request:
            discovered = opportunities.list_opportunities(EVIDENCE['lead_id'], 'fake')
        self.assertEqual(set(discovered), set(self.rows))
        self.assertIn('_skip=1', request.call_args.args[0])

    def test_incomplete_pagination_fails_before_status_writes(self):
        with patch.object(opportunities.close, 'request_json', return_value={'data': [], 'has_more': True}):
            with self.assertRaises(RuntimeError):
                self.enforce()
        self.assertFalse(self.writes)

    def test_dual_intent_remains_pending_if_opportunity_discovery_fails(self):
        block = {'id': 'block', 'phone': PHONE, 'organization_id': ORG}
        lead = {'id': EVIDENCE['lead_id'], 'organization_id': ORG, 'status_id': controls.close.DNC_STATUS_ID}
        with patch.object(controls.close, 'request_json', side_effect=[block, lead]), \
                patch.object(controls, 'enforce_opportunity_dnc', side_effect=RuntimeError('listing unavailable')):
            with self.assertRaises(RuntimeError):
                controls.process_number(self.store, EVIDENCE, 'fake', {PHONE: block}, apply=True)
        self.assertTrue(self.store.has_event('dual-dnc:' + EVIDENCE['activity_id'] + ':intent'))
        self.assertFalse(self.store.has_event('dual-dnc:' + EVIDENCE['activity_id'] + ':verified'))


if __name__ == '__main__':
    unittest.main()
