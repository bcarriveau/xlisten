"use strict";
const assert=require("node:assert/strict");
const {PhoneSyncClient}=require("../www/sync-engine.js");
const {WebAudioPlayer}=require("../www/webaudio-player.js");
const {TimingLog}=require("../www/timing-log.js");
let T=1000, reads=0;
const ctx={state:"running",outputLatency:.043,baseLatency:.021,
 get currentTime(){reads++; return T/1000;},
 getOutputTimestamp(){const t=T;T+=10;return {contextTime:t/1000-.064,performanceTime:t};}};
const w=new WebAudioPlayer({ctx,now:()=>T});
const pos=w.audibleCtxTime();
assert.equal(reads,1,"one render clock read");
assert.ok(Math.abs(pos-.936)<1e-9);
assert.equal(w.positionSampleAt,1000);
const d=w.latProbe();
assert.equal(d.tsMs,64);assert.equal(d.rawMs,64);assert.equal(d.liveTsMs,64);
assert.equal(d.pairedAgeMs,10);
assert.equal(w.positionSampleAt,1000,"diagnostics never change controller sample");
w.setVerifiedMs(80);
const p=w.audibleCtxTime();assert.ok(Math.abs(p-(w.positionSampleAt/1000-.08))<1e-9,"verified total preserved");
function controller(exactSeek){
 let time=10000;
 const a={exactSeek,readyState:4,paused:false,duration:100,playbackRate:1,
 get currentTime(){time+=10;this.positionSampleAt=time;this.positionSampleSpanMs=0;return time/1000;},
 pause(){},play(){return Promise.resolve();}};
 const c=new PhoneSyncClient({audio:a,now:()=>time,tuning:{watchdog:false}});
 c.state={file:"a.mp3",playing:true,at:0,pos:0,cb:10000};c.loadedFile="a.mp3";c.clock.offset=0;
 c.ws={readyState:1};
 c._tick();
 assert.ok(Math.abs(c.lastErr-(exactSeek?0:.005))<1e-9,"same time reference");
 assert.equal(c.sampleLagMs,exactSeek?10:5);
 console.log(exactSeek?"paired Web Audio":"native bracket",c.lastErr*1000,"ms residual from a 10 ms getter delay");
}
controller(true);controller(false);
let now=0;const log=new TimingLog({now:()=>now});
for(const err of [-.002,.004,.006]){now+=2000;log.sample({state:"running",mode:"automatic",path:"outputTimestamp"},{err,mode:"playing",uncMs:3},{userOffsetMs:0,vis:"visible"});}
assert.match(log.text(),/signed mean 2.67 ms/);assert.match(log.text(),/abs p95 6.00 ms/);
now+=2000;log.sample({state:"running",mode:"automatic",path:"outputTimestamp"},{err:.001,mode:"playing"},{userOffsetMs:10,vis:"visible"});
assert.match(log.text(),/n=1,/);
console.log("Clock sampling and timing summary: PASS");

// Android Firefox field case: projected timestamp is zero but outputLatency is ~286 ms.
{
 let now=1000, out=.2859, stamp=0;
 const ctx={state:"running",get currentTime(){return now/1000;},get outputLatency(){return out;},baseLatency:0,getOutputTimestamp(){return {contextTime:now/1000-stamp,performanceTime:now};}};
 const ff=new WebAudioPlayer({ctx,now:()=>now,preferReportedLatency:true});
 const chrome=new WebAudioPlayer({ctx,now:()=>now});
 ff.audibleCtxTime(); chrome.audibleCtxTime();
 assert.equal(ff.latProbe().rawMs,285.9);assert.equal(ff.latProbe().tsMs,0);assert.equal(chrome.latProbe().rawMs,0);
 ff.setVerifiedMs(309);assert.ok(Math.abs(ff.audibleCtxTime()-.691)<1e-9,"verified total is not added to the report");
 out=undefined;stamp=.025;now+=100;ff.audibleCtxTime();assert.equal(ff.latProbe().rawMs,25,"timestamp fallback");
}
