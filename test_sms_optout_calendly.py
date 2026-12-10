import copy
import datetime as dt
import unittest
from unittest.mock import patch

import mark_sms_optouts_dnc as close
import sms_optout_calendly as cal
import sms_optout_reconnection_live as live
import sms_optout_reconnections as recon
from test_sms_optout_reconnection_live import FakeClose, MemoryReconnections
from test_sms_optout_reconnections import LEAD, PHONE, SIGNAL_AT, TARGET


EVENT_TYPE = cal.CALENDLY + "/event_types/11111111-1111-1111-1111-111111111111"
EVENT_URI = cal.CALENDLY + "/scheduled_events/22222222-2222-2222-2222-222222222222"
INVITEE_URI = EVENT_URI + "/invitees/33333333-3333-3333-3333-333333333333"
ORG_URI = cal.CALENDLY + "/organizations/44444444-4444-4444-4444-444444444444"
EMAIL = "customer@example.com"


class CalendlyFixture:
    def __init__(self):
        self.lead = copy.deepcopy(LEAD)
        self.lead["contacts"][0]["emails"] = [{"email": EMAIL}]
        self.lead["status_id"] = "stat_booked"
        self.event = {"uri": EVENT_URI, "event_type": EVENT_TYPE, "status": "active",
                      "start_time": (SIGNAL_AT + dt.timedelta(days=1)).isoformat()}
        self.meeting = {"id": "acti_meeting", "lead_id": self.lead["id"], "source": "calendar",
                        "starts_at": self.event["start_time"], "note": "Event Name " + cal.EVENT_NAME + " Details",
                        "date_created": (SIGNAL_AT + dt.timedelta(seconds=20)).isoformat()}
        self.invitee = {"uri": INVITEE_URI, "event": EVENT_URI, "status": "active", "email": EMAIL,
                        "created_at": SIGNAL_AT.isoformat(), "questions_and_answers": [
                            {"question": cal.PHONE_QUESTION, "answer": PHONE},
                            {"question": cal.SMS_QUESTION, "answer": cal.TRANSACTIONAL_SMS + "\n " + cal.PROMOTIONAL_SMS}]}

    def source(self, *, calls=False):
        invitee = copy.deepcopy(self.invitee)
        if calls:
            invitee["questions_and_answers"].append({"question": cal.CALL_QUESTION, "answer": "Yes"})
        return cal.CalendlyConsentSource.bind(self.meeting, self.lead, self.lead["contacts"][0], self.event, invitee)


class CalendlyConsentTests(unittest.TestCase):
    def setUp(self):
        self.fixture = CalendlyFixture()
        self.provider = cal.CalendlyConsentSource("fake", EVENT_TYPE, ORG_URI)

    def test_discovers_and_authenticates_booking_and_uses_submission_time(self):
        data = self.fixture
        with patch.object(self.provider, "get", side_effect=[{"collection": [data.event]},
                                                            {"collection": [data.invitee]}]) as read:
            source = self.provider.for_meeting(data.meeting, data.lead)
        self.assertEqual(source, data.source())
        self.assertEqual(recon.activity_time(source), SIGNAL_AT)
        self.assertEqual(source["remote_phone"], PHONE)
        self.assertTrue(source["calendly"]["promotional_sms"])
        self.assertFalse(source["calendly"]["calls"])
        self.assertEqual(read.call_args_list[1].args[1]["email"], EMAIL)
        with patch.object(self.provider, "get", side_effect=[{"resource": data.event}, {"resource": data.invitee}]):
            self.assertEqual(self.provider.refresh(source, data.meeting, data.lead), source)

    def test_refuses_unapproved_event_type_and_multiple_invitees(self):
        data = self.fixture
        with patch.object(self.provider, "get", return_value={"collection": [{**data.event, "event_type": "other"}]}):
            self.assertIsNone(self.provider.for_meeting(data.meeting, data.lead))
        with patch.object(self.provider, "get", side_effect=[{"collection": [data.event]},
                          {"collection": [data.invitee, data.invitee]}]):
            self.assertIsNone(self.provider.for_meeting(data.meeting, data.lead))

    def test_refuses_ambiguous_identity_staff_bookings_reschedules_and_implicit_consent(self):
        data = self.fixture
        for changes in ({"status": "canceled"}, {"email": "other@example.com"}, {"invitee_scheduled_by": "staff"},
                        {"old_invitee": "previous"}, {"created_at": (SIGNAL_AT - dt.timedelta(days=1)).isoformat()},
                        {"text_reminder_number": "+12025550144"}, {"questions_and_answers": []}):
            with self.subTest(changes=changes):
                self.assertIsNone(cal.CalendlyConsentSource.bind(
                    data.meeting, data.lead, data.lead["contacts"][0], data.event, {**data.invitee, **changes}))
        data.lead["contacts"][0]["phones"] = [{"phone": "+12025550144"}]
        self.assertIsNone(data.source())

    def test_requires_exact_transactional_choice_and_unambiguous_call_answer(self):
        data = self.fixture
        data.invitee["questions_and_answers"].append({"question": cal.CALL_QUESTION, "answer": "No"})
        self.assertFalse(data.source(calls=True)["calendly"]["calls"])
        data.invitee["questions_and_answers"][1]["answer"] = cal.PROMOTIONAL_SMS
        self.assertFalse(data.source()["calendly"]["transactional_sms"])


class CalendlyRestorationTests(unittest.TestCase):
    def setUp(self):
        self.fixture = CalendlyFixture()
        self.store = MemoryReconnections()
        self.close = FakeClose(self.store)
        self.close.lead = self.fixture.lead
        self.close.contact = copy.deepcopy(self.fixture.lead["contacts"][0])
        self.close.contact["lead_id"] = LEAD["id"]
        self.provider = cal.CalendlyConsentSource("fake", EVENT_TYPE, ORG_URI)
        self.history = {"dnc_at": SIGNAL_AT - dt.timedelta(days=1), "restrictions": []}

    def decision(self, source):
        return recon.evaluate_qualification(self.close, source, self.fixture.lead, self.history, self.close.blocks,
                                            {}, TARGET, signal_kind=cal.SIGNAL_KIND)

    def test_sms_only_routes_to_review_and_newer_stop_wins(self):
        sms_only = self.fixture.source()
        self.assertEqual(self.decision(sms_only)["reason"], "calendly_sms_consent_only")
        self.history["restrictions"].append({"at": SIGNAL_AT + dt.timedelta(seconds=1), "id": "stop"})
        self.assertEqual(self.decision(sms_only)["outcome"], "retain_restriction")
        self.assertEqual(self.decision(self.fixture.source(calls=True))["outcome"], "retain_restriction")

    def test_promotional_only_requires_review_even_with_call_consent(self):
        self.fixture.invitee["questions_and_answers"][1]["answer"] = cal.PROMOTIONAL_SMS
        self.assertEqual(self.decision(self.fixture.source(calls=True))["reason"],
                         "calendly_transactional_sms_consent_missing")

    def test_scheduled_run_records_exact_number_without_crm_writes(self):
        source = self.fixture.source()
        self.close.dnc_leads = lambda: []

        def activities(client, path, since, until, **filters):
            return [self.fixture.meeting] if path == "/activity/meeting/" else []

        rows = self.close.rows
        with patch.object(recon, "activities", side_effect=activities), \
                patch.object(live, "ReadOnlyClose", return_value=self.close), \
                patch.object(self.provider, "for_meeting", return_value=source), \
                patch.object(self.close, "rows", side_effect=lambda path, params=None:
                             [TARGET] if path == "/status/lead/" else rows(path, params)), \
                patch.object(close, "request_json") as write:
            report = live.run_live(self.store, "fake", SIGNAL_AT - dt.timedelta(hours=1),
                                   SIGNAL_AT + dt.timedelta(hours=1), apply=True, calendly=self.provider)
            retry = live.run_live(self.store, "fake", SIGNAL_AT - dt.timedelta(hours=1),
                                  SIGNAL_AT + dt.timedelta(hours=1), apply=True, calendly=self.provider)
        write.assert_not_called()
        self.assertEqual(report["actions"]["review_recorded"], 1)
        self.assertEqual(retry["actions"].get("review_recorded", 0), 0)
        self.assertEqual(self.store.signals[source["id"]]["phone"], PHONE)
        self.assertTrue(self.store.acted(source["id"], "review_required"))

    def test_full_consent_reuses_safe_native_unblock_and_preserves_booked_status(self):
        source = self.fixture.source(calls=True)
        self.assertEqual(self.decision(source)["outcome"], "would_restore")
        old_identity = self.close.identity

        def identity(path, object_id):
            return self.fixture.meeting if path == "/activity/meeting/" else old_identity(path, object_id)

        writes = []

        def request(url, key, method="GET", payload=None):
            writes.append(method)
            self.assertTrue(self.store.acted(source["id"], "qualification_intent"))
            self.assertEqual(self.store.cutoff(PHONE), SIGNAL_AT)
            if method == "DELETE":
                self.close.blocks.clear()
            elif method == "PUT":
                self.close.lead["custom"][recon.SMS_OPTOUT_FIELD] = "No"
            return {}

        with patch.object(self.close, "identity", side_effect=identity), \
                patch.object(self.provider, "refresh", return_value=source), \
                patch.object(close, "request_json", side_effect=request), patch.object(live, "validate_field"):
            self.assertEqual(live.restore_qualification(self.store, self.close, source["id"],
                                                       calendly=self.provider, booking=source), "restored")
        self.assertEqual(writes, ["DELETE", "PUT"])
        self.assertEqual(self.close.lead["status_id"], "stat_booked")
        self.assertEqual(self.store.signals[source["id"]]["signal_kind"], cal.SIGNAL_KIND)

    def test_changed_booking_stops_before_any_mutation(self):
        source = self.fixture.source(calls=True)
        old_identity = self.close.identity
        with patch.object(self.close, "identity", side_effect=lambda path, key:
                          self.fixture.meeting if path == "/activity/meeting/" else old_identity(path, key)), \
                patch.object(self.provider, "refresh", return_value=None), patch.object(close, "request_json") as write:
            self.assertEqual(live.restore_qualification(self.store, self.close, source["id"],
                                                       calendly=self.provider, booking=source),
                             "calendly_source_no_longer_eligible")
        write.assert_not_called()
