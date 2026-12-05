const assert=require("node:assert/strict");
const {WebAudioPlayer}=require("../www/webaudio-player.js");
async function test(){
  const flush=async()=>{for(let i=0;i<30;i++)await Promise.resolve();};
  const deferred=()=>{let resolve;const promise=new Promise(r=>resolve=r);return {promise,resolve};};
  const a=deferred(),b=deferred();let requests=0,decodes=0,ready=0;
  const ctx={currentTime:0,state:"running",suspend(){},decodeAudioData(ab,res){decodes++;res({duration:42});}};
  const response={ok:true,arrayBuffer:async()=>new ArrayBuffer(16)};
  const p=new WebAudioPlayer({ctx,fetch:()=> (++requests===1?a.promise:b.promise),onReady:()=>ready++});
  p.src="song";await flush();assert.equal(requests,1);
  p.shutdown();assert.equal(p.readyState,0);assert.equal(p.src,"");
  p.src="song";await flush();assert.equal(requests,2);
  a.resolve(response);await flush();assert.equal(decodes,0);assert.equal(ready,0);
  b.resolve(response);await flush();assert.equal(decodes,1);assert.equal(ready,1);assert.equal(p.readyState,4);
  const c=deferred(),d=deferred();let fetches=0;
  const q=new WebAudioPlayer({ctx,fetch:()=>++fetches===1?c.promise:d.promise});
  q.src="same";await flush();q.src="same";await flush();assert.equal(fetches,2);
  c.resolve(response);await flush();assert.equal(q.readyState,0);
  d.resolve(response);await flush();assert.equal(q.readyState,4);
  const stalled=new WebAudioPlayer({ctx:{...ctx,decodeAudioData(){}},fetch:async()=>response,decodeTimeoutMs:5});
  await assert.rejects(stalled._decode("broken"),/decode timed out/);
  const slow=new WebAudioPlayer({ctx,fetch:()=>new Promise(()=>{}),fetchTimeoutMs:5});
  await assert.rejects(slow._fetchBytes("slow"),/download timed out/);
  console.log("Web Audio loading lifecycle and deadline tests: PASS");
}
test().catch(e=>{console.error(e);process.exitCode=1;});
