"""Local HTML report from saved evidence. No credentials, network, or apply controls."""
import argparse
import html
import json
from pathlib import Path


def render(root):
    summary=json.loads((root/'preview-summary.json').read_text())
    rows=json.loads((root/'screening.json').read_text())
    bounded=json.loads((root/'bounded-preview.json').read_text())['rows']
    validation=json.loads((root/'validation.json').read_text())
    checks=json.loads((root/'policy-checks.json').read_text())
    esc=lambda value:html.escape(str(value))
    owner_options=''.join('<option value="'+esc(rep['ownerId'])+'">'+esc(rep['name'])+'</option>' for rep in summary['perCloser'])
    owner_table=''.join('<tr>'+''.join('<td>'+esc(value)+'</td>' for value in [rep['name'],rep['leads'],
        rep['dispositions'].get('screened_candidate',0),rep['dispositions'].get('blocked',0),rep['dispositions'].get('held_for_review',0)])+'</tr>' for rep in summary['perCloser'])
    pilot_rows=''.join('<tr>'+''.join('<td>'+esc(value)+'</td>' for value in [row['leadName'],row['ownerName'],
        'Verified first call' if row['cleanupClock']['basis']=='verified_first_call' else 'Continuous ownership; no first booking',
        row['cleanupClock']['anchor'],row['representedPerson']])+'</tr>' for row in bounded)
    detail_rows=''.join('<details><summary>'+esc(row['leadName'])+' — exact proposed changes</summary><pre>'+esc(json.dumps({
        'leadId':row['leadId'],'originalCloserCapture':row['originalCloserCapture'],'proposedChanges':row['proposedChanges'],
        'hold':row['hold'],'qaDeadline':row['qaDeadline'],'currentTasksBlocking':row['futureTasks'],
        'activationGates':row['activationGates'],'executable':False},indent=2))+'</pre></details>' for row in bounded)
    payload=json.dumps([{
        key:row[key] for key in ['leadId','leadName','ownerId','ownerName','disposition','statusLabel',
            'currentOwnedSince','genuineAssignedAt','cleanupClock','ageDays','blockedReasons','heldReasons',
            'representedPerson','originValue','sourceValue','targetDealId','futureTasks','ownershipEventId']
    } for row in rows],separators=(',',':')).replace('<','\\u003c')
    template='''<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Lane 1 initial cleanup — read-only preview</title><style>
*{box-sizing:border-box}body{font:15px/1.5 system-ui,sans-serif;background:#f5f7fa;color:#17212b;max-width:1450px;margin:auto;padding:32px 24px 60px}h1{font-size:30px;line-height:1.2}h2{font-size:22px;margin-top:32px}p{max-width:1100px}.banner{padding:16px;background:#e8f0fe;border-left:4px solid #2b5ca8}.note{padding:14px;background:#fff4d7;border-left:4px solid #a87a0d}.cards{display:grid;grid-template-columns:repeat(3,1fr);gap:14px;margin:20px 0}.card{background:white;border:1px solid #d4dce4;border-radius:8px;padding:20px}.number{font-size:32px;font-weight:700}.muted{color:#52606d}.scroll{overflow:auto}table{border-collapse:collapse;background:white;width:100%}th,td{text-align:left;vertical-align:top;padding:11px 12px;border-bottom:1px solid #dce2e8}th{background:#eaf0f5;font-size:13px}td{font-size:14px}a{color:#1959a8}details{background:white;border:1px solid #dce2e8;margin:10px 0;padding:12px}summary{cursor:pointer;color:#1959a8}pre{white-space:pre-wrap;overflow-wrap:anywhere;font-size:12px}.filters,.pager,.links{display:flex;gap:12px;flex-wrap:wrap;margin:16px 0}input,select,button{font:inherit;padding:9px;border:1px solid #b9c4ce;border-radius:4px;background:white}input{min-width:240px;flex:1}button:disabled{opacity:.4}li{margin:6px 0}.small{font-size:12px}@media(max-width:750px){.cards{grid-template-columns:1fr}body{padding:18px 12px}}
</style></head><body><p class="muted">Lane 1 → QA · one-time initial cleanup</p><h1>Initial cleanup — read-only preview</h1>
<p>Snapshot through <strong>__AS_OF__</strong>. Evaluated <strong>__TOTAL__ current closer-owned leads</strong>. QA rep: <strong>Osheana Mitchell</strong>, active account verified.</p>
<div class="banner"><strong>No releases or production changes were made.</strong> These are screening results and proposed examples. No batch is approved or executable. Existing HOT automation, SMS-rest holds and the immutable ledger remain untouched.</div>
<div class="cards"><div class="card"><div class="number">__CANDIDATES__</div>Pass timing and known protections<br><span class="muted">QA activation gates remain</span></div><div class="card"><div class="number">__BLOCKED__</div>Blocked by time or protections</div><div class="card"><div class="number">__HELD__</div>Held for evidence review</div></div>
<h2>Confirmed initial-cleanup rule</h2><ol><li>Use the <strong>verified scheduled first closer call in the current ownership stint</strong>.</li><li>When no first-call booking exists, use <strong>verified continuous current ownership</strong>. An ambiguous call history or canceled call awaiting replacement stays held.</li><li>The chosen date must be at least <strong>30 elapsed days</strong> old. A future/in-progress meeting, future incomplete task, won record or another active deal blocks release. A unique non-won target deal is required.</li></ol>
<p>Of the candidates, <strong>__FIRST__ use verified first-call dates</strong> and <strong>__OWNERSHIP__ use continuous ownership with no first booking</strong>. This one-time fallback does not alter the ongoing first-call clock.</p>
<p>Read <strong>__TASKS__ incomplete tasks due today or later</strong> across the organization. <strong>__TASK_LEADS__ current closer leads</strong> have a task protection. Timed tasks block at or after the snapshot; date-only tasks due today also stay held conservatively. Overdue and undated tasks are outside Joe’s future-task rule. Reasons overlap, while the three screening groups above are exclusive.</p>
<div class="note"><strong>Source review remains for __SOURCE_GAPS__ candidates.</strong> Entry Source is missing or unmapped, so QA’s call representation cannot yet be selected. Webinar origin, including external webinars, means Anthony; explicit other origins mean Mike. Acquisition and origin values are preserved.</div>
<h2>Five proposed handoffs for review</h2><p>Examples are selected from candidates with a mapped call representation, oldest release threshold first. They illustrate exact changes; they are not an approved pilot or authorization to admit backlog.</p>
<div class="scroll"><table><thead><tr><th>Lead</th><th>Original closer</th><th>Clock basis</th><th>Anchor (UTC)</th><th>Calling on behalf of</th></tr></thead><tbody>__PILOT_ROWS__</tbody></table></div>
<p>Before an ownership change, capture original closer and ownership evidence in the QA journal. Append persistent <code>STL1 lane1_release</code> and temporary <code>STH1 qa</code> markers while preserving existing Lead Batch text. Transfer the lead and its explicit target deal to Osheana; set their configured Lost statuses. Won and unrelated deals receive no proposed write. Exclude the original closer from eventual bookings.</p>
<p>QA receives five business days in America/Chicago. The exact deadline remains unset until holidays, entry-day counting and cutoff are approved and the actual handoff occurs.</p>__DETAILS__
<h2>By closer</h2><div class="scroll"><table><thead><tr><th>Closer</th><th>Leads</th><th>Screened candidates</th><th>Blocked</th><th>Evidence review</th></tr></thead><tbody>__OWNER_TABLE__</tbody></table></div>
<h2>All lead-level screening results</h2><div class="links"><a href="screening.csv">Screening CSV</a><a href="screening.json">Full evidence and proposed changes</a><a href="bounded-preview.json">Five exact proposals</a><a href="validation.json">Validation evidence</a></div>
<div class="filters"><input id="search" aria-label="Search lead or closer" placeholder="Search lead, ID or closer"><select id="owner" aria-label="Filter closer"><option value="">All closers</option>__OWNER_OPTIONS__</select><select id="disposition" aria-label="Filter result"><option value="">All results</option><option value="screened_candidate">Screened candidates</option><option value="blocked">Blocked</option><option value="held_for_review">Evidence review</option></select></div>
<div class="pager"><button id="previous">Previous</button><span id="page"></span><button id="next">Next</button></div><div class="scroll"><table><thead><tr><th>Lead / closer</th><th>Clock anchor / 30-day threshold</th><th>Screening</th><th>Evidence / protections</th></tr></thead><tbody id="body"></tbody></table></div>
<h2>Before approval and activation</h2><ul>__GATES__</ul>
<p><strong>Validation:</strong> __POLICY_CHECKS__ policy checks, full-cohort integrity checks, ten exact-lead native task comparisons and five native target-deal comparisons passed. No full ledger-history audit was repeated. Current ownership controls were read in read-only transactions using existing credentials.</p>
<p class="muted small">This is a live-read interval, not an atomic Close snapshot. The final native closer count reconciled at both ends of enumeration. Task snapshots were compared; changed records remain held. Every future write still needs fresh exact-lead owner, meeting, task, deal and hold checks. Prior full-audit evidence is retained separately; its old unset-clock counts are not this cleanup list. See manifest.json for hashes and source receipts.</p>
<script id="data" type="application/json">__PAYLOAD__</script><script>
const rows=JSON.parse(document.getElementById('data').textContent),size=50;let index=0;
const labels={screened_candidate:'Screened candidate; not activated',blocked:'Blocked',held_for_review:'Hold for evidence review'};
const fmt=new Intl.DateTimeFormat('en-US',{timeZone:'America/Los_Angeles',year:'numeric',month:'short',day:'numeric',hour:'numeric',minute:'2-digit',timeZoneName:'short'});
const date=x=>x?fmt.format(new Date(x)):'Unverified / unset';
const esc=x=>String(x??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
function draw(){const q=document.getElementById('search').value.toLowerCase(),owner=document.getElementById('owner').value,state=document.getElementById('disposition').value;
const data=rows.filter(r=>(!owner||r.ownerId===owner)&&(!state||r.disposition===state)&&(!q||[r.leadName,r.leadId,r.ownerName].join(' ').toLowerCase().includes(q)));
const pages=Math.max(1,Math.ceil(data.length/size));index=Math.max(0,Math.min(index,pages-1));document.getElementById('page').textContent=`${data.length.toLocaleString()} leads · page ${index+1} of ${pages}`;document.getElementById('previous').disabled=index===0;document.getElementById('next').disabled=index>=pages-1;
document.getElementById('body').innerHTML=data.slice(index*size,(index+1)*size).map(r=>`<tr><td><a href="https://app.close.com/lead/${encodeURIComponent(r.leadId)}/" target="_blank" rel="noreferrer">${esc(r.leadName)}</a><br><span class="muted">${esc(r.ownerName)} · ${esc(r.statusLabel)}</span></td><td>${esc(date(r.cleanupClock.anchor))}<br>30 days: ${esc(date(r.cleanupClock.releaseAt))}<br><span class="small muted">${esc(r.cleanupClock.basis.replaceAll('_',' '))}</span></td><td>${esc(labels[r.disposition])}<br><span class="small">${esc([...r.blockedReasons,...r.heldReasons].join('; ').replaceAll('_',' '))}</span></td><td><details><summary>Evidence</summary><pre>${esc(JSON.stringify({currentOwnedSince:r.currentOwnedSince,genuineAssignedAt:r.genuineAssignedAt,ownershipEvent:r.ownershipEventId,targetDeal:r.targetDealId,origin:r.originValue,acquisition:r.sourceValue,callingFor:r.representedPerson,futureTasks:r.futureTasks},null,2))}</pre></details></td></tr>`).join('')}
for(const id of ['search','owner','disposition'])document.getElementById(id).addEventListener('input',()=>{index=0;draw()});document.getElementById('previous').onclick=()=>{index--;draw()};document.getElementById('next').onclick=()=>{index++;draw()};draw();
</script></body></html>'''
    values={'__AS_OF__':summary['asOf'],'__TOTAL__':f"{summary['evaluated']:,}",
        '__CANDIDATES__':f"{summary['dispositions']['screened_candidate']:,}",'__BLOCKED__':f"{summary['dispositions']['blocked']:,}",
        '__HELD__':f"{summary['dispositions']['held_for_review']:,}",'__FIRST__':f"{summary['candidateClockBases']['verified_first_call']:,}",
        '__OWNERSHIP__':f"{summary['candidateClockBases']['continuous_ownership_no_first_booking']:,}",
        '__TASKS__':str(summary['tasksRead']),'__TASK_LEADS__':str(validation['taskProtectedCloserLeads']),
        '__SOURCE_GAPS__':str(summary['candidateSourceIssues'].get('entry_source_missing_or_unmapped',0)),
        '__PILOT_ROWS__':pilot_rows,'__DETAILS__':detail_rows,'__OWNER_TABLE__':owner_table,'__OWNER_OPTIONS__':owner_options,
        '__PAYLOAD__':payload,'__GATES__':''.join('<li>'+esc(gate)+'</li>' for gate in summary['globalGates']),
        '__POLICY_CHECKS__':str(checks['passed'])}
    for key,value in values.items():template=template.replace(key,value)
    with (root/'preview.html').open('x') as handle:handle.write(template)
    print(json.dumps({'report':'preview.html','screening_rows':len(rows),'bounded_examples':len(bounded),'production_writes':0}))


if __name__=='__main__':
    parser=argparse.ArgumentParser()
    parser.add_argument('directory',type=Path)
    render(parser.parse_args().directory)
