"use strict";
const assert = require("assert");
const fs = require("fs");
const data = new Map();
global.self = global;
global.localStorage = {getItem:k=>data.get(k)||null,setItem:(k,v)=>data.set(k,v),removeItem:k=>data.delete(k)};
const { AutoSync } = require("../www/auto-sync.js");
for(const [hint,loop] of [["interactive",38],["balanced",100],["playback",284]]) {
  AutoSync.storageMode=hint;
  assert.strictEqual(AutoSync.loadCapBase("phone",48000),null);
  AutoSync.saveCapBase({loopMs:loop,label:"phone",rate:48000});
  AutoSync.saveMicCal(loop,"phone",48000);
  AutoSync.saveUnnamed([{totalMs:loop,claimMs:150}]);
}
for(const [hint,loop] of [["interactive",38],["balanced",100],["playback",284]]) {
  AutoSync.storageMode=hint;
  assert.strictEqual(AutoSync.loadCapBase("phone",48000).loopMs,loop);
  assert.strictEqual(AutoSync.loadMicCal("phone",48000).ms,loop);
  assert.strictEqual(AutoSync.loadUnnamed()[0].totalMs,loop);
}
AutoSync.storageMode="";
assert.strictEqual(AutoSync.loadCapBase("phone",48000),null);
const html=fs.readFileSync(require("path").join(__dirname,"../www/index.html"),"utf8");
assert(!html.includes('getItem("phonesync.capBase.v1")'));
assert(!html.includes('getItem("phonesync.micLat.v2")'));
const nodes={};
const node=id=>nodes[id]||(nodes[id]={id,hidden:false,disabled:false,textContent:"",style:{},classList:{toggle(){}},appendChild(c){c.parent=id;}});
const uiCode=html.slice(html.indexOf("  function placeCalProgress("),html.indexOf("  function calProgress("));
const ui=new Function("$","stepSt","capBaseReady","capSupported","btBaselineReady","step2ConfirmButton","step1Saved",'let calMode="mic",calQuietUntil=0;'+uiCode+';return {setMode:x=>calMode=x,busy:calBusy}')(node,()=>{},()=>true,()=>true,()=>true,()=>{node("calgo")._confirmPending=false;node("calgo").disabled=false;node("offverify").disabled=false;},()=>true);
ui.busy(true);
assert.strictEqual(node("calprog").parent,"calstep1");
assert.strictEqual(node("calmsg").parent,"calstep1");
assert(node("calgo").disabled && !node("calmicbtn").disabled && node("calredo1").hidden);
ui.busy(false);
assert(!node("calgo").disabled && !node("calmicbtn").disabled && !node("calredo1").hidden);
ui.setMode("own");node("calgo")._confirmPending=true;ui.busy(true);assert(!node("calgo")._confirmPending);
assert.strictEqual(node("calprog").parent,"calstep2");
assert(node("calmicbtn").disabled && !node("calgo").disabled);
console.log("latency diagnostic storage and UI wiring: PASS");
