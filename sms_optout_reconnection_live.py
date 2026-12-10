"""Audited qualification restoration. Inbound reconnection SMS stays review-only."""
from collections import Counter
import datetime as dt
from dataclasses import dataclass

import mark_sms_optouts_dnc as close
from sms_optout_calendly import SIGNAL_KIND as CALENDLY_SIGNAL
from sms_optout_common import timestamp
from sms_optout_confirmation import validate_field
from sms_optout_reconnection_policy import NEW_STATUS_ID, SMS_OPTOUT_FIELD, is_qualification_note
from sms_optout_reconnection_store import TERMINAL_KINDS, source_digest
from sms_optout_reconnections import (
    AuditHistory, ReadOnlyClose, activity_time, evaluate_qualification, field_value,
    last_dnc_time, phone_numbers, preview, restrictions_for,
)
from sms_optout_store import ORG

UTC = dt.timezone.utc


@dataclass
class QualificationState:
    source: dict
    lead: dict
    phone: str | None
    blocks: dict
    history: dict
    decision: dict


class QualificationReview(ValueError):
    """A committed source was edited; continuing automatically is inappropriate."""


def read_blocks(client):
    rows = client.rows('/blocked_phone_number/')
    result = {close.normalized_phone(row['phone']): row for row in rows}
    if None in result:
        raise ValueError('Invalid blocked-number identity')
    return result


def fresh_state(client, store, activity_id, saved=None, *, calendly=None, booking=None):
    source = booking or client.identity('/activity/note/', activity_id)
    lead = client.identity('/lead/', source['lead_id'])
    if booking:
        meeting = client.identity('/activity/meeting/', booking['calendly']['meeting_id'])
        source = calendly.refresh(booking, meeting, lead)
        if not source or source_digest(source) != source_digest(booking):
            raise QualificationReview('calendly_consent_changed_or_canceled')
    if saved and source_digest(source) != saved['source_sha256']:
        raise QualificationReview('qualification_evidence_changed_after_committed_intent')
    contacts = [c for c in lead.get('contacts', []) if c['id'] == source.get('contact_id')]
    phones = phone_numbers(contacts[0]) if len(contacts) == 1 else set()
    phone = next(iter(phones)) if len(phones) == 1 else None
    blocks = read_blocks(client)
    changes = client.rows('/activity/status_change/lead/', {'lead_id': lead['id']})
    sms = client.rows('/activity/sms/', {'lead_id': lead['id'],
        '_fields': 'id,organization_id,lead_id,direction,text,date_created,activity_at,remote_phone'})
    all_phones = {p for c in lead.get('contacts', []) for p in phone_numbers(c)}
    dnc_at = last_dnc_time(changes)
    history = {'dnc_at': dnc_at,
               'restrictions': restrictions_for(lead['id'], sms, AuditHistory(store.connection), all_phones, dnc_at)}
    target = client.identity('/status/lead/', NEW_STATUS_ID)
    if target.get('label') != '🆕 New':
        raise ValueError('Approved return status changed')
    resume = bool(saved and store.acted(activity_id, 'lead_intent'))
    receipt = saved['source_receipt'] if saved else None
    result = evaluate_qualification(client, source, lead, history, blocks, {}, target,
                                    resume=resume, receipt=receipt,
                                    signal_kind=CALENDLY_SIGNAL if booking else 'qualification_note')
    latest_notes = client.rows('/activity/note/', {'lead_id': lead['id']})
    newer = [n for n in latest_notes if is_qualification_note(n) and activity_time(n) > activity_time(source)]
    if newer:
        result = {**result, 'outcome': 'review', 'reason': 'a_newer_qualification_supersedes_this_intent'}
    return QualificationState(source, lead, phone, blocks, history, result)


def record_receipt(client, state):
    receipt = {} if 'calendly' in state.source else {
        'note_events': client.events({'object_id': state.source['id'], 'action': 'created'}),
        'contact_events': client.events({'object_type': 'contact', 'object_id': state.source['contact_id']}),
    }
    if state.lead['status_id'] != close.DNC_STATUS_ID:
        receipt['preserved_status_id'] = state.lead['status_id']
    return receipt


def halt(store, client, state, reason=None):
    activity_id, at = state.source['id'], activity_time(state.source)
    outcome = state.decision['outcome']
    reason = reason or state.decision['reason']
    kind = 'superseded' if outcome == 'retain_restriction' else 'review_required'
    # If a later restriction arrived between the final check and our status PUT,
    # immediately return our own New state to DNC. Never overwrite another status.
    if (outcome == 'retain_restriction' and state.lead.get('status_id') == NEW_STATUS_ID
            and store.acted(activity_id, 'lead_intent')):
        store.action(activity_id, 'hold_intent', reason, source_at=at)
        close.request_json(close.BASE_URL + '/lead/' + state.lead['id'] + '/', client.key,
                           'PUT', {'status_id': close.DNC_STATUS_ID})
        verified = client.identity('/lead/', state.lead['id'])
        if verified.get('status_id') != close.DNC_STATUS_ID:
            raise RuntimeError('DNC hold readback mismatch')
        store.action(activity_id, 'hold_verified', reason, source_at=at)
    if outcome == 'retain_restriction' and store.acted(activity_id, 'unblock_verified'):
        repair_later_optout(store, client, state)
    store.action(activity_id, kind, reason, source_at=at)
    return kind


def repair_later_optout(store, client, state):
    from sms_optout_controls import read_message, process_number
    at = activity_time(state.source)
    candidates = [r for r in state.history['restrictions'] if r['at'] >= at and r.get('id')]
    for restriction in sorted(candidates, key=lambda r: r['at'], reverse=True):
        evidence = store.get_message(restriction['id'])
        if evidence is None:
            try:
                sms = client.identity('/activity/sms/', restriction['id'])
            except close.CloseApiError as error:
                if error.status != 404:
                    raise
                continue
            if sms.get('direction') != 'inbound':
                continue
            evidence = read_message(sms)
        if evidence and evidence['classification'] == 'clear':
            evidence = store.message(evidence)
            process_number(store, evidence, client.key, read_blocks(client), apply=True)
            return


def restore_qualification(store, client, activity_id, *, calendly=None, booking=None):
    try:
        return _restore_qualification(store, client, activity_id, calendly=calendly, booking=booking)
    except (QualificationReview, close.CloseApiError) as error:
        saved = store.get_signal(activity_id)
        if isinstance(error, close.CloseApiError) and error.status != 404:
            raise
        if not saved:
            if not booking:
                raise
            return 'calendly_source_no_longer_eligible'
        reason = str(error) if isinstance(error, QualificationReview) else 'committed_source_or_lead_no_longer_available'
        store.action(activity_id, 'review_required', reason, source_at=timestamp(saved['signal_at']))
        return 'review_required'


def _restore_qualification(store, client, activity_id, *, calendly=None, booking=None):
    saved = store.get_signal(activity_id)
    source = saved['source_receipt']['source'] if saved else booking or client.identity('/activity/note/', activity_id)
    booking = source if 'calendly' in source else None
    kind = CALENDLY_SIGNAL if booking else 'qualification_note'
    if booking and not calendly:
        return 'calendly_source_disabled'
    consent_reason = 'Verified Calendly calls and SMS consent' if booking else 'Verified website qualification re-opt-in'
    # Existing worker/operator code uses this same phone-lock namespace.
    lead = client.identity('/lead/', source['lead_id'])
    contacts = [c for c in lead.get('contacts', []) if c['id'] == source.get('contact_id')]
    phones = phone_numbers(contacts[0]) if len(contacts) == 1 else set()
    phone = next(iter(phones)) if len(phones) == 1 else None
    with store.phone_lock(phone or source['lead_id']), store.phone_lock('lead:' + source['lead_id']):
        saved = store.get_signal(activity_id)
        if saved and any(store.acted(activity_id, k) for k in ('restored', 'superseded', 'review_required', 'review_dismissed')):
            return 'already_recorded'
        state = fresh_state(client, store, activity_id, saved, calendly=calendly, booking=booking)
        if saved and state.phone != saved['phone']:
            raise QualificationReview('committed_contact_phone_changed')
        if state.decision['outcome'] != 'would_restore':
            store.signal(state.source, kind, state.phone)
            return halt(store, client, state)
        validate_field(client.key, SMS_OPTOUT_FIELD)
        receipt = record_receipt(client, state) if not saved else saved['source_receipt']
        saved = store.signal(state.source, kind, state.phone, receipt)
        at = activity_time(state.source)
        final_status = saved['source_receipt'].get('preserved_status_id', NEW_STATUS_ID)
        store.action(activity_id, 'qualification_intent', consent_reason,
                     source_at=at, details={'phone': state.phone, 'target_status_id': final_status,
                                          'creation_event_id': state.decision.get('creation_event_id'),
                                          'prior_status_id': state.lead.get('status_id'),
                                          'prior_block': state.blocks.get(state.phone)})
        # Cutoff is the consent source time, never processing time. A newer STOP
        # remains enforceable during retries and after a partial restoration.
        store.event('unblock_intent', 'reconnection:' + activity_id + ':intent', phone=state.phone,
                    actor='sms-reconnection-cron', cutoff=at, blocked=state.blocks.get(state.phone),
                    reason=consent_reason)
        if state.phone in state.blocks:
            block = state.blocks[state.phone]
            try:
                close.request_json(close.BASE_URL + '/blocked_phone_number/' + block['id'] + '/', client.key, 'DELETE')
            except RuntimeError:
                if state.phone in read_blocks(client):
                    raise
        if state.phone in read_blocks(client):
            raise RuntimeError('Qualification unblock readback mismatch')
        store.event('unblock_verified', 'reconnection:' + activity_id + ':verified', phone=state.phone,
                    actor='sms-reconnection-cron', cutoff=at, reason='Qualified phone block removed and verified')
        store.action(activity_id, 'unblock_verified', 'Native phone is unblocked', source_at=at)
        state = fresh_state(client, store, activity_id, saved, calendly=calendly, booking=booking)
        if state.decision['outcome'] != 'would_restore':
            return halt(store, client, state)
        # Clear the visible field while still DNC, before exposing New to any
        # existing downstream status-triggered automation.
        if field_value(state.lead, SMS_OPTOUT_FIELD) != 'No':
            store.action(activity_id, 'field_intent', 'Clear confirmed opt-out marker after verified consent', source_at=at)
            close.request_json(close.BASE_URL + '/lead/' + state.lead['id'] + '/', client.key,
                               'PUT', {'custom.' + SMS_OPTOUT_FIELD: 'No'})
            verified = client.identity('/lead/', state.lead['id'])
            if field_value(verified, SMS_OPTOUT_FIELD) != 'No':
                raise RuntimeError('Qualification opt-out marker readback mismatch')
        store.action(activity_id, 'field_verified', 'SMS Opt-Out is No', source_at=at)
        state = fresh_state(client, store, activity_id, saved, calendly=calendly, booking=booking)
        if state.decision['outcome'] != 'would_restore':
            return halt(store, client, state)
        if state.lead.get('status_id') == close.DNC_STATUS_ID:
            store.action(activity_id, 'lead_intent', 'Restore qualified opt-in to New', source_at=at)
            close.request_json(close.BASE_URL + '/lead/' + state.lead['id'] + '/', client.key,
                               'PUT', {'status_id': NEW_STATUS_ID})
        state = fresh_state(client, store, activity_id, saved, calendly=calendly, booking=booking)
        if state.decision['outcome'] != 'would_restore':
            return halt(store, client, state)
        if state.lead.get('status_id') != final_status or field_value(state.lead, SMS_OPTOUT_FIELD) != 'No':
            raise RuntimeError('Qualification final readback mismatch')
        store.action(activity_id, 'lead_verified', 'Verified intended lead status', source_at=at,
                     details={'status_id': final_status})
        store.action(activity_id, 'restored', 'Qualification restoration verified; no outreach sent', source_at=at)
        return 'restored'


def queue_review(store, client, row, *, booking=None):
    source = booking or client.identity('/activity/sms/' if row['signal'] == 'inbound_sms' else '/activity/note/', row['activity_id'])
    if source['lead_id'] != row['lead_id'] or activity_time(source).isoformat() != row['signal_at']:
        raise ValueError('Review source identity changed')
    if booking and any(store.acted(source['id'], kind) for kind in TERMINAL_KINDS):
        return False
    phone = close.normalized_phone(source.get('remote_phone', ''))
    if row['signal'] == 'qualification_note':
        lead = client.identity('/lead/', source['lead_id'])
        contacts = [c for c in lead.get('contacts', []) if c['id'] == source.get('contact_id')]
        phones = phone_numbers(contacts[0]) if len(contacts) == 1 else set()
        phone = next(iter(phones)) if len(phones) == 1 else None
    store.signal(source, row['signal'], phone)
    store.action(source['id'], 'review_required', row['reason'], source_at=activity_time(source))
    return True


def run_live(store, key, since, until, *, apply=False, calendly=None):
    client = ReadOnlyClose(key)
    last = store.last_reconnection_scan()
    if last:
        since = min(since, timestamp(last) - dt.timedelta(days=2))
    bookings = {}
    report = preview(client, AuditHistory(store.connection), since, until,
                     calendly=calendly, calendly_sources=bookings)
    counts = Counter()
    if not apply:
        return {'mode': 'dry_run', 'window_utc': report['window_utc'], 'summary': report['summary']}
    pending = {s['activity_id'] for s in store.pending_reconnections()}
    for activity_id in sorted(pending):
        counts[restore_qualification(store, client, activity_id, calendly=calendly)] += 1
    for row in report['rows']:
        if row['activity_id'] in pending:
            continue
        if row['outcome'] == 'would_restore':
            counts[restore_qualification(store, client, row['activity_id'], calendly=calendly,
                                         booking=bookings.get(row['activity_id']))] += 1
        elif row['outcome'] == 'review':
            if queue_review(store, client, row, booking=bookings.get(row['activity_id'])):
                counts['review_recorded'] += 1
        else:
            counts['restrictions_preserved'] += 1
    store.action(None, 'scan_completed', 'Completed qualification and message reconnection scan', source_at=until,
                 details={'summary': dict(counts), 'scanned': report['summary']})
    return {'mode': 'live', 'window_utc': report['window_utc'], 'actions': dict(counts),
            'pending_restorations': len(store.pending_reconnections()),
            'review_queue': len(store.reconnection_reviews())}
