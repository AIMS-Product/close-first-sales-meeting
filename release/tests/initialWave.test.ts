import { describe, it, expect } from 'vitest'
import { initialWaveDecision, type WaveInput } from '../audit/initial_wave_policy.js'
const input = (extra: Partial<WaveInput> = {}): WaveInput => ({ since:'2026-09-22T18:00:00Z',
  manualExclusion:null, meetings:[], tasks:[], meetingsComplete:true, tasksComplete:true,
  stable:true, asOf:'2026-10-22T18:00:00Z', ...extra })
describe('initial wave explicit three-rule policy', () => {
  it('includes a lead exactly at 30 days', () => expect(initialWaveDecision(input()).decision).toBe('candidate'))
  it('excludes under 30 days', () => expect(initialWaveDecision(input({since:'2026-09-22T18:00:01Z'})).reasons).toEqual(['under_30_days']))
  it('excludes manual Yes', () => expect(initialWaveDecision(input({manualExclusion:'Yes'})).reasons).toContain('approved_release_exclusion'))
  it('does not guess an invalid exclusion flag', () => expect(initialWaveDecision(input({manualExclusion:['Yes']})).decision).toBe('unresolved'))
  it('holds missing dates as evidence gaps', () => expect(initialWaveDecision(input({since:null})).decision).toBe('unresolved'))
  it('reuses Close native UTC datetime normalization', () => expect(initialWaveDecision(input({since:'2026-09-22T18:00:00'})).ageDays).toBe(30))
  it('blocks future meetings even with stale completed/declined status', () => {
    for(const status of ['completed','declined-by-lead']) expect(initialWaveDecision(input({meetings:[{id:'m',status,starts_at:'2026-10-23T18:00:00Z',ends_at:null}]})).meetingIds).toEqual(['m'])
  })
  it('ignores canceled meetings', () => expect(initialWaveDecision(input({meetings:[{id:'m',status:'canceled',starts_at:'2026-10-23T18:00:00Z'}]})).decision).toBe('candidate'))
  it('protects in-progress meetings', () => expect(initialWaveDecision(input({meetings:[{id:'m',status:'in-progress',starts_at:'2026-10-22T17:30:00Z',ends_at:'2026-10-22T18:30:00Z'}]})).reasons).toContain('upcoming_or_in_progress_meeting'))
  it('blocks future tasks assigned to anyone', () => expect(initialWaveDecision(input({tasks:[{id:'t',is_complete:false,date:'2026-10-23T18:00:00Z',assigned_to:'someone'}]})).taskIds).toEqual(['t']))
  it('protects date-only today in Chicago', () => expect(initialWaveDecision(input({tasks:[{id:'t',is_complete:false,date:'2026-10-22'}]})).taskIds).toEqual(['t']))
  it('ignores complete, overdue, and undated tasks', () => expect(initialWaveDecision(input({tasks:[{id:'a',is_complete:true,date:'2026-10-30'},{id:'b',is_complete:false,date:'2026-10-20'},{id:'c',is_complete:false,date:null}]})).decision).toBe('candidate'))
  it('requires complete calendar/task evidence', () => {
    expect(initialWaveDecision(input({meetingsComplete:false})).decision).toBe('unresolved')
    expect(initialWaveDecision(input({tasksComplete:false})).decision).toBe('unresolved')
  })
  it('holds a lead that changed during capture', () => expect(initialWaveDecision(input({stable:false})).decision).toBe('unresolved'))
  it('uses the recorded date without reclassifying first-call history', () => expect(initialWaveDecision(input({since:'2020-01-01T00:00:00Z'})).decision).toBe('candidate'))
})
