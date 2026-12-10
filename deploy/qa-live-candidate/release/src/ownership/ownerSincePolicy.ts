// Reused verbatim from the existing owner-since worker; see RECOVERY.md.
export function fieldValue(data: Record<string, unknown>, id: string): unknown {
  const key = `custom.${id}`
  if (Object.hasOwn(data, key)) return data[key]
  const custom = data['custom']
  return custom && typeof custom === 'object' && !Array.isArray(custom)
    ? (custom as Record<string, unknown>)[id]
    : undefined
}

export function utcTimestamp(value: string): string {
  const utc = /(?:Z|[+-]\d{2}:\d{2})$/i.test(value) ? value : `${value}Z`
  if (
    !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?(?:Z|[+-]\d{2}:\d{2})$/i.test(utc) ||
    !Number.isFinite(Date.parse(utc))
  )
    throw new Error('invalid_source_timestamp')
  const day = utc.slice(0, 10)
  if (
    new Date(`${day}T00:00:00Z`).toISOString().slice(0, 10) !== day ||
    Number(utc.slice(11, 13)) > 23 ||
    Number(utc.slice(14, 16)) > 59 ||
    Number(utc.slice(17, 19)) > 59
  ) {
    throw new Error('invalid_source_timestamp')
  }
  return new Date(utc).toISOString()
}
