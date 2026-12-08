/* Safari lab: diagnostic only; never modifies player timing. */
(function(root){
"use strict";
const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));
function snapshot(ctx,nav,now){
 const out={atMs:now(),state:ctx.state,contextTime:ctx.currentTime,sampleRate:ctx.sampleRate,baseLatencyMs:Number.isFinite(ctx.baseLatency)?ctx.baseLatency*1000:null,outputLatencyMs:Number.isFinite(ctx.outputLatency)?ctx.outputLatency*1000:null,session:nav.audioSession?{type:nav.audioSession.type,state:nav.audioSession.state}:null};
 try{if(typeof ctx.getOutputTimestamp==="function"){const t=ctx.getOutputTimestamp();out.outputTimestamp={contextTime:t.contextTime,performanceTime:t.performanceTime};}}catch(e){out.timestampError=String(e);}
 out.outputLatencyValid=Number.isFinite(out.outputLatencyMs)&&out.outputLatencyMs>=0&&out.outputLatencyMs<=2000&&out.contextTime>0&&out.state==="running";
 if(out.outputTimestamp&&out.outputTimestamp.performanceTime>0)out.timestampLatencyMs=(out.contextTime-out.outputTimestamp.contextTime)*1000-(out.atMs-out.outputTimestamp.performanceTime);
 return out;
}
function timestampSummary(frames,nowOrigin){
 if(!frames.length)return {count:0,pageRelativeCandidate:false};
 let maxGapMs=0,rateChanged=false;const first=frames[0];
 for(let i=1;i<frames.length;i++){const a=frames[i-1],b=frames[i];rateChanged=rateChanged||a.sr!==b.sr;maxGapMs=Math.max(maxGapMs,Math.abs((b.ts-a.ts)/1000-a.n/a.sr*1000));}
 const lag=first.arrival-first.ts/1000;
 return {count:frames.length,firstLagMs:lag,maxGapMs,rateChanged,pageRelativeCandidate:Number.isFinite(lag)&&Math.abs(lag)<3000&&maxGapMs<=20&&!rateChanged,origin:nowOrigin,verifiedHardwareClock:false};
}
function workerProbe(track){
 return new Promise(resolve=>{
  if(typeof Worker!=="function"){resolve({error:"Worker unavailable"});return;}
  let w,clone,url,timer,done=false;
  const finish=result=>{if(done)return;done=true;clearTimeout(timer);try{w&&w.terminate();}catch(_){}try{clone&&clone.stop();}catch(_){}if(url)URL.revokeObjectURL(url);resolve(result);};
  try{
   const code='onmessage=async e=>{let r;const frames=[];try{if(typeof MediaStreamTrackProcessor!=="function")throw Error("No worker processor");r=new MediaStreamTrackProcessor({track:e.data.track}).readable.getReader();for(let i=0;i<20;i++){const v=await r.read();if(v.done)break;const a=v.value;try{if(!Number.isFinite(a.numberOfFrames)||!Number.isFinite(a.sampleRate)||typeof a.copyTo!=="function")throw Error("Not audio frames");frames.push({ts:a.timestamp,sr:a.sampleRate,n:a.numberOfFrames,arrival:performance.timeOrigin+performance.now()-e.data.origin});}finally{a.close();}}postMessage({frames});}catch(e){postMessage({error:String(e),frames});}finally{try{r&&r.cancel();}catch(_){}try{e.data.track.stop();}catch(_){}}}';
   url=URL.createObjectURL(new Blob([code],{type:"text/javascript"}));w=new Worker(url);clone=track.clone();
   w.onmessage=e=>finish(e.data);w.onerror=e=>finish({error:e.message||"worker error"});timer=setTimeout(()=>finish({error:"worker capture timed out"}),2500);
   w.postMessage({track:clone,origin:performance.timeOrigin},[clone]);
  }catch(e){finish({error:String(e)});}
 });
}
// Residual analysis is intentionally separate from the production detector.
function residualStats(a,lo,hi){
 const from=Math.max(0,Math.ceil((lo-a.t0)*a.fs)),to=Math.min(a.samples.length,Math.floor((hi-a.t0)*a.fs)),n=Math.max(0,to-from);
 if(!n)return null;
 let sum=0,peak=0;for(let i=from;i<to;i++){const x=a.samples[i];sum+=x*x;peak=Math.max(peak,Math.abs(x));}
 const bins=[400,800,1200,2000,3000,4000].filter(f=>f<a.fs/2).map(f=>{let p=0,q=0;const c=2*Math.cos(2*Math.PI*f/a.fs);for(let i=from;i<to;i++){const z=a.samples[i]+c*p-q;q=p;p=z;}return {hz:f,amplitude:2*Math.sqrt(Math.max(0,p*p+q*q-c*p*q))/n};});
 return {fromCtx:a.t0+from/a.fs,toCtx:a.t0+to/a.fs,rms:Math.sqrt(sum/n),peak,bins};
}
function residualRead(a,s,X){
 const lo=Math.max(0,Math.floor((s.start-.25-a.t0)*a.fs)),hi=Math.min(a.samples.length,Math.ceil((s.start+s.train.durationSec+5-a.t0)*a.fs)),origin=a.t0+lo/a.fs;
 const pcm=a.samples.subarray(lo,hi),templates=s.train.templates||[s.train];
 const checks=templates.map(t=>{const opt={searchLo:Math.max(0,Math.floor((s.start-origin)*a.fs)),searchHi:Math.ceil((s.start-origin+4)*a.fs)};
 const summarize=h=>({ok:h.ok,n:h.nBursts,snrDb:h.snrDb,reasons:h.reasons,trainZ:h.trainZ,loopCandidateMs:h.ok?(origin+h.lagSamples/a.fs-s.start)*1000:null});
 return {signal:t.name,strict:summarize(X.locateTrain(pcm,a.fs,t,opt)),exploratory:summarize(X.locateTrain(pcm,a.fs,t,{...opt,zMin:4,beta:.25} ))};});
 const energy=[];for(let t=s.start-.5;t<s.start+s.train.durationSec+4;t+=.25){const v=residualStats(a,t,t+.25);if(v)energy.push({relativeMs:Math.round((t-s.start)*1000),...v});}
 return {name:s.name,searchMs:[0,4000],checks,quiet:residualStats(a,s.start-1,s.start-.2),energy,note:"Exploratory peaks are not validated latency. Frequency bins are narrow-band samples, not a complete spectrum."};
}
async function run(deps,mode,report){
 const {ctx,nav,now,A,X}=deps, result={mode,ua:nav.userAgent,secure:deps.secure,features:{audioSession:!!nav.audioSession,outputLatency:"outputLatency" in ctx,outputTimestamp:typeof ctx.getOutputTimestamp==="function",worklet:!!ctx.audioWorklet,mainProcessor:deps.mainProcessor},phases:[],events:[],graphLoop:null,worker:null,mainCapture:null};
 let stream,rec,cap,source,workerPromise,listener,element,elementUrl,carrier,carrierGain;
 const residual=mode==="carplay-residual",continuous=mode==="builtin-continuous";
 const builtin=mode.startsWith("builtin-"),elementMode=mode==="builtin-element";
 result.applied=false;result.absoluteLatencyMs=null;
 result.samples=[];result.options=deps.options||{};result.contextCreated=snapshot(ctx,nav,now);
 const timer=setInterval(()=>{if(result.samples.length<1800)result.samples.push(snapshot(ctx,nav,now));},100);
 const phase=async(label)=>{result.phases.push({label,...snapshot(ctx,nav,now)});report(result,label);};
 const session=type=>{try{if(nav.audioSession)nav.audioSession.type=type;}catch(e){result.events.push({sessionError:String(e)});}};
 const tone=async(label,train)=>{await phase(label);source=ctx.createBufferSource();const b=ctx.createBuffer(1,train.samples.length,ctx.sampleRate);b.copyToChannel(train.samples,0);source.buffer=b;const g=ctx.createGain();g.gain.value=.45;source.connect(g);g.connect(ctx.destination);const start=ctx.currentTime+.15;source.start(start);try{await deps.wait((train.samples.length/ctx.sampleRate+.4)*1000);}finally{try{source.stop();}catch(_){}source.disconnect();g.disconnect();source=null;}return start;};
 // makeSignal returns a complete train, not a single tone; use a short, recognisable sweep for route checks.
 const check={samples:X.makeChirp(ctx.sampleRate,{f0:400,f1:3000,chirpSec:.5})};
 try{
  listener=()=>result.events.push({devicechange:now()});if(nav.mediaDevices.addEventListener)nav.mediaDevices.addEventListener("devicechange",listener);
  session("playback");await ctx.resume();if(continuous){carrier=ctx.createOscillator();carrier.frequency.value=523;carrierGain=ctx.createGain();carrierGain.gain.value=.025;carrier.connect(carrierGain);carrierGain.connect(ctx.destination);carrier.start();await deps.wait(700);await phase("Continuous low-level tone started — note route");}await tone("Before microphone: listen for sweep",check);await deps.wait(800);await phase("Playback settled");
  if(mode==="playback-only"){await tone("Playback-only test train",X.makeQuickTrain(ctx.sampleRate));await deps.wait(800);return result;}
  session(mode==="auto-first"||mode==="auto-only"||mode==="builtin-auto"||mode==="builtin-element"||continuous||residual?"auto":"play-and-record");
  if(builtin){const m=await A.openSafariBuiltInMic(nav,result.options.micRate?{sampleRate:Number(result.options.micRate)}:{},mode==="builtin-auto"||elementMode||continuous?"auto":"play-and-record");stream=m.stream;result.micSelection={history:m.history,inputs:m.inputs,verified:m.verified};if(mode==="builtin-playback")session("playback");}else if(result.options.micRate){const requested={echoCancellation:false,noiseSuppression:false,autoGainControl:false,sampleRate:Number(result.options.micRate)};result.requestedMic=requested;stream=await nav.mediaDevices.getUserMedia({audio:requested});}else{const m=await A.getMic({},false);stream=m.stream;}
  if(mode==="auto-first")session("play-and-record");
  const track=stream.getAudioTracks()[0];if(!track)throw Error("No microphone track");
  for(const event of ["mute","unmute","ended"])if(track.addEventListener)track.addEventListener(event,()=>result.events.push({trackEvent:event,atMs:now()}));
  result.microphoneLabel=track.label||"";result.granted=track.getSettings();delete result.granted.deviceId;delete result.granted.groupId;
  await deps.wait(500);await phase("Microphone open");
  workerPromise=deps.workerProbe(track);
  cap=A.startCaptureTap(stream);rec=await A.startRecorder(ctx,stream);
  await deps.wait(residual?1400:250);
  const train=X.makeQuickTrain(ctx.sampleRate);let start;
  if(elementMode){
   await phase("Microphone active: HTML audio route test");
   const samples=train.samples,bytes=new ArrayBuffer(44+samples.length*2),v=new DataView(bytes);const str=(p,s)=>{for(let i=0;i<s.length;i++)v.setUint8(p+i,s.charCodeAt(i));};
   str(0,"RIFF");v.setUint32(4,bytes.byteLength-8,true);str(8,"WAVE");str(12,"fmt ");v.setUint32(16,16,true);v.setUint16(20,1,true);v.setUint16(22,1,true);v.setUint32(24,ctx.sampleRate,true);v.setUint32(28,ctx.sampleRate*2,true);v.setUint16(32,2,true);v.setUint16(34,16,true);str(36,"data");v.setUint32(40,samples.length*2,true);for(let i=0;i<samples.length;i++)v.setInt16(44+i*2,Math.round(Math.max(-1,Math.min(1,samples[i]*.45))*32767),true);
   elementUrl=URL.createObjectURL(new Blob([bytes],{type:"audio/wav"}));element=new Audio(elementUrl);element.preload="auto";
   result.element={playRequestedCtx:null,playingCtx:null,ended:false};element.addEventListener("playing",()=>{result.element.playingCtx=ctx.currentTime;},{once:true});element.addEventListener("ended",()=>{result.element.ended=true;},{once:true});
   await deps.gesture(()=>{start=ctx.currentTime;result.element.playRequestedCtx=start;return element.play();});await deps.wait(samples.length/ctx.sampleRate*1000+700);element.pause();
  }else start=await tone("Microphone active: listen for test train",train);
  const schedules=[{name:"original quick train",start,train}];
  if(residual){await deps.wait(5000);const alt=X.makeSignal("noise500",ctx.sampleRate,{bursts:5,leadSec:.35,tailSec:.2,gaps:[.37,.81,.24,.59],amp:.8});const altStart=await tone("Residual test: longer irregular noise bursts",alt);schedules.push({name:"longer irregular noise",start:altStart,train:alt});await deps.wait(5000);}else await deps.wait(1500);
  const recordKind=rec.kind;rec.stop();const assembled=A.assemble(rec);rec=null;
  const reads=train.templates.map(t=>{const hit=X.locateTrain(assembled.samples,assembled.fs,t);return {signal:t.name,detected:!!hit.ok,details:hit};});
  result.graphLoop={recorderKind:recordKind,graphSampleRate:assembled.fs,recordingStartCtx:assembled.t0,scheduledStartCtx:start,gaps:assembled.gaps,maxGapMs:assembled.maxGapMs,signals:reads.map(x=>({signal:x.signal,detected:x.detected,loopMs:x.detected&&!elementMode?(assembled.t0+x.details.lagSamples/assembled.fs-start)*1000:null,details:JSON.parse(JSON.stringify(x.details,(k,v)=>ArrayBuffer.isView(v)?undefined:v))})),note:elementMode?"HTML audio route check only; play request is not a scheduled hardware timestamp. No latency estimate.":"Graph timestamps are not microphone hardware timestamps; no correction applied."};
  if(residual)result.residual=schedules.map(s=>residualRead(assembled,s,X));
  if(cap&&cap.available){cap.stop();result.mainCapture={...timestampSummary(cap.chunks.map((c,i)=>({ts:c.ts*1000,sr:c.sr,n:c.data.length,arrival:i?0:c.ts+cap.firstLagMs})), "main"),error:cap.err};}else result.mainCapture={unavailable:cap&&cap.why};
  const worker=await workerPromise;result.worker=worker.frames?{...timestampSummary(worker.frames,"worker"),error:worker.error}:worker;
 }catch(e){result.error=String(e);}
 finally{
  if(element){element.pause();element.removeAttribute("src");element.load();}if(elementUrl)URL.revokeObjectURL(elementUrl);
  if(source)try{source.stop();source.disconnect();}catch(_){}
  if(rec)try{rec.stop();}catch(_){}
  if(cap&&cap.stop)cap.stop();
  if(workerPromise)try{await workerPromise;}catch(_){}
  A.stopMicStream(stream);session("playback");
  try{if(mode!=="playback-only"){await deps.wait(800);await tone("Microphone closed: listen for recovery sweep",check);await deps.wait(800);await phase("Recovery settled");}}catch(e){result.recoveryError=String(e);}
  if(carrier){try{carrier.stop();carrier.disconnect();carrierGain.disconnect();}catch(_){}}
  try{await ctx.close();}catch(e){result.closeError=String(e);}
  if(listener&&nav.mediaDevices.removeEventListener)nav.mediaDevices.removeEventListener("devicechange",listener);
  clearInterval(timer);await phase("Finished — no timing changed");
 }
 return result;
}
const api={snapshot,timestampSummary,workerProbe,run};if(typeof module!=="undefined"&&module.exports)module.exports=api;else root.XLSafariProbe=api;
})(typeof self!=="undefined"?self:this);
