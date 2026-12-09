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
 if(mode==="carplay-raw-wav")return runRawCapture(deps,report);
 if(mode==="carplay-music")return runMusic(deps,report);
 if(mode==="carplay-sweep-auto"||mode==="carplay-sweep-iphone")return runSweepMusic(deps,mode,report);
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
function musicWav(seconds=120,fs=16000){
 const n=seconds*fs,ab=new ArrayBuffer(44+n*2),v=new DataView(ab);
 const str=(p,s)=>{for(let i=0;i<s.length;i++)v.setUint8(p+i,s.charCodeAt(i));};
 str(0,"RIFF");v.setUint32(4,ab.byteLength-8,true);str(8,"WAVE");str(12,"fmt ");v.setUint32(16,16,true);v.setUint16(20,1,true);v.setUint16(22,1,true);v.setUint32(24,fs,true);v.setUint32(28,fs*2,true);v.setUint16(32,2,true);v.setUint16(34,16,true);str(36,"data");v.setUint32(40,n*2,true);
 let seed=193731,phase=0,bp=0,step=-1,hz=440,bass=110,accent=1;
 const rand=()=>{seed=(Math.imul(seed,1664525)+1013904223)>>>0;return seed/4294967296;};
 const scale=[0,2,3,5,7,9,10,12,14,15,17,19],beat=.23;
 for(let i=0;i<n;i++){const t=i/fs,k=Math.floor(t/beat),u=t-k*beat;
 if(k!==step){step=k;hz=261.626*Math.pow(2,scale[Math.floor(rand()*scale.length)]/12);bass=110*Math.pow(2,[0,3,5,7][Math.floor(rand()*4)]/12);accent=.45+.55*rand();}
 phase=(phase+2*Math.PI*hz/fs)%(2*Math.PI);bp=(bp+2*Math.PI*bass/fs)%(2*Math.PI);
 const env=Math.min(1,u/.012)*Math.min(1,(beat-u)/.025)*Math.exp(-u*4);
 const x=env*accent*(.15*Math.sin(phase)+.065*Math.sin(2*phase)+.035*Math.sin(3*phase)+.025*Math.sin(5*phase))+.065*Math.sin(bp)*(.5+.5*env)+.055*Math.sin(2*Math.PI*(80*u-90*u*u))*Math.exp(-u*35);
 v.setInt16(44+i*2,Math.round(x*32767),true);}
 return ab;
}
function musicFeatures(pcm,fs,start,count){
 const hop=Math.round(fs*.01),a=[280,650,1400,3000].map(f=>1-Math.exp(-2*Math.PI*f/fs)),lp=[0,0,0,0],out=[],rms=[];
 for(let j=0;j<count;j++){const e=[0,0,0,0,0];let raw=0;
 for(let i=0;i<hop;i++){const x=pcm[start+j*hop+i]||0;raw+=x*x;for(let k=0;k<4;k++)lp[k]+=a[k]*(x-lp[k]);const b=[lp[0],lp[1]-lp[0],lp[2]-lp[1],lp[3]-lp[2],x-lp[3]];for(let k=0;k<5;k++)e[k]+=b[k]*b[k];}
 rms.push(Math.sqrt(raw/hop));out.push(e.map(v=>Math.log(Math.max(1e-12,v/hop))));}
 return {out,rms,hop};
}
function musicMatch(ref,cap,fs,ri,ci,frames=350,maxShift=265){
 const hop=Math.round(fs*.01),r=musicFeatures(ref,fs,ri,frames),c=musicFeatures(cap,fs,ci,frames+maxShift);
 const stats=[];for(let k=0;k<5;k++){const mean=r.out.reduce((s,v)=>s+v[k],0)/frames,centered=r.out.map(v=>v[k]-mean);stats.push({centered,ss:centered.reduce((s,v)=>s+v*v,0)});}
 const scores=[];for(let lag=0;lag<=maxShift;lag++){let total=0,bands=0;for(let k=0;k<5;k++){const {centered,ss}=stats[k];if(ss<frames*.03)continue;let sum=0,sq=0,dot=0;for(let i=0;i<frames;i++){const v=c.out[lag+i][k];sum+=v;sq+=v*v;dot+=centered[i]*v;}const variance=sq-sum*sum/frames;if(variance<frames*.03)continue;total+=dot/Math.sqrt(ss*variance);bands++;}scores.push(bands>=3?total/bands:-1);}
 let best=0;for(let i=1;i<scores.length;i++)if(scores[i]>scores[best])best=i;
 let other=-1;for(let i=0;i<scores.length;i++)if(Math.abs(i-best)>8)other=Math.max(other,scores[i]);
 const rms=a=>Math.sqrt(a.reduce((s,v)=>s+v*v,0)/a.length),score=scores[best],margin=score-other;
 return {shiftSamples:best*hop,score,margin,runnerUp:other,matched:score>=.55&&margin>=.07&&best>0&&best<maxShift,referenceRms:rms(r.rms),captureRms:rms(c.rms.slice(best,best+frames)),resolutionMs:hop/fs*1000};
}
async function runMusic(deps,report){
 const {ctx,nav,now,A}=deps,result={mode:"carplay-music",build:"0.6.86",applied:false,absoluteLatencyMs:null,options:deps.options,phases:[],events:[],stages:[],samples:[],notes:"Original synthetic music WAV through actual WebAudioPlayer keepalive route. Diagnostic DelayNode on music only. Graph capture lag includes unknown input delay; no offset applied."};
 let player,stream,rec,delay,url,timer,listener,track;
 const phase=label=>{result.phases.push({label,...snapshot(ctx,nav,now)});report(result,label);};
 const session=type=>{try{if(nav.audioSession)nav.audioSession.type=type;}catch(e){result.events.push({sessionError:String(e)});}};
 const waitGraph=async target=>{const deadline=now()+Math.max(10000,(target-ctx.currentTime)*1000+7000);while(ctx.currentTime<target){if(now()>deadline||ctx.state==="closed")throw Error("Audio graph did not advance");await deps.wait(50);}};
 try{
 listener=()=>result.events.push({devicechange:now(),ctx:ctx.currentTime});nav.mediaDevices.addEventListener("devicechange",listener);
 session("playback");player=new root.WebAudioPlayer({ctx,el:new Audio(),route:"keepalive",keepaliveLevel:12});
 await player.unlock();await ctx.resume();delay=ctx.createDelay(.5);delay.delayTime.value=0;delay.connect(ctx.destination);player._out=delay;
 url=URL.createObjectURL(new Blob([musicWav()],{type:"audio/wav"}));phase("Decoding calibration music");player.src=url;
 const deadline=now()+15000;while(player.readyState<4){if(now()>deadline||player.error)throw Error(player.error||"Music decode timeout");await deps.wait(50);}
 await player.play();const seg=player._segs[0],ref=player._buf.getChannelData(0);if(!seg||seg.rate!==1)throw Error("Missing player schedule");
 result.schedule={contextStart:seg.t,sourceOffset:seg.pos,rate:seg.rate,duration:player.duration,format:"generated WAV",keepalive:true};
 timer=setInterval(()=>{if(result.samples.length<1800)result.samples.push(snapshot(ctx,nav,now));},100);
 await waitGraph(seg.t+1.5);phase("Music playing before microphone");
 session("auto");const mic=await A.getMic({},false);stream=mic.stream;track=stream.getAudioTracks()[0];if(!track)throw Error("No microphone");
 result.microphoneLabel=track.label||"";result.granted=track.getSettings();delete result.granted.deviceId;delete result.granted.groupId;
 for(const event of ["mute","unmute","ended"])track.addEventListener(event,()=>result.events.push({trackEvent:event,atMs:now(),ctx:ctx.currentTime}));
 rec=await A.startRecorder(ctx,stream);result.recorder=rec.kind;
 await waitGraph(ctx.currentTime+.6);phase("Microphone active — verify music is still in car");
 const steps=[["normal",0,"Car stereo at comfortable volume — tap when ready"],["muted",0,"Mute the CAR stereo (not the phone) — tap when ready"],["restored",0,"Restore the original car volume — tap when ready"],["plus100",100,"Keep volume unchanged — tap for +100 ms control"],["return",0,"Keep volume unchanged — tap to remove +100 ms"]];
 const fs=ctx.sampleRate,hop=Math.round(fs*.01),frames=350,maxShift=265,pre=.15;
 for(const [name,ms,label] of steps){
 phase(label);await deps.gesture(()=>Promise.resolve(),label);
 if(ctx.state!=="running"||track.readyState!=="live"||track.muted)throw Error("Audio context or microphone interrupted");
 if(player._segs[0]!==seg||player.paused||player._rate!==1)throw Error("Player schedule changed");
 delay.delayTime.setValueAtTime(ms/1000,ctx.currentTime);
 const t=ctx.currentTime+.65,from=t-pre,to=from+(frames+maxShift)*hop/fs;
 if(to-seg.t+seg.pos>player.duration-1)throw Error("Calibration track ran out; rerun and tap prompts promptly");
 phase("Recording "+name+" — keep stereo setting unchanged");await waitGraph(to+.45);await deps.wait(250);
 const chunks=rec.chunks.filter(c=>c.t+c.d.length/fs>=from-.15&&c.t<=to+.15),cap=A.assemble({chunks,fs}),ri=Math.round((seg.pos+t-seg.t)*fs),ci=Math.round((from-cap.t0)*fs);
 const good=ci>=0&&ci+(frames+maxShift)*hop<=cap.samples.length&&ri>=0&&ri+frames*hop<=ref.length&&cap.gaps===0&&cap.overlaps===0;
 const stage={name,insertedDelayMs:ms,referenceCtx:t,captureStartCtx:cap.t0,gaps:cap.gaps,maxGapMs:cap.maxGapMs,overlaps:cap.overlaps,coverage:good,output:snapshot(ctx,nav,now)};
 if(good){const match=musicMatch(ref,cap.samples,fs,ri,ci,frames,maxShift);stage.match=match;stage.candidateLagMs=(cap.t0+(ci+match.shiftSamples)/fs-t)*1000;stage.detected=match.matched;}else stage.detected=false;
 result.stages.push(stage);rec.chunks=rec.chunks.filter(c=>c.t>=to);phase(name+" captured");
 }
 const [a,m,b,c,d]=result.stages,stable=[a,b,c,d].every(s=>s.detected),db=(x,y)=>20*Math.log10(Math.max(1e-12,x)/Math.max(1e-12,y));
 result.controls={allUnmutedDetected:stable,mutedDetected:m.detected,muteDropDb:a.match&&b.match&&m.match?db(Math.min(a.match.captureRms,b.match.captureRms),m.match.captureRms):null,restoreDeltaMs:stable?b.candidateLagMs-a.candidateLagMs:null,addedDeltaMs:stable?c.candidateLagMs-b.candidateLagMs:null,returnDeltaMs:stable?d.candidateLagMs-b.candidateLagMs:null};
 const k=result.controls;result.relativeControlPassed=stable&&m.coverage&&!m.detected&&k.muteDropDb>=12&&Math.abs(k.restoreDeltaMs)<=20&&Math.abs(k.addedDeltaMs-100)<=20&&Math.abs(k.returnDeltaMs)<=20&&!result.events.some(e=>e.ctx>=a.referenceCtx);
 result.status=result.relativeControlPassed?"Candidate relative detection passed; confirm physical route and post-mic playback separately":"Not validated; inspect per-stage detections and controls";
 }catch(e){result.error=String(e);result.status="Incomplete; no timing changed";}
 finally{if(rec)try{rec.stop();}catch(_){}A.stopMicStream(stream);session("playback");if(player)try{player.release();}catch(_){}if(delay)try{delay.disconnect();}catch(_){}if(url)URL.revokeObjectURL(url);if(listener)nav.mediaDevices.removeEventListener("devicechange",listener);clearInterval(timer);try{if(ctx.state!=="closed")await ctx.close();}catch(_){}phase("Finished — no timing changed");}
 return result;
}
function sweepMusicWav(X,fs,minSeconds=180){
 const train=X.makeSignal("sweep400",fs),markerOffset=1,period=Math.ceil(markerOffset+train.durationSec+3.5),n=period*fs,cycles=Math.ceil(minSeconds/period);
 const base=musicWav(period,fs),v=new DataView(base),section=new Int16Array(n);
 for(let i=0;i<n;i++){const fade=Math.min(1,i/(fs*.02),(n-1-i)/(fs*.02)),music=v.getInt16(44+i*2,true)/32768*.5*fade,k=i-markerOffset*fs;
 const marker=k>=0&&k<train.samples.length?train.samples[k]*.35:0;section[i]=Math.round((music+marker)*32767);}
 const ab=new ArrayBuffer(44+n*cycles*2),out=new DataView(ab);
 new Uint8Array(ab,0,44).set(new Uint8Array(base,0,44));out.setUint32(4,ab.byteLength-8,true);out.setUint32(40,ab.byteLength-44,true);
 for(let c=0;c<cycles;c++)for(let i=0;i<n;i++)out.setInt16(44+2*(c*n+i),section[i],true);
 return {bytes:ab,train,period,markerOffset,cycles};
}
function sweepEnergy(a,lo,hi){
 const first=Math.max(0,Math.ceil((lo-a.t0)*a.fs)),last=Math.min(a.samples.length,Math.floor((hi-a.t0)*a.fs)),n=last-first;
 if(n<=0)return null;
 // Approximate broad frequency bands from cascaded one-pole differences.
 const cuts=[320,650,1200,2200,3600],coeff=cuts.map(f=>1-Math.exp(-2*Math.PI*f/a.fs)),lp=cuts.map(()=>0),sum=Array(cuts.length+1).fill(0);let raw=0,peak=0;
 for(let i=first;i<last;i++){const x=a.samples[i];raw+=x*x;peak=Math.max(peak,Math.abs(x));for(let k=0;k<lp.length;k++)lp[k]+=coeff[k]*(x-lp[k]);let prev=0;for(let k=0;k<lp.length;k++){const y=lp[k]-prev;sum[k]+=y*y;prev=lp[k];}sum[lp.length]+=(x-prev)*(x-prev);}
 return {fromCtx:a.t0+first/a.fs,toCtx:a.t0+last/a.fs,rms:Math.sqrt(raw/n),peak,bandsRms:sum.map(v=>Math.sqrt(v/n))};
}
function sweepStage(a,t,train,X){
 const end=t+train.durationSec+2.5,from=Math.round((t-.25-a.t0)*a.fs),to=Math.ceil((end-a.t0)*a.fs),coverage=from>=0&&to<=a.samples.length&&a.gaps===0&&a.overlaps===0;
 const energy=sweepEnergy(a,t-.15,end);
 if(!coverage)return {coverage,energy,detected:false,lagMs:null};
 const origin=a.t0+from/a.fs,hit=X.locateTrain(a.samples.subarray(from,to),a.fs,train,{searchLo:Math.max(0,Math.round((t-origin)*a.fs)),searchHi:Math.round((t+2.5-origin)*a.fs)});
 const lag=hit.ok?(origin+hit.lagSamples/a.fs-t)*1000:null;
 // Unmodified strict detector, additionally require >=7/8, low skew, unambiguous positive lag and strong SNR.
 const detected=hit.ok&&hit.nBursts>=7&&hit.snrDb>=6&&Number.isFinite(hit.skewPpm)&&Math.abs(hit.skewPpm)<=400&&lag>0&&lag<2500&&!hit.ambiguous&&!hit.delayStep;
 return {coverage,energy,detected,lagMs:detected?lag:null,candidateLagMs:lag,detector:JSON.parse(JSON.stringify(hit,(k,v)=>ArrayBuffer.isView(v)?undefined:v))};
}
function sweepControls(stages,events,route,mic,period){
 if(stages.length!==5)return {passed:false,reason:"Incomplete stages"};
 const [a,m,b,c,d]=stages,stable=[a,b,c,d].every(s=>s.detected),db=(x,y)=>20*Math.log10(Math.max(1e-12,x)/Math.max(1e-12,y));
 const drop=s=>s.energy&&m.energy?db(s.energy.rms,m.energy.rms):null;
 const drops=[a,b,c,d].map(drop),bandDrops=[a,b,c,d].map(s=>s.energy&&m.energy?s.energy.bandsRms.map((v,i)=>db(v,m.energy.bandsRms[i])):null);
 const restoreDeltaMs=stable?b.lagMs-a.lagMs:null,addedDeltaMs=stable?c.lagMs-b.lagMs:null,returnDeltaMs=stable?d.lagMs-b.lagMs:null;
 const uninterrupted=!events.some(e=>Number.isFinite(e.ctx)&&e.ctx>=a.referenceCtx-.25&&e.ctx<=d.captureEndCtx);
 const passed=stable&&m.coverage&&!m.detected&&drops.every(v=>v!==null&&v>=12)&&Math.abs(restoreDeltaMs)<=20&&Math.abs(addedDeltaMs-100)<=20&&Math.abs(returnDeltaMs)<=20&&uninterrupted&&route.beforeCapture===true&&route.afterRestore===true&&route.afterCapture===true&&route.afterMicClose===true&&mic===true;
 return {passed,allUnmutedDetected:stable,mutedDetected:m.detected,muteDropDbByStage:drops,bandDropDbByStage:bandDrops,restoreDeltaMs,addedDeltaMs,returnDeltaMs,uninterrupted,period,reason:passed?"Relative controls passed; unknown mic latency remains":"Inconclusive: failed detection, mute/recovery, delay controls, microphone, or route confirmation"};
}
async function runSweepMusic(deps,mode,report){
 const {ctx,nav,now,A,X}=deps,explicit=mode==="carplay-sweep-iphone",result={mode,build:"0.6.87",applied:false,absoluteLatencyMs:null,options:deps.options,phases:[],events:[],stages:[],samples:[],monitor:[],route:{},relativeControlPassed:false,notes:"0.6.86 startup with repeated music and embedded sweep400, identical sections, original strict detector. Local graph capture lag includes unknown input latency. No offset applied.",energyBandsHz:["<320","320–650","650–1200","1200–2200","2200–3600",">3600"]};
 let player,stream,rec,delay,url,timer,monitorTimer,listener,track;
 const phase=label=>{result.phases.push({label,...snapshot(ctx,nav,now)});report(result,label);};
 const session=type=>{try{if(nav.audioSession)nav.audioSession.type=type;}catch(e){result.events.push({sessionError:String(e),ctx:ctx.currentTime});}};
 const waitGraph=async target=>{const deadline=now()+Math.max(10000,(target-ctx.currentTime)*1000+7000);while(ctx.currentTime<target){if(now()>deadline||ctx.state==="closed")throw Error("Audio graph did not advance");await deps.wait(50);}};
 const confirm=async(key,label)=>{phase(label);const yes=await deps.gesture(()=>true,label,true);result.route[key]=yes===true;if(!yes)throw Error("Vehicle playback not confirmed at "+key);};
 const verify=label=>/iphone|ipad|ipod|built[ -]?in|internal microphone/i.test(label||"")&&!/carplay/i.test(label||"");
 try{
 listener=()=>result.events.push({devicechange:now(),ctx:ctx.currentTime});nav.mediaDevices.addEventListener("devicechange",listener);
 session("playback");player=new root.WebAudioPlayer({ctx,el:new Audio(),route:"keepalive",keepaliveLevel:12});
 await player.unlock();await ctx.resume();delay=ctx.createDelay(.5);delay.delayTime.value=0;delay.connect(ctx.destination);player._out=delay;
 const asset=sweepMusicWav(X,ctx.sampleRate);url=URL.createObjectURL(new Blob([asset.bytes],{type:"audio/wav"}));phase("Decoding calibration music");player.src=url;
 const deadline=now()+15000;while(player.readyState<4){if(now()>deadline||player.error)throw Error(player.error||"Music decode timeout");await deps.wait(50);}
 await player.play();const seg=player._segs[0];if(!seg||seg.rate!==1)throw Error("Missing player schedule");
 result.schedule={contextStart:seg.t,sourceOffset:seg.pos,rate:seg.rate,duration:player.duration,format:"generated WAV",keepalive:true,periodSec:asset.period,markerOffsetSec:asset.markerOffset,trainDurationSec:asset.train.durationSec,signal:"sweep400",bursts:asset.train.starts.length};
 timer=setInterval(()=>{if(result.samples.length<2400)result.samples.push(snapshot(ctx,nav,now));},100);
 await waitGraph(seg.t+1.5);phase("Music playing before microphone");
 session("auto");
 let extra={};if(explicit){const devices=(await nav.mediaDevices.enumerateDevices()).filter(d=>d.kind==="audioinput");result.availableInputs=devices.map(d=>d.label||"unnamed");const target=devices.find(d=>d.deviceId&&verify(d.label));if(!target)throw Error("Built-in microphone not exposed. Run automatic mode to grant permission first.");extra={deviceId:{exact:target.deviceId}};result.requestedMicLabel=target.label;}
 const mic=await A.getMic(extra,false);stream=mic.stream;track=stream.getAudioTracks()[0];if(!track)throw Error("No microphone");
 result.microphoneLabel=track.label||"";result.granted=track.getSettings();delete result.granted.deviceId;delete result.granted.groupId;
 result.iphoneMicVerified=verify(result.microphoneLabel);
 if(explicit&&!result.iphoneMicVerified){const devices=await nav.mediaDevices.enumerateDevices();const settings=track.getSettings();result.iphoneMicVerified=devices.some(d=>d.kind==="audioinput"&&d.deviceId&&d.deviceId===settings.deviceId&&verify(d.label));}
 for(const event of ["mute","unmute","ended"])track.addEventListener(event,()=>result.events.push({trackEvent:event,atMs:now(),ctx:ctx.currentTime}));
 if(!result.iphoneMicVerified)throw Error("Selected microphone is not verified built-in iPhone; CarPlay mic run set aside.");
 rec=await A.startRecorder(ctx,stream);result.recorder=rec.kind;
 let monitorAt=null;
 monitorTimer=setInterval(()=>{if(!rec||!rec.chunks.length||result.monitor.length>=240)return;const last=rec.chunks[rec.chunks.length-1],end=last.t+last.d.length/rec.fs;if(monitorAt===null)monitorAt=rec.chunks[0].t;if(end-monitorAt<.8)return;const lo=Math.max(monitorAt,end-1.1),chunks=rec.chunks.filter(q=>q.t+q.d.length/rec.fs>lo&&q.t<end);if(chunks.length){const a=A.assemble({chunks,fs:rec.fs});result.monitor.push({atMs:now(),gaps:a.gaps,overlaps:a.overlaps,...sweepEnergy(a,lo,end)});}monitorAt=end;},1000);
 await waitGraph(ctx.currentTime+.6);
 await confirm("beforeCapture","Confirm music is coming from VEHICLE speakers");
 const steps=[["normal",0,"Car stereo at comfortable volume — tap when ready"],["muted",0,"Turn CAR stereo to silence — tap when ready"],["restored",0,"Restore original car volume — tap when ready"],["plus100",100,"Keep volume unchanged — tap for +100 ms"],["return",0,"Keep volume unchanged — tap to remove +100 ms"]];
 const fs=ctx.sampleRate;
 for(const [name,ms,label] of steps){
 if(name==="restored"){await confirm("afterRestore","Restore original volume; confirm music is audible from VEHICLE speakers");}
 else {phase(label);await deps.gesture(()=>true,label);}
 if(ctx.state!=="running"||track.readyState!=="live"||track.muted||player._segs[0]!==seg||player.paused||player._rate!==1)throw Error("Audio or microphone schedule interrupted");
 delay.delayTime.setValueAtTime(ms/1000,ctx.currentTime);
 const first=seg.t+asset.markerOffset-seg.pos,cycle=Math.max(0,Math.ceil((ctx.currentTime+.85-first)/asset.period)),t=first+cycle*asset.period,from=t-.25,to=t+asset.train.durationSec+2.5;
 if(to-seg.t+seg.pos>player.duration-1)throw Error("Calibration track ran out; rerun and tap prompts promptly");
 phase("Recording "+name+" — keep stereo setting unchanged");await waitGraph(to+.45);await deps.wait(250);
 const chunks=rec.chunks.filter(q=>q.t+q.d.length/fs>=from-.15&&q.t<=to+.15),cap=A.assemble({chunks,fs});
 const stage={name,insertedDelayMs:ms,referenceCtx:t,cycle,captureStartCtx:cap.t0,captureEndCtx:to,gaps:cap.gaps,maxGapMs:cap.maxGapMs,overlaps:cap.overlaps,...sweepStage(cap,t,asset.train,X),output:snapshot(ctx,nav,now)};
 result.stages.push(stage);rec.chunks=rec.chunks.filter(q=>q.t>=to);phase(name+" captured");
 }
 await confirm("afterCapture","Confirm music stayed on VEHICLE speakers throughout recording");
 clearInterval(monitorTimer);rec.stop();rec=null;A.stopMicStream(stream);stream=null;session("playback");
 await waitGraph(ctx.currentTime+2);await confirm("afterMicClose","Microphone closed — confirm music is still on VEHICLE speakers");
 result.controls=sweepControls(result.stages,result.events,result.route,result.iphoneMicVerified,asset.period);result.relativeControlPassed=result.controls.passed;
 result.status=result.relativeControlPassed?"Relative delay controls passed; no absolute latency or offset":"Inconclusive; no timing changed";
 }catch(e){result.error=String(e);result.status="Inconclusive; no timing changed";}
 finally{clearInterval(monitorTimer);if(rec)try{rec.stop();}catch(_){}A.stopMicStream(stream);session("playback");if(player)try{player.release();}catch(_){}if(delay)try{delay.disconnect();}catch(_){}if(url)URL.revokeObjectURL(url);if(listener)nav.mediaDevices.removeEventListener("devicechange",listener);clearInterval(timer);try{if(ctx.state!=="closed")await ctx.close();}catch(_){}phase("Finished — no timing changed");}
 return result;
}
function captureWav(samples,fs,gain=1,float=true){
 const stride=float?4:2,header=float?56:44,n=samples.length,ab=new ArrayBuffer(header+n*stride),v=new DataView(ab);
 const str=(p,s)=>{for(let i=0;i<s.length;i++)v.setUint8(p+i,s.charCodeAt(i));};
 str(0,"RIFF");v.setUint32(4,ab.byteLength-8,true);str(8,"WAVE");str(12,"fmt ");v.setUint32(16,16,true);v.setUint16(20,float?3:1,true);v.setUint16(22,1,true);v.setUint32(24,fs,true);v.setUint32(28,fs*stride,true);v.setUint16(32,stride,true);v.setUint16(34,stride*8,true);
 if(float){str(36,"fact");v.setUint32(40,4,true);v.setUint32(44,n,true);}
 str(header-8,"data");v.setUint32(header-4,n*stride,true);
 for(let i=0;i<n;i++){const x=samples[i]*gain;if(float)v.setFloat32(header+i*stride,x,true);else v.setInt16(header+i*stride,Math.round(Math.max(-1,Math.min(1,x))*32767),true);}
 return ab;
}
function rawCaptureExports(cap,stages){
 if(!cap.samples.length)throw Error("No microphone samples captured");
 let peak=0,sum=0;for(const x of cap.samples){if(!Number.isFinite(x))throw Error("Nonfinite microphone sample");peak=Math.max(peak,Math.abs(x));sum+=x*x;}
 const gain=peak>0?.9/peak:1;
 const stats=stages.map(s=>{const a=Math.round((s.startCtx-cap.t0)*cap.fs),b=Math.round((s.endCtx-cap.t0)*cap.fs);const complete=a>=0&&b<=cap.samples.length&&b>a;const i0=Math.max(0,a),i1=Math.min(cap.samples.length,b);return {...s,startSample:a,endSampleExclusive:b,startSec:a/cap.fs,endSec:b/cap.fs,coverage:complete,energy:complete?sweepEnergy(cap,s.startCtx,s.endCtx):null};});
 return {original:captureWav(cap.samples,cap.fs),listening:captureWav(cap.samples,cap.fs,gain,false),stages:stats,meta:{sampleRate:cap.fs,samples:cap.samples.length,durationSec:cap.samples.length/cap.fs,firstSampleCtx:cap.t0,lastSampleEndCtx:cap.t0+cap.samples.length/cap.fs,peak,rms:Math.sqrt(sum/cap.samples.length),listeningGain:gain,listeningGainDb:20*Math.log10(gain),gaps:cap.gaps,maxGapMs:cap.maxGapMs,gapMs:cap.gapMs,overlaps:cap.overlaps,maxOverlapMs:cap.maxOverlapMs,originalFormat:"mono IEEE float32 WAV, unscaled recorder samples; assembled gaps are zero-filled and overlaps trimmed",listeningFormat:"mono PCM16 WAV, one fixed gain for entire recording"}};
}
async function runRawCapture(deps,report){
 const {ctx,nav,now,A}=deps,result={mode:"carplay-raw-wav",build:"0.6.97",applied:false,absoluteLatencyMs:null,relativeControlPassed:false,options:deps.options,phases:[],events:[],stages:[],samples:[],route:{},notes:"Continuous local-only microphone capture with original 0.6.86 playback and default mic initialization. No sweeps, no microphone switching, no offset. Graph time is not hardware capture time.",energyBandsHz:["<320","320–650","650–1200","1200–2200","2200–3600",">3600"]};
 let player,stream,track,rec,delay,url,timer,listener,reference,seg,recordingStart,exported=false,closedMic=false;
 const phase=label=>{result.phases.push({label,...snapshot(ctx,nav,now)});report(result,label);};
 const session=type=>{try{if(nav.audioSession)nav.audioSession.type=type;}catch(e){result.events.push({sessionError:String(e),ctx:ctx.currentTime});}};
 const waitGraph=async target=>{const deadline=now()+Math.max(10000,(target-ctx.currentTime)*1000+7000);while(ctx.currentTime<target){if(now()>deadline||ctx.state==="closed")throw Error("Audio graph did not advance");await deps.wait(50);}};
 const confirm=async(key,label)=>{phase(label);const yes=await deps.gesture(()=>true,label,true);result.route[key]=yes===true;if(!yes)throw Error("Vehicle output not confirmed: "+key);};
 const verify=()=>{if(ctx.state!=="running"||!track||track.readyState!=="live"||track.muted||player._segs[0]!==seg||player.paused||player._rate!==1)throw Error("Audio or microphone schedule interrupted");if(ctx.currentTime-recordingStart>175)throw Error("Recording time limit reached");};
 const save=()=>{
 if(exported||!rec||!rec.chunks.length)return;
 const cap=A.assemble(rec),e=rawCaptureExports(cap,result.stages);result.stages=e.stages;result.capture=e.meta;
 const muted=result.stages.find(s=>s.name==="muted"),normal=result.stages.find(s=>s.name==="normal"),restored=result.stages.find(s=>s.name==="restored");
 const db=(s,m)=>s&&m&&s.energy&&m.energy?20*Math.log10(Math.max(1e-12,s.energy.rms)/Math.max(1e-12,m.energy.rms)):null;
 result.volumeComparison={normalVsMutedDb:db(normal,muted),restoredVsMutedDb:db(restored,muted)};
 const prefix="xlisten-"+result.microphoneFileTag;
 const files=[{name:prefix+"-mic-original-f32.wav",bytes:e.original},{name:prefix+"-mic-listening.wav",bytes:e.listening}];
 if(reference)files.push({name:prefix+"-playback-reference.wav",bytes:reference});
 result.files=files.map(x=>({name:x.name,bytes:x.bytes.byteLength}));deps.exportAudio(files);exported=true;
 };
 try{
 listener=()=>result.events.push({devicechange:now(),ctx:ctx.currentTime});nav.mediaDevices.addEventListener("devicechange",listener);
 // Preserve the 0.6.86 playback/microphone initialization order and keepalive.
 session("playback");player=new root.WebAudioPlayer({ctx,el:new Audio(),route:"keepalive",keepaliveLevel:12});
 await player.unlock();await ctx.resume();delay=ctx.createDelay(.5);delay.delayTime.value=0;delay.connect(ctx.destination);player._out=delay;
 // Same deterministic music generator, extended only to allow the interactive prompts.
 reference=musicWav(210);url=URL.createObjectURL(new Blob([reference],{type:"audio/wav"}));phase("Decoding calibration music");player.src=url;
 const deadline=now()+15000;while(player.readyState<4){if(now()>deadline||player.error)throw Error(player.error||"Music decode timeout");await deps.wait(50);}
 await player.play();seg=player._segs[0];if(!seg||seg.rate!==1)throw Error("Missing player schedule");
 result.schedule={contextStart:seg.t,sourceOffset:seg.pos,rate:seg.rate,duration:player.duration,format:"generated WAV",referenceSampleRate:16000,keepalive:true,insertedDelayMs:0};
 timer=setInterval(()=>{if(result.samples.length<2100)result.samples.push(snapshot(ctx,nav,now));},100);
 await waitGraph(seg.t+1.5);phase("Music playing before microphone");
 session("auto");const mic=await A.getMic({},false);stream=mic.stream;track=stream.getAudioTracks()[0];if(!track)throw Error("No microphone");
 result.microphoneLabel=track.label||"";result.granted=track.getSettings();delete result.granted.deviceId;delete result.granted.groupId;
 result.iphoneMicVerified=/iphone|ipad|ipod|built[ -]?in|internal microphone/i.test(track.label||"")&&!/carplay/i.test(track.label||"");
 for(const event of ["mute","unmute","ended"])track.addEventListener(event,()=>result.events.push({trackEvent:event,atMs:now(),ctx:ctx.currentTime}));
 // Diagnostic only: accept the system-selected input, without forcing a route.
 result.microphoneFileTag=(result.microphoneLabel||"unknown-mic").toLowerCase().replace(/[^a-z0-9]+/g,"-").replace(/^-+|-+$/g,"").slice(0,48)||"unknown-mic";
 phase("Safari selected: "+(result.microphoneLabel||"unnamed microphone"));
 rec=await A.startRecorder(ctx,stream);recordingStart=ctx.currentTime;result.recorder=rec.kind;
 await waitGraph(ctx.currentTime+.6);
 await confirm("beforeCapture","Mic: "+(result.microphoneLabel||"unnamed")+" — confirm vehicle speakers are playing; engine and blower off if possible");
 const stage=async(name,seconds,label,say)=>{
 verify();const startCtx=ctx.currentTime+.5,endCtx=startCtx+seconds;if(endCtx-seg.t+seg.pos>player.duration-5)throw Error("Calibration track ran out");
 phase("Get ready — "+label);await waitGraph(startCtx);phase(say||("Recording "+label+" — stay quiet"));
 await waitGraph(endCtx);result.stages.push({name,startCtx,endCtx,sourceStartSec:seg.pos+startCtx-seg.t,sourceEndSec:seg.pos+endCtx-seg.t});phase(name+" captured");verify();
 };
 await stage("voice_before",5,"first voice cue","Say 'Microphone test one' now");
 phase("Set a comfortable car volume — tap when ready");await deps.gesture(()=>true,"Normal volume — ready");
 await stage("normal",10,"normal volume");
 phase("Turn CAR stereo down to silence — tap when ready");await deps.gesture(()=>true,"Stereo silent — ready");
 await stage("muted",10,"muted");
 await confirm("afterRestore","Restore original volume; confirm music is audible from VEHICLE speakers");
 await stage("restored",10,"restored volume");
 await stage("voice_after",5,"second voice cue","Say 'Microphone test two' now");
 await confirm("afterCapture","Confirm vehicle stayed powered and music stayed on VEHICLE speakers");
 // Collect all complete worklet blocks through the final cue; no pruning or restarts.
 await waitGraph(ctx.currentTime+.25);await deps.wait(150);
 rec.stop();A.stopMicStream(stream);stream=null;closedMic=true;session("playback");
 // Allow queued messages from the final complete blocks to arrive.
 await deps.wait(150);save();rec=null;
 await waitGraph(ctx.currentTime+3);await confirm("afterMicClose","Microphone closed — confirm music is still on VEHICLE speakers");
 const intact=result.capture.gaps===0&&result.capture.overlaps===0&&result.stages.length===5&&result.stages.every(s=>s.coverage)&&!result.events.some(e=>Number.isFinite(e.ctx)&&e.ctx>=recordingStart&&e.ctx<result.stages[4].endCtx);
 result.recordingIntegrityPassed=intact;result.status=intact?"Recording exported locally — inspect audio; no timing measured":"Recording exported with integrity warnings; no timing measured";
 }catch(e){result.error=String(e);result.status="Incomplete diagnostic; no timing measured";}
 finally{
 if(rec){try{rec.stop();}catch(_){}}
 if(!closedMic)A.stopMicStream(stream);session("playback");
 if(rec&&!exported)try{await deps.wait(150);save();result.status="Partial recording available — inspect warnings; no timing measured";}catch(e){result.exportError=String(e);}
 if(player)try{player.release();}catch(_){}if(delay)try{delay.disconnect();}catch(_){}if(url)URL.revokeObjectURL(url);if(listener)nav.mediaDevices.removeEventListener("devicechange",listener);clearInterval(timer);try{if(ctx.state!=="closed")await ctx.close();}catch(_){}phase(result.status);
 }
 return result;
}
const api={snapshot,timestampSummary,workerProbe,run,runMusic,musicMatch,musicWav,sweepMusicWav,sweepEnergy,sweepStage,sweepControls,captureWav,rawCaptureExports};if(typeof module!=="undefined"&&module.exports)module.exports=api;else root.XLSafariProbe=api;
})(typeof self!=="undefined"?self:this);
