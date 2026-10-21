const OWNER = 'cf_gOfS9pFwext58oberEegLyix8hZzeHrxhCZOVh3P3rd'
const BATCH = 'cf_IruzyS5PO4dZsOKGQSYb4r7PhOEpw1C82FN17ZlmkQy'

/** QA's dedicated queue intentionally includes its held leads; ordinary queues exclude STH1. */
export function qaQueueQuery(qaRepId: string): object {
  if (!/^user_\w+$/.test(qaRepId)) throw new Error('designated_qa_rep_required')
  return { type: 'and', queries: [
    { type: 'object_type', object_type: 'lead' },
    { type: 'field_condition', field: { type: 'custom_field', custom_field_id: OWNER },
      condition: { type: 'reference', reference_type: 'user', object_ids: [qaRepId] } },
    { type: 'field_condition', field: { type: 'custom_field', custom_field_id: BATCH },
      condition: { type: 'text', mode: 'full_words', value: 'STH1 qa' } },
  ] }
}
