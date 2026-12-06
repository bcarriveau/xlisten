"use strict";
const assert = require("node:assert/strict");
const {PhoneSyncClient, PROFILES, DEFAULTS} = require("../www/sync-engine.js");
const {WebAudioPlayer} = require("../www/webaudio-player.js");
const {FakeCtx} = require("./fake-webaudio.js");
async function drive(old, fault, ppm) {
 let T=0, seed=1234;
 const ctx=new FakeCtx({T:()=>T,rnd:()=>((seed=(Math.imul(seed,1664525)+1013904223)>>>0)/4294967296),driftPpm:ppm,latencySec:.085});
 const a=new WebAudioPlayer({ctx,now:()=>T,fetch:()=>Promise.resolve({ok:true,arrayBuffer:()=>Promise.resolve(new ArrayBuffer(8))})});
 const c=new PhoneSyncClient({audio:a,now:()=>T,tuning:Object.assign({platform:"ios"},old?Object.assign({},DEFAULTS,PROFILES.ios):{})});
 c.state={file:"test.mp3",playing:true,epoch:1};c.showPosition=()=>T/1000;
 let samples=[], recovered=null, hold=null, maxRate=0;
 for(T=0;T<=110000;T+=50){
  if(T===40000 && fault) { if(fault==="clock")ctx._lost+=122;else a.currentTime=T/1000-.065; }
  if(T%200===0){ c._tick(); for(let i=0;i<18;i++)await null; }
  const v=ctx.audible();if(v===null)continue;
  const e=Math.abs((v-T/1000)*1000);
  if(T>=15000 && T<39000)samples.push(e);
  if(T>=40000){ if(e<15){ if(hold===null)hold=T; if(recovered===null&&T-hold>=1500)recovered=(hold-40000)/1000; }else hold=null; }
  maxRate=Math.max(maxRate,Math.abs(a.playbackRate-1));
 }
 samples.sort((a,b)=>a-b);
 return {p95:samples[Math.floor(samples.length*.95)],recovered,maxRate,seeks:c.stats.seeks,profile:c.controlProfile};
}
(async()=>{
 const native={exactSeek:false,playbackRate:1,pause(){}};
 const c=new PhoneSyncClient({audio:{exactSeek:true,playbackRate:1,pause(){}},tuning:{platform:"ios"},now:()=>1000});
 assert.equal(c.controlProfile,"ios-webaudio");assert.equal(c.o.rateEnterSec,.010);
 c.lastErr=.022;c._status("idle",null);assert.equal(c.lastErr,null);
 c._status("playing",.003);assert.equal(c.lastErr,.003);
 c._status("buffering",null);assert.equal(c.lastErr,null);
 c.setAudio(native);assert.equal(c.controlProfile,"ios-element");assert.equal(c.o.minRateIntervalMs,15000);
 const savedFetch=globalThis.fetch;
 try {
  let initSeen;
  globalThis.fetch=(_url,init)=>{initSeen=init;return Promise.resolve({ok:true});};
  const p=new WebAudioPlayer({ctx:{}});
  const signal={test:true};
  await p.fetch("test.mp3",{signal});
  assert.equal(initSeen.signal,signal,"default fetch forwards cancellation");
 } finally {globalThis.fetch=savedFetch;}
 const w=new WebAudioPlayer({ctx:{currentTime:105},now:()=>105000});
 w.duration=100;w._buf={duration:100};w._segs=[{t:0,pos:0,rate:1}];w.paused=false;w.audibleCtxTime=()=>105;
 assert.equal(w.ended,true);assert.equal(w.currentTime,100);
 for(const ppm of [-250,150]){
  for(const fault of ["position","clock"]){
   const before=await drive(true,fault,ppm),after=await drive(false,fault,ppm);
   console.log(JSON.stringify({ppm,fault,before,after}));
   assert.ok(after.p95<15,"healthy p95 <15 ms");
   assert.ok(after.recovered!==null&&after.recovered<=10,"recover <10 s");
   assert.ok(after.maxRate<=.017,"bounded rate");
   if(fault==="position") assert.ok(before.recovered===null||after.recovered<before.recovered,"faster recovery");
  }
 }
 console.log("iOS Web Audio control regression: PASS");
})().catch(e=>{console.error(e);process.exitCode=1;});
