import assert from 'node:assert/strict'
import { writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import type { FirstCallClock } from '../src/release/firstCallClock.js'
import { initialCleanupClock, futureTaskProtection } from './initial_cleanup_policy.js'

const clock:FirstCallClock={version:'first_scheduled_closer_call.v1',state:'verified',ownershipEventId:'ev_stint',
  activityId:'acti_first',scheduledAt:'2026-10-01T14:00:00.000Z',releaseAt:'2026-10-31T14:00:00.000Z',
  thirtyDaysReached:false,reasons:[],evidenceSha256:'test'}
const assigned='2026-08-01T13:00:00.000Z'
const now='2026-10-21T23:34:36.000Z'
const checks:string[]=[]
function check(name:string,run:()=>void){run();checks.push(name)}
check('verified first call overrides older ownership',()=>assert.deepEqual(initialCleanupClock(clock,assigned),
  {basis:'verified_first_call',anchor:clock.scheduledAt,releaseAt:clock.releaseAt}))
check('no first booking permits continuous current ownership fallback',()=>assert.deepEqual(initialCleanupClock(
  {...clock,state:'awaiting_first_booking',scheduledAt:null,releaseAt:null},assigned),
  {basis:'continuous_ownership_no_first_booking',anchor:assigned,releaseAt:'2026-08-31T13:00:00.000Z'}))
check('canceled call waiting replacement never falls back',()=>assert.equal(initialCleanupClock(
  {...clock,state:'awaiting_replacement',scheduledAt:null,releaseAt:null},assigned).anchor,null))
check('ambiguous calendar never falls back',()=>assert.equal(initialCleanupClock({...clock,state:'unknown'},assigned).anchor,null))
check('unverified genuine assignment never uses displayed date or first call',()=>assert.equal(initialCleanupClock(clock,null).anchor,null))
check('thirty days uses elapsed UTC time across DST',()=>assert.equal(initialCleanupClock(
  {...clock,scheduledAt:'2026-10-20T14:00:00.000Z'},assigned).releaseAt,'2026-11-19T14:00:00.000Z'))
check('future incomplete timed task blocks',()=>assert.equal(futureTaskProtection({is_complete:false,date:'2026-10-22T01:00:00Z'},now),'future_task'))
check('task exactly at preview time blocks',()=>assert.equal(futureTaskProtection({is_complete:false,date:now},now),'future_task'))
check('completed future task does not block',()=>assert.equal(futureTaskProtection({is_complete:true,date:'2026-10-22'},now),null))
check('overdue timed task does not expand Joe future-task rule',()=>assert.equal(futureTaskProtection({is_complete:false,date:'2026-10-21T16:00:00Z'},now),null))
check('date-only today is conservatively held',()=>assert.equal(futureTaskProtection({is_complete:false,date:'2026-10-21'},now),'future_or_today_date_only_task'))
check('Chicago calendar day controls date-only comparison',()=>assert.equal(futureTaskProtection(
  {is_complete:false,date:'2026-10-21'},'2026-10-22T02:00:00Z'),'future_or_today_date_only_task'))
check('date-only yesterday does not block',()=>assert.equal(futureTaskProtection({is_complete:false,date:'2026-10-20'},now),null))
check('undated task does not create a future due date',()=>assert.equal(futureTaskProtection({is_complete:false,date:null},now),null))
check('malformed populated task date stays held',()=>assert.equal(futureTaskProtection({is_complete:false,date:'invalid'},now),'task_due_date_unverified'))
check('invalid calendar date stays held',()=>assert.equal(futureTaskProtection({is_complete:false,date:'2026-02-31'},now),'task_due_date_unverified'))
check('unverified completion stays held',()=>assert.equal(futureTaskProtection({date:'2026-10-22'},now),'task_completion_unverified'))
const result={checks,passed:checks.length,failed:0,providerWrites:0}
if(process.argv[2])await writeFile(resolve(process.argv[2]),JSON.stringify(result,null,2)+'\n',{flag:'wx',mode:0o600})
console.log(JSON.stringify(result))
