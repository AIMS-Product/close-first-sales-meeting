import {describe,it,expect} from 'vitest'
import {resolveFirstCallClock,FIRST_CALL_CLOCK_VERSION,type FirstCallInput} from '../src/release/firstCallClock.js'
const meeting=(patch:Record<string,unknown>={})=>({id:'acti_first',organization_id:'orga_one',lead_id:'lead_one',
  users:['user_closer'],attendees:[],user_id:'user_booker',starts_at:'2026-09-22T18:00:00Z',
  date_created:'2026-09-20T12:00:00Z',date_updated:'2026-09-22T19:00:00Z',source:'calendar',status:'completed',
  title:'Any meeting',salesCallTier:null,...patch})
const clock=(patch:Partial<FirstCallInput>={})=>resolveFirstCallClock({organizationId:'orga_one',leadId:'lead_one',
  ownerId:'user_closer',ownershipEventId:'ev_current',assignedAt:'2026-09-20T12:00:00Z',closerIds:['user_closer','user_other'],
  meetings:[meeting()],complete:true,asOf:'2026-10-22T18:00:00Z',...patch})
describe('V2 first scheduled meeting including canceled bookings',()=>{
 it('versions the rule and uses the scheduled date rather than booking creation',()=>expect(clock()).toMatchObject({version:FIRST_CALL_CLOCK_VERSION,state:'verified',scheduledAt:'2026-09-22T18:00:00.000Z',thirtyDaysReached:true}))
 it.each(['canceled','declined-by-org','declined-by-lead'])('counts %s bookings',status=>expect(clock({meetings:[meeting({status})]}).state).toBe('verified'))
 it('selects the earliest of multiple meetings independent of API order',()=>{
  const early=meeting({id:'acti_early',starts_at:'2026-09-21T18:00:00Z'}),late=meeting({id:'acti_late'})
  expect(clock({meetings:[late,early]}).activityId).toBe('acti_early');expect(clock({meetings:[early,late]}).activityId).toBe('acti_early')
 })
 it.each(['Follow-up','Rescheduled Call','Canceled: Meeting','A meeting'])('does not classify titles: %s',title=>expect(clock({meetings:[meeting({title})]}).state).toBe('verified'))
 it('keeps an earlier canceled booking when a later replacement exists',()=>expect(clock({meetings:[meeting({status:'canceled'}),meeting({id:'acti_new',starts_at:'2026-09-25T18:00:00Z'})]}).scheduledAt).toBe('2026-09-22T18:00:00.000Z'))
 it('uses the revised scheduled date when the same meeting moves',()=>expect(clock({meetings:[meeting({starts_at:'2026-09-25T18:00:00Z'})]}).scheduledAt).toBe('2026-09-25T18:00:00.000Z'))
 it('counts a meeting with the current closer even if another closer attends',()=>expect(clock({meetings:[meeting({users:['user_other','user_closer']})]}).state).toBe('verified'))
 it('does not reuse a meeting before the current ownership stint',()=>expect(clock({assignedAt:'2026-10-01T12:00:00Z'}).state).toBe('awaiting_first_booking'))
 it('does not attribute a different closer meeting to the owner',()=>expect(clock({meetings:[meeting({users:['user_other']})]}).state).toBe('awaiting_first_booking'))
 it('does not infer attendance from activity creator alone',()=>expect(clock({meetings:[meeting({users:[],user_id:'user_closer'})]}).reasons).toContain('closer_calendar_participation_unverified'))
 it('counts explicit attendee participation',()=>expect(clock({meetings:[meeting({users:[],attendees:[{user_id:'user_closer'}]})]}).state).toBe('verified'))
 it('does not mutate or silently repin an existing later pin',()=>expect(clock({pinned:{ownershipEventId:'ev_current',activityId:'acti_later'},meetings:[meeting(),meeting({id:'acti_later',starts_at:'2026-09-25T18:00:00Z'})]}).reasons).toContain('first_meeting_policy_pin_reconciliation_required'))
 it('rejects a pin from another stint',()=>expect(clock({pinned:{ownershipEventId:'ev_old',activityId:'acti_first'}}).state).toBe('unknown'))
 it('uses a deterministic tie and preserves an existing same-time pin',()=>{
  const meetings=[meeting({id:'acti_b'}),meeting({id:'acti_a'})]
  expect(clock({meetings}).activityId).toBe('acti_a')
  expect(clock({meetings,pinned:{ownershipEventId:'ev_current',activityId:'acti_b'}}).activityId).toBe('acti_b')
 })
 it('requires complete and valid evidence',()=>{
  expect(clock({complete:false}).state).toBe('unknown');expect(clock({meetings:[meeting({starts_at:'bad'})]}).state).toBe('unknown')
  expect(clock({meetings:[meeting(),meeting()]}).state).toBe('unknown');expect(clock({meetings:[meeting({organization_id:'orga_other'})]}).state).toBe('unknown')
 })
 it('does not invent a first-meeting date when none exists',()=>expect(clock({meetings:[]}).scheduledAt).toBeNull())
})
