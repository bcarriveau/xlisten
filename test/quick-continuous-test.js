"use strict";
const X=require("../www/calibrate.js");
const {AutoSync,quickCaptureReadings,quickClockMap}=require("../www/auto-sync.js");
const assert=(v,m)=>{if(!v)throw Error(m);console.log("PASS: "+m);};
const rt={verifiable:true},mic={processing:false};
function fixture(fs,delay,opts={}){
 const t=X.makeQuickTrain(fs), pre=Math.round(.4*fs), n=pre+Math.round(1.9*fs)+t.samples.length, a=new Float32Array(n);
 let seed=17;for(let i=0;i<n;i++){seed=(Math.imul(seed,1664525)+1013904223)>>>0;a[i]=(seed/4294967296-.5)*.002;}
 for(const q of t.templates)for(let k=0;k<q.starts.length;k++){const s=q.starts[k],d=delay+(opts.step&&k>=3?80:0)+(opts.noiseDiff&&q.name==="noise500"?opts.noiseDiff:0),at=pre+s+Math.round(d*fs/1000);for(let j=0;j<q.chirp.length;j++)a[at+j]+=.4*q.chirp[j];}
 const chunks=[],size=Math.round(fs*.01);
 for(let i=0;i<n;i+=size){const jitter=opts.jitter?2*Math.sin(i/size*.71):0;chunks.push({ts:1000+i/fs*1000+jitter,sr:fs,data:a.slice(i,i+size)});}
 return {t,T:{available:true,firstLagMs:10,chunks},start:1000+pre/fs*1000};
}
for(const [fs,delay] of [[48000,24],[48000,320],[44100,743],[48000,1400]]){
 const f=fixture(fs,delay,{jitter:true}),r=quickCaptureReadings(f.T,f.start,48000),d=AutoSync.quickCaptureDecision(r,rt,mic);
 assert(f.t.durationSec<4,"mixed signal under four seconds");
 assert(d.ok&&d.fullStrong&&Math.abs(d.totalMs-delay)<5,"shared capture "+fs+" Hz / "+delay+" ms: "+JSON.stringify(r.map(x=>({signal:x.signal,loop:x.capLoopMs,snr:x.capSnrDb,bursts:x.capBursts,why:x.capTs.why}))));
 assert(r.every(x=>x.burstDelaysMs.length===5),"five independently timestamped bursts per signal");
 assert(!AutoSync.quickCaptureDecision(r,{...rt,eventsDuring:1},mic).ok,"device event refuses");
}
for(const o of [{noiseDiff:14},{step:true}]){
 const f=fixture(48000,320,o),r=quickCaptureReadings(f.T,f.start,48000);
 assert(!AutoSync.quickCaptureDecision(r,rt,mic).ok,"reject "+JSON.stringify(o));
}
const f=fixture(48000,320);f.T.chunks[100].ts+=50;
assert(!AutoSync.quickCaptureDecision(quickCaptureReadings(f.T,f.start,48000),rt,mic).ok,"reject discontinuous capture timestamps");
assert(X.makeSignal("sweep400",48000).starts.length===8,"precision signal remains eight bursts");

const clockJitter=Array.from({length:160},(_,i)=>1200+20*Math.sin(i*1.7));
let c=quickClockMap(clockJitter,3);
assert(c.ok&&c.centralRangeMs>15&&Math.abs(c.startPerf-4200)<3,"steady render clock oscillation does not veto measurement");
c=quickClockMap(clockJitter.map((v,i)=>v+(i>=80?40:0)),3);
assert(!c.ok&&c.why.includes("shifted"),"real clock step rejected");
assert(!quickClockMap([1,2,3],3).ok,"insufficient clock observations rejected");
assert(quickCaptureReadings({available:true,chunks:[]},NaN,48000)[0].capTs.why.includes("chunks"),"distinct microphone failure reason");
const probe=(med,min,max,n=10)=>({med,min,max,n});
function highCase(total){
 const a=new AutoSync({wap:{mode:"automatic"},getOffsetMs:()=>0,isListening:()=>true,isShowPlaying:()=>false});
 const R={ok:true,reasons:[],route:{verifiable:true,before:probe(298.5,277,310),open:probe(292.5,285,306),after:probe(299.6,286,310)},idlePostProbe:{...probe(299,278,314,24),centralRange:25,halfDelta:3},capDecision:{totalMs:total,applyTotalMs:Math.round(total),spreadMs:1,fullStrong:true,probeMedians:[296.9,296.9]}};
 a._checkQuickPost(R,null);return R;
}
let h=highCase(299);
assert(h.ok&&h.quickNoAdjustment,"field-shaped steady high browser claim with 33 ms raw spread, acoustic match: no adjustment");
h=highCase(322);
assert(!h.ok&&h.quickNearTrial&&h.trialTotalMs===322,"near high claim disagreement offers reversible trial, not automatic shift");


// Noisy captures with independent timing of both signal families. These
// reproduce the low-energy/high-coherence failure observed on Bluetooth.
function fieldFixture(fs,delay,bg,g,echo,offset=0,seed=47){
 const t=X.makeQuickTrain(fs),pre=Math.round(.4*fs),n=pre+t.samples.length+Math.round(1.9*fs),x=new Float32Array(n);
 for(let i=0;i<n;i++){seed=(Math.imul(seed,1664525)+1013904223)>>>0;x[i]=(seed/4294967296-.5)*bg*2;}
 for(const q of t.templates)for(let k=0;k<q.starts.length;k++){
  const s=pre+q.starts[k]+Math.round((delay+(q.name==="noise500"?offset:0))*fs/1000),amp=q.name==="noise500"?g:.22;
  for(let j=0;j<q.chirp.length;j++){x[s+j]+=amp*q.chirp[j];x[s+j+Math.round(fs*.003)]+=echo*amp*q.chirp[j];}
 }
 const chunks=[],size=Math.round(fs*.01);
 for(let i=0;i<n;i+=size)chunks.push({ts:1000+i/fs*1000+1.5*Math.sin(i/size*.71),sr:fs,data:x.slice(i,i+size)});
 return {T:{available:true,firstLagMs:10,chunks},start:1000+pre/fs*1000};
}
const quick=X.makeQuickTrain(48000),rms=a=>Math.sqrt(a.reduce((s,x)=>s+x*x,0)/a.length);
assert(rms(quick.templates[1].chirp)>.49&&quick.samples.reduce((m,v)=>Math.max(m,Math.abs(v)),0)<=.801,"Quick noise has higher RMS without increasing peak amplitude");
for(const fs of [44100,48000])for(const delay of [24,100,311,526,743,1004,1400]){
 const f=fieldFixture(fs,delay,.012,.14,.1),r=quickCaptureReadings(f.T,f.start,48000),d=AutoSync.quickCaptureDecision(r,rt,mic);
 assert(d.ok&&d.fullStrong&&Math.abs(d.totalMs-delay)<5,"echo and background noise, "+fs+" Hz / "+delay+" ms");
}
const field=fieldFixture(48000,311,.075,.12,.07);
const fieldR=quickCaptureReadings(field.T,field.start,48000),fieldD=AutoSync.quickCaptureDecision(fieldR,rt,mic);
assert(fieldR[1].capSnrDb<6&&fieldR[1].capBursts===5&&fieldD.ok&&fieldD.weak&&!fieldD.fullStrong,"low-energy coherent noise is trial-only, not rejected or automatically applied");
const measured=fieldR.map((r,i)=>({...r,capLoopMs:i?310.3:311.3,capSnrDb:i?3.9:13.4,latMedMs:295.5}));
const fieldD2=AutoSync.quickCaptureDecision(measured,rt,mic);
assert(fieldD2.ok&&fieldD2.weak&&fieldD2.fullPair&&fieldD2.applyTotalMs===311,"field-shaped 311.3/310.3 ms and 13.4/3.9 dB with strong matched evidence");
const missing=measured.map((r,i)=>i?{...r,measure:null}:r);
assert(!AutoSync.quickCaptureDecision(missing,rt,mic).ok,"do not accept field-shaped low SNR without matched evidence");
assert(!AutoSync.quickCaptureDecision(measured.map(r=>({...r,capSnrDb:3.9,measure:{...r.measure,trainZ:24}})),rt,mic).ok,"two weak trains without exceptional matched scores do not qualify");
assert(!AutoSync.quickCaptureDecision(measured.map((r,i)=>i?{...r,capLoopMs:326}:r),rt,mic).ok,"coherent but inconsistent delays do not qualify");
assert(!AutoSync.quickCaptureDecision(measured.map((r,i)=>i?{...r,measure:{...r.measure,rivalRatio:.5}}:r),rt,mic).ok,"strong alternative peak rejects low-energy train");
let applied=0;
const auto=new AutoSync({wap:{mode:"automatic"},getOffsetMs:()=>0,isListening:()=>true,isShowPlaying:()=>false,applyVerified:()=>applied++});
const weakRoute={ok:true,reasons:[],route:{verifiable:true,before:probe(293.5,284.8,305.5),open:probe(300.4,286.3,310.2),after:probe(290.2,280.4,308.9)},idlePostProbe:{...probe(295,280,310,24),centralRange:20,halfDelta:3},capDecision:fieldD2};
auto._checkQuickPost(weakRoute,null);if(weakRoute.ok)auto._commitQuick(weakRoute);
assert(weakRoute.trialTotalMs===311&&applied===0,"idle Bluetooth field-shaped case offers trial, never silently applies");


// 0.6.64 physical idle-to-playing success. Both signal families strong;
// the low browser latency estimate is not trusted as the acoustic delay.
{
 const route={verifiable:true,eventsBefore:0,eventsDuring:0,
  before:probe(8.7666667,-9.2,11.7,10),
  open:probe(9.1666667,-9.4,11.5,9),
  after:probe(2.1666667,-15.4,9.5666667,9)};
 const late={...probe(4.4,-14.7,11.5,24),centralRange:21.1333333,halfDelta:4.9666667};
 const reads=[
  {signal:"sweep400",capExpected:5,capBursts:5,capLoopMs:310.0264295,capSnrDb:23.9,latMedMs:1.8666667,capTs:{available:true,maxJumpMs:2.2}},
  {signal:"noise500",capExpected:5,capBursts:5,capLoopMs:310.2941216,capSnrDb:21.4,latMedMs:1.8666667,capTs:{available:true,maxJumpMs:2.2}}
 ];
 const dec=AutoSync.quickCaptureDecision(reads,route,mic);
 assert(dec.ok&&dec.fullStrong&&dec.shortPair&&dec.applyTotalMs===310,"physical 0.6.64 strong pair yields 310 ms");
 const calls=[];
 const x=new AutoSync({wap:{mode:"automatic"},getOffsetMs:()=>0,isListening:()=>true,isShowPlaying:()=>false,applyVerified:v=>{calls.push(v);return ()=>{};}});
 const result=()=>({ok:true,reasons:[],route:{...route},idlePostProbe:{...late},capDecision:{...dec}});
 let R=result();x._checkQuickPost(R,null);assert(R.ok&&R.quickIdleAppliedEstimate&&Object.values(R.idleGates).every(Boolean),"physical 0.6.64 idle gates all pass");
 x._commitQuick(R);assert(R.applied&&R.appliedTotalMs===310&&calls.length===1&&calls[0]===310,"physical 0.6.64 automatically applies 310 ms exactly once");
 R=result();R.capDecision.weak=true;x._checkQuickPost(R,null);
 assert(!R.ok&&!R.quickWeakTrial&&!R.quickIdleAppliedEstimate,"inconsistent strong/weak flags cannot enter weak trial");
 const old=reads.map(r=>({...r,capExpected:8,capBursts:8}));old[1].capSnrDb=7;
 R=result();R.capDecision=AutoSync.quickCaptureDecision(old,route,mic);x._checkQuickPost(R,null);
 assert(!R.ok&&!R.quickWeakTrial&&!R.quickIdleAppliedEstimate,"legacy weak eight-burst pair cannot enter short-train idle trial");
}

// 0.6.73 Android Auto field evidence; actual late probe was not collected.
{
 const reads=[
  {signal:"sweep400",capExpected:5,capBursts:5,capLoopMs:599.0,capSnrDb:4.4,burstSpreadMs:2.3147,latMedMs:142.3,capTs:{available:true,maxJumpMs:5},measure:{ok:true,trainZ:88.7438,bursts:[94.25,88.74,89.22,87.44,84.78].map(z=>({z}))}},
  {signal:"noise500",capExpected:5,capBursts:5,capLoopMs:599.6,capSnrDb:1,burstSpreadMs:5.2101,latMedMs:142.3,capTs:{available:true,maxJumpMs:5},measure:{ok:true,trainZ:37.5537,bursts:[40.12,37.09,39.83,37.55,37.28].map(z=>({z}))}}
 ];
 const route={verifiable:true,before:probe(141.829,135.924,155.699),open:probe(138.619,136.169,144.436,9),after:probe(145.663,136.831,148.876,9)};
 const dec=AutoSync.quickCaptureDecision(reads,route,mic);
 assert(dec.ok&&dec.dualWeak&&dec.weak&&!dec.fullStrong&&dec.action==="trial"&&dec.applyTotalMs===599,"Android Auto field pair qualifies only for trial");
 for(const change of [
  r=>({...r,capLoopMs:603}),r=>({...r,capBursts:4}),r=>({...r,capSnrDb:-1}),r=>({...r,burstSpreadMs:9}),
  r=>({...r,capTs:{available:true,maxJumpMs:11}}),r=>({...r,measure:{...r.measure,trainZ:29}}),
  r=>({...r,measure:{...r.measure,bursts:[40,40,40,40,24].map(z=>({z}))}}),
  r=>({...r,measure:{...r.measure,rivalRatio:.5}}),r=>({...r,measure:{...r.measure,ambiguous:true}}),
  r=>({...r,measure:{...r.measure,delayStep:true}})
 ])assert(!AutoSync.quickCaptureDecision([reads[0],change(reads[1])],route,mic).ok,"reject deficient dual-weak pair");
 let calls=0;
 const x=new AutoSync({wap:{mode:"automatic"},getOffsetMs:()=>0,isListening:()=>true,isShowPlaying:()=>false,applyVerified:()=>calls++});
 const late={...probe(143,129,158,24),centralRange:18,halfDelta:3};
 const make=()=>({ok:true,reasons:[],route:{...route},idlePostProbe:{...late},capDecision:{...dec}});
 let R=make();x._checkQuickPost(R,null);if(R.ok)x._commitQuick(R);
 assert(R.ok&&R.quickWeakTrial&&R.trialTotalMs===599&&!R.applied&&calls===0,"quiet field pair + synthetic stable late probe: offer trial, never apply");
 for(const change of [r=>{r.idlePostProbe=null;},r=>{r.idlePostProbe.med=200;},r=>{r.idlePostProbe.halfDelta=20;},r=>{r.route.eventsDuring=1;},r=>{r.route.verifiable=false;},r=>{r.route.open=probe(200,190,210);}]){
  R=make();change(R);x._checkQuickPost(R,null);assert(!R.ok&&!R.quickWeakTrial&&calls===0,"quiet pair rejects missing/changed/unstable route");
 }
 R=make();x.d.isShowPlaying=()=>true;R.postClaim={ms:144};x._checkQuickPost(R,null);if(R.ok)x._commitQuick(R);
 assert(R.ok&&R.quickWeakTrial&&calls===0,"active playback corroborates quiet trial");
 R=make();R.postClaim={ms:200};x._checkQuickPost(R,null);assert(!R.ok&&!R.quickWeakTrial,"active conflicting claim rejects quiet trial");
}
