// Actual response progress and ring states, including absent content length and short reads.
const assert = require("node:assert/strict");
const {readAudioBytes} = require("../www/sync-engine.js");
const fs = require("node:fs");
const h=fs.readFileSync(require("node:path").join(__dirname,"../www/index.html"),"utf8");
const view=new Function(h.slice(h.indexOf("  function nextAudioView("),h.indexOf("  function renderNextAudio("))+";return nextAudioView")();
(async()=>{
  const make=(chunks,length)=>({ok:true,headers:{get:k=>k==="content-length"?String(length):null},body:{getReader(){let i=0;return{read:async()=>i<chunks.length?{value:Uint8Array.from(chunks[i++]),done:false}:{done:true},cancel:async()=>{},releaseLock(){}};}}});
  const p=[];const b=await readAudioBytes(make([[1,2],[3,4]],4),x=>p.push(x));
  assert.deepEqual(Array.from(new Uint8Array(b)),[1,2,3,4]);assert.deepEqual(p,[50,99,100]);
  await assert.rejects(readAudioBytes(make([[1]],4),()=>{}),/Incomplete/);
  const fallback=[];await readAudioBytes({ok:true,arrayBuffer:async()=>new ArrayBuffer(3)},x=>fallback.push(x));assert.deepEqual(fallback,[100]);
  assert.equal(view(false,{phase:"loaded"}),null);assert.equal(view(true,null),null);
  assert.equal(view(true,{phase:"failed"}),null);
  assert.equal(view(true,{phase:"loading",percent:null}).phase,"unknown");
  assert.equal(view(true,{phase:"loading",percent:52}).percent,52);
  assert.equal(view(true,{phase:"loading",percent:100}).percent,99);
  assert.equal(view(true,{phase:"loaded"}).percent,100);
  console.log("Next song download progress and ring: PASS");
})().catch(e=>{console.error(e);process.exitCode=1;});
