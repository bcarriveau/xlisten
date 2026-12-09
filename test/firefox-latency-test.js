"use strict";
const assert=require("node:assert/strict"), fs=require("node:fs");
global.self=global;
const {AutoSync}=require("../www/auto-sync.js");
const p=fs.readFileSync(__dirname+"/../www/index.html","utf8");
const src=p.slice(p.indexOf("  const isIOS ="),p.indexOf("  let engineNote ="));
const choose=new Function("ua","navigator","qs","localStorage","AC",src+"return {wantWA,isAndroidFirefox};");
const ff="Mozilla/5.0 (Android 17; Mobile; rv:159.0) Gecko/159.0 Firefox/159.0", ch="Mozilla/5.0 Android Chrome/158.0", ios="Mozilla/5.0 iPhone Safari/605.1";
function store(vals={}){const m=new Map(Object.entries(vals));return {getItem:k=>m.get(k)||null,setItem:(k,v)=>m.set(k,v),removeItem:k=>m.delete(k)};}
const old=store({"phonesync.engine":"element","phonesync.waFail":"old"});
const run=(ua,q="",s=store())=>choose(ua,{},new URLSearchParams(q),s,function(){});
assert(run(ff,"",old).wantWA);assert(!run(ff,"engine=element",old).wantWA);assert(!run(ff,"",old).wantWA);assert(run(ff,"engine=auto",old).wantWA);
assert(run(ch).wantWA);assert(run(ios).wantWA);assert(!run(ios,"engine=element").wantWA);assert(!run(ios,"",store({"phonesync.waFail":"decode failed"})).wantWA);
const c={currentTime:10,outputLatency:.2859,baseLatency:0,getOutputTimestamp(){return {contextTime:10,performanceTime:performance.now()};}};
const a=new AutoSync({preferReportedLatency:true});a.ctx=c;assert.equal(a._rawOutLatencySec(),.2859);
c.outputLatency=undefined;assert(Math.abs(a._rawOutLatencySec())<.02);
assert(p.includes("preferReportedLatency: isAndroidFirefox"));
console.log("Android Firefox automatic engine, migration and calibration latency source: PASS");

{
 const s={med:298,min:298,max:298,n:10}, rt={verifiable:true,before:s,open:s,after:s,eventsBefore:0,eventsDuring:0};
 const mk=total=>({engine:"webaudio",recKind:"worklet",lInSource:"measured",legacyBaselineOk:true,level:"ok",score:4,gaps:0,measure:{nBursts:8,trainZ:100,spreadMs:1},loopMs:total+34,lInMs:34,latMedMs:298,latMinMs:298,latMaxMs:298});
 const m={processing:false}, pick=(xs,route=rt,mic=m)=>AutoSync.legacyVerifiedCandidate(xs,route,mic);
 assert.equal(pick([mk(279),mk(283)]).totalMs,281);
 assert.equal(pick([mk(281),mk(310)]),null);
 assert.equal(pick([mk(281)]),null);
 assert.equal(pick([mk(281),{...mk(282),legacyBaselineOk:false}]),null);
 assert.equal(pick([mk(281),{...mk(282),gaps:1}]),null);
 assert.equal(pick([mk(281),mk(282)],{...rt,eventsDuring:1}),null);
 assert.equal(pick([mk(281),mk(282)],{...rt,after:{...s,med:15}}),null);
 assert.equal(pick([mk(281),mk(282)],rt,{processing:true}),null);
 assert(p.includes("R.legacyAutoApplied"));
}

{
  const track = stats => ({getAudioTracks:()=>[{stats}]});
  assert.equal(AutoSync.captureInputStats(null),null);
  assert.equal(AutoSync.captureInputStats(track({})),null);
  assert.equal(AutoSync.captureInputStats(track({latency:12,averageLatency:NaN})),null);
  assert.deepEqual(AutoSync.captureInputStats(track({latency:12.34,averageLatency:15.67,totalFrames:48000})),{latency:12.3,averageLatency:15.7,totalFrames:48000});
  assert.equal(AutoSync.captureInputStats({getAudioTracks(){throw Error("unsupported");}}),null);
}

{
 const p={n:10,med:8,min:5,max:14}, rt={verifiable:true,before:p,after:p,eventsBefore:0,eventsDuring:0};
 const mk=(signal,ms)=>({signal,capLoopMs:ms,capBursts:8,capSnrDb:14,capTs:{available:true,maxJumpMs:9}});
 const readings=[mk("sweep400",1031.3),mk("noise500",1032.9)], mic={processing:false};
 const q=AutoSync.quickCaptureDecision(readings,rt,mic);
 assert(q.ok);assert.equal(q.applyTotalMs,1032);
 assert(!AutoSync.quickCaptureDecision([readings[0]],rt,mic).ok);
 assert(!AutoSync.quickCaptureDecision([readings[0],mk("sweep400",1032)],rt,mic).ok);
 assert(!AutoSync.quickCaptureDecision([readings[0],mk("noise500",1050)],rt,mic).ok);
 assert(!AutoSync.quickCaptureDecision([readings[0],{...readings[1],capTs:{available:true,maxJumpMs:99}}],rt,mic).ok);
 assert(!AutoSync.quickCaptureDecision([mk("sweep400",1501),mk("noise500",1502)],rt,mic).ok);
 assert(!AutoSync.quickCaptureDecision(readings,{...rt,eventsDuring:1},mic).ok);
 assert(!AutoSync.quickCaptureDecision(readings,rt,{processing:true}).ok);
 const x=new AutoSync({getEngine:()=>"webaudio",isListening:()=>true,applyVerified:v=>{assert.equal(v,1032);return ()=>{};}});
 const result=()=>({ok:true,level:"ok",route:rt,capDecision:{...q,preClaimMs:8},postClaim:{ms:8},reasons:[]});
 let rr=result();x._checkQuickPost(rr,"webaudio");assert(rr.ok);x._commitQuick(rr);assert(rr.applied);assert.equal(rr.appliedTotalMs,1032);assert.equal(typeof rr.undo,"function");
 rr=result();rr.route={...rt,after:{...p,med:100,min:97,max:105}};rr.postClaim={ms:100};x._checkQuickPost(rr,"webaudio");assert(!rr.ok&&rr.routeUncertain&&rr.trialTotalMs===1032);
 rr=result();rr.route={...rt,eventsDuring:1};x._checkQuickPost(rr,"webaudio");assert(!rr.ok&&!rr.routeUncertain);
 rr=result();rr.postClaim=null;x._checkQuickPost(rr,"webaudio");assert(!rr.ok&&!rr.routeUncertain);
}

{
 const p={n:10,med:8,min:5,max:14}, rt={verifiable:true,before:p,after:p,eventsBefore:0,eventsDuring:0};
 const mk=(signal,ms,snr,bursts=8)=>({signal,capLoopMs:ms,capBursts:bursts,capSnrDb:snr,capTs:{available:true,maxJumpMs:7.7}});
 const field=[mk("sweep400",1179.2,17.9),mk("noise500",1175.6,7)];
 const mic={processing:false}, choose=(rs)=>AutoSync.quickCaptureDecision(rs,rt,mic);
 let q=choose(field);assert(q.ok&&q.weak);assert.equal(q.applyTotalMs,1177);
 q=choose([...field,mk("noise500",1177,12)]);assert(q.ok&&!q.weak);
 assert(!choose([field[0],mk("noise500",1175.6,5.9)]).ok);
 assert(!choose([field[0],mk("noise500",1175.6,7,7)]).ok);
 assert(!choose([mk("sweep400",1179.2,8),field[1]]).ok);
 assert(!choose([...field,mk("noise500",1250,12)]).ok);
 assert(!choose([field[0],mk("noise500",1160,7)]).ok);
 const x=new AutoSync({applyVerified:()=>{throw Error("must not auto-apply weak pair");}});
 const R={capDecision:choose(field)};x._commitQuick(R);
 assert(R.quickWeakTrial&&R.advisory&&!R.applied);assert.equal(R.trialTotalMs,1177);
}

{
 const probe=(med,n=10,span=10)=>({med,n,min:med-span/2,max:med+span/2});
 const rt={verifiable:true,before:probe(95.2),open:probe(98.8),after:probe(9.2),eventsBefore:0,eventsDuring:0};
 const mic={processing:false}, mk=(signal,ms,snr,latMedMs,bursts=8)=>({signal,capLoopMs:ms,capBursts:bursts,capSnrDb:snr,latMedMs,capTs:{available:true,maxJumpMs:12.1}});
 const field=[mk("sweep400",742.6,22.4,3.7),mk("noise500",734.9,10.7,6.2)];
 const q=AutoSync.quickCaptureDecision(field,rt,mic);
 assert(q.ok&&q.fullStrong&&!q.weak);assert.equal(q.applyTotalMs,739);
 assert(!AutoSync.quickCaptureDecision([field[0],mk("noise500",730,15,6.2)],rt,mic).ok);
 assert(!AutoSync.quickCaptureDecision([field[0],mk("noise500",734.9,15,6.2,7)],rt,mic).ok);
 assert(!AutoSync.quickCaptureDecision([field[0],mk("noise500",734.9,9.6,6.2)],rt,mic).ok);
 const result=()=>({ok:true,level:"ok",route:rt,capDecision:{...q,preClaimMs:99.9},preClaim:{ms:99.9,stable:true},postClaim:{ms:4.7},reasons:[]});
 const x=new AutoSync({getEngine:()=>"webaudio",isListening:()=>true,applyVerified:v=>{assert.equal(v,739);return ()=>{};}});
 let rr=result();assert(AutoSync.quickClaimCollapse(rr));x._checkQuickPost(rr,"webaudio");assert(rr.ok&&rr.quickClaimCollapsed);x._commitQuick(rr);assert(rr.applied&&rr.appliedTotalMs===739&&typeof rr.undo==="function");
 for(const change of [
  R=>{R.route={...rt,eventsDuring:1};},
  R=>{R.route={...rt,eventsBefore:1};},
  R=>{R.route={...rt,trackLost:true};},
  R=>{R.route={...rt,open:probe(45)};},
  R=>{R.route={...rt,before:probe(280),open:probe(280)};R.preClaim={ms:280,stable:true};R.capDecision.preClaimMs=280;},
  R=>{R.capDecision={...R.capDecision,fullStrong:false};},
  R=>{R.capDecision={...R.capDecision,probeMedians:[3.7,90]};},
  R=>{R.preClaim={ms:99.9,stable:false};},
  R=>{R.postClaim={ms:50};R.route={...rt,after:probe(50)};},
  R=>{R.postClaim=null;}
 ]){rr=result();change(rr);assert(!AutoSync.quickClaimCollapse(rr));x._checkQuickPost(rr,"webaudio");assert(!rr.ok&&!rr.quickClaimCollapsed);}
 rr=result();new AutoSync({getEngine:()=>"element",isListening:()=>true})._checkQuickPost(rr,"webaudio");assert(!rr.ok&&!rr.trialTotalMs);
 rr=result();new AutoSync({getEngine:()=>"webaudio",isListening:()=>false})._checkQuickPost(rr,"webaudio");assert(!rr.ok&&!rr.trialTotalMs);
}

{
 const probe=med=>({med,n:10,min:med-3,max:med+3});
 const route={verifiable:true,before:probe(24.9),open:probe(24.4),after:probe(24.4),eventsBefore:0,eventsDuring:0};
 const mk=(signal,ms,bursts,latMedMs)=>({signal,capLoopMs:ms,capBursts:bursts,capSnrDb:32,latMedMs,capTs:{available:true,maxJumpMs:5}});
 const q=AutoSync.quickCaptureDecision([mk("sweep400",19.3,7,25.5),mk("noise500",23.5,8,24.4)],route,{processing:false});
 assert(q.ok);assert.equal(q.totalMs,21.4);
 const result=()=>({ok:true,route:{...route},capDecision:{...q,preClaimMs:24.9},postClaim:null,idlePostProbe:probe(24.4),reasons:[]});
 const make=(playing=false,mode="automatic",offset=0,lock=false)=>new AutoSync({wap:{mode,_lock:lock},getOffsetMs:()=>offset,isShowPlaying:()=>playing,isListening:()=>true,getEngine:()=>"webaudio",applyVerified:()=>{throw Error("no adjustment needed");}});
 let x=make(),R=result();x._checkQuickPost(R,"webaudio");assert(R.ok&&R.quickNoAdjustment&&R.idleVerifiedClose);x._commitQuick(R);assert(R.confirmed&&!R.applied);
 for(const x of [make(true),make(false,"calibrated"),make(false,"automatic",50),make(false,"automatic",0,true)]){R=result();x._checkQuickPost(R,"webaudio");assert(!R.ok&&!R.quickNoAdjustment);}
 x=make();R=result();R.route.eventsDuring=1;x._checkQuickPost(R,"webaudio");assert(!R.ok);
 R=result();R.idlePostProbe=probe(95);x._checkQuickPost(R,"webaudio");assert(!R.ok);
 R=result();R.capDecision.totalMs=750;x._checkQuickPost(R,"webaudio");assert(!R.ok);
 R=result();R.capDecision.weak=true;x._checkQuickPost(R,"webaudio");assert(!R.ok);
 x=make(true);R=result();R.postClaim={ms:24.4};x._checkQuickPost(R,"webaudio");assert(R.ok&&R.quickNoAdjustment&&!R.idleVerifiedClose);
}

{
 const probe=(med,span=10)=>({med,n:10,min:med-span/2,max:med+span/2});
 const route={verifiable:true,before:probe(2.9,21.3),open:probe(2.3),after:probe(2.3),eventsBefore:0,eventsDuring:0};
 const mk=(signal,ms,snr,latMedMs,bursts=8)=>({signal,capLoopMs:ms,capBursts:bursts,capSnrDb:snr,latMedMs,capTs:{available:true,maxJumpMs:5.8}});
 const q=AutoSync.quickCaptureDecision([mk("sweep400",322.6,32.8,7.9),mk("noise500",325.5,22.7,8)],route,{processing:false});
 assert(q.ok&&q.fullStrong);assert.equal(q.applyTotalMs,324);
 const result=()=>({ok:true,route:{...route},capDecision:{...q,preClaimMs:2.9},postClaim:null,idlePostProbe:probe(3),reasons:[]});
 const make=(playing=false,mode="automatic",offset=0,lock=false)=>new AutoSync({wap:{mode,_lock:lock},getOffsetMs:()=>offset,isShowPlaying:()=>playing,isListening:()=>true,getEngine:()=>"webaudio",applyVerified:v=>{assert.equal(v,324);return ()=>{};}});
 let x=make(),R=result();x._checkQuickPost(R,"webaudio");assert(R.ok&&R.quickIdleAppliedEstimate);x._commitQuick(R);assert(R.applied&&R.appliedTotalMs===324&&typeof R.undo==="function");
 for(const x of [make(true),make(false,"calibrated"),make(false,"automatic",50),make(false,"automatic",0,true)]){R=result();x._checkQuickPost(R,"webaudio");assert(!R.ok&&!R.quickIdleAppliedEstimate);}
 x=make();
 for(const change of [
 R=>{R.route.eventsDuring=1;},
 R=>{R.route.trackLost=true;},
 R=>{R.route.verifiable=false;},
 R=>{R.idlePostProbe=null;},
 R=>{R.idlePostProbe=probe(90);},
 R=>{R.idlePostProbe=probe(3,40);},
 R=>{R.route.open=probe(50);},
 R=>{R.route.open=undefined;},
 R=>{R.route.after=undefined;},
 R=>{R.capDecision.probeMedians=[8,80];},
 R=>{R.capDecision.fullStrong=false;},
 R=>{R.capDecision.weak=true;},
 R=>{R.capDecision.totalMs=90;}
 ]){R=result();change(R);x._checkQuickPost(R,"webaudio");assert(!R.ok&&!R.quickIdleAppliedEstimate);}
}

{
 const probe=(med,span=22)=>({med,n:10,min:med-span/2,max:med+span/2});
 const route={verifiable:true,before:probe(1.8),open:probe(7.5),after:probe(9.1),eventsBefore:0,eventsDuring:0};
 const mk=(signal,ms,snr,latMedMs)=>({signal,capLoopMs:ms,capBursts:8,capSnrDb:snr,latMedMs,capTs:{available:true,maxJumpMs:4.5}});
 const q=AutoSync.quickCaptureDecision([mk("sweep400",325.4,34.9,4.6),mk("noise500",321.8,20.1,4)],route,{processing:false});
 assert(q.ok&&q.fullStrong);assert.equal(q.applyTotalMs,324);
 const result=()=>({ok:true,route:{...route},capDecision:{...q,preClaimMs:1.8},postClaim:null,idlePostProbe:probe(5,26),reasons:[]});
 const x=new AutoSync({wap:{mode:"automatic",_lock:null},getOffsetMs:()=>0,isShowPlaying:()=>false,isListening:()=>true,getEngine:()=>"webaudio",applyVerified:v=>{assert.equal(v,324);return ()=>{};}});
 let R=result();x._checkQuickPost(R,"webaudio");assert(R.ok&&R.quickIdleAppliedEstimate);assert(Object.values(R.idleGates).every(Boolean));x._commitQuick(R);assert(R.applied&&R.appliedTotalMs===324);
 R=result();R.idlePostProbe=probe(5,31);x._checkQuickPost(R,"webaudio");assert(!R.ok&&!R.idleGates.lateProbe);assert(R.reasons[0].includes("lateProbe"));
 R=result();R.idlePostProbe=probe(28,15);x._checkQuickPost(R,"webaudio");assert(!R.ok&&!R.idleGates.probesAgree);
 R=result();R.route.open=probe(7.5,31);x._checkQuickPost(R,"webaudio");assert(!R.ok&&!R.idleGates.steadyOpen);
 assert(p.includes("Quick idle checks ("));
}

{
 const probe=(med,min,max,n=9)=>({med,min,max,n});
 const route={verifiable:true,before:probe(-3.7,-14.23,6.9,10),open:probe(5,-15.53,7.1),after:probe(5.4,-13.9,26.8),eventsBefore:0,eventsDuring:0};
 const mk=(signal,ms,snr,latMedMs)=>({signal,capLoopMs:ms,capBursts:8,capSnrDb:snr,latMedMs,capTs:{available:true,maxJumpMs:9}});
 const q=AutoSync.quickCaptureDecision([mk("sweep400",333.8,29.3,8.4),mk("noise500",330.4,21,4)],route,{processing:false});
 assert(q.ok&&q.fullStrong);assert.equal(q.applyTotalMs,332);
 const late={...probe(6,-15,27,23),centralRange:21,halfDelta:3};
 const result=()=>({ok:true,route:{...route},capDecision:{...q,preClaimMs:7},postClaim:{ms:7},idlePostProbe:{...late},reasons:[]});
 const x=new AutoSync({wap:{mode:"automatic",_lock:null},getOffsetMs:()=>0,isShowPlaying:()=>true,isListening:()=>true,getEngine:()=>"webaudio",applyVerified:v=>{assert.equal(v,332);return ()=>{};}});
 let R=result();x._checkQuickPost(R,"webaudio");assert(R.ok&&R.quickJitterAccepted);assert.equal(R.capDecision.postClaimMs,7);x._commitQuick(R);assert(R.applied&&R.appliedTotalMs===332);
 R=result();R.idlePostProbe.halfDelta=25;x._checkQuickPost(R,"webaudio");assert(!R.ok&&!R.quickJitterAccepted&&R.routeUncertain&&R.trialTotalMs===332);
 R=result();R.idlePostProbe=probe(110,90,130,23);x._checkQuickPost(R,"webaudio");assert(!R.ok&&!R.quickJitterAccepted&&!R.routeUncertain);assert.equal(R.capDecision.postClaimMs,7);
 R=result();R.route.eventsDuring=1;x._checkQuickPost(R,"webaudio");assert(!R.ok&&!R.quickJitterAccepted&&!R.routeUncertain);
 R=result();R.route.trackLost=true;x._checkQuickPost(R,"webaudio");assert(!R.ok&&!R.quickJitterAccepted);
 R=result();R.capDecision.fullStrong=false;x._checkQuickPost(R,"webaudio");assert(!R.ok&&!R.quickJitterAccepted&&!R.routeUncertain);
 R=result();R.idlePostProbe=null;x._checkQuickPost(R,"webaudio");assert(!R.ok&&!R.quickJitterAccepted&&!R.routeUncertain);
}

{
 const probe=(med,min,max,n=9)=>({med,min,max,n});
 const route={verifiable:true,before:probe(302.9,281.762,307.816,10),open:probe(299.267,287.206,307.988),after:probe(4.267,-15,18.433),eventsBefore:0,eventsDuring:0};
 const late={...probe(1.467,-18.133,31.7,24),centralRange:20.667,halfDelta:4.233};
 const mk=(signal,ms,snr,latMedMs)=>({signal,capLoopMs:ms,capBursts:8,capSnrDb:snr,latMedMs,capTs:{available:true,maxJumpMs:5.1}});
 const q=AutoSync.quickCaptureDecision([mk("sweep400",318.9,21,8.667),mk("noise500",314.7,13,1.1)],route,{processing:false});
 assert(q.ok&&q.fullStrong);assert.equal(q.applyTotalMs,317);
 const result=()=>({ok:true,route:{...route},capDecision:{...q,preClaimMs:302.9},postClaim:null,idlePostProbe:{...late},reasons:[]});
 const x=new AutoSync({wap:{mode:"automatic",_lock:null},getOffsetMs:()=>0,isShowPlaying:()=>false,isListening:()=>true,getEngine:()=>"webaudio",applyVerified:v=>{assert.equal(v,317);return ()=>{};}});
 let R=result();x._checkQuickPost(R,"webaudio");assert(R.ok&&R.quickIdleAppliedEstimate&&R.quickClaimCollapsed&&R.idleRecoveryGates.closeHigh);x._commitQuick(R);assert(R.applied&&R.appliedTotalMs===317);
 R=result();R.route.before=probe(5,-17,24);R.route.open=probe(6,-15,26);x._checkQuickPost(R,"webaudio");assert(R.ok&&R.quickIdleAppliedEstimate&&R.quickJitterAccepted);
 R=result();R.idlePostProbe.halfDelta=25;x._checkQuickPost(R,"webaudio");assert(!R.ok&&R.quickIdleTrial&&R.trialTotalMs===317);
 R=result();R.route.before=probe(150,140,160);R.route.open=probe(150,140,160);x._checkQuickPost(R,"webaudio");assert(!R.ok&&R.quickIdleTrial&&!R.quickIdleAppliedEstimate);
 R=result();R.route.eventsDuring=1;x._checkQuickPost(R,"webaudio");assert(!R.ok&&!R.quickIdleAppliedEstimate&&!R.trialTotalMs);
 R=result();R.route.trackLost=true;x._checkQuickPost(R,"webaudio");assert(!R.ok&&!R.quickIdleAppliedEstimate&&!R.trialTotalMs);
 R=result();R.idlePostProbe=probe(180,160,200,24);x._checkQuickPost(R,"webaudio");assert(!R.ok&&!R.quickIdleAppliedEstimate&&!R.trialTotalMs);
 R=result();R.capDecision.fullStrong=false;x._checkQuickPost(R,"webaudio");assert(!R.ok&&!R.quickIdleAppliedEstimate&&!R.trialTotalMs);
}
