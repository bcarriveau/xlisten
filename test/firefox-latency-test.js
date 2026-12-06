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
assert(run(ch).wantWA);assert(!run(ios).wantWA);
const c={currentTime:10,outputLatency:.2859,baseLatency:0,getOutputTimestamp(){return {contextTime:10,performanceTime:performance.now()};}};
const a=new AutoSync({preferReportedLatency:true});a.ctx=c;assert.equal(a._rawOutLatencySec(),.2859);
c.outputLatency=undefined;assert(Math.abs(a._rawOutLatencySec())<.02);
assert(p.includes("preferReportedLatency: isAndroidFirefox"));
console.log("Android Firefox automatic engine, migration and calibration latency source: PASS");
