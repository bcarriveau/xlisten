// Run with node test/vehicle-audio-test.js
const assert = require("assert");
const { WebAudioPlayer } = require("../www/webaudio-player.js");
const { AutoSync } = require("../www/auto-sync.js");
const proto = WebAudioPlayer.prototype;
function fake() { return { _rcState: proto._rcState, _robustClaim: proto._robustClaim, _latEvent: () => {}, _verified: null, latSteps: 0 }; }
(async () => {
  let p = fake();
  for (let t=100;t<21000;t+=100) p._robustClaim((t%200===0?92:106)/1000,"ts",t);
  assert(!p._claimIgnored && p._rc.s.length>=150 && p._rc.held>=.09 && p._rc.held<=.107);
  p=fake();
  for(let t=100;t<15000;t+=100) p._robustClaim(.3,"ts",t);
  for(let t=15000;t<19000;t+=100) p._robustClaim(.025,"ts",t);
  assert(p._rc.held===.3 && p._claimIgnored);
  for(let t=19000;t<26500;t+=100) p._robustClaim(.025,"ts",t);
  assert(Math.abs(p._rc.held-.025)<.001);
  const inst = new AutoSync({}); let stopped=0,paused=0;
  inst._ownSource={stop:()=>stopped++}; inst._ce={pause:()=>paused++};
  const wait=inst._ownWait(100000); inst.abort(); await wait;
  assert(stopped===1 && paused===1 && inst.aborted && inst._ownWake===null);
  console.log("PASS: near-100 readings, outlier handling, persistent change, cancellation");
})().catch(e=>{console.error(e);process.exitCode=1;});
