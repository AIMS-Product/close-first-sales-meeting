import { fieldValue, utcTimestamp } from '../ownership/ownerSincePolicy.js'
import type { CalendarMeeting, Deal } from './releasePolicy.js'

type Row = Record<string, unknown>
const PAGE_SIZE = 100
export class CloseReadError extends Error {}

/** The sole HTTP boundary. There is deliberately no mutation method or apply mode. */
export class CloseReleaseReader {
  readonly audit = { getRequests: 0, searchRequests: 0, mutationRequests: 0, retries: 0 }
  private nextRequest = 0
  private gate: Promise<void> = Promise.resolve()
  private blockedUntil = 0
  constructor(
    private readonly apiKey: string,
    readonly organizationId: string,
    private readonly request: typeof fetch = fetch,
    private readonly delay: (ms: number) => Promise<void> = ms => new Promise(resolve => setTimeout(resolve, ms)),
    private readonly paceMs = 55
  ) {
    if (!apiKey || !/^orga_\w+$/.test(organizationId)) throw new CloseReadError('invalid_reader_scope')
  }

  async read(path: string, searchBody?: Row): Promise<Row> {
    const url = new URL(path, 'https://api.close.com')
    const search = path === '/api/v1/data/search/' && searchBody !== undefined
    const allowed = /^\/api\/v1\/(lead\/lead_\w+\/|activity\/meeting\/|opportunity\/|status\/(lead|opportunity)\/|custom_field\/lead\/(cf_\w+\/)?|event\/)$/
    if (url.origin !== 'https://api.close.com' || (!search && (!allowed.test(url.pathname) || searchBody)))
      throw new CloseReadError('read_only_endpoint_denied')
    for (let attempt = 0; attempt < 7; attempt++) {
      await this.pace()
      search ? this.audit.searchRequests++ : this.audit.getRequests++
      let response: Response
      try {
        response = await this.request(url, {
          method: search ? 'POST' : 'GET',
          headers: { Authorization: `Basic ${Buffer.from(`${this.apiKey}:`).toString('base64')}`, 'Content-Type': 'application/json' },
          signal: AbortSignal.timeout(30_000),
          ...(search ? { body: JSON.stringify(searchBody) } : {}),
        })
      } catch {
        if (attempt === 6) throw new CloseReadError('close_read_timeout')
        this.audit.retries++
        await this.delay(1000 * (attempt + 1))
        continue
      }
      if (response.status === 429 || response.status >= 500) {
        const wait = Math.max(1000, Number(response.headers.get('retry-after') ?? 2) * 1000)
        this.blockedUntil = Math.max(this.blockedUntil, Date.now() + wait)
        this.audit.retries++
        await response.arrayBuffer()
        continue
      }
      if (!response.ok) throw new CloseReadError(`close_read_http_${response.status}`)
      const result: unknown = await response.json()
      if (!result || typeof result !== 'object' || Array.isArray(result))
        throw new CloseReadError('malformed_close_response')
      return result as Row
    }
    throw new CloseReadError('close_read_retries_exhausted')
  }

  private async pace(): Promise<void> {
    const prior = this.gate
    let release!: () => void
    this.gate = new Promise(resolve => { release = resolve })
    await prior
    try {
      await this.delay(Math.max(0, this.nextRequest - Date.now(), this.blockedUntil - Date.now()))
      this.nextRequest = Date.now() + this.paceMs
    } finally { release() }
  }

  async pages(path: string, params: URLSearchParams, maxPages = 100): Promise<Row[]> {
    const rows: Row[] = []
    const seen = new Set<string>()
    for (let page = 0; page < maxPages; page++) {
      const query = new URLSearchParams(params)
      query.set('_limit', String(PAGE_SIZE))
      query.set('_skip', String(page * PAGE_SIZE))
      const response = await this.read(`${path}?${query}`)
      if (!Array.isArray(response['data']) || typeof response['has_more'] !== 'boolean')
        throw new CloseReadError('pagination_completeness_unknown')
      const chunk = response['data'] as Row[]
      for (const row of chunk) {
        if (typeof row['id'] !== 'string' || seen.has(row['id']))
          throw new CloseReadError('duplicate_or_invalid_page_identity')
        seen.add(row['id'])
        if (row['organization_id'] !== this.organizationId)
          throw new CloseReadError('close_object_scope_mismatch')
      }
      rows.push(...chunk)
      if (!response['has_more']) return rows
      if (!chunk.length) throw new CloseReadError('empty_incomplete_page')
    }
    throw new CloseReadError('page_limit_incomplete')
  }

  async meetings(leadId: string): Promise<CalendarMeeting[]> {
    const rows = await this.pages('/api/v1/activity/meeting/', new URLSearchParams({
      lead_id: leadId,
      _fields: 'id,organization_id,lead_id,status,starts_at,ends_at,source',
    }))
    return rows.map(row => {
      if (row['lead_id'] !== leadId) throw new CloseReadError('meeting_lead_mismatch')
      return { id: String(row['id']), leadId, status: String(row['status'] ?? ''),
        startsAt: typeof row['starts_at'] === 'string' ? row['starts_at'] : null,
        endsAt: typeof row['ends_at'] === 'string' ? row['ends_at'] : null,
        source: typeof row['source'] === 'string' ? row['source'] : null }
    })
  }

  async deals(leadId: string, statusTypes: Map<string, string>): Promise<Deal[]> {
    const rows = await this.pages('/api/v1/opportunity/', new URLSearchParams({
      lead_id: leadId,
      _fields: 'id,organization_id,lead_id,user_id,status_id,status_type,pipeline_id',
    }))
    return rows.map(row => {
      if (row['lead_id'] !== leadId) throw new CloseReadError('deal_lead_mismatch')
      const type = statusTypes.get(String(row['status_id']))
      const statusType = row['status_id'] === 'stat_ZA4DFlp3JeGCpqLVoQxIEGfd3WNxAqdM5RrHQrzrpm6' ? 'won' :
        ['active', 'won', 'lost'].includes(type ?? '') && row['status_type'] === type ? type : 'unknown'
      return { id: String(row['id']), statusId: String(row['status_id']), leadId, ownerId: typeof row['user_id'] === 'string' ? row['user_id'] : null,
        pipelineId: String(row['pipeline_id'] ?? ''), statusType: statusType as Deal['statusType'] }
    })
  }

  async lead(leadId: string, fields: string[]): Promise<Row> {
    if (!/^lead_\w+$/.test(leadId)) throw new CloseReadError('invalid_lead_identity')
    const row = await this.read(`/api/v1/lead/${leadId}/?_fields=${fields.join(',')}`)
    if (row['organization_id'] !== this.organizationId || row['id'] !== leadId)
      throw new CloseReadError('lead_scope_mismatch')
    return row
  }

  async inventory(closerIds: string[], ownerFieldId: string, fields: string[], asOf: string): Promise<Row[]> {
    if (!closerIds.length) throw new CloseReadError('empty_closer_roster')
    const base = [
      { type: 'object_type', object_type: 'lead' },
      { type: 'field_condition', field: { type: 'custom_field', custom_field_id: ownerFieldId },
        condition: { type: 'reference', reference_type: 'user', object_ids: closerIds } },
    ]
    const all = new Map<string, Row>()
    const visit = async (lower: number, upper: number): Promise<void> => {
      const query = { type: 'and', queries: [...base, {
        type: 'field_condition', field: { type: 'regular_field', object_type: 'lead', field_name: 'date_created' },
        condition: { type: 'moment_range', on_or_after: { type: 'fixed_utc', value: new Date(lower).toISOString() },
          before: { type: 'fixed_utc', value: new Date(upper).toISOString() } },
      }] }
      const count = await this.read('/api/v1/data/search/', { query, results_limit: 0, include_counts: true })
      const total = Number((count['count'] as Row)?.['total'])
      if (!Number.isInteger(total) || total < 0) throw new CloseReadError('invalid_inventory_count')
      if (total > 8000) {
        if (upper - lower <= 1) throw new CloseReadError('unpartitionable_inventory')
        const middle = Math.floor((lower + upper) / 2)
        await visit(lower, middle)
        await visit(middle, upper)
        return
      }
      let cursor: string | null = null
      const seenCursors = new Set<string>()
      for (let page = 0; page < 50; page++) {
        const result = await this.read('/api/v1/data/search/', {
          query, sort: [{ direction: 'asc', field: { type: 'regular_field', object_type: 'lead', field_name: 'date_created' } }],
          _fields: { lead: fields }, _limit: 200, ...(cursor ? { cursor } : {}),
        })
        if (!Array.isArray(result['data']) || !Object.hasOwn(result, 'cursor'))
          throw new CloseReadError('inventory_completeness_unknown')
        for (const row of result['data'] as Row[]) {
          const id = String(row['id'])
          const created = Date.parse(utcTimestamp(String(row['date_created'])))
          if (!/^lead_\w+$/.test(id) || row['organization_id'] !== this.organizationId ||
              !closerIds.includes(String(fieldValue(row, ownerFieldId))) ||
              created < lower || created >= upper || all.has(id))
            throw new CloseReadError('inventory_scope_or_duplicate_error')
          all.set(id, row)
        }
        if (result['cursor'] === null) return
        if (typeof result['cursor'] !== 'string' || seenCursors.has(result['cursor']))
          throw new CloseReadError('invalid_inventory_cursor')
        cursor = result['cursor']
        seenCursors.add(cursor)
      }
      throw new CloseReadError('inventory_page_limit')
    }
    await visit(Date.parse('1970-01-01T00:00:00Z'), Date.parse(utcTimestamp(asOf)) + 1)
    return [...all.values()]
  }
}
