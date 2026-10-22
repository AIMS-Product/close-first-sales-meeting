import {describe,it,expect,vi} from 'vitest'
import {historicalHarness} from './historicalOwnedSinceFixtures.js'
import {correctDateOnlyChunk,type DateOnlySnapshot,type DateOnlyPorts} from '../src/release/dateOnlyCorrection.js'

const approval={skipReleaseEligibilityChecks:true,approvalReference:'User explicitly requested date-only checks',approvedPlanDigests:[historicalHarness().plan.digest]}
function fixture(){
 const h=historicalHarness(),p=h.plan
 const snapshot:DateOnlySnapshot={leads:{[p.leadId]:{ownerId:p.ownerId,sinceAt:p.before}},proofs:{[p.leadId]:{ownerId:p.ownerId,eventId:p.ownerEventId,sinceAt:p.assignedAt,unfinished:false}}}
 let state:'intent'|'verified'|'recovery'|null=null
 const ports:DateOnlyPorts={read:vi.fn(async()=>structuredClone(snapshot)),state:vi.fn(async()=>state),
  begin:vi.fn(async()=>{state='intent'}),write:vi.fn(async plan=>{expect(state).toBe('intent');snapshot.leads[plan.leadId].sinceAt=plan.after}),
  verified:vi.fn(async()=>{state='verified'}),recovery:vi.fn(async()=>{state='recovery'})}
 return{p,snapshot,ports,state:()=>state}
}
describe('explicit approved date-only corrections',()=>{
 it('writes the approved date once with only current owner/value checks and readback',async()=>{
  const h=fixture()
  expect(await correctDateOnlyChunk([h.p],h.ports,approval)).toEqual([{leadId:h.p.leadId,state:'verified',writes:1}])
  expect(h.ports.read).toHaveBeenCalledTimes(2);expect(h.ports.write).toHaveBeenCalledOnce()
  expect(await correctDateOnlyChunk([h.p],h.ports,approval)).toEqual([{leadId:h.p.leadId,state:'verified',writes:0}])
  expect(h.ports.write).toHaveBeenCalledOnce()
 })
 it.each(['owner','event','pending','value'] as const)('preserves a newer %s without writing',async kind=>{
  const h=fixture()
  if(kind==='owner')h.snapshot.leads[h.p.leadId].ownerId='user_other'
  if(kind==='event')h.snapshot.proofs[h.p.leadId].eventId='ev_other'
  if(kind==='pending')h.snapshot.proofs[h.p.leadId].unfinished=true
  if(kind==='value')h.snapshot.leads[h.p.leadId].sinceAt='2026-09-25T12:00:00Z'
  expect((await correctDateOnlyChunk([h.p],h.ports,approval))[0].state).toBe('held')
  expect(h.ports.begin).not.toHaveBeenCalled();expect(h.ports.write).not.toHaveBeenCalled()
 })
 it('skips a date already matching without another write',async()=>{
  const h=fixture();h.snapshot.leads[h.p.leadId].sinceAt=h.p.after
  expect((await correctDateOnlyChunk([h.p],h.ports,approval))[0]).toMatchObject({state:'already_correct',writes:0})
  expect(h.ports.write).not.toHaveBeenCalled()
 })
 it('retains an unknown PUT in recovery and never repeats it',async()=>{
  const h=fixture();vi.mocked(h.ports.write).mockRejectedValueOnce(new Error('timeout'))
  expect((await correctDateOnlyChunk([h.p],h.ports,approval))[0].state).toBe('recovery')
  await correctDateOnlyChunk([h.p],h.ports,approval)
  expect(h.ports.write).toHaveBeenCalledOnce();expect(h.state()).toBe('recovery')
 })
 it('detects an owner change during the write without rolling back other fields',async()=>{
  const h=fixture();vi.mocked(h.ports.write).mockImplementationOnce(async()=>{h.snapshot.leads[h.p.leadId]={ownerId:'user_other',sinceAt:h.p.after}})
  expect((await correctDateOnlyChunk([h.p],h.ports,approval))[0].state).toBe('recovery')
  expect(h.ports.write).toHaveBeenCalledOnce()
 })
 it('requires explicit authorization for the simplified policy before any read',async()=>{
  const h=fixture();await expect(correctDateOnlyChunk([h.p],h.ports,{...approval,skipReleaseEligibilityChecks:false})).rejects.toThrow('not_authorized')
  expect(h.ports.read).not.toHaveBeenCalled()
 })
 it('rejects a tampered approved value before any read',async()=>{
  const h=fixture();h.p.after='2026-09-25T12:00:00Z'
  await expect(correctDateOnlyChunk([h.p],h.ports,approval)).rejects.toThrow('not_approved')
  expect(h.ports.read).not.toHaveBeenCalled()
 })
})
