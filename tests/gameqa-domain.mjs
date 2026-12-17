import test from 'node:test';
import assert from 'node:assert/strict';
import {keep,coverage,offset,classify,parseLine,evidence,reports,transitions,frameIntervals,frameSummary,diagnostic,eventPosition,beforeStart} from '../runtime/gameqa-domain.mjs';
import {compareCase,caseSnapshot,caseConditions} from '../runtime/gameqa-domain.mjs';
import {benchOrder,benchRound,benchResult,benchText,benchTiming,heldSince,controlCsv} from '../runtime/gameqa-domain.mjs';
import {markerUpdate,markerLabel,recentMark,closestPicture,endVoices} from '../runtime/gameqa-domain.mjs';
test('press identity survives simultaneous screenshots, delayed results and unrelated automatic events',()=>{
  const first={markId:1,at:50,ms:50,rev:1,gesture:'单击',category:'待分类',state:'待调查',priority:'常规'};
  const second={...first,markId:2,gesture:'截图'},log={at:50,ms:50,signature:'log'};
  const all=[first,second,log],update=(type,ms,rest={})=>markerUpdate(all,{type,ms,markId:1,mark:50,...rest});
  assert.equal(update('hold',499),undefined);
  assert.equal(update('hold',500,{state:'pending'}),first);
  assert.equal(update('voice',510,{note:'错位',mark:51}),undefined);
  assert.equal(update('voice',510,{note:'缺编号',markId:undefined}),undefined);
  assert.equal(update('voice',850,{note:'背包有点卡'}),first);
  assert.equal(first.category,'性能');assert.equal(first.original,'背包有点卡');
  assert.equal(update('voice',880,{note:'重复'}),undefined);
  assert.equal(first.original,'背包有点卡');assert.equal(second.original,undefined);assert.equal(log.original,undefined);
  assert.equal(recentMark(all),second);
  second.state='已撤销';assert.equal(recentMark(all),first);
  first.merged='QA-004';assert.equal(recentMark(all),log);
  assert.equal(markerLabel(first),'长按 · 已转写');
});
test('press upgrades are idempotent and interrupted speech does not erase manual work',()=>{
  const e={markId:5,at:333,ms:333,gesture:'单击',severity:'未定',rev:1};
  const change={markId:5,mark:333,type:'priority',ms:600};
  assert.equal(markerUpdate([e],{...change,ms:693}),undefined);
  assert.equal(markerUpdate([e],change),e);assert.equal(markerUpdate([e],change),undefined);
  assert.equal(e.severity,'未定');assert.equal(e.ms,333);assert.equal(e.priority,'优先');
  const user={markId:8,at:5000,ms:5000,rev:4,voice:'pending',gesture:'长按',category:'待分类',owner:'复现鼠',state:'待调查',trail:[{at:123}],note:'玩家说明'};
  const interrupted={...user};
  markerUpdate([user],{type:'voice',mark:5000,markId:8,ms:7000,note:'一秒前有点卡'});
  assert.equal(user.category,'待分类');assert.equal(user.owner,'复现鼠');assert.equal(user.note,'玩家说明');
  assert.equal(user.ms,4000);assert.equal(user.at,5000);
  endVoices({events:[user,interrupted]});
  assert.equal(interrupted.voice,'interrupted');assert.equal(interrupted.note,'玩家说明');assert.equal(user.voice,'text');
});
test('nearest frame is based on captured timestamps, skipping approximate clips and stills',()=>{
  const a={type:'segment',start:200,file:'1',frames:3,captured:[0,31,60],playback:[0,33,66]};
  const b={...a,start:284,file:'2'};
  const frames=[a,b,{...a,start:270,file:'still',type:'frame'},{...b,start:270,approximate:true}];
  assert.deepEqual(closestPicture(frames,270),{at:260,file:'1',frame:2,delta:10});
  assert.deepEqual(closestPicture(frames,278),{at:284,file:'2',frame:0,delta:6});
  assert(!closestPicture([],1000));
  const calibration={...a,markerCodes:[1,1,2]};
  assert.equal(closestPicture([calibration],235,2).at,260);
  assert.equal(closestPicture([calibration],235,3),null);
});
test('long holds survive clipped combo changes and CSV distinguishes interruption',()=>{
  const single={ms:200,active:true,held:['W']};single.heldSince=heldSince(null,single);
  const double={ms:50900,active:true,held:['W','Space']};double.heldSince=heldSince(single,double);
  const end={ms:65000,active:false,privacy:true,held:[]};
  assert.deepEqual(transitions([double,end],69000).map(x=>x.duration),[64800,14100]);
  assert(controlCsv(single,double).includes('"Space","","W + Space"'));
  assert(controlCsv(double,end).includes('"隐私暂停","","W + Space",""'));
  assert(controlCsv(null,{...single,held:['=test']}).includes("'=test"));
});
function timingFixture(){
  const stagesUs=[[230,1916500,1916600,1916700,1916800,1916900],[240,2000000,2000000,2000010,2000100,2000200],
    [241,2000205,2000230,2008800,2009300,2020200],[243,2020205,2020220,2025200,2025300,2025400]];
  const costs={dropped:0,peakQueue:3,spansUs:[['map',7000001,7000201,0],['write',7000201,7005201,1],
    ['pixels',7019501,7024501,0],['png',7020201,7030201,0]]};
  return {mode:'record',start:5000.001,times:stagesUs.map(t=>t[5]/1000),stagesUs,costs};
}
test('timing splits the slowest measured gap without charging planned wait as a stall',()=>{
  const {peak:p,over,lost,capture:c}=benchTiming(timingFixture());
  assert.equal(over,1);assert.equal(lost,1);assert.equal(p.intervalUs,20000);
  assert.equal(p.index,2);assert.equal(p.loop+p.pump+p.planned+p.extra+p.draw+p.present,p.intervalUs);
  assert.equal(p.present,10900);assert.equal(p.draw,500);assert.equal(p.extra,467);
  assert.deepEqual(c.overlap.map(x=>[x.phase,x.sharedUs]),[['write',5000],['pixels',700]]);
  assert.equal(c.peakQueue,3);
});
test('incomplete, occluded, mismatched and nonmonotonic timing never fabricates a diagnosis',()=>{
  const fixture=timingFixture();
  for(const update of [{stagesUs:null},{skipped:1},{times:[1000,2000,2010,2030]}])
    assert.equal(benchTiming({...fixture,...update}),null);
  for(const costs of [null,{...fixture.costs,dropped:1},{...fixture.costs,spansUs:[['map',120,100,0]]}])
    assert.equal(benchTiming({...fixture,costs}).capture,null);
  assert.equal(benchTiming({...fixture,mode:'off'}).capture,undefined);
  fixture.stagesUs[2][1]=1999000;assert.equal(benchTiming(fixture),null);
});
function performanceFixtures(){
  const times=Array.from({length:1000},(_,i)=>10*i);
  const samples=Array.from({length:10},(_,i)=>({ms:i*1000,groupCpu:.25,groupRam:70+i}));
  const clip={type:'segment',width:1280,height:720,start:0,frames:300,bytes:512,captured:Array.from({length:300},(_,i)=>Math.round(i*1000/30))};
  return {samples,times,clip};
}
test('bench compares nine ordered rounds with separate tails and independent media counts',()=>{
  const {samples,times,clip}=performanceFixtures();
  const rounds=benchOrder.map(mode=>benchRound({mode,start:0,times,queue:0,trace:'ready'},samples,mode==='record'?[clip]:[]));
  assert.equal(benchResult(rounds.slice(1)),null);
  const result=benchResult(rounds);
  assert.equal(result.groups[0].fps,100);assert.equal(result.groups[1].ram,79);
  assert.equal(result.groups[2].capture,30);assert.equal(result.groups[2].frames,900);
  assert(benchText({rounds,result}).includes('编码少帧 0'));
  rounds[0]=rounds[1];assert.equal(benchResult(rounds),null);
});
test('bench rejects missing samples, interrupted pictures and inadequate frame data',()=>{
  const {samples,times,clip}=performanceFixtures();
  const args={mode:'record',times,start:0};
  for(const round of [benchRound(args,[],[clip]),benchRound(args,samples,[]),
    benchRound({...args,times:[]},samples,[clip]),benchRound(args,samples,[{...clip,approximate:true}]),
    benchRound({...args,skipped:1},samples,[clip]),benchRound(args,samples,[{...clip,captured:clip.captured.filter(t=>t<4500||t>5000)}])]){
    assert(round.issues.length);
  }
});
function trialFixtures(){
  const conditions=caseConditions({device:'01',graphics:'1440p',scene:'背包',save:'001'});
  const old={sid:'old',project:'QA',build:'A',process:'game.exe',conditions,mode:'smart'};
  const e={key:'QA-009',rev:1,category:'性能',steps:'首次打开',expected:'无卡顿',ms:5000,owner:'帧率鼠'};
  const a={e,d:{facts:{videoMs:2000,atMark:{fps:30,peak:200}}},media:[{start:3000,end:6200,width:1280,height:720,file:'frame-3000.mp4'}]};
  const s={...old,sid:'current',build:'B',conditions:{...conditions},plan:caseSnapshot(old,e)};
  const b=structuredClone(a);
  Object.assign(b.e,{key:'QA-001',attempt:true,sameConditions:true,outcome:'未再出现'});
  return {old,s,a,b};
}
test('case results count marked observations once, excluding reports and inconclusive retries',()=>{
  const {s,old,a,b}=trialFixtures();
  const rows=[b,{...b,e:{...b.e,key:'QA-002'}},{...b,e:{...b.e,ms:5500,outcome:'无法判断'}},
    {...b,e:{...b.e,ms:5600,attempt:false,trials:4,hits:2}}];
  const out=compareCase(s,old,a,rows);
  assert.equal(out.count,1);assert.equal(out.pending,2);assert.equal(out.status,'待补证');
  assert(out.items[1].problems.includes('重复时间点'));
  assert.equal(compareCase(s,old,a,[]).status,'尚未复测');
  assert.equal(compareCase(s,old,null,[b]).status,'不可直接比较');
});
test('measurement sources, machine, configuration, build and coverage must be comparable',()=>{
  const {s,old,a,b}=trialFixtures();
  const result=()=>compareCase(s,old,a,[b]);
  assert.equal(result().status,'待人工验收');
  b.d.facts.atMark=null;b.samples=[{ms:4980,fps:90,origin:'日志'}];assert.equal(result().count,0);
  b.samples[0].ms=9000;assert(result().items[0].problems.includes('标记附近无游戏帧数据'));
  b.d.facts.atMark={fps:40};b.media[0].width=960;assert.equal(result().count,0);
  b.media[0].width=1280;
  for(const [key,val] of Object.entries({mode:'full',build:'未标版本',process:'other.exe',calibrate:true})){
    const x=compareCase({...s,[key]:val},old,a,[b]);
    assert.equal(x.status,'不可直接比较',key);assert.equal(x.count,0);
  }
  s.machine='new';old.machine='old';assert.equal(result().count,0);
  s.machine=old.machine;
  for(const k of Object.keys(s.conditions)){
    const y=compareCase({...s,conditions:{...s.conditions,[k]:'changed'}},old,a,[b]);
    assert.equal(y.count,0,k);
  }
  s.conditions.save='';b.e.sameConditions=false;assert.equal(result().count,0);
  b.e.sameConditions=true;old.build='未标版本';s.plan.build='未标版本';
  assert.equal(result().count,0);
  s.plan.build='A';s.plan.annotated=true;assert.equal(result().count,1);
});
test('project details and test-only conditions never reach the online fact set',()=>{
  const {s,old,a,b}=trialFixtures();
  s.conditions.graphics=s.plan.conditions.graphics='<secret-graphics>';
  b.e.steps=s.plan.steps=a.e.steps='same-private-route';
  const r=compareCase(s,old,a,[b]),d=evidence(b.e,[],[],[]);
  assert(!JSON.stringify(d.facts).includes('same-private-route'));
  const exports=reports({...s,ms:6000},[{...b,d}],r);
  assert(!exports.html.includes('<secret-graphics>'));assert(exports.md.includes('跨版本复测'));
});
test('DXGI boundaries include no pause, duplicate, loss or swapchain jump',()=>{
  const b=[{times:[0,10,10,9,20]},{times:[30]},{times:[200,210],reset:true},{times:[400,410],dropped:true},{times:[600,610]}];
  assert.deepEqual(frameIntervals(b).map(x=>x.ms),[10,10,10,10,10]);
  assert.deepEqual(frameIntervals(b,15,205),[{at:30,ms:10}]);
  assert.equal(frameSummary([]),null);
  assert.equal(frameSummary(frameIntervals(b)).p99,undefined);
});
test('DXGI p99 is nearest rank and 1% low uses average slowest intervals',()=>{
  const list=[...Array(198).fill({ms:10}),{ms:40},{ms:60}];
  assert.deepEqual(frameSummary(list),{n:200,median:10,peak:60,frame:10.4,fps:96.15,p99:10,low:20});
  const e={key:'QA-001',ms:2000,category:'性能',advice:'补充分析'};
  const d=evidence(e,[],[],[],[],[{times:[1950,1970,2050,2060]}]);
  assert.deepEqual(d.spikes,[{at:2050,ms:80}]);assert(!d.check.includes('无游戏帧数据'));
  const r=reports({project:'校准',build:'A',ms:3000},[{e,d,media:[]}]);
  assert(r.md.includes('DXGI')&&r.md.includes(e.advice));
});
test('a diagnostic marker alone cannot certify any of the three paths',()=>{
  const d=diagnostic({phase:'已结束',frameTrace:'unavailable'});
  assert(!d.passed&&d.problems.length>=4);
  const e={key:'QA-001',ms:5000};
  assert(!diagnostic({phase:'已结束',frameTrace:'ready',submitted:200,presentCount:200},{e,d:evidence(e,[],[],[])}).passed);
});
test('simultaneous presses, independent releases, interruption and data boundary',()=>{
  const rows=[{ms:12,active:true,held:['W']},{ms:220,active:true,held:['W','Space']},{ms:330,active:true,held:['W']},{ms:470,active:false,held:[]}];
  const a=transitions(rows,500);
  assert.equal(a[0].duration,458);assert(a[0].interrupted);
  assert.equal(a[1].duration,110);assert(!a[1].interrupted);
  const d=evidence({ms:400,key:'QA-001',category:'交互'},[],[],[],a);
  assert(d.bug.includes('Space')&&d.test.includes('Space'));assert(!JSON.stringify(d.facts).includes('Space'));
});
const segment=(start,end)=>({start,end,type:'segment'});
test('120 s rotation respects both ends of an event and a shared segment',()=>{
  const clip=segment(10000,15000);
  assert(keep(clip,135000,[],'smart'));
  assert(!keep(clip,135001,[],'smart'));
  assert(keep(clip,900000,[],'full'));
  assert(keep(clip,900000,[{ms:75000,at:210000}],'smart'));
  assert(keep(clip,900000,[{ms:2000,at:2000}],'smart'));
  assert(!keep(clip,900000,[{ms:75001,at:210000}],'smart'));
});
test('coverage never counts shared time or a screenshot as video',()=>{
  assert.deepEqual(coverage([segment(40000,85000),segment(84000,101000),segment(101000,130000)],100000),{before:60000,after:30000,missing:0});
  assert.deepEqual(coverage([segment(40000,85000),segment(110000,140000),{type:'frame',start:99000,end:100000}],100000),{before:45000,after:20000,missing:25000});
  assert.equal(coverage([segment(0,1000)],500).missing,89000);
});
test('speech backdating and suggestion handling',()=>{
  assert.equal(offset('两分钟前打开背包'),120000);
  assert.equal(offset('15秒前'),15000);
  assert.equal(offset('十一秒前出现问题'),11000);
  assert.equal(offset('三十四秒前'),34000);
  assert.equal(offset('1.5 分钟 前'),90000);
  assert.equal(offset('一百三十秒前'),0);
  assert.equal(offset('10001秒前'),0);
  assert.deepEqual(eventPosition(10000,'十秒前'),{ms:0});
  assert.deepEqual(eventPosition(9000,'十秒前'),{ms:0,beforeStartMs:1000});
  const e={key:'QA-001',category:'功能',at:140000,original:'三分钟前',ms:0};
  assert.equal(beforeStart(e),40000);
  assert.equal(beforeStart({...e,at:0}),0);
  const first=segment(0,5000);
  assert(!keep(first,900000,[e],'smart'));
  assert(keep(segment(139000,144000),900000,[e],'smart'));
  const d=evidence(e,[{ms:100,cpu:88}],[first],[{ms:1,error:true}],[]);
  assert.equal(d.facts.videoMs,0);assert.equal(d.facts.samples,0);assert.equal(d.facts.logErrors,0);
  assert.match(d.check[0],/早于开测/);assert.match(d.bug,/开测前 40000 ms/);
  assert.equal(classify('太靠边了，容易误点'),'优化建议');
});
test('telemetry never derives game FPS from recorder FPS',()=>{
  assert.deepEqual(parseLine('FPS: 120  frameTime=6.9 Ping=12 Loss=0.9'),{fps:120,frame:6.9,ping:12,loss:0.9});
  assert.deepEqual(parseLine('GPU ERROR: 22'),{error:true});
  const e={key:'QA-001',ms:2000,category:'性能',original:'秘密项目'};
  const d=evidence(e,[{captureFps:30}],[],[{line:'秘密日志',error:true}]);
  assert(!d.stats.fps);assert(d.check.includes('无游戏帧数据'));
  assert(!JSON.stringify(d.facts).includes('秘密'));
});
test('reports encode untrusted text and treat cell content as plain strings',()=>{
  const e={key:'QA-001',ms:2000,category:'功能',original:'<script>alert()</script>',steps:'=1+1',expected:'ok'};
  const data=reports({project:'<secret>',build:'A',ms:4000},[{e,d:evidence(e,[],[],[]),media:[]}]);
  assert(!data.html.includes('<script>'));assert(!data.xml.includes('<secret>'));
  assert(!data.xml.includes('ss:Formula'));assert(data.md.includes('TC-QA-001'));
});
