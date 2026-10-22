import sys
import unittest
from datetime import datetime,timezone
from pathlib import Path
sys.path.insert(0,str(Path(__file__).resolve().parents[1]/'audit'))
from confirm_initial_wave_ages import bucket,decide_clock

class AgeConfirmationTests(unittest.TestCase):
    def setUp(self):
        self.at=datetime(2026,10,22,18,tzinfo=timezone.utc)
        self.row={'ownerId':'user_one','ownedSince':'2026-09-01T18:00:00Z'}
        self.proof={'owner_id':'user_one','event_id':'ev_one','since_at':'2026-09-01T18:00:00Z'}
        self.prior={'ownerId':'user_one','ownershipEventId':'ev_one','firstCallClock':{'state':'awaiting_first_booking'},'meetings':[]}
    def decision(self,**extra):
        args={'row':self.row,'proof':self.proof,'prior':self.prior,'actions':[],'meetings':[],'as_of':self.at};args.update(extra);return decide_clock(**args)
    def test_age_bucket_boundaries(self):
        self.assertEqual([bucket(v) for v in [None,29.99,30,59.99,60,89.99,90,179.99,180]],['unresolved','under_30','30-59','30-59','60-89','60-89','90-179','90-179','180+'])
    def test_no_first_booking_fallback(self):
        d=self.decision();self.assertEqual(d['state'],'confirmed_30_plus');self.assertEqual(d['ageBucket'],'30-59')
    def test_unknown_clock_not_converted_to_fallback(self):
        self.prior['firstCallClock']['state']='unknown';self.assertEqual(self.decision()['state'],'review')
    def test_canceled_without_replacement_not_converted_to_fallback(self):
        self.prior['firstCallClock']['state']='awaiting_replacement';self.assertEqual(self.decision()['state'],'review')
    def test_owner_mismatch(self):
        self.proof['owner_id']='user_other';self.assertEqual(self.decision()['state'],'review')
    def test_stint_mismatch(self):
        self.prior['ownershipEventId']='ev_old';self.assertEqual(self.decision()['state'],'review')
    def test_new_calendar_does_not_inherit_no_booking_proof(self):
        self.assertEqual(self.decision(meetings=[{'id':'acti_new','status':'completed','starts_at':'2026-09-10T18:00:00Z'}])['state'],'review')
    def first_call(self,start='2026-09-25T18:00:00Z'):
        self.prior['firstCallClock']={'state':'verified','activityId':'acti_one','scheduledAt':start}
        return [{'id':'acti_one','status':'completed','starts_at':start}]
    def test_verified_first_meeting_overrides_older_recorded_assignment_age(self):
        d=self.decision(meetings=self.first_call());self.assertEqual(d['state'],'under_30_verified_first_meeting');self.assertEqual(d['ageDays'],27)
    def test_moved_first_meeting_requires_review(self):
        meetings=self.first_call();meetings[0]['starts_at']='2026-09-24T18:00:00Z';self.assertEqual(self.decision(meetings=meetings)['state'],'review')
    def test_first_meeting_exactly_30_days(self):
        self.assertEqual(self.decision(meetings=self.first_call('2026-09-22T18:00:00Z'))['state'],'confirmed_30_plus')
    def test_verified_journal_matches_current_stint_and_native_meeting(self):
        self.row['ownedSince']='2026-09-10T18:00:00Z'
        plan={'ownerId':'user_one','after':self.row['ownedSince'],'firstCallActivityId':'acti_one'}
        action={'state':'verified','owner_event_id':'ev_one','plan':plan}
        d=self.decision(actions=[action],meetings=[{'id':'acti_one','status':'completed','starts_at':plan['after']}])
        self.assertEqual(d['basis'],'lakebase_verified_first_meeting_journal');self.assertEqual(d['state'],'confirmed_30_plus')

if __name__=='__main__':unittest.main()
