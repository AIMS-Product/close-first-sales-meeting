import type { FirstCallEvidence } from '../src/release/firstCallPreview.js'

export const org = 'orga_Qwbx9tyUrl7Jdjurg9xJ8N6w1MN4PD2NQOgIhd8r7rC'
export const assigned = '2026-09-20T12:00:00Z'
export function sample(): FirstCallEvidence {
  const lead = { id: 'lead_one', display_name: 'Example lead', organization_id: org, date_created: '2026-01-01T00:00:00Z',
    status_id: 'stat_open', 'custom.cf_owner': 'user_closer', 'custom.cf_since': assigned, 'custom.cf_batch': 'Keep this text' }
  return { companyId: '88a28173-2a61-4cbb-92ea-f6b8be4592f3', organizationId: org,
    closerIds: ['user_closer'], closerRoster: [{ provider_user_id: 'user_closer', display_name: 'Original closer' }],
    firstCallEvidence: true, firstCallClassificationSha256: 'a'.repeat(64),
    fields: { owner: 'cf_owner', since: 'cf_since', override: 'cf_override', batch: 'cf_batch' },
    databaseIdentity: { read_only: 'on', isolation: 'repeatable read' }, statuses: {
      lead: ['stat_aR2jBa8YnTNZmHAnPsnlQuinBdaXpSBCkZGP3UvoBlV', 'stat_U9MI7pqsvIjceTv3pCU7b1EghO8Q83h1HUcL6fGVyi6',
        'stat_0oW3iRpVp9z5DJq0cuwI1HgR0XhHAhykEPPIq4TFsxd'].map(id => ({ id, organization_id: org })),
      opportunity: [{ id: 'stat_active', organization_id: org, type: 'active' }] },
    rows: [{ lead, fresh: { ...lead }, proof: { lead_id: 'lead_one', owner_id: 'user_closer',
      event_id: 'ev_current', since_at: assigned, verified_at: '2026-10-21T12:00:00Z', ownership_unfinished: false },
      capturedAt: '2026-10-21T18:30:00Z', dealsComplete: true, meetingsComplete: true,
      deals: [{ id: 'oppo_target', organization_id: org, lead_id: 'lead_one', user_id: 'user_closer',
        pipeline_id: 'pipe_78hyBUVS7IKikGEmstObu1', status_id: 'stat_active', status_type: 'active' }],
      meetings: [{ id: 'acti_first', organization_id: org, lead_id: 'lead_one', source: 'calendar',
        starts_at: '2026-09-21T18:30:00Z', ends_at: null, status: 'completed', users: ['user_closer'],
        user_id: 'user_closer', attendees: [], title: 'Vendingpreneurs Consultation', salesCallTier: 'closer',
        date_created: '2026-09-20T15:00:00Z', date_updated: '2026-09-21T20:00:00Z' }] }],
    httpTrace: [{ method: 'GET', path: '/lead/lead_one/', http_status: 200 }],
    closeMutationRequests: 0, databaseDataWrites: 0, historyRequests: 0 }
}
