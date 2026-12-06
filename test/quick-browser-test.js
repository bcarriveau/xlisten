// Run manually: npm install --no-save --package-lock=false playwright@1.51.1
// npx playwright install chromium
// node test/quick-browser-test.js
// Actual Chromium OfflineAudioContext render with simulated output delay,
// speaker EQ and noise. Timestamped chunks are synthetic, not a real
// Android microphone or vehicle. No network or web server is needed.
"use strict";
const {chromium}=require("playwright");
const path=require("path");
(async()=>{
 const browser=await chromium.launch({headless:true,args:["--autoplay-policy=no-user-gesture-required"],...(process.env.CHROMIUM_PATH?{executablePath:process.env.CHROMIUM_PATH}:{})});
 try{
  const page=await browser.newPage();
  for(const file of ["calibrate.js","auto-sync.js"])await page.addScriptTag({path:path.join(__dirname,"../www",file)});
  for(const fs of [44100,48000])for(const delay of [24,320,743,1400]){
   const result=await page.evaluate(async({fs,delay})=>{
    const X=XLCal,A=XLAutoSync,t=X.makeQuickTrain(fs),pre=.4,n=Math.ceil((pre+t.durationSec+1.9)*fs);
    const ctx=new OfflineAudioContext(1,n,fs),src=ctx.createBufferSource(),b=ctx.createBuffer(1,t.samples.length,fs);b.copyToChannel(t.samples,0);src.buffer=b;
    const d=ctx.createDelay(2);d.delayTime.value=delay/1000;
    const hi=ctx.createBiquadFilter();hi.type="highpass";hi.frequency.value=420;
    const lo=ctx.createBiquadFilter();lo.type="lowpass";lo.frequency.value=2900;
    const gain=ctx.createGain();gain.gain.value=.22;
    src.connect(d).connect(hi).connect(lo).connect(gain).connect(ctx.destination);
    const e=ctx.createDelay(.02);e.delayTime.value=.003;const eg=ctx.createGain();eg.gain.value=.07;gain.connect(e).connect(eg).connect(ctx.destination);
    src.start(pre);const a=(await ctx.startRendering()).getChannelData(0);
    let seed=47;for(let i=0;i<a.length;i++){seed=(Math.imul(seed,1664525)+1013904223)>>>0;a[i]+=(seed/4294967296-.5)*.01;}
    const chunks=[],size=Math.round(fs*.01);for(let i=0;i<a.length;i+=size)chunks.push({ts:1000+i/fs*1000+Math.sin(i/size*.71),sr:fs,data:a.slice(i,i+size)});
    const r=A.quickCaptureReadings({available:true,firstLagMs:10,chunks},1000+pre*1000,48000);
    const dec=A.AutoSync.quickCaptureDecision(r,{verifiable:true},{processing:false});
    return {dec,r:r.map(x=>({signal:x.signal,loop:x.capLoopMs,snr:x.capSnrDb,why:x.capTs?.why}))};
   },{fs,delay});
   console.log(fs,delay,JSON.stringify(result));
   if(!result.dec.ok||!result.dec.fullStrong||Math.abs(result.dec.totalMs-delay)>5)throw Error("Browser capture regression "+fs+" Hz / "+delay+" ms");
  }
 }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
