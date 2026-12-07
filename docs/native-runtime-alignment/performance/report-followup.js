const followup = JSON.parse($('follow-up-data').textContent);
const scenarioLabels = {standalone:'OpenClaw alone','web-idle':'AgentOS, no browser',canvas:'Canvas open'};
const checkpointLabels = {
  'pre-load':'Idle','after-level-1':'1','after-level-5':'5','after-level-10':'10','after-level-20':'20',
  'after-60s':'+1m','after-300s':'+5m','after-900s':'+15m','after-1800s':'+30m'
};
const serviceLabels = {openclaw:'Gateway tree',agentos:'AgentOS tree',browser:'Chromium tree'};
const displayScore = score => Number.isFinite(score) ? fmt(score,1) + '/100' : 'Unscored';
const distributionFor = values => {
  const finite = values.filter(Number.isFinite).sort((a,b)=>a-b);
  const n = finite.length;
  if (!n) return {n,median:null,min:null,max:null};
  return {n,median:(finite[Math.floor((n-1)/2)]+finite[Math.ceil((n-1)/2)])/2,min:finite[0],max:finite[n-1]};
};
const formatSample = (dist, unit='MiB') => {
  if (!dist.n) return '—';
  const spread = dist.n > 1 ? ' · ' + fmt(dist.min) + '–' + fmt(dist.max) : '';
  return fmt(dist.median) + (unit ? ' '+unit : '') + spread + ' (n=' + dist.n + ')';
};
const completeTrials = followup.matrix.filter(row=>row.cleanedUp && row.points.length===9);
const allTrials = followup.matrix;
const nativeTurns = completeTrials.reduce((total,row)=>total+row.completed,0);
const nativeAttempts = completeTrials.reduce((total,row)=>total+row.turns,0);
const standalonePeak = distributionFor(allTrials.filter(row=>row.metadata.scenario==='standalone')
  .map(row=>row.points.find(point=>point.name==='after-level-20')?.services.openclaw?.mainFootprintMiB));
const candidateScore = followup.candidate?.scorecard;
$('follow-up-cards').append(
  card('Baseline score',displayScore(summary.scorecard.overall),summary.scorecard.coverage.scoredSubmetrics+' criteria measured'),
  card('Candidate score',displayScore(candidateScore?.overall),candidateScore ? candidateScore.coverage.scoredSubmetrics+' criteria measured' : 'Candidate audit in progress'),
  card('Standalone at 20',withUnit(standalonePeak.median,'MiB'),'Gateway main-process physical footprint'),
  card('Matrix completions',fmt(nativeTurns,0)+' / '+fmt(nativeAttempts,0),completeTrials.length+' of 6 runs finished')
);
function renderMemoryFollowup() {
  const key=$('memory-measure').value;
  const label=$('memory-measure').selectedOptions[0].textContent;
  const groups=Object.entries(scenarioLabels);
  const colors=['violet','blue','lime'];
  const pick=(item)=>key==='workers'?item?.reportedWorkerCount:item?.services.openclaw?.[key];
  const dataset=Object.entries(checkpointLabels).map(([checkpoint, caption])=>({
    label:caption,
    samples:groups.map(([scenario])=>distributionFor(allTrials.filter(row=>row.metadata.scenario===scenario)
      .map(row=>pick(row.points.find(point=>point.name===checkpoint)))))
  }));
  buildBars($('memory-chart'),dataset.map(row=>({label:row.label,values:row.samples.map(item=>item.median)})),
    label+' at each checkpoint'+(key==='workers'?'':' in MiB'),groups.map(([,name],i)=>[name,colors[i]]));
  table($('memory-checkpoints'),['Checkpoint',...groups.map(([,name])=>name)],dataset.map(row=>[row.label,
    ...row.samples.map(dist=>formatSample(dist,key==='workers'?'':'MiB'))]),label);
}
$('memory-measure').addEventListener('change',renderMemoryFollowup);
renderMemoryFollowup();
table($('memory-active-peaks'),['Trial','Peak RSS at 1','At 5','At 10','At 20','Peak physical at 20'],allTrials.map(row=>[
  row.run.replace('pinned-',''), ...[1,5,10,20].map(level=>withUnit(row.levels[level]?.memory.openclaw.rssMiB?.max,'MiB')),
  withUnit(row.levels[20]?.memory.openclaw.footprintMiB?.max,'MiB')
]),'Sampled Gateway process-tree peaks during each active phase');

const historicLabels={gatewayTree:'Gateway tree',gatewayMain:'Gateway main process',gatewayChildren:'Gateway children',agentosTree:'AgentOS tree'};
const {audit:original,inventoryReuse:reuse,candidate:hourly}=followup.historical;
table($('memory-historical'),['Process','First audit','Inventory reuse','Candidate'],
  Object.entries(historicLabels).map(([key,name])=>{
    const before=original.rssMiB[key].p50;
    const after=reuse.rssMiB[key].p50;
    return [name,withUnit(before,'MiB'),withUnit(after,'MiB'),withUnit(hourly?.rssMiB[key].p50,'MiB')];
  }), 'Sustained RSS P50');
table($('memory-historical-rpc'),['Native method','First audit','Inventory reuse','Candidate'],
  ['sessions.list','tasks.list'].map(method=>{
    const before=original.rpcCounts[method], after=reuse.rpcCounts[method];
    return [method,fmt(before,0),fmt(after,0),fmt(hourly?.rpcCounts[method],0)];
  }), 'RPCs across the same 60-minute workload');
table($('memory-ab'),['Trial','Session lists','Task lists','Other tracked lists','Window','Canvas renderer JS heap'],followup.idleAB
  .filter(row=>row.cleanedUp&&row.quietCanvasWindow).map(row=>{
    const {rpcCounts,durationMs}=row.quietCanvasWindow;
    return [row.run.replace('idle-ab-',''),fmt(rpcCounts['sessions.list'],0),fmt(rpcCounts['tasks.list'],0),
      fmt(rpcCounts['agents.list']+rpcCounts['channels.status'],0),withUnit(durationMs/1000,'s'),withUnit(row.browserHeap[0]?.bytes.JSHeapUsedSize/1048576,'MiB')];
  }), 'Native RPCs in quiet Canvas window');
table($('memory-components'),['Trial','Checkpoint','Service','RSS','Physical footprint','Child footprint','Main V8 heap',
  'Worker V8 heap','Native Workers','Malloc resident','Mapped files resident','Process count'],
allTrials.flatMap(row=>row.points.flatMap(point=>Object.entries(point.services).filter(([,service])=>service).map(([id, service])=>[
  row.run.replace('pinned-',''),checkpointLabels[point.name],serviceLabels[id],withUnit(service.rssMiB,'MiB'),
  withUnit(service.footprintMiB,'MiB'),withUnit(service.childFootprintMiB,'MiB'),withUnit(service.mainJSHeapUsedMiB,'MiB'),
  withUnit(service.workerJSHeapUsedMiB,'MiB'),id==='openclaw'?fmt(point.reportedWorkerCount,0):'—',
  withUnit(service.mallocResidentMiB,'MiB'),withUnit(service.mappedFileResidentMiB,'MiB'),fmt(service.pidCount,0)
]))), 'Physical memory and logical allocations');
table($('memory-coverage'), ['Trial','Finished','1 agent','5 agents','10 agents','20 agents','Native session retries','Checkpoints'],allTrials.map(row=>[
  row.run.replace('pinned-',''),row.cleanedUp?'Yes':'In progress',
  ...[1,5,10,20].map(level=>row.levels[level]?row.levels[level].verified+' / '+row.levels[level].attempts:'—'),
  fmt(row.nativeSessionLookupRetries,0),fmt(row.points.length,0)
]), 'Verified terminal native transcript outcomes');
const realChat=followup.realProvider.filter(row=>row.kind==='realChatResult').at(-1);
const realMission=followup.realProvider.filter(row=>row.kind==='realMissionResult').at(-1);
$('real-provider-proof').textContent=realChat?.chatVerified && realMission?.hasAssistantAnswer && realMission?.status==='completed'
  ? 'Real provider: Ollama gpt-oss:20b. Chat stream and saved assistant reply verified. Mission completed and native history contained the expected output.'
  : (followup.realProvider.some(row=>row.kind==='error')?'Real provider: the end-to-end verification did not pass. See the methods and findings.':'Real provider: verification pending.');

const comparisonCriteria = [
  ['resources.idle.totalRss','Idle combined RSS','p50'],
  ['resources.idle.totalCpu','Idle combined CPU','p50'],
  ['resources.sustained.openclawRss','Sustained Gateway tree RSS','p50'],
  ['resources.sustained.agentosRss','Sustained AgentOS tree RSS','p50'],
  ['resources.sustained.agentosCpu','Sustained AgentOS CPU','p50'],
  ['http.snapshotWarm','Warm snapshot HTTP','p95'],
  ['ui.desktop.usable','Desktop Canvas ready','p50'],
  ['ui.mobile.usable','Mobile Canvas ready (emulated)','p50'],
  ['concurrency.five.admission','Five simultaneous turns, admission','p95'],
  ['concurrency.twenty.completion','Twenty simultaneous turns, completion','p95']
];
table($('embedded-comparison'), ['Metric','Statistic','Baseline','Candidate','Delta','Candidate n'],
  comparisonCriteria.map(([key,name,stat])=>{
    const old=metrics[key]?.[stat];
    const newer=followup.candidate?.stats[key];
    const unit=labels[key]?.unit??'';
    return [name,stat.toUpperCase(),withUnit(old,unit),withUnit(newer?.[stat],unit),
      Number.isFinite(newer?.[stat])&&old ? withUnit((newer[stat]-old)/Math.abs(old)*100,'%'):'—',fmt(newer?.n,0)];
  }), 'Original audit and candidate, same rubric');
table($('embedded-scores'), ['Score category','Baseline','Candidate','Measured criteria'],
  summary.scorecard.categories.map(before=>{
    const after=candidateScore?.categories.find(row=>row.category===before.category);
    return [before.category,displayScore(before.score),displayScore(after?.score),after?after.used+' / '+after.eligibleSlots:'—'];
  }), 'Coverage and comparison by category');
