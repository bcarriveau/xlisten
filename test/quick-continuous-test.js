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
