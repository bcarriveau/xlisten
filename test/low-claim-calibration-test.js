const assert=require("assert"), fs=require("fs");
const X=require("../www/calibrate.js"), {AutoSync}=require("../www/auto-sync.js"), {WebAudioPlayer}=require("../www/webaudio-player.js");
const base={loopMs:23.2,claimMs:24.3,graphLoopMs:140.5};
const readings=[{signal:"sweep400",loopMs:403.1,nBursts:8,graphLoopMs:521.4},{signal:"noise500",loopMs:405.1,nBursts:8,graphLoopMs:523.9}];
const A=new AutoSync({log:()=>{}});
function result(pre,post){
 const dec=X.decideCapture({base,readings,preClaim:{ms:pre,stable:true,src:"playback"},needTwoSignals:true});
 assert(dec.ok && dec.action==="apply" && dec.applyTotalMs===405);
 const r={ok:true,capDecision:dec,postClaim:{ms:post},reasons:[]}; A._checkPostClaim(r); return r;
}
assert(result(50,52).ok);assert(result(89,91).ok);assert(result(117.7,121).ok);assert(!result(50,121).ok && result(50,121).outputChanged);
const p={ctx:{currentTime:1},_micHold:{claim:.1},perfNow:()=>1,clockPath:"outputTimestamp"};
for(let i=0;i<1000;i++)WebAudioPlayer.prototype.audibleCtxTime.call(p);
assert.strictEqual(p.clockPath,"outputTimestamp+micheld");
const h=fs.readFileSync(__dirname+"/../www/index.html","utf8");
assert(!h.includes('mode === "own" && rl != null && rl < 90'));assert(h.includes('mode === "own" && !capBaseReady()'));
assert.strictEqual(A._debug({mode:"own",applied:true,appliedTotalMs:405},[],null).appliedTotalMs,405);
console.log("PASS: low claim, boundary crossing, field example, change guard, UI gate, diagnostic fields");

const B=new AutoSync({wap:{preMicClaim:()=>({ms:97.7,n:99,rangeMs:0,stable:true,src:"playback"})},log:()=>{}});
const probe={med:10.3,min:8,max:12,n:10};
assert.strictEqual(B._preClaim(probe,false).ms,97.7); // Step 1 untouched
assert.strictEqual(B._preClaim({...probe,max:70},true).ms,97.7);
const fresh=B._preClaim(probe,true);assert.strictEqual(fresh.ms,10.3);assert.strictEqual(fresh.historicalMs,97.7);
const fieldReadings=[{signal:"sweep400",loopMs:483.5,nBursts:8,graphLoopMs:600.7},{signal:"noise500",loopMs:487.4,nBursts:8,graphLoopMs:null}];
function field(post,after,events=0){const dec=X.decideCapture({base,readings:fieldReadings,preClaim:fresh,needTwoSignals:true});assert(dec.ok && dec.applyTotalMs===487);const r={ok:true,capDecision:dec,preClaim:fresh,postClaim:post,route:{after,eventsDuring:events},reasons:[]};B._checkPostClaim(r);return r;}
const after={med:8.3,min:6,max:11,n:9};assert(field({ms:-1},after).ok);assert(!field({ms:98},after).ok);assert(!field({ms:-1},{...after,med:100}).ok);assert(!field({ms:-1},after,1).ok);assert(!field(null,after).ok);assert(!field({ms:-1},null).ok);
console.log("PASS: stale playback estimate field case, current pre/post verification and route event guard");

const fieldCell=[{signal:"sweep400",loopMs:479.4,nBursts:7,graphLoopMs:624.8},{signal:"noise500",loopMs:480.8,nBursts:7,graphLoopMs:null}];
function cellTrial({event=0,spreadBad=false,processing=false,afterBad=false,crossBad=false}={}){
 const pre={ms:95.2,stable:true,historicalMs:23.7,src:"current probe"};
 const dec=X.decideCapture({base,readings:fieldCell,preClaim:pre,needTwoSignals:true});
 if(spreadBad)dec.spreadMs=9;
 if(crossBad)dec.crossCheck={consistent:false};
 const r={ok:true,level:processing?"ok":"high",capDecision:dec,preClaim:pre,postClaim:{ms:8.1},baseUsed:base,route:{before:{med:95.2,n:10,min:91,max:99},after:{med:4.4,n:9,min:2,max:afterBad?100:8},eventsDuring:event},reasons:[]};
 B._checkPostClaim(r);return r;
}
const cell=cellTrial();assert(!cell.ok && cell.outputChanged && cell.routeUncertain);assert.strictEqual(cell.trialTotalMs,481);assert(!cell.applied);
for(const opts of [{event:1},{spreadBad:true},{processing:true},{afterBad:true},{crossBad:true}])assert(cellTrial(opts).trialTotalMs==null);
console.log("PASS: cellular field case offers explicit 481 ms trial, never auto-applies; unsafe cases blocked");
