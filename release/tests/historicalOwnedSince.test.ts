import { describe, expect, it, vi } from 'vitest'
import { createHash } from 'node:crypto'
import { historicalHarness } from './historicalOwnedSinceFixtures.js'
import { at } from './ownedSinceFixtures.js'
import { applyOwnedSince, dateActivationGates, type DateActivation, type OwnedSincePlan } from '../src/release/ownedSinceProjection.js'
import { historicalBatchDigest, historicalPilotId, runHistoricalDateBatch } from '../src/release/historicalOwnedSinceBatch.js'

describe('one-time settled historical date correction',()=>{
  it('uses honest historical coordination with no delegated lead receipt and retains zero-write replay',async()=>{
    const h=historicalHarness()
    expect(h.activation.ownershipWorker.delegatedLeadIds).toEqual([])
    expect(await applyOwnedSince(h.plan,h.activation,h.ports)).toEqual({state:'verified',writes:1})
    expect(await applyOwnedSince(h.plan,h.activation,h.ports)).toEqual({state:'verified',writes:0})
    expect(h.writeDate).toHaveBeenCalledOnce()
    expect(h.raw.rows[0].proof.since_at).toBe('2026-09-20T12:00:00Z')
    expect(h.raw.rows[0].lead[`custom.${h.raw.fields.owner}`]).toBe('user_closer')
  })
  it.each([
    (a:DateActivation)=>{a.ownershipWorker.mode='unverified' as 'settled_historical'},
    (a:DateActivation)=>{delete a.ownershipWorker.historicalProof},
    (a:DateActivation)=>{a.ownershipWorker.historicalProof!.imageDigest='sha256:changed'},
    (a:DateActivation)=>{a.ownershipWorker.historicalProof!.startAt='2027-01-01T00:00:00Z'},
    (a:DateActivation)=>{a.ownershipWorker.historicalProof!.enabled=false},
    (a:DateActivation)=>{a.ownershipWorker.historicalProof!.apply=false},
    (a:DateActivation)=>{a.ownershipWorker.delegatedLeadIds=['lead_one']},
    (a:DateActivation)=>{a.ownershipWorker.coordinationReceipt='invented'},
  ])('rejects missing, altered or mixed worker evidence before intent %#',async mutate=>{
    const h=historicalHarness();mutate(h.activation)
    await expect(applyOwnedSince(h.plan,h.activation,h.ports)).rejects.toThrow()
    expect(h.journal.begin).not.toHaveBeenCalled();expect(h.writeDate).not.toHaveBeenCalled()
  })
  it('keeps deployed delegation required in the original default mode',async()=>{
    const h=historicalHarness();delete h.activation.ownershipWorker.mode
    expect(dateActivationGates(h.plan,h.activation,at)).toContain('assignment_date_writer_not_delegated')
  })
  it.each([
    {assignedAt:'2026-10-20T16:25:44.539Z'},
    {assignedAt:'2026-10-21T16:00:00Z'},
    {after:null},
    {before:'2026-09-19T12:00:00Z'},
    {clockState:'awaiting_first_booking' as const},
    {firstCallActivityId:null},
    {fieldId:'cf_owner'},
  ])('excludes recent ownership, unsets, manual overrides and non-date fields %#',mutation=>{
    const h=historicalHarness()
    expect(dateActivationGates({...h.plan,...mutation},h.activation,at)).toContain('not_a_settled_historical_date_correction')
  })
  it.each(['stale','changed','missing','pending','override','released','unknownDeal'] as const)('blocks changed live source %s before intent',async kind=>{
    const h=historicalHarness()
    if(kind==='stale')h.proof.capturedAt='2026-10-21T18:00:00Z'
    if(kind==='changed')h.proof.imageDigest='sha256:changed'
    if(kind==='missing')delete (h.raw as unknown as Record<string,unknown>).historicalWorkerProof
    if(kind==='pending')h.raw.rows[0].proof.ownership_unfinished=true
    if(kind==='override'){
      Object.assign(h.raw.rows[0].lead,{'custom.cf_override':'Yes'});h.raw.rows[0].fresh={...h.raw.rows[0].lead}
    }
    if(kind==='released'){
      h.raw.rows[0].lead['custom.cf_batch']='[STL1 lane1_release existing]';h.raw.rows[0].fresh={...h.raw.rows[0].lead}
    }
    if(kind==='unknownDeal')h.raw.rows[0].deals[0].status_type='unknown'
    await expect(applyOwnedSince(h.plan,h.activation,h.ports)).rejects.toThrow()
    expect(h.journal.begin).not.toHaveBeenCalled();expect(h.writeDate).not.toHaveBeenCalled()
  })
  it('retains recovery and does not retry when worker metadata becomes unavailable after PUT',async()=>{
    const h=historicalHarness();const read=h.ports.readFresh
    h.ports.readFresh=vi.fn().mockImplementationOnce(read).mockRejectedValueOnce(new Error('historical_worker_proof_unavailable'))
    await expect(applyOwnedSince(h.plan,h.activation,h.ports)).rejects.toThrow()
    expect(h.state()).toBe('recovery');expect(h.writeDate).toHaveBeenCalledOnce()
    await expect(applyOwnedSince(h.plan,h.activation,h.ports)).rejects.toThrow('date_projection_recovery_required')
    expect(h.writeDate).toHaveBeenCalledOnce()
  })
  it.each(['2026-10-21T18:00:00Z','2026-10-23T18:00:00Z','invalid'])('rejects invalid or stale metadata timestamps before intent: %s',async metadataCapturedAt=>{
    const h=historicalHarness();Object.assign(h.raw,{metadataCapturedAt})
    await expect(applyOwnedSince(h.plan,h.activation,h.ports)).rejects.toThrow('date_projection_metadata_changed_or_stale')
    expect(h.journal.begin).not.toHaveBeenCalled();expect(h.writeDate).not.toHaveBeenCalled()
  })
  it('accepts recent native metadata without renewing its source timestamp',async()=>{
    const h=historicalHarness();Object.assign(h.raw,{metadataCapturedAt:at})
    await expect(applyOwnedSince(h.plan,h.activation,h.ports)).resolves.toEqual({state:'verified',writes:1})
  })
  it('records recovery if the running worker changes between the PUT and readback',async()=>{
    const h=historicalHarness(),write=h.writeDate.getMockImplementation()!
    h.writeDate.mockImplementationOnce(async plan=>{
      await write(plan)
      Object.assign(h.raw,{historicalWorkerProof:{...h.proof,imageDigest:'sha256:new-worker'}})
    })
    await expect(applyOwnedSince(h.plan,h.activation,h.ports)).rejects.toThrow('historical_worker_changed_or_stale')
    expect(h.state()).toBe('recovery');expect(h.writeDate).toHaveBeenCalledOnce()
  })
  it('accepts honest read-only POST search receipts and refuses all other POST endpoints',async()=>{
    const h=historicalHarness()
    h.raw.httpTrace=[{method:'POST',path:'/data/search/',http_status:200}]
    await applyOwnedSince(h.plan,h.activation,h.ports)
    h.raw.httpTrace=[{method:'POST',path:'/lead/lead_one/',http_status:200}]
    await expect(applyOwnedSince(h.plan,h.activation,h.ports)).rejects.toThrow('bounded_readonly_scoped_evidence_required')
  })
})

describe('exact reviewed historical batch',()=>{
  const input=(h:ReturnType<typeof historicalHarness>)=>({ports:h.ports,mode:'apply' as const,
    existingPlan:vi.fn<(_plan:OwnedSincePlan)=>Promise<OwnedSincePlan|null>>(async()=>null),record:vi.fn(async()=>{})})
  it('revalidates each date and reuses durable plans on replay',async()=>{
    const h=historicalHarness(),run=input(h)
    expect(await runHistoricalDateBatch(h.batch,h.approval,run)).toEqual([
      {leadId:'lead_one',state:'verified',writes:1,providerWriteAttempted:true}])
    const begun=vi.mocked(h.journal.begin).mock.calls[0][0]
    run.existingPlan.mockResolvedValue(begun)
    const result=await runHistoricalDateBatch(h.batch,h.approval,{...run,mode:'replay'})
    expect(result[0]).toMatchObject({state:'verified',writes:0,providerWriteAttempted:false})
    expect(h.writeDate).toHaveBeenCalledOnce()
  })
  it.each(['replay','reconcile'] as const)('restores JSONB property order for zero-write %s without changing stored values',async mode=>{
    const h=historicalHarness(),run=input(h)
    await runHistoricalDateBatch(h.batch,h.approval,run)
    const begun=vi.mocked(h.journal.begin).mock.calls[0][0]
    const reordered=Object.fromEntries(Object.entries(begun).sort(([a],[b])=>a.localeCompare(b))) as unknown as OwnedSincePlan
    expect(JSON.stringify(reordered)).not.toBe(JSON.stringify(begun))
    run.existingPlan.mockResolvedValue(reordered)
    expect((await runHistoricalDateBatch(h.batch,h.approval,{...run,mode}))[0])
      .toMatchObject({state:'verified',writes:0,providerWriteAttempted:false})
    expect(h.writeDate).toHaveBeenCalledOnce()
  })
  it.each(['missing','extra','tampered'] as const)('rejects %s stored plans without a provider write',async kind=>{
    const h=historicalHarness(),run=input(h)
    await runHistoricalDateBatch(h.batch,h.approval,run)
    const stored=structuredClone(vi.mocked(h.journal.begin).mock.calls[0][0])
    if(kind==='missing')delete (stored as Partial<OwnedSincePlan>).capturedAt
    if(kind==='extra')Object.assign(stored,{unexpected:true})
    if(kind==='tampered')stored.capturedAt='2026-10-21T20:00:00Z'
    run.existingPlan.mockResolvedValue(stored)
    expect((await runHistoricalDateBatch(h.batch,h.approval,{...run,mode:'replay'}))[0])
      .toMatchObject({state:'stopped',writes:0,providerWriteAttempted:false})
    expect(h.writeDate).toHaveBeenCalledOnce()
  })
  it.each(['disabled','digest','budget','reference','tamper'] as const)('rejects %s before source reads',async kind=>{
    const h=historicalHarness(),run=input(h)
    if(kind==='disabled')h.approval.enabled=false
    if(kind==='digest')h.approval.approvedBatchDigest='0'.repeat(64)
    if(kind==='budget')h.approval.maximumWrites=99
    if(kind==='reference')h.approval.approvalReference=''
    if(kind==='tamper')h.batch.corrections[0].plan.after='2026-09-22T18:30:00Z'
    await expect(runHistoricalDateBatch(h.batch,h.approval,run)).rejects.toThrow()
    expect(h.ports.readFresh).not.toHaveBeenCalled();expect(h.writeDate).not.toHaveBeenCalled()
  })
  it('refuses a changed date instead of widening the reviewed action',async()=>{
    const h=historicalHarness(),run=input(h)
    h.raw.rows[0].meetings[0].starts_at='2026-09-22T18:30:00Z'
    const result=await runHistoricalDateBatch(h.batch,h.approval,run)
    expect(result[0]).toMatchObject({state:'stopped',providerWriteAttempted:false})
    expect(h.writeDate).not.toHaveBeenCalled()
  })
  it('reports an uncertain attempted write and stops before another action',async()=>{
    const h=historicalHarness(),run=input(h)
    const {digest:oldDigest,...other}=h.plan;void oldDigest
    other.leadId='lead_two';other.pilotId=historicalPilotId(h.batch.sourceProposalSha256,other.leadId)
    h.batch.corrections.push({leadName:'Another',ownerName:'Original closer',plan:{...other,
      digest:createHash('sha256').update(JSON.stringify(other)).digest('hex')}})
    const {digest,...body}=h.batch;void digest
    h.batch.digest=historicalBatchDigest(body);h.approval.approvedBatchDigest=h.batch.digest;h.approval.maximumWrites=2
    h.writeDate.mockRejectedValueOnce(new Error('timeout'))
    const result=await runHistoricalDateBatch(h.batch,h.approval,run)
    expect(result).toHaveLength(1)
    expect(result[0]).toMatchObject({state:'stopped',writes:0,providerWriteAttempted:true})
    expect(h.state()).toBe('recovery');expect(h.writeDate).toHaveBeenCalledOnce()
  })
  it.each([{offset:-1},{offset:1},{limit:6},{limit:0}])('refuses invalid chunk ranges before any source read %#',async range=>{
    const h=historicalHarness(),run=input(h)
    await expect(runHistoricalDateBatch(h.batch,h.approval,{...run,...range})).rejects.toThrow('historical_batch_range_invalid')
    expect(h.ports.readFresh).not.toHaveBeenCalled();expect(h.writeDate).not.toHaveBeenCalled()
  })
  it('never invokes a provider write on replay without a prior intent',async()=>{
    const h=historicalHarness(),run=input(h)
    expect((await runHistoricalDateBatch(h.batch,h.approval,{...run,mode:'replay'}))[0]).toMatchObject({state:'stopped',providerWriteAttempted:false})
    expect(h.writeDate).not.toHaveBeenCalled()
  })
  it('validates every plan, including same-batch additions with a recomputed digest',async()=>{
    const h=historicalHarness(),run=input(h)
    h.batch.corrections.push(structuredClone(h.batch.corrections[0]))
    const {digest,...body}=h.batch;void digest
    h.batch.digest=historicalBatchDigest(body);h.approval.approvedBatchDigest=h.batch.digest;h.approval.maximumWrites=2
    await expect(runHistoricalDateBatch(h.batch,h.approval,run)).rejects.toThrow()
    expect(h.writeDate).not.toHaveBeenCalled()
  })
})
