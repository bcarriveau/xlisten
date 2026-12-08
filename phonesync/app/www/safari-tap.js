/* Touch/acoustic timing experiment: diagnostic only, not an absolute latency measurement. */
(function(root){
"use strict";
const wait=ms=>new Promise(r=>setTimeout(r,ms));
const med=a=>{const s=a.slice().sort((x,y)=>x-y),n=s.length;return n?(s[(n-1)>>1]+s[n>>1])/2:null;};
function stats(a){return {n:a.length,median:med(a),spread:a.length?Math.max(...a)-Math.min(...a):null,mad:a.length?med(a.map(x=>Math.abs(x-med(a)))):null};}
function detectTap(a,at){
 // Search both sides of the DOM event: touch dispatch can occur after acoustic capture.
 const fs=a.fs,step=Math.max(1,Math.round(fs*.002)),lo=Math.max(0,Math.floor((at-a.t0-.15)*fs)),hi=Math.min(a.samples.length,Math.floor((at-a.t0+.65)*fs));
 const bins=[];let prev=a.samples[Math.max(0,lo-1)]||0;
 for(let i=lo;i+step<=hi;i+=step){let e=0;for(let j=i;j<i+step;j++){const x=a.samples[j],d=x-prev;prev=x;e+=d*d;}bins.push({i,e:Math.sqrt(e/step)});}
 if(bins.length<20)return {ok:false,reason:"Tap window incomplete"};
 const floor=med(bins.map(b=>b.e)),peak=Math.max(...bins.map(b=>b.e)),threshold=Math.max(floor*8,peak*.18,1e-5);
 const candidates=bins.filter((b,i)=>i>0&&i<bins.length-1&&b.e>=threshold&&b.e>=bins[i-1].e&&b.e>=bins[i+1].e);
 if(!candidates.length)return {ok:false,reason:"No distinct tap",peak,floor};
 const strongest=candidates.reduce((x,y)=>x.e>y.e?x:y);
 if(candidates.some(b=>Math.abs(b.i-strongest.i)>fs*.035&&b.e>=peak*.45))return {ok:false,reason:"Ambiguous tap",peak,floor};
 const first=candidates.find(b=>Math.abs(b.i-strongest.i)<=fs*.035);
 return {ok:true,lagMs:(a.t0+first.i/fs-at)*1000,peak,floor};
}
function mapEvent(samples,ms){
 // Map the DOM monotonic clock onto the running graph using bracketing reads.
 const i=samples.findIndex(s=>s.wall>=ms);if(i<=0)return null;
 const a=samples[i-1],b=samples[i],dt=b.wall-a.wall;
 if(dt<=0||dt>250||Math.abs((b.ctx-a.ctx)*1000-dt)>25)return null;
 return a.ctx+(b.ctx-a.ctx)*(ms-a.wall)/dt;
}
async function run({ctx,nav,A,X,report,pad}){
 const R={mode:"tap-calibration",status:"not measurable",applied:false,absoluteLatencyMs:null,notes:"Candidate includes unknown physical touch-to-DOM delay and acoustic travel differences. No offset applied.",events:[],taps:[],chirps:[],phases:[]};
 let stream,track,rec,source,timer,loadTimer,oldSession,stage="",tapHandler,prev,baseline,active=false;
 const clocks=[],taps=[],schedules=[],listeners=[];
 const say=s=>report(R,s);
 const watch=(obj,event,fn)=>{obj.addEventListener(event,fn);listeners.push(()=>obj.removeEventListener(event,fn));};
 const sample=()=>{const wall=performance.now(),c=ctx.currentTime,settings=track?.getSettings()||{},state={wall,ctx:c,rate:settings.sampleRate,label:track?.label,session:nav.audioSession?.type,output:Number.isFinite(ctx.outputLatency)?ctx.outputLatency*1000:null};clocks.push(state);
 if(active&&prev&&Math.abs(wall-prev.wall-(c-prev.ctx)*1000)>100)R.events.push({type:"clock discontinuity",at:c});
 if(active&&baseline&&(state.rate!==baseline.rate||state.label!==baseline.label||state.session!==baseline.session))R.events.push({type:"capture configuration changed",at:c,rate:state.rate,label:state.label});
 prev=state;return state;};
 try{
  oldSession=nav.audioSession?.type;if(nav.audioSession)nav.audioSession.type="playback";
  await ctx.resume();R.before=sample();
  if(nav.audioSession)nav.audioSession.type="auto";
  const m=await A.getMic({},false);stream=m.stream;track=stream.getAudioTracks()[0];if(!track)throw Error("No microphone");
  await wait(1000);rec=await A.startRecorder(ctx,stream);if(rec.kind!=="worklet")throw Error("AudioWorklet recording required");
  await wait(800);baseline=sample();R.capture=baseline;R.echoCancellation=track.getSettings().echoCancellation;
  active=true;timer=setInterval(sample,25);
  for(const e of ["mute","unmute","ended"])watch(track,e,()=>R.events.push({type:e,at:ctx.currentTime}));
  watch(nav.mediaDevices,"devicechange",()=>R.events.push({type:"devicechange",at:ctx.currentTime}));
  watch(ctx,"statechange",()=>R.events.push({type:ctx.state,at:ctx.currentTime}));
  watch(document,"visibilitychange",()=>{if(document.hidden)R.events.push({type:"page hidden",at:ctx.currentTime});});
  tapHandler=e=>{e.preventDefault();if(!e.isTrusted||!stage||e.touches.length!==1)return;
   const now=performance.now(),ms=e.timeStamp>1e12?e.timeStamp-performance.timeOrigin:e.timeStamp;
   if(!Number.isFinite(ms)||Math.abs(now-ms)>500)return;
   if(taps.length&&ms-taps[taps.length-1].ms<900)return;
   if(taps.filter(t=>t.stage===stage).length>=4)return;
   taps.push({stage,ms,handlerLagMs:now-ms});pad.textContent=stage+": "+taps.filter(t=>t.stage===stage).length+"/4 — tap lightly again";
  };
  pad.addEventListener("touchstart",tapHandler,{passive:false});
  async function tapPhase(name,load){
   stage=name;pad.hidden=false;pad.textContent="Tap here lightly 4 times, about 1 second apart";say(name+": four light fingernail taps on the glass");
   if(load)loadTimer=setInterval(()=>{const end=performance.now()+18;while(performance.now()<end){}},60);
   const end=performance.now()+20000;
   while(taps.filter(t=>t.stage===name).length<4&&performance.now()<end)await wait(100);
   if(loadTimer){clearInterval(loadTimer);loadTimer=null;}stage="";pad.hidden=true;await wait(1000);
  }
  const train=X.makeQuickTrain(ctx.sampleRate),buffer=ctx.createBuffer(1,train.samples.length,ctx.sampleRate);buffer.copyToChannel(train.samples,0);
  async function chirp(name,extra){
   say(name+": listen for chirps (do not tap)");const start=ctx.currentTime+.35;
   source=ctx.createBufferSource();source.buffer=buffer;const gain=ctx.createGain();gain.gain.value=.4;source.connect(gain);
   const delay=ctx.createDelay(1);delay.delayTime.value=extra;gain.connect(delay);delay.connect(ctx.destination);schedules.push({name,start,extra,train});
   source.start(start);await wait((train.durationSec+1.9)*1000);source.disconnect();gain.disconnect();delay.disconnect();source=null;
  }
  await tapPhase("quiet",false);await chirp("normal",0);await chirp("plus100",.1);await tapPhase("loaded",true);await chirp("normal-repeat",0);
  active=false;clearInterval(timer);timer=null;R.captureEnd=sample();rec.stop();
  const first=baseline.ctx-.2;const chunks=rec.chunks.filter(c=>c.t+c.d.length/rec.fs>=first);
  const a=A.assemble({fs:rec.fs,chunks});rec=null;R.recording={gaps:a.gaps,overlaps:a.overlaps,maxGapMs:a.maxGapMs};
  R.taps=taps.map(t=>{const at=mapEvent(clocks,t.ms);return {stage:t.stage,handlerLagMs:t.handlerLagMs,graphTime:at,...(at===null?{ok:false,reason:"Clock mapping unavailable"}:detectTap(a,at))};});
  R.chirps=schedules.map(s=>{const from=Math.max(0,Math.floor((s.start-a.t0-.05)*a.fs)),to=Math.min(a.samples.length,Math.ceil((s.start-a.t0+s.train.durationSec+1.4)*a.fs)),origin=a.t0+from/a.fs;
   const hits=s.train.templates.map(t=>{const h=X.locateTrain(a.samples.subarray(from,to),a.fs,t);const loopMs=h.ok?(origin+h.lagSamples/a.fs-s.start)*1000:null;return {signal:t.name,loopMs,ok:h.ok&&h.nBursts>=4&&h.snrDb>=8&&h.spreadMs<=4&&h.bursts.every(b=>b.z>=10&&Math.abs(b.residMs)<=5),n:h.nBursts,snr:h.snrDb,reasons:h.reasons};});
   return {name:s.name,hits,loopMs:hits.every(h=>h.ok)&&Math.abs(hits[0].loopMs-hits[1].loopMs)<=8?med(hits.map(h=>h.loopMs)):null};});
  const quiet=stats(R.taps.filter(t=>t.ok&&t.stage==="quiet").map(t=>t.lagMs)),loaded=stats(R.taps.filter(t=>t.ok&&t.stage==="loaded").map(t=>t.lagMs)),loops=R.chirps.map(c=>c.loopMs);
  R.controls={quiet,loaded,loadShiftMs:quiet.n&&loaded.n?loaded.median-quiet.median:null,softwareDelayMs:loops.slice(0,2).every(Number.isFinite)?loops[1]-loops[0]:null,repeatDifferenceMs:Number.isFinite(loops[0])&&Number.isFinite(loops[2])?loops[2]-loops[0]:null};
  if(R.events.length||a.gaps||a.overlaps||quiet.n<3||loaded.n<3||quiet.spread>20||loaded.spread>20||Math.abs(R.controls.loadShiftMs)>10||!loops.every(Number.isFinite)||Math.abs(R.controls.softwareDelayMs-100)>10||Math.abs(R.controls.repeatDifferenceMs)>10){R.reason="Capture, touch matching, clock or control check failed";return R;}
  R.biasedPlaybackCandidateMs=med([loops[0],loops[2]])-quiet.median;R.status="candidate only — unknown touch timing bias";R.reason="Not an absolute measurement; normal playback route still unverified.";
 }catch(e){R.reason=String(e);}
 finally{active=false;if(timer)clearInterval(timer);if(loadTimer)clearInterval(loadTimer);if(tapHandler)pad.removeEventListener("touchstart",tapHandler);pad.hidden=true;listeners.forEach(f=>f());if(source)try{source.stop();source.disconnect();}catch(_){}if(rec)try{rec.stop();}catch(_){}A.stopMicStream(stream);if(nav.audioSession&&oldSession!==undefined)try{nav.audioSession.type=oldSession;}catch(_){}try{await ctx.close();}catch(_){}say(R.status+" — "+(R.reason||"finished"));}
 return R;
}
const api={detectTap,mapEvent,stats,run};if(typeof module!=="undefined"&&module.exports)module.exports=api;else root.XLSafariTap=api;
})(typeof self!=="undefined"?self:this);
