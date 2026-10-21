"""Render saved read-only audit results; no credentials or network capability."""
import argparse
from datetime import datetime
import html
import json
from pathlib import Path
from zoneinfo import ZoneInfo

LABELS={
 'replace_assignment_date_with_first_call_date':'Use first-call date',
 'populate_first_call_date':'Populate first-call date',
 'unset_clock_until_first_call_or_replacement':'Unset clock; awaiting call',
 'hold_for_review':'Review evidence',
 'preserve_protected':'Preserve won/protected lead',
 'already_correct':'Already correct',
 'already_unset_waiting':'Already unset; awaiting call',
}


def main():
    parser=argparse.ArgumentParser()
    parser.add_argument('directory',type=Path)
    args=parser.parse_args()
    root=args.directory
    summary=json.loads((root/'audit-summary.json').read_text())
    rows=json.loads((root/'closer-date-audit.json').read_text())
    proposals=json.loads((root/'proposed-date-corrections.json').read_text())
    independent=json.loads((root/'independent-deal-check.json').read_text())
    assert len(rows)==5165 and len(proposals['proposals'])==3466
    assert independent['matching_leads']==independent['checked_leads'] and not independent['mismatches']
    held=[row for row in rows if row['dateAction']=='hold_for_review']
    held_assignment=sum(not row['assignmentVerified'] for row in held)
    held_calendar=sum(row['assignmentVerified'] for row in held)
    as_of=datetime.fromisoformat(summary['asOf']).astimezone(ZoneInfo('America/Los_Angeles')).strftime('%B %d, %Y at %-I:%M %p %Z')
    esc=lambda value:html.escape(str(value))
    owner_table=''.join('<tr>'+''.join('<td>'+esc(value)+'</td>' for value in [rep['name'],rep['leads'],
      rep['dateActions'].get('replace_assignment_date_with_first_call_date',0),
      rep['dateActions'].get('unset_clock_until_first_call_or_replacement',0),
      rep['dateActions'].get('hold_for_review',0),rep['dateActions'].get('preserve_protected',0)])+'</tr>' for rep in summary['perCloser'])
    options=''.join('<option value="'+esc(rep['ownerId'])+'">'+esc(rep['name'])+'</option>' for rep in summary['perCloser'])
    actions=''.join('<option value="'+key+'">'+esc(value)+'</option>' for key,value in LABELS.items())
    payload=json.dumps({'rows':rows,'labels':LABELS},separators=(',',':')).replace('<','\\u003c')
    template='''<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Current Owner Since — full read-only audit</title><style>
:root{font:15px/1.5 system-ui,-apple-system,sans-serif;color:#17212b;background:#f5f7f9}*{box-sizing:border-box}body{max-width:1450px;margin:auto;padding:32px 24px 64px}h1{font-size:30px;line-height:1.2;margin:0 0 12px}h2{margin-top:32px;font-size:21px}p{max-width:1100px}.muted{color:#52606d}.banner{background:#e8f0fe;border-left:4px solid #2b5ca8;padding:14px 18px;margin:20px 0}.cards{display:grid;grid-template-columns:repeat(4,1fr);gap:14px}.card{padding:18px;border:1px solid #d8dee5;background:#fff;border-radius:8px}.number{font-size:30px;font-weight:700}.scroll{overflow:auto}table{width:100%;border-collapse:collapse;background:#fff}th,td{border-bottom:1px solid #dce2e8;padding:11px 12px;text-align:left;vertical-align:top}th{background:#eaf0f5;font-size:13px}td{font-size:14px}a{color:#1959a8}code{font-size:12px;overflow-wrap:anywhere}summary{cursor:pointer;color:#1959a8}pre{white-space:pre-wrap;overflow-wrap:anywhere;max-width:760px;font-size:12px}.filters{display:flex;gap:10px;flex-wrap:wrap;margin:16px 0}input,select,button{font:inherit;padding:9px 12px;border:1px solid #b9c4ce;border-radius:5px;background:white}input{flex:1;min-width:230px}button{cursor:pointer}button:disabled{opacity:.45;cursor:default}.pager{display:flex;gap:16px;align-items:center;margin:12px 0}.small{font-size:12px}.note{background:#fff7df;border-left:4px solid #b28313;padding:12px 16px}.links{display:flex;gap:18px;flex-wrap:wrap}li{margin:7px 0}@media(max-width:800px){.cards{grid-template-columns:repeat(2,1fr)}body{padding:20px 14px}h1{font-size:25px}}
</style></head><body>
<p class="muted">Lane 1 → QA • current field and scheduled-first-call comparison</p>
<h1>Current Owner Since — full read-only audit</h1>
<p>Observed through <strong>__AS_OF__</strong>. Close supplies current lead, calendar and deal values. SteelTrap supplies genuine ownership-stint proof and previously verified historical ownership evidence.</p>
<div class="banner"><strong>No dates, owners, statuses, tags, holds or audit-ledger records were changed.</strong> This report authorizes no bulk correction or release. All rows remain nonexecutable. Osheana Mitchell is the designated QA rep; the QA handoff is not active.</div>
<div class="cards"><div class="card"><div class="number">1,533</div>Replace assignment date<br>with scheduled first-call date</div><div class="card"><div class="number">1,933</div>Unset the business clock<br>until a first/replacement call</div><div class="card"><div class="number">1,134</div>Hold for evidence review<br>do not guess a date</div><div class="card"><div class="number">565</div>Won/protected leads<br>preserve their values</div></div>
<h2>Coverage and what the dates mean</h2>
<ul><li><strong>67,329 actual lead records audited</strong> across the organization’s 112,094-lead baseline. The field census includes any lead with an owner or a Current Owner Since value.</li>
<li><strong>All 5,165 current active-closer leads</strong> reconcile to Close’s closer count. Complete calendar and deal evidence was read for that cohort, including records that changed during the audit.</li>
<li><strong>66,062 field values match the genuine assignment timestamp.</strong> The earlier backfill followed the prior assignment-date requirement. Those dates cannot serve as the newly chosen first-call clock.</li>
<li>The same closer must retain the lead for the ownership stint. The anchor is the <strong>scheduled first call</strong> for that stint. A verified reschedule moves it; a canceled first call without a replacement leaves it unset. Older calls from another stint and unrelated follow-ups do not restart it.</li>
<li>The 1,933 proposed unsets comprise <strong>1,866 with no verified first-call booking in the current stint</strong> and <strong>67 awaiting a replacement</strong>. Clearing this business date would not remove ownership or erase the real assignment record.</li></ul>
<div class="note"><strong>One native count discrepancy remains outside the closer cohort.</strong> Close reports 1,014 records for inactive owner William Nowak, but complete cursor pagination returns 1,013 unique IDs. The full date-population count therefore advertises 67,330 while 67,329 actual records are available. No missing ID/date was invented. Active-closer coverage is fully reconciled.</div>
<h2>Why ownership-only release timing is unsafe</h2>
<p><strong>3,156</strong> closer leads have passed 30 days under the current date field. Only <strong>1,301</strong> have a verified first-call clock past 30 days. Of the difference, <strong>24</strong> have a verified first-call deadline still ahead, and <strong>1,831</strong> have an unset or unresolved clock.</p>
<p><strong>These are clock-only observations, not release eligibility.</strong> Future meetings, won/protected records, other active deals, exceptions, the explicit release target and pilot cutoff still apply. Older thresholds remain backlog; correcting a field today does not create a new-release event.</p>
<h2>By closer</h2><div class="scroll"><table><thead><tr><th>Closer</th><th>Leads</th><th>Use first-call date</th><th>Unset clock</th><th>Review</th><th>Protected</th></tr></thead><tbody>__OWNERS__</tbody></table></div>
<h2>What needs to change before release planning</h2>
<ol><li><strong>Review the 3,466 supported date recommendations.</strong> They contain exact current/proposed values, current closer, real assignment/event, appointment ID and source digest. Bulk execution is not approved. The existing three-lead pilot remains a separate, bounded approval.</li>
<li><strong>Preserve ownership evidence.</strong> Keep genuine assignment facts in SteelTrap’s operational state. Change only the displayed business-clock field for approved closer-owned records through a coordinated writer; the old worker would otherwise restore assignment dates.</li>
<li><strong>Resolve the held records.</strong> __HELD_ASSIGNMENT__ nonprotected leads lack verified current-stint evidence; __HELD_CALENDAR__ have calendar/type/cancellation/reschedule or multiple-closer ambiguity. Do not substitute lead creation, a lead-wide first-call field or the most recent appointment.</li>
<li><strong>Complete the date pilot before QA.</strong> After deployment and independent readback/replay, amend QA admission to use this clock, retain the original closer and release tag, and protect assignment to Osheana. No automatic backlog admission.</li></ol>
<h2>Lead-level review</h2><p class="muted">Filter by closer/action or search a lead name/ID. All displayed dates use Pacific time. Protected and unresolved rows show no proposed write.</p>
<div class="links"><a href="closer-date-audit.csv">Download closer audit CSV</a><a href="all-owner-date-census.csv">Download full date census CSV</a><a href="proposed-date-corrections.json">Exact proposed corrections JSON</a><a href="audit-summary.json">Summary and counts JSON</a></div>
<div class="filters"><input id="search" placeholder="Search lead, ID or closer" aria-label="Search leads"><select id="owner" aria-label="Filter closer"><option value="">All closers</option>__OPTIONS__</select><select id="action" aria-label="Filter action"><option value="">All actions</option>__ACTIONS__</select></div>
<div class="pager"><button id="previous">Previous</button><span id="page"></span><button id="next">Next</button></div>
<div class="scroll"><table><thead><tr><th>Lead / closer</th><th>Current → proposed</th><th>30-day deadline</th><th>Audit recommendation</th><th>Evidence</th></tr></thead><tbody id="body"></tbody></table></div>
<h2>Evidence and limits</h2>
<p>Reused the earlier hash-verified ownership audit and its backfill/lineage receipts. Read 67,196 current operational ownership rows plus a final delta and pending queue, then verified the active closer roster stayed unchanged. No immutable ledger history scan was repeated. The separate live dashboard-serving supplement was unavailable within existing-reader permissions/time limits; it supplied no fallback dates.</p>
<p>__CHECKED__ exact-lead opportunity checks all matched the embedded native deal source, including every multi-deal case, selected won and empty cases, and the previous pilot. No qualification, cash-attribution, Joe exception, holiday or reporting definitions were invented. Existing HOT maintenance, SMS holds and production settings were not modified by this audit.</p>
<p class="small muted">This is a live-read interval, not a frozen Close transaction. Every later correction still needs a fresh exact-lead check and explicit approved scope. See manifest.json for source and artifact hashes; raw captures, endpoint traces and the count discrepancy are retained alongside this report.</p>
<script type="application/json" id="data">__PAYLOAD__</script><script>
const {rows,labels}=JSON.parse(document.getElementById('data').textContent);let index=0;const size=50;
const fmt=new Intl.DateTimeFormat('en-US',{timeZone:'America/Los_Angeles',year:'numeric',month:'short',day:'numeric',hour:'numeric',minute:'2-digit',timeZoneName:'short'});
const esc=x=>String(x??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const date=x=>x?fmt.format(new Date(x)):'Unset';
function filtered(){let q=document.getElementById('search').value.toLowerCase(),owner=document.getElementById('owner').value,action=document.getElementById('action').value;return rows.filter(r=>(!owner||r.ownerId===owner)&&(!action||r.dateAction===action)&&(!q||[r.leadName,r.leadId,r.ownerName].join(' ').toLowerCase().includes(q)))}
function draw(){let data=filtered(),pages=Math.max(1,Math.ceil(data.length/size));index=Math.max(0,Math.min(index,pages-1));document.getElementById('page').textContent=`${data.length.toLocaleString()} leads • page ${index+1} of ${pages}`;document.getElementById('previous').disabled=index===0;document.getElementById('next').disabled=index>=pages-1;
document.getElementById('body').innerHTML=data.slice(index*size,(index+1)*size).map(r=>{let held=['hold_for_review','preserve_protected'].includes(r.dateAction),after=held?'No change — '+labels[r.dateAction]:date(r.proposedOwnedSince);return `<tr><td><a href="https://app.close.com/lead/${encodeURIComponent(r.leadId)}/" target="_blank" rel="noreferrer">${esc(r.leadName)}</a><br><span class="muted">${esc(r.ownerName)} · ${esc(r.statusLabel)}</span></td><td>${esc(date(r.currentOwnedSince))}<br>→ <strong>${esc(after)}</strong></td><td>${esc(date(r.releaseAt))}<br><span class="small muted">${held?'Reference only':r.firstCallClockThirtyDaysReached?'Clock passed 30 days; no admission approved':''}</span></td><td>${esc(labels[r.dateAction])}<br><span class="small">${esc([...r.heldReasons,...r.clockReasons,...r.protectionReasons].join('; '))}</span></td><td><details><summary>Source proof</summary><pre>${esc(JSON.stringify({leadId:r.leadId,genuineAssignment:r.genuineAssignedAt,ownershipEvent:r.ownershipEventId,assignmentVerified:r.assignmentVerified,priorSource:r.priorOwnershipProvenance,firstCallActivity:r.firstCallActivityId,clockState:r.clockState,firstCallDigest:r.firstCallEvidenceDigest,targetDeal:r.targetDealId,meetings:r.meetings},null,2))}</pre></details></td></tr>`}).join('')}
for(let key of ['search','owner','action'])document.getElementById(key).addEventListener('input',()=>{index=0;draw()});document.getElementById('previous').onclick=()=>{index--;draw()};document.getElementById('next').onclick=()=>{index++;draw()};draw();
</script></body></html>'''
    replacements={'__AS_OF__':esc(as_of),'__OWNERS__':owner_table,'__OPTIONS__':options,'__ACTIONS__':actions,
        '__PAYLOAD__':payload,'__HELD_ASSIGNMENT__':str(held_assignment),'__HELD_CALENDAR__':str(held_calendar),
        '__CHECKED__':str(independent['checked_leads'])}
    for key,value in replacements.items():template=template.replace(key,value)
    with (root/'report.html').open('x') as handle:handle.write(template)
    print(json.dumps({'rendered':'report.html','lead_rows':len(rows),'supported_date_recommendations':len(proposals['proposals']),'production_writes':0}))


if __name__=='__main__':main()
