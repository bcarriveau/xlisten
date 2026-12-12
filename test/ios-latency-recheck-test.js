"use strict";
const assert=require("node:assert/strict");
const {WebAudioPlayer}=require("../www/webaudio-player.js");
let t=0;
const ctx={state:"running", currentTime:0, outputLatency:.31, baseLatency:0};
const w=new WebAudioPlayer({ctx,now:()=>t,preferReportedLatency:true});
function tick(ms){ctx.currentTime=t/1000;ctx.outputLatency=ms/1000;w._followCtxTime({ct:ctx.currentTime,at:t,ts:null,tsLat:null,out:ctx.outputLatency,base:0});return w.claimLatency*1000;}
function near(v,x){assert.ok(Math.abs(v-x)<.001,`${v} != ${x}`);}
near(tick(310),310);
w.recheckOutputLatency("page refresh");
ctx.state="suspended";t=500;near(tick(20),310);assert.equal(w._latRecheck.samples.length,0);
ctx.state="running";
for(t=1000;t<2500;t+=100)near(tick(1070),310);
near(tick(1070),1070);assert.equal(w._latRecheck,null);assert.equal(w.health(),"latency-step");
w.setVerifiedMs(820,"confirmed by ear");
w.recheckOutputLatency("context recovered");
for(t=2600;t<=4200;t+=100)tick(1070);
assert.equal(w.mode,"calibrated");near(w.verifiedMs,820);
w.releaseVerified("reset");w.recheckOutputLatency("manual reset");
for(t=4300;t<5800;t+=100)near(tick(250),1070);
near(tick(250),250);assert.equal(w.mode,"automatic");
assert.equal(w.lastLatencyRecheck,"manual reset");
// Switching outputs must drop the held estimate, even if Safari still reports the old truck latency.
w.setVerifiedMs(425,"confirmed");w.releaseVerified("select phone");w.experimentalZeroLatency=true;w.setExperimentalLatencySource(false);w.recheckOutputLatency("select phone");near(tick(1070),0);near(w.audibleLatency*1000,0);
for(t=5900;t<=7600;t+=100)near(tick(1070),0);
w.experimentalZeroLatency=false;w.setExperimentalLatencySource(true);assert.equal(w.claimLatency,null);w.recheckOutputLatency("select car");near(tick(870),870);assert.equal(w._latRecheck.hold,.87);
const a=new WebAudioPlayer({ctx,now:()=>t});
assert.equal(a._latRecheck,undefined);assert.equal(a.mode,"automatic");
console.log("iOS latency recheck, stable fresh readings, reset, and confirmed timing: PASS");
