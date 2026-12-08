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
 const floor=med(bins.map(b=>b.e)),peak=Math.max(...bins.map(b=>b.e)),threshold=Math.max(floor*6,peak*.18,1e-5);
 const candidates=bins.filter((b,i)=>i>0&&i<bins.length-1&&b.e>=threshold&&b.e>=bins[i-1].e&&b.e>=bins[i+1].e);
 if(!candidates.length)return {ok:false,reason:"No distinct tap",peak,floor};
 const strongest=candidates.reduce((x,y)=>x.e>y.e?x:y);
 if(candidates.some(b=>Math.abs(b.i-strongest.i)>fs*.035&&b.e>=peak*.45))return {ok:false,reason:"Ambiguous tap",peak,floor};
 const first=candidates.find(b=>Math.abs(b.i-strongest.i)<=fs*.035);
 return {ok:true,lagMs:(a.t0+first.i/fs-at)*1000,peak,floor,strongestLagMs:(a.t0+strongest.i/fs-at)*1000,candidatePeaks:candidates.map(b=>({lagMs:(a.t0+b.i/fs-at)*1000,relative:b.e/peak}))};
}
function mapEvent(samples,ms){
 // Map the DOM monotonic clock onto the running graph using bracketing reads.
 const i=samples.findIndex(s=>s.wall>=ms);if(i<=0)return null;
 const a=samples[i-1],b=samples[i],dt=b.wall-a.wall;
 if(dt<=0||dt>250||Math.abs((b.ctx-a.ctx)*1000-dt)>25)return null;
 return a.ctx+(b.ctx-a.ctx)*(ms-a.wall)/dt;
}
function clockFit(samples,ms){
 const local=samples.filter(s=>Math.abs(s.wall-ms)<=250&&s.readSpanMs<=4);
 if(local.length<5)return null;
 const offsets=local.map(s=>s.ctx*1000-s.wall),offset=med(offsets);
 return {ctx:(ms+offset)/1000,n:local.length,offsetMs:offset,spreadMs:Math.max(...offsets)-Math.min(...offsets),madMs:med(offsets.map(v=>Math.abs(v-offset)))};
}
async function run({ctx,nav,A,X,report,pad,spoken=false}){
 const R={mode:"tap-calibration",status:"not measurable",protocol:"interleaved quiet taps and sweep-only A/B/A; scheduled +100 ms control",applied:false,absoluteLatencyMs:null,notes:"Candidate includes unknown physical touch-to-DOM delay and acoustic travel differences. No offset applied.",events:[],taps:[],chirps:[],phases:[]};
 const count=spoken?5:3;R.tapMode=spoken?"spoken TAP with simultaneous touch":"physical tap";
 let stream,track,rec,source,timer,loadTimer,oldSession,stage="",tapHandler,prev,baseline,active=false;
 const clocks=[],taps=[],schedules=[],listeners=[];
 const say=s=>report(R,s);
 const watch=(obj,event,fn)=>{obj.addEventListener(event,fn);listeners.push(()=>obj.removeEventListener(event,fn));};
 const sample=()=>{const w0=performance.now(),c=ctx.currentTime,w1=performance.now(),wall=(w0+w1)/2,settings=track?.getSettings()||{},state={wall,ctx:c,readSpanMs:w1-w0,rate:settings.sampleRate,label:track?.label,session:nav.audioSession?.type,output:Number.isFinite(ctx.outputLatency)?ctx.outputLatency*1000:null};clocks.push(state);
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
  active=true;timer=setInterval(sample,10);
  for(const e of ["mute","unmute","ended"])watch(track,e,()=>R.events.push({type:e,at:ctx.currentTime}));
  watch(nav.mediaDevices,"devicechange",()=>R.events.push({type:"devicechange",at:ctx.currentTime}));
  watch(ctx,"statechange",()=>R.events.push({type:ctx.state,at:ctx.currentTime}));
  watch(document,"visibilitychange",()=>{if(document.hidden)R.events.push({type:"page hidden",at:ctx.currentTime});});
  tapHandler=e=>{e.preventDefault();if(!e.isTrusted||!stage||e.touches.length!==1)return;
   const now=performance.now(),ms=e.timeStamp>1e12?e.timeStamp-performance.timeOrigin:e.timeStamp;
   if(!Number.isFinite(ms)||Math.abs(now-ms)>500)return;
   if(taps.length&&ms-taps[taps.length-1].ms<900)return;
   if(taps.filter(t=>t.stage===stage).length>=count)return;
   const handlerSample=sample();taps.push({stage,ms,handlerLagMs:now-ms,handlerCtx:handlerSample.ctx,handlerWall:handlerSample.wall});pad.textContent=stage+": "+taps.filter(t=>t.stage===stage).length+"/"+count+(spoken?" — say TAP and touch together":" — tap lightly again");
  };
  pad.addEventListener("touchstart",tapHandler,{passive:false});
  async function tapPhase(name){
   stage=name;pad.hidden=false;pad.textContent=spoken?"Say TAP while touching here, 5 times, about 1 second apart":"Tap here lightly 3 times, about 1 second apart";say(name+(spoken?": say TAP and touch simultaneously":": three light fingernail taps on the glass"));
   const end=performance.now()+20000;
   while(taps.filter(t=>t.stage===name).length<count&&performance.now()<end)await wait(100);
   if(loadTimer){clearInterval(loadTimer);loadTimer=null;}stage="";pad.hidden=true;await wait(1000);
  }
  // Each signal gets a separate, irregularly spaced five-burst train.
  // Avoid a DelayNode on the normal path; software control is an explicit scheduled offset.
  const trains=["sweep400"].map(name=>X.makeSignal(name,ctx.sampleRate,{bursts:5,leadSec:.35,tailSec:.2,gaps:[.19,.31,.23,.41],amp:.8}));
  async function chirp(name,extra){
   for(const train of trains){
    say(name+" / "+train.name+": listen (do not tap)");const start=ctx.currentTime+.5;
    const buffer=ctx.createBuffer(1,train.samples.length,ctx.sampleRate);buffer.copyToChannel(train.samples,0);
    source=ctx.createBufferSource();source.buffer=buffer;const gain=ctx.createGain();gain.gain.value=.4;source.connect(gain);gain.connect(ctx.destination);
    schedules.push({name,start,extra,train});source.start(start+extra);
    await wait((train.durationSec+extra+1.65)*1000);source.disconnect();gain.disconnect();source=null;
   }
  }
  await tapPhase("before");await chirp("normal",0);await tapPhase("middle");await chirp("plus100",.1);await chirp("normal-repeat",0);await tapPhase("after");
  active=false;clearInterval(timer);timer=null;R.captureEnd=sample();rec.stop();
  const first=baseline.ctx-.2;const chunks=rec.chunks.filter(c=>c.t+c.d.length/rec.fs>=first);
  const a=A.assemble({fs:rec.fs,chunks});rec=null;R.recording={gaps:a.gaps,overlaps:a.overlaps,maxGapMs:a.maxGapMs};
  R.taps=taps.map(t=>{const bracket=mapEvent(clocks,t.ms),fit=clockFit(clocks,t.ms),at=fit?.ctx??null;
   const handlerMapped=t.handlerCtx-(t.handlerWall-t.ms)/1000;
   const mapping={bracketCtx:bracket,fit,handlerMappedCtx:handlerMapped,bracketDifferenceMs:bracket!==null&&at!==null?(bracket-at)*1000:null,handlerDifferenceMs:at!==null?(handlerMapped-at)*1000:null};
   return {stage:t.stage,handlerLagMs:t.handlerLagMs,graphTime:at,mapping,...(at===null||fit.madMs>5||fit.spreadMs>30?{ok:false,reason:"Clock mapping unstable"}:detectTap(a,at))};
  });
  const hits=schedules.map(s=>{const from=Math.max(0,Math.floor((s.start-a.t0-.1)*a.fs)),to=Math.min(a.samples.length,Math.ceil((s.start-a.t0+s.train.durationSec+1.8)*a.fs)),origin=a.t0+from/a.fs;
   const h=X.locateTrain(a.samples.subarray(from,to),a.fs,s.train,{searchLo:Math.max(0,Math.floor((s.start-origin)*a.fs)),searchHi:Math.ceil((s.start-origin+1.5)*a.fs)});
   const loopMs=h.ok?(origin+h.lagSamples/a.fs-s.start)*1000:null;
   return {name:s.name,signal:s.train.name,loopMs,ok:h.ok&&h.nBursts===5&&h.snrDb>=8&&h.spreadMs<=4&&Number.isFinite(h.skewPpm)&&Math.abs(h.skewPpm)<=400&&h.bursts.every(b=>b.z>=10&&Math.abs(b.residMs)<=5),n:h.nBursts,snr:h.snrDb,spreadMs:h.spreadMs,skewPpm:h.skewPpm,reasons:h.reasons,bursts:h.bursts};
  });
  R.chirps=["normal","plus100","normal-repeat"].map(name=>{const h=hits.filter(x=>x.name===name);return {name,hits:h,loopMs:h.length===1&&h[0].ok?h[0].loopMs:null};});
  const groups=Object.fromEntries(["before","middle","after"].map(name=>[name,stats(R.taps.filter(t=>t.ok&&t.stage===name).map(t=>t.lagMs))])),loops=R.chirps.map(c=>c.loopMs);
  const tapMedians=Object.values(groups).map(g=>g.median),allTapsValid=Object.values(groups).every(g=>g.n>=2&&g.spread<=15);
  const raw=R.chirps.map(c=>c.hits[0]?.loopMs??null);
  R.controls={tapGroups:groups,tapDriftMs:allTapsValid?Math.max(...tapMedians)-Math.min(...tapMedians):null,softwareDelayMs:loops.every(Number.isFinite)?loops[1]-(loops[0]+loops[2])/2:null,repeatDifferenceMs:Number.isFinite(loops[0])&&Number.isFinite(loops[2])?loops[2]-loops[0]:null,rawSweepLoopMs:raw,rawUnderlyingMs:raw.map((v,i)=>Number.isFinite(v)?v-(i===1?100:0):null)};
  R.diagnosticCandidatesMs=raw.map((v,i)=>Number.isFinite(v)&&Number.isFinite(tapMedians[i])?v-(i===1?100:0)-tapMedians[i]:null);
  if(R.events.length||a.gaps||a.overlaps||!allTapsValid||R.controls.tapDriftMs>15||!loops.every(Number.isFinite)||Math.abs(R.controls.softwareDelayMs-100)>10||Math.abs(R.controls.repeatDifferenceMs)>10){R.reason="Capture, touch matching, clock or A/B/A control check failed";return R;}
  if(spoken){R.status="speech diagnostic only";R.reason="Unknown speech-to-touch timing; no playback estimate validated.";return R;}
  R.biasedPlaybackCandidateMs=med(R.diagnosticCandidatesMs);R.status="candidate only — unknown touch timing bias";R.reason="Not an absolute measurement; normal playback route still unverified.";
 }catch(e){R.reason=String(e);}
 finally{active=false;if(timer)clearInterval(timer);if(loadTimer)clearInterval(loadTimer);if(tapHandler)pad.removeEventListener("touchstart",tapHandler);pad.hidden=true;listeners.forEach(f=>f());if(source)try{source.stop();source.disconnect();}catch(_){}if(rec)try{rec.stop();}catch(_){}A.stopMicStream(stream);if(nav.audioSession&&oldSession!==undefined)try{nav.audioSession.type=oldSession;}catch(_){}try{await ctx.close();}catch(_){}say(R.status+" — "+(R.reason||"finished"));}
 return R;
}
const api={detectTap,mapEvent,clockFit,stats,run};if(typeof module!=="undefined"&&module.exports)module.exports=api;else root.XLSafariTap=api;
})(typeof self!=="undefined"?self:this);
