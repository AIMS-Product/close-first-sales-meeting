import type {Pool} from 'pg'

/** Serialize complete census/apply jobs; per-lead write fences remain separate. */
export async function acquireCohortJobFence(pool:Pool,companyId:string,organizationId:string):Promise<null|(()=>Promise<void>)>{
  const client=await pool.connect(),key=`qa-cohort-job|${companyId}|${organizationId}`
  try{
    const lock=await client.query('select pg_try_advisory_lock(hashtextextended($1,0)) as locked',[key])
    if(lock.rows[0]?.locked!==true){client.release();return null}
  }catch(error){client.release(true);throw error}
  return async()=>{
    try{
      const unlocked=await client.query('select pg_advisory_unlock(hashtextextended($1,0)) as unlocked',[key])
      if(unlocked.rows[0]?.unlocked!==true)throw new Error('cohort_job_unlock_unverified')
      client.release()
    }catch(error){client.release(true);throw error}
  }
}
