"use strict";
const assert = require("node:assert/strict");
const {WebAudioPlayer:W} = require("../www/webaudio-player.js");
const {FakeCtx,FakeEl} = require("./fake-webaudio.js");
(async()=>{
  const el=new FakeEl();
  el.removeEventListener=(n,f)=>{el.listeners[n]=(el.listeners[n]||[]).filter(x=>x!==f);};
  const c=new FakeCtx({T:()=>1000,rnd:()=>.5});
  let closed=0,suspended=0,finish;
  c.suspend=()=>{suspended++;return Promise.resolve();};
  c.close=()=>{closed++;return new Promise(r=>{finish=()=>{c.state="closed";r();};});};
  const p=new W({ctx:c,el,keepaliveLevel:0});
  p._wav="test"; await p.unlock();
  assert.equal(el.listeners.pause.length,1);
  let done=false; const closing=p.closeForFreshListen().then(()=>{done=true;});
  assert.equal(closed,1); assert.equal(suspended,0); assert.equal(done,false);
  assert.equal(c.onstatechange,null); assert.equal(el.listeners.pause.length,0); assert.equal(el.listeners.play.length,0); assert.equal(el.listeners.playing.length,0);
  finish(); await closing; assert.equal(done,true);
  const next=new FakeCtx({T:()=>2000,rnd:()=>.5});
  const q=new W({ctx:next,el,keepaliveLevel:0});q._wav="test";await q.unlock();
  assert.equal(el.listeners.pause.length,1); assert.equal(q.claimLatency,null); assert.equal(q.ctx,next);
  el.pause(); assert.equal(q.stalls,1); assert.equal(p.stalls,0);
  // Execute the actual page functions: each successful Listen creates a different element.
  const page=require("node:fs").readFileSync(require("node:path").join(__dirname,"../www/index.html"),"utf8");
  const part=(a,b)=>{const i=page.indexOf(a);const j=page.indexOf(b,i);assert.ok(i>=0&&j>i);return page.slice(i,j);};
  class AudioMock extends FakeEl { setAttribute(n,v){this[n]=v;} }
  const state={created:[],bound:[],events:[],session:{metadata:{title:"old"},playbackState:"playing"}};
  const setup=new Function("Audio","state",part("  function createPlaybackElement()","  let el = createPlaybackElement();")+
    'let el=createPlaybackElement(),wap={},actx=null,lastFile="old",freshClose={done:true},latencyHint="interactive",on=true,lastS=null;'+
    'const navigator={mediaSession:state.session},$=()=>({}),tlog={event(x){state.events.push(x)}},client={setAudio(a){state.created.push(a.el)}},makeWap=()=>{wap={el};actx={_xlLatencyHint:"interactive"};},fallbackToElement=e=>{throw Error(e)},renderPlayback=()=>{state.bound.push(el)};'+
    part("  function openFreshOutput()","  XLAutoSync.AutoSync.storageMode =")+
    part("  function bindPlaybackElement(a)","  bindPlaybackElement(el);")+
    'return {openFreshOutput,ready(){freshClose={done:true}},current(){return el},native(){wap=null},pending(){freshClose={done:false}}};');
  const api=setup(AudioMock,state), initial=api.current();
  api.pending(); assert.equal(api.openFreshOutput(),false);assert.equal(api.current(),initial);
  api.ready(); assert.equal(api.openFreshOutput(),true);const first=api.current();assert.notEqual(first,initial);assert.equal(first.preload,"auto");assert.equal(first.preservesPitch,false);assert.equal(state.session.metadata,null);
  api.ready();assert.equal(api.openFreshOutput(),true);const second=api.current();assert.notEqual(second,first);assert.equal(state.created[1],second);
  api.native();first.listeners.playing[0]();assert.equal(state.bound.length,0);second.listeners.playing[0]();assert.equal(state.bound.length,1);
  console.log("Android fresh Listen lifecycle and element replacement: PASS");
})().catch(e=>{console.error(e);process.exitCode=1;});
