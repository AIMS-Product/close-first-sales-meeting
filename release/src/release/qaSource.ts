export const ENTRY_SOURCES = ['Lead-Magnet','List-Swap-Ingest','Q&A','Reactivation-Email','Reactivation-SMS',
  'Rep-Outbound','Typeform','VM-Drop','Webinar','Website-Apply'] as const
const CHANNELS = ['AI Dialer','Cold Email Leads','Facebook Ads','Google Ads','Instagram','Meta Ads',
  'Newsletter','Other','Podcast','Tiktok','Twitter','X','YouTube']

/** The human-approved representation rule uses origin, while preserving acquisition channel. */
export function representedPerson(origin: string | null): 'Anthony' | 'Mike' | null {
  if (origin === 'Webinar') return 'Anthony'
  return origin && (ENTRY_SOURCES as readonly string[]).includes(origin) ? 'Mike' : null
}
export function readQaSources(lead: Record<string, unknown>, sourceId: string, originId: string) {
  const issues: string[] = []
  const read = (id: string, key: string, choices: readonly string[]) => {
    const flat = lead[`custom.${id}`]
    const nested = lead.custom && typeof lead.custom === 'object' && !Array.isArray(lead.custom)
      ? (lead.custom as Record<string, unknown>)[id] : undefined
    if (flat !== undefined && nested !== undefined && JSON.stringify(flat) !== JSON.stringify(nested))
      issues.push(`${key}_conflicting_values`)
    const value = flat === undefined ? nested : flat
    if (value === undefined || value === null || value === '') return null
    if (typeof value !== 'string' || !choices.includes(value)) {
      issues.push(`${key}_invalid_value`)
      return typeof value === 'string' ? value : null
    }
    return value
  }
  const sourceValue = read(sourceId, 'acquisition_source', CHANNELS)
  const originValue = read(originId, 'entry_source', ENTRY_SOURCES)
  return { sourceValue, originValue, sourceEvidenceIssues: issues }
}
