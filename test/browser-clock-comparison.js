// Real browser clocks, synthetic show timeline. No physical speaker/microphone claim.
"use strict";
const {chromium,firefox}=require("playwright");
const http=require("node:http"),fs=require("node:fs"),path=require("node:path"),assert=require("node:assert/strict");
const root=path.resolve(__dirname,"../www"),sr=24000,n=sr*40;
const wav=Buffer.alloc(44+n*2);
wav.write("RIFF",0);wav.writeUInt32LE(wav.length-8,4);wav.write("WAVEfmt ",8);wav.writeUInt32LE(16,16);wav.writeUInt16LE(1,20);wav.writeUInt16LE(1,22);wav.writeUInt32LE(sr,24);wav.writeUInt32LE(sr*2,28);wav.writeUInt16LE(2,32);wav.writeUInt16LE(16,34);wav.write("data",36);wav.writeUInt32LE(n*2,40);
for(let i=0;i<n;i++)wav.writeInt16LE(Math.round(1000*Math.sin(i*2*Math.PI*440/sr)),44+i*2);
const server=http.createServer((req,res)=>{
 if(req.url==="/audio/test.wav"){
  const m=/^bytes=(\d+)-(\d*)$/.exec(req.headers.range||"");
  const a=m?Number(m[1]):0,b=m&&m[2]?Math.min(Number(m[2]),wav.length-1):wav.length-1;
  if(a>b){res.writeHead(416,{"Content-Range":"bytes */"+wav.length});return res.end();}
  const headers={"Content-Type":"audio/wav","Content-Length":b-a+1,"Accept-Ranges":"bytes"};
  if(m)headers["Content-Range"]="bytes "+a+"-"+b+"/"+wav.length;
  res.writeHead(m?206:200,headers);return res.end(req.method==="HEAD"?undefined:wav.subarray(a,b+1));
 }
 if(["/sync-engine.js","/webaudio-player.js","/timing-log.js"].includes(req.url)){
  res.setHeader("Content-Type","text/javascript");return res.end(fs.readFileSync(path.join(root,req.url.slice(1))));
 }
 res.setHeader("Content-Type","text/html");res.end('<!doctype html><button id="run">Run</button><script src="/sync-engine.js"></script><script src="/webaudio-player.js"></script><script src="/timing-log.js"></script>');
});
(async()=>{
 let browser;
 try{
  await new Promise(r=>server.listen(0,"127.0.0.1",r));
  const engine=process.argv[2]||"chromium";
  browser=await ({chromium,firefox}[engine]).launch({headless:true,...(engine==="firefox"?{firefoxUserPrefs:{"media.autoplay.default":0,"media.autoplay.block-webaudio":false}}:{})});
  console.log("Browser",engine,browser.version(),process.platform);
  for(const mode of ["element","webaudio"]){
   const page=await browser.newPage();let errors=[];
   page.on("pageerror",e=>errors.push(e.message));
   await page.goto("http://127.0.0.1:"+server.address().port);
   await page.evaluate(mode=>{
    document.querySelector("#run").onclick=()=>{
     window.result=(async()=>{
      const sleep=ms=>new Promise(r=>setTimeout(r,ms));
      const el=new Audio();el.preload="auto";el.preservesPitch=false;el.src="/audio/test.wav";
      let a=el,ctx=null,c=null;
      try{
       if(mode==="webaudio"){
        ctx=new AudioContext({latencyHint:"playback"});
        a=new WebAudioPlayer({ctx,el,route:"keepalive"});await a.unlock();
        // Explicitly await graph activation in the controlled test environment.
        // Do not change the production browser's autoplay permissions.
        await Promise.race([ctx.resume(),sleep(3000)]);
        if(ctx.state!=="running")throw Error("test AudioContext did not activate: "+ctx.state);
       }else{await el.play();el.pause();}
       const origin=performance.now(),rows=[];
       c=new PhoneSync.PhoneSyncClient({audio:a,audioBase:"/audio/",tuning:{platform:"android"},onStatus:s=>{
        if(s.mode==="playing"&&performance.now()-origin>4000){
         const probe=mode==="webaudio"?a.latProbe():{};
         rows.push({err:s.err*1000,lag:s.sampleLagMs,span:s.sampleSpanMs,raw:probe.rawMs,paired:probe.tsMs,live:probe.liveTsMs,claim:probe.claimMs,out:probe.outMs,base:probe.baseMs,unc:s.uncMs});
        }
       }});
       c.clock.offset=0;c.ws={readyState:1};c.state={file:"test.wav",playing:true,epoch:1,pos:0,at:origin,cb:origin};
       c._tick();
       while(performance.now()-origin<14000){c.state.cb=performance.now();c._tick();await sleep(200);}
       const summary=k=>{const v=rows.map(r=>r[k]).filter(Number.isFinite).sort((a,b)=>a-b);return v.length?{n:v.length,mean:v.reduce((a,b)=>a+b,0)/v.length,p50:v[Math.floor(v.length/2)],min:v[0],max:v[v.length-1]}:null;};
       return {mode,ua:navigator.userAgent,ctxState:ctx&&ctx.state,n:rows.length,err:summary("err"),lag:summary("lag"),span:summary("span"),raw:summary("raw"),paired:summary("paired"),live:summary("live"),claim:summary("claim"),out:summary("out"),base:summary("base"),seeks:c.stats.seeks,absP95:rows.map(r=>Math.abs(r.err)).sort((a,b)=>a-b)[Math.max(0,Math.ceil(.95*rows.length)-1)]};
      }finally{try{a.pause();if(mode==="webaudio")a.release();else{el.removeAttribute("src");el.load();}}catch(_){}}
     })();
    };
   },mode);
   await page.click("#run");
   const result=await page.evaluate(()=>window.result);
   console.log(JSON.stringify(result));
   assert.equal(errors.length,0,errors.join("; "));
   assert.ok(result.n>=20,"expected sustained playback timing samples");
   assert.ok(Number.isFinite(result.absP95)&&result.absP95<150,"internal timing error exceeds smoke-test threshold");
   if(mode==="webaudio")assert.equal(result.ctxState,"running");
   await page.close();
  }
 }finally{if(browser)await browser.close();server.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
