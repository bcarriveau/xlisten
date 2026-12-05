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
