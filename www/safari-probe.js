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
 if(mode==="carplay-music")return runMusic(deps,report);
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
const api={snapshot,timestampSummary,workerProbe,run,runMusic,musicMatch,musicWav};if(typeof module!=="undefined"&&module.exports)module.exports=api;else root.XLSafariProbe=api;
})(typeof self!=="undefined"?self:this);
