/* Differential sink experiment. Diagnostic only: never applies an offset. */
(function(root){
"use strict";
const wait=ms=>new Promise(r=>setTimeout(r,ms));
const median=a=>{const s=a.slice().sort((x,y)=>x-y);return s.length%2?s[s.length>>1]:(s[s.length/2-1]+s[s.length/2])/2;};
function chooseSinks(devices){
 const seen=new Set(),outs=devices.filter(d=>d.kind==="audiooutput"&&d.deviceId&&d.deviceId!=="default"&&d.deviceId!=="communications"&&!seen.has(d.deviceId)&&seen.add(d.deviceId));
 // iOS exposes the loudspeaker as "Speaker" and the earpiece as "Receiver".
 const receiver=d=>/^(receiver|earpiece)$/i.test((d.label||"").trim())||/\b(receiver|earpiece)\b/i.test(d.label||"");
 const local=outs.filter(d=>!receiver(d)&&(/^(speaker|loudspeaker)$/i.test((d.label||"").trim())||/iphone|ipad|built[ -]?in|internal|handset/i.test(d.label||"")));
 const other=outs.filter(d=>!receiver(d)&&!local.includes(d));
 return {outs,handset:local.length===1?local[0]:null,bluetooth:local.length===1&&other.length===1?other[0]:null};
}
function summarize(stages){
 const get=n=>stages.find(s=>s.name===n)?.loopMs;
 const names=["sameA","sameB","delay100","H1","B1","B2","H2","H3","B3","B4","H4","directBT"];
 if(names.some(n=>!Number.isFinite(get(n))))return {ok:false,reason:"Missing or rejected measurement"};
 const sameSinkMs=get("sameB")-get("sameA"),softwareDelayMs=get("delay100")-get("sameA");
 const a=median([get("B1")-((2*get("H1")+get("H2"))/3),get("B2")-((get("H1")+2*get("H2"))/3)]);
 const b=median([get("B3")-((2*get("H3")+get("H4"))/3),get("B4")-((get("H3")+2*get("H4"))/3)]);
 const handsetDriftMs=Math.max(Math.abs(get("H2")-get("H1")),Math.abs(get("H4")-get("H3")),Math.abs(get("H3")-get("H2")));
 const assignmentDifferenceMs=Math.abs(a-b),directVsElementMs=get("directBT")-median([get("B1"),get("B2"),get("B3"),get("B4")]);
 const controlsPass=Math.abs(sameSinkMs)<=10&&Math.abs(softwareDelayMs-100)<=10&&handsetDriftMs<=10&&assignmentDifferenceMs<=10;
 return {ok:controlsPass,sameSinkMs,softwareDelayMs,handsetDriftMs,assignmentDifferenceMs,firstDeltaMs:a,secondPairDeltaMs:b,relativeDelayCandidateMs:controlsPass?median([a,b]):null,directVsElementMs,reason:controlsPass?"Numeric controls passed; physical route and unchanged capture still require independent validation":"A numeric control failed"};
}
function measure(a,stage,X){
 const fs=a.fs,from=Math.max(0,Math.floor((stage.start-a.t0-.05)*fs)),to=Math.min(a.samples.length,Math.ceil((stage.start-a.t0+stage.train.durationSec+1.4)*fs));
 const data=a.samples.subarray(from,to),origin=a.t0+from/fs;
 const hits=stage.train.templates.map(t=>{
  const h=X.locateTrain(data,fs,t,{searchLo:Math.max(0,Math.floor((stage.start-origin)*fs)),searchHi:Math.ceil((stage.start-origin+1.2)*fs)});
  const loopMs=h.ok?(origin+h.lagSamples/fs-stage.start)*1000:null;
  const good=h.ok&&h.nBursts===5&&h.trainZ>=24&&h.snrDb>=8&&Number.isFinite(h.spreadMs)&&h.spreadMs<=3&&(!Number.isFinite(h.skewPpm)||Math.abs(h.skewPpm)<=400)&&h.bursts.every(b=>b.z>=12&&Math.abs(b.residMs)<=4)&&loopMs>=0&&loopMs<=1200;
  return {signal:t.name,loopMs,good,n:h.nBursts,snrDb:h.snrDb,spreadMs:h.spreadMs,skewPpm:h.skewPpm,reasons:h.reasons,bursts:h.bursts};
 });
 const good=hits.every(h=>h.good)&&Math.abs(hits[0].loopMs-hits[1].loopMs)<=5;
 return {name:stage.name,expected:stage.expected,scheduledCtx:stage.start,loopMs:good?median(hits.map(h=>h.loopMs)):null,hits};
}
async function run({ctx,nav,A,X,report,gesture}){
 const result={mode:"differential-sinks",status:"route not measurable",protocol:"four fixed elements; no mid-test reassignment",applied:false,ua:nav.userAgent,features:{elementSetSinkId:typeof HTMLMediaElement.prototype.setSinkId==="function",contextSetSinkId:typeof ctx.setSinkId==="function",selectAudioOutput:typeof nav.mediaDevices.selectAudioOutput==="function"},events:[],stages:[],physicalRouteVerified:false,absoluteLatencyMs:null};
 let stream,rec,listener,track,trackListener,sessionBefore,source,clockTimer,clockPrev,stateListener;const elements=[],destinations=[],schedule=[];
 const say=s=>report(result,s);
 const stop=(reason)=>{result.reason=reason;};
 const check=()=>{if(ctx.state!=="running"||track.readyState!=="live"||track.muted)throw Error("Recording interrupted");if(nav.audioSession&&nav.audioSession.type!=="auto")throw Error("Audio session changed");};
 try{
  if(!result.features.elementSetSinkId){stop("HTMLMediaElement.setSinkId is unavailable");return result;}
  const initial=chooseSinks(await nav.mediaDevices.enumerateDevices());result.outputsBefore=initial.outs.map(d=>({label:d.label||"unlabelled"}));
  sessionBefore=nav.audioSession?.type;if(nav.audioSession)nav.audioSession.type="auto";
  await ctx.resume();
  const m=await A.getMic({},false);stream=m.stream;track=stream.getAudioTracks()[0];if(!track)throw Error("No microphone track");
  await wait(1000);const picked=chooseSinks(await nav.mediaDevices.enumerateDevices());
  result.outputsAfter=picked.outs.map(d=>({label:d.label||"unlabelled"}));result.microphone=track.label;const settings=track.getSettings();result.microphoneRate=settings.sampleRate;result.echoCancellation=settings.echoCancellation;
  if(!picked.handset||!picked.bluetooth){stop("Two identifiable non-default output IDs not exposed. No chirps played.");return result;}
  const H=picked.handset.deviceId,B=picked.bluetooth.deviceId;result.routeLabels={handset:picked.handset.label,other:picked.bluetooth.label};
  // Four pre-routed elements: A/B on handset and C/D on Bluetooth. No mid-test sink changes.
  for(let i=0;i<4;i++){const d=ctx.createMediaStreamDestination(),el=document.createElement("audio");el.autoplay=false;el.playsInline=true;el.srcObject=d.stream;destinations.push(d);elements.push(el);}
  const ids=[H,H,B,B];
  say("Outputs found — tap Assign outputs and run");
  await gesture(()=>{
   // Invoke every privileged operation synchronously inside the fresh click.
   const assignments=elements.map((el,i)=>{try{return Promise.resolve(el.setSinkId(ids[i]));}catch(e){return Promise.reject(e);}});
   const plays=elements.map(el=>{try{return Promise.resolve(el.play());}catch(e){return Promise.reject(e);}});
   return Promise.allSettled([...assignments,...plays]).then(out=>{
    result.assignmentResults=out.map((v,i)=>({operation:i<4?"setSinkId":"play",element:i%4,status:v.status,error:v.status==="rejected"?String(v.reason):undefined}));
    result.retainedSinks=elements.map((el,i)=>el.sinkId===ids[i]);
    if(out.some(v=>v.status==="rejected")||result.retainedSinks.some(v=>!v))throw Error("Output assignment or playback failed; see assignmentResults");
   });
  });
  await wait(1000);rec=await A.startRecorder(ctx,stream);if(rec.kind!=="worklet")throw Error("Continuous AudioWorklet required");await wait(800);
  listener=()=>result.events.push({type:"devicechange",at:ctx.currentTime});nav.mediaDevices.addEventListener("devicechange",listener);
  trackListener=e=>result.events.push({type:e.type,at:ctx.currentTime});for(const name of ["mute","unmute","ended"])track.addEventListener(name,trackListener);
  stateListener=()=>result.events.push({type:"context:"+ctx.state,at:ctx.currentTime});ctx.addEventListener("statechange",stateListener);
  clockPrev={wall:performance.now(),ctx:ctx.currentTime};
  clockTimer=setInterval(()=>{const n={wall:performance.now(),ctx:ctx.currentTime};if(Math.abs(n.wall-clockPrev.wall-(n.ctx-clockPrev.ctx)*1000)>100)result.events.push({type:"clock discontinuity",at:n.ctx});clockPrev=n;},100);
  const train=X.makeQuickTrain(ctx.sampleRate),buffer=ctx.createBuffer(1,train.samples.length,ctx.sampleRate);buffer.copyToChannel(train.samples,0);
  async function stage(name,expected,dest,delay=0){
   check();say(name+": "+expected);const start=ctx.currentTime+.35;const gain=ctx.createGain();gain.gain.value=.40;source=ctx.createBufferSource();source.buffer=buffer;source.connect(gain);let dn;
   if(delay){dn=ctx.createDelay(1);dn.delayTime.value=delay;gain.connect(dn);dn.connect(dest);}else gain.connect(dest);
   schedule.push({name,expected,start,train});source.start(start);await wait((train.durationSec+1.8)*1000);source.disconnect();gain.disconnect();if(dn)dn.disconnect();source=null;check();
  }
  await stage("sameA","handset (element A)",destinations[0]);await stage("sameB","handset (element B)",destinations[1]);await stage("delay100","handset (A, +100 ms)",destinations[0],.1);
  await stage("H1","handset (A)",destinations[0]);await stage("B1","Bluetooth (C)",destinations[2]);await stage("B2","Bluetooth (C)",destinations[2]);await stage("H2","handset (A)",destinations[0]);
  await stage("H3","handset (B)",destinations[1]);await stage("B3","Bluetooth (D)",destinations[3]);await stage("B4","Bluetooth (D)",destinations[3]);await stage("H4","handset (B)",destinations[1]);
  await stage("directBT","normal Web Audio output (expected Bluetooth)",ctx.destination);
  clearInterval(clockTimer);clockTimer=null;rec.stop();const first=schedule[0].start-.1,last=schedule[schedule.length-1].start+train.durationSec+1.4;
  const chunks=rec.chunks.filter(c=>c.t+c.d.length/rec.fs>=first&&c.t<=last).sort((a,b)=>a.t-b.t);
  const assembled=A.assemble({fs:rec.fs,chunks});rec=null;
  result.recording={gaps:assembled.gaps,maxGapMs:assembled.maxGapMs,overlaps:assembled.overlaps,maxOverlapMs:assembled.maxOverlapMs,firstCtx:assembled.t0,lastCtx:assembled.t0+assembled.samples.length/assembled.fs};
  result.stages=schedule.map(s=>measure(assembled,s,X));result.controls=summarize(result.stages);
  result.microphoneEnd={label:track.label,rate:track.getSettings().sampleRate,state:track.readyState,muted:track.muted};
  if(result.events.length||assembled.gaps||assembled.overlaps||result.microphoneEnd.label!==result.microphone||result.microphoneEnd.rate!==result.microphoneRate||!result.controls.ok||Math.abs(result.controls.directVsElementMs)>10){stop("Recording, route events, playback-path comparison or numeric controls failed");return result;}
  result.status="candidate only — physical routing and capture stability not verified";result.reason="Confirm actual speaker for every stage; no absolute latency inferred.";
 }catch(e){stop(String(e));}
 finally{
  if(clockTimer)clearInterval(clockTimer);if(source)try{source.stop();source.disconnect();}catch(_){}
  if(rec)try{rec.stop();if(schedule.length){const assembled=A.assemble(rec);result.stages=schedule.map(st=>measure(assembled,st,X));result.partialRecording=true;}}catch(e){result.partialMeasurementError=String(e);}
  if(listener)nav.mediaDevices.removeEventListener("devicechange",listener);
  if(stateListener)ctx.removeEventListener("statechange",stateListener);
  if(track&&trackListener)for(const n of ["mute","unmute","ended"])track.removeEventListener(n,trackListener);
  for(const el of elements){try{el.pause();el.srcObject=null;}catch(_){}}
  for(const d of destinations)for(const t of d.stream.getTracks())t.stop();
  A.stopMicStream(stream);if(nav.audioSession&&sessionBefore!==undefined)try{nav.audioSession.type=sessionBefore;}catch(_){}
  try{await ctx.close();}catch(_){}
  say(result.status+" — "+(result.reason||"finished"));
 }
 return result;
}
const api={chooseSinks,summarize,measure,run};if(typeof module!=="undefined"&&module.exports)module.exports=api;else root.XLSafariSinks=api;
})(typeof self!=="undefined"?self:this);
