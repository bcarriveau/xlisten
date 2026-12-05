// Mobile browser/device-profile integration simulation. No physical phone, microphone, or car.
"use strict";
const {chromium,webkit,devices}=require("playwright");
const {WebSocketServer}=require("ws");
const assert=require("node:assert/strict"),http=require("node:http"),fs=require("node:fs"),path=require("node:path");
const {performance}=require("node:perf_hooks");
const root=path.resolve(__dirname,"../www");
const rate=22050,n=rate*180,wav=Buffer.alloc(44+n*2);
wav.write("RIFF");wav.writeUInt32LE(wav.length-8,4);wav.write("WAVEfmt ",8);wav.writeUInt32LE(16,16);wav.writeUInt16LE(1,20);wav.writeUInt16LE(1,22);wav.writeUInt32LE(rate,24);wav.writeUInt32LE(rate*2,28);wav.writeUInt16LE(2,32);wav.writeUInt16LE(16,34);wav.write("data",36);wav.writeUInt32LE(n*2,40);
for(let i=0;i<n;i++)wav.writeInt16LE(Math.round(1500*Math.sin(i*2*Math.PI*440/rate)),44+i*2);
const srv=http.createServer((req,res)=>{
  const p=new URL(req.url,"http://localhost").pathname;
  if(p==="/audio/test.wav"){
    const m=/^bytes=(\d+)-(\d*)$/.exec(req.headers.range||"");
    let a=0,b=wav.length-1;
    if(m){a=+m[1];b=m[2]?Math.min(+m[2],b):b;if(a>b){res.writeHead(416,{"Content-Range":"bytes */"+wav.length});return res.end();}}
    res.writeHead(m?206:200,{"Content-Type":"audio/wav","Accept-Ranges":"bytes","Content-Length":b-a+1,...(m?{"Content-Range":"bytes "+a+"-"+b+"/"+wav.length}:{})});
    return res.end(req.method==="HEAD"?undefined:wav.subarray(a,b+1));
  }
  if(p==="/config.json"){res.setHeader("Content-Type","application/json");return res.end("{}");}
  const file=path.join(root,p==="/"?"/index.html":p);
  if(!file.startsWith(root+"/")||!fs.existsSync(file)){res.writeHead(404);return res.end();}
  res.setHeader("Content-Type",file.endsWith(".js")?"text/javascript":file.endsWith(".html")?"text/html":"application/octet-stream");res.end(fs.readFileSync(file));
});
const ws=new WebSocketServer({server:srv,path:"/ws"});
ws.on("connection",s=>{
  const start=performance.now();
  s.send(JSON.stringify({t:"hello",proto:1,version:"simulation",globalOffsetMs:0}));
  const send=()=>{const now=performance.now();if(s.readyState===1)s.send(JSON.stringify({t:"state",file:"test.wav",playing:true,epoch:1,pos:5+(now-start)/1000,at:now,cb:now,rate:1}));};
  send();const tick=setInterval(send,500);
  s.on("message",b=>{try{const m=JSON.parse(b);if(m.t==="ping"){const now=performance.now();s.send(JSON.stringify({t:"pong",id:m.id,c:m.c,s:now,r:now}));}}catch{}});
  s.on("close",()=>clearInterval(tick));
});
const profiles=[
  {name:"iPad Safari 15 feature profile",engine:"webkit",device:"iPad Mini",legacy:true,ua:"Mozilla/5.0 (iPad; CPU OS 15_6_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/15.6.6 Mobile/15E148 Safari/604.1"},
  {name:"iPhone Safari",engine:"webkit",device:"iPhone 13"},
  {name:"Android Chrome",engine:"chromium",device:"Pixel 7"}
];
(async()=>{
 let browser,failures=0;
 try{
  await new Promise(r=>srv.listen(0,"127.0.0.1",r));
  const engine=process.argv[2]||"webkit";
  browser=await (engine==="webkit"?webkit:chromium).launch({headless:true});
  console.log("Browser",engine,browser.version(),process.platform);
  for(const p of profiles.filter(x=>x.engine===engine)){
   const ctx=await browser.newContext({...devices[p.device],...(p.ua?{userAgent:p.ua}:{})});
   try{
    const page=await ctx.newPage();
    page.on("pageerror",e=>console.log("PAGE ERROR",p.name,e.message));
    await page.addInitScript(legacy=>{
      window.__xlSimRoom={claimMs:0,extraDelayMs:0,micDelayMs:65,gain:.7,micSettings:{echoCancellation:false,noiseSuppression:false,autoGainControl:false,channelCount:1}};
      // Older iPad feature absence; not an old WebKit binary or iPadOS audio stack.
      if(legacy){
        Object.defineProperty(navigator,"audioSession",{value:undefined,configurable:true});
        for(const k of ["getOutputTimestamp","outputLatency"]){try{Object.defineProperty(AudioContext.prototype,k,{value:undefined,configurable:true});}catch{}}
      }
    },!!p.legacy);
    await page.goto("http://127.0.0.1:"+srv.address().port+"/?engine=auto");
    const info=await page.evaluate(()=>{
      const A=XLAutoSync.AutoSync;
      // The existing simulated-room helper requires captureStream on the element, absent in Safari.
      // Use a test-only MediaElementAudioSourceNode instead, connected to the same real delay/recorder graph.
      const old=A.prototype._simMicStream;
      A.prototype._simMicStream=function(ctx,room,o){
        const r=old.call(this,ctx,room,o);
        if(!this.d.wap){r.attachElement=async el=>{
          let source=ctx.createMediaElementSource(el);
          r.attach(source);
          const close=r.close;r.close=()=>{try{source.disconnect();}catch{}close();};
        };}
        return r;
      };
      // A new element is needed per synthetic attempt when MediaElementAudioSourceNode is used.
      const run=A.prototype._runOwn;
      A.prototype._runOwn=async function(mic,k,mode){
        if(!this.d.wap && this.d.simRoom){
          if(this._ce){this._ce.pause();this._ce=null;}
        }
        return run.call(this,mic,k,mode);
      };
      return {ua:navigator.userAgent,engine:window.phonesync.wap?"webaudio":"element",audioSession:!!navigator.audioSession,outputTimestamp:typeof AudioContext.prototype.getOutputTimestamp,captureStream:typeof HTMLMediaElement.prototype.captureStream};
    });
    console.log(p.name,JSON.stringify(info));
    assert.equal(info.engine,p.engine==="webkit"?"element":"webaudio");
    async function measure(selector){
      await page.evaluate(()=>{window.__xlLastCal=null;});
      await page.click(selector);
      await page.waitForFunction(()=>window.__xlLastCal!==null,{},{timeout:90000});
      return page.evaluate(()=>{const r=window.__xlLastCal;return {ok:r.ok,level:r.level,error:r.error,reasons:r.reasons,applied:r.applied,advisory:r.advisory,confirmed:r.confirmed,micMs:r.micMs,offsetMs:r.offsetMs,measuredMs:r.measuredMs,detection:r.detection,debug:r.debug,ui:document.querySelector("#calmsg").textContent};});
    }
    const first=await measure("#calmicbtn");
    console.log(p.name,"STEP1",JSON.stringify(first));
    assert.equal(first.ok,true,"Step 1 simulated speaker baseline");
    assert.equal(await page.evaluate(()=>!!localStorage.getItem(XLAutoSync.AutoSync.micKey())),true,"baseline persisted");
    await page.click("#go");
    await page.waitForFunction(()=>{const a=window.phonesync.audio;return a && a.readyState>=2&&!a.paused;},{},{timeout:20000});
    await page.evaluate(()=>{window.__xlSimRoom.extraDelayMs=250;window.__xlSimRoom.allowBt=true;});
    const second=await measure("#calgo");
    console.log(p.name,"STEP2",JSON.stringify(second));
    assert.equal(second.ok,true,"Step 2 simulated extra output delay");
    assert.equal(second.applied,false,"legacy advisory result should not auto-apply");
    await page.evaluate(()=>{window.__xlSimRoom.gain=0;});
    const silent=await measure("#calgo");
    console.log(p.name,"SILENCE",JSON.stringify(silent));
    assert.equal(silent.ok,false,"silence cannot succeed");
    assert.equal(silent.applied,false);
    console.log("PASS",p.name);
   }catch(e){failures++;console.error("FAIL",p.name,e.stack);}
   finally{await ctx.close();}
  }
 }finally{if(browser)await browser.close();ws.close();srv.close();}
 process.exitCode=failures?1:0;
})().catch(e=>{console.error(e);process.exitCode=1;});
