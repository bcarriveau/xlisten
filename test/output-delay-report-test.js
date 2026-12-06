"use strict";
const assert=require("node:assert/strict");
const {AutoSync}=require("../www/auto-sync.js");
const {TimingLog}=require("../www/timing-log.js");
for(const v of [null,undefined,NaN,Infinity])assert.equal(AutoSync.delayClass(v),"unknown");
for(const v of [0,43,62,89.9])assert.equal(AutoSync.delayClass(v),"low");
for(const v of [90,130,184,201,300])assert.equal(AutoSync.delayClass(v),"high");
assert.equal(AutoSync.routeSig([],184),"unnamed#bt","legacy keys remain compatible");
let now=0;const l=new TimingLog({now:()=>now});
for(const ms of [62,184,201]){now+=2000;l.sample({state:"running",browserClaimMs:ms,claimMs:ms,tsMs:ms,outMs:ms-21,baseMs:21},{mode:"playing",err:0},{userOffsetMs:0,vis:"visible"});}
assert.match(l.text(),/browser claim 62.0\/184.0\/201.0/);
assert.match(l.text(),/physical route unknown/);
console.log("Output delay classification and diagnostic ranges: PASS");
