(()=>{"use strict";
const PATTERN=[1,0,1,1,0,0,1,0,0,0,1,1,1,0,1,0,1,0,0,1,1,0,1,1,1,0,0,1,0,1,0,0,1,1,0,1],SLOT=0.32,DURATION=PATTERN.length*SLOT;
function analyze(rows, start, pattern, slot){
 const end=start+pattern.length*slot, med=a=>{const s=a.slice().sort((x,y)=>x-y);return s.length?s[Math.floor(s.length/2)]:null;};
 const validVec=a=>Array.isArray(a)&&a.length===3&&a.every(Number.isFinite);
 const linear=rows.filter(r=>validVec(r.a)).length>=rows.length*.98;
 const rr=rows.filter(r=>Number.isFinite(r.t)&&validVec(linear?r.a:r.g)).sort((a,b)=>a.t-b.t);
 const dt=rr.slice(1).map((r,i)=>r.t-rr[i].t),positive=dt.filter(x=>x>0),hz=positive.length?1/med(positive):0;
 const maxGapMs=dt.length?1000*Math.max(...dt):null;
 const span=rr.length>1?rr[rr.length-1].t-rr[0].t:0;
 const base={samples:rr.length,source:linear?"linearAcceleration":"accelerationIncludingGravity",medianHz:hz,maxGapMs,spanSec:span,valid:false,detected:false,candidateLagMs:null,score:null,margin:null,rms:null};
 if(rr.length<200||hz<25||maxGapMs>200||rr[0].t>start-.20||rr[rr.length-1].t<end+1.5||rows.some(r=>r.hidden||r.state!=="running"))return {...base,reason:"Insufficient or interrupted motion samples"};
 // Remove slow gravity/tilt using the same causal filter for every stage.
 const filt=[];let avg=(linear?rr[0].a:rr[0].g).slice(),last=rr[0].t;
 for(const r of rr){const v=linear?r.a:r.g,alpha=1-Math.exp(-Math.max(0,r.t-last)/.18);last=r.t;let p=0;for(let k=0;k<3;k++){avg[k]+=alpha*(v[k]-avg[k]);p+=(v[k]-avg[k])**2;}filt.push({t:r.t,p});}
 // Centered local energy, not phase correlation: browser motion rate is too low for bass waveform timing.
 const sm=filt.map((r,i)=>{let a=i,b=i;while(a>0&&r.t-filt[a-1].t<=.045)a--;while(b+1<filt.length&&filt[b+1].t-r.t<=.045)b++;let p=0;for(let j=a;j<=b;j++)p+=filt[j].p;return Math.sqrt(p/(b-a+1));});
 const use=filt.map((r,i)=>({t:r.t-start,e:sm[i]})).filter(r=>r.t>=-.2&&r.t<=pattern.length*slot+1.5);
 const stable=use.filter(r=>r.t>=0&&r.t<=pattern.length*slot+1.2);
 const rms=Math.sqrt(stable.reduce((s,r)=>s+r.e*r.e,0)/stable.length);
 const robustRms=med(stable.map(r=>r.e));const scale=Math.max(1e-7,robustRms);
 // Fixed analysis window for every lag, log energy to limit a single bump's influence.
 const points=use.filter(r=>r.t>=0&&r.t<=pattern.length*slot+1.2).map(r=>({t:r.t,y:Math.log1p(r.e/scale)}));
 const my=points.reduce((s,r)=>s+r.y,0)/points.length,yy=points.reduce((s,r)=>s+(r.y-my)**2,0);
 const candidates=[];for(let lag=-200;lag<=1500;lag+=10){let sx=0,xx=0,xy=0;for(const r of points){const k=Math.floor((r.t-lag/1000)/slot),x=pattern[k]||0;sx+=x;xx+=x*x;xy+=x*(r.y-my);}const den=Math.sqrt((xx-sx*sx/points.length)*yy);candidates.push({lag,score:den>1e-12?xy/den:0});}
 candidates.sort((a,b)=>b.score-a.score);const best=candidates[0],second=candidates.find(x=>Math.abs(x.lag-best.lag)>=150),margin=best.score-(second?.score??0);
 return {...base,valid:true,rms,medianEnergy:robustRms,score:best.score,margin,candidateLagMs:best.lag,detected:best.score>=.45&&margin>=.10&&best.lag>-200&&best.lag<1500,topPeaks:candidates.filter(x=>candidates.every(y=>Math.abs(y.lag-x.lag)>40||y.score<=x.score)).slice(0,5)};
}
function controls(stages){
 if(stages.length!==5)return {passed:false,reason:"Incomplete test"};
 const [n,m,r,p,z]=stages.map(x=>x.analysis);const db=(a,b)=>Number.isFinite(a)&&Number.isFinite(b)?20*Math.log10(Math.max(1e-9,a)/Math.max(1e-9,b)):null;
 const all=[n,m,r,p,z].every(x=>x.valid),sameSource=stages.every(s=>s.analysis.source===n.source),on=[n,r,p,z],detected=on.every(x=>x.detected),mutedRejected=!m.detected;
 const drops=on.map(x=>db(x.rms,m.rms));const restore=n.detected&&r.detected?r.candidateLagMs-n.candidateLagMs:null,added=r.detected&&p.detected?p.candidateLagMs-r.candidateLagMs:null,returned=r.detected&&z.detected?z.candidateLagMs-r.candidateLagMs:null;
 const passed=all&&sameSource&&detected&&mutedRejected&&drops.every(x=>x!==null&&x>=6)&&Math.abs(restore)<=40&&Math.abs(added-100)<=35&&Math.abs(returned)<=40&&stages.every(x=>x.confirmed&&!x.interrupted);
 return {passed,allValid:all,sameSource,allAudibleDetected:detected,mutedRejected,normalRestoredPlusReturnVsMutedDb:drops,restoreDifferenceMs:restore,addedDifferenceMs:added,returnDifferenceMs:returned,warning:"Only relative response of the browser motion signal. Unknown sensor sampling/delivery latency, filtering and mechanical propagation prevent absolute speaker-delay inference."};
}

function routeComparison(groups){
 const labels=["phone-before","carplay","phone-after"];
 const results=groups.map(g=>{
  const c=controls(g.stages);
  const lags=g.stages.filter(s=>s.testSignalGain===1&&s.analysis.valid&&s.analysis.detected).map(s=>s.analysis.candidateLagMs-s.insertedDelayMs).sort((a,b)=>a-b);
  const median=lags.length===4?(lags[1]+lags[2])/2:null;
  return {route:g.route,controls:c,correctedCandidateLagsMs:lags,medianCandidateMs:median,spreadMs:lags.length===4?lags[3]-lags[0]:null,sensorSource:g.stages[0]?.analysis.source??null,sampleRate:g.sampleRate};
 });
 const result={passed:false,groups:results,routeDifferenceMs:null,phoneRepeatDifferenceMs:null,absoluteLatencyMs:null,warning:"Route difference is not absolute speaker latency. Internal speaker latency, sensor delivery bias, frequency response and different mechanical coupling remain unknown."};
 if(results.length!==3||!results.every((g,i)=>g.route===labels[i]&&g.controls.passed&&Number.isFinite(g.medianCandidateMs)))return {...result,reason:"Need three complete validated route groups"};
 const [a,b,c]=results;
 const drift=c.medianCandidateMs-a.medianCandidateMs;
 const delta=b.medianCandidateMs-(a.medianCandidateMs+c.medianCandidateMs)/2;
 const sameSource=results.every(g=>g.sensorSource===a.sensorSource);
 const sameSampleRate=results.every(g=>g.sampleRate===a.sampleRate);
 const consistent=results.every(g=>g.spreadMs<=40);
 const passed=sameSource&&consistent&&Math.abs(drift)<=30&&Math.abs(delta)>Math.max(30,Math.abs(drift));
 return {...result,passed,phoneRepeatDifferenceMs:drift,routeDifferenceMs:passed?delta:null,unvalidatedRouteDifferenceMs:delta,carMinusPhoneBeforeMs:b.medianCandidateMs-a.medianCandidateMs,carMinusPhoneAfterMs:b.medianCandidateMs-c.medianCandidateMs,sameSource,sameSampleRate,consistent,reason:passed?"Repeatable relative route difference detected; no offset applied":"Route difference not sufficiently distinguishable or phone baseline did not repeat"};
}
const $=id=>document.getElementById(id),start=$("start"),next=$("next"),stop=$("stop"),status=$("status"),report=$("report");
const plans=[{"name":"normal","delay":0,"gain":1},{"name":"muted","delay":0,"gain":0},{"name":"restored","delay":0,"gain":1},{"name":"plus100","delay":0.1,"gain":1},{"name":"return","delay":0,"gain":1}];
const modeSelect=$("mode");
const routes=[{id:"phone-before",prompt:"Disconnect CarPlay completely. Ensure audio will play from the iPhone speaker. Set a comfortable iPhone volume."},{id:"carplay",prompt:"Reconnect CarPlay. Ensure audio will play through the car speakers. Set your original comfortable vehicle volume."},{id:"phone-after",prompt:"Disconnect CarPlay again. Restore the same iPhone speaker volume as the first run."}];
let routeIndex=0,currentRoute=null,pendingConfirm=null,ctx,player,node,gainNode,wakeLock,data,raw=[],rows=[],active=false,collect=false,phase=0,token=0,monitor,priorSession;
const wait=ms=>new Promise(r=>setTimeout(r,ms)),now=()=>performance.now(),show=s=>status.textContent=s;
const number=x=>Number.isFinite(x)?x:null,vec=x=>x?[number(x.x),number(x.y),number(x.z)]:null;
function motion(e){if(!active||!ctx)return;const p=now(),t=ctx.currentTime,q=now();const row={t,perf:(p+q)/2,eventTime:number(e.timeStamp),interval:number(e.interval),a:vec(e.acceleration),g:vec(e.accelerationIncludingGravity),rotation:e.rotationRate?[number(e.rotationRate.alpha),number(e.rotationRate.beta),number(e.rotationRate.gamma)]:null,state:ctx.state,hidden:document.hidden};if(collect&&rows.length<5000)rows.push(row);data.eventCount++;}
function event(type){if(active)data.events.push({type,atMs:now(),ctx:ctx?.currentTime,phase,route:currentRoute});}
const visibility=()=>event("visibilitychange"),state=()=>event("context-state:"+ctx.state);
function result(){return data?.mode==="bass-motion-route-aba"?{...data,currentRoute,controls:controls(data.stages),comparison:routeComparison(data.groups)}:{...data,controls:controls(data.stages)};}
function render(){if(data)report.value=JSON.stringify(result(),null,2);}
function cleanup(){try{wakeLock?.release()?.catch(()=>{});}catch(_){}wakeLock=null;try{gainNode?.disconnect();}catch(_){}gainNode=null;window.removeEventListener("devicemotion",motion);document.removeEventListener("visibilitychange",visibility);if(ctx)ctx.removeEventListener("statechange",state);clearInterval(monitor);try{node?.stop();}catch(_){}try{player?.release();}catch(_){}try{if(ctx&&ctx.state!=="closed")ctx.close();}catch(_){}try{if(navigator.audioSession&&priorSession)navigator.audioSession.type=priorSession;}catch(_){}node=null;player=null;ctx=null;}
function finish(message){if(!active)return;active=false;collect=false;token++;if(pendingConfirm){const cancel=pendingConfirm;pendingConfirm=null;cancel();}next.onclick=null;cleanup();next.hidden=true;stop.hidden=true;start.disabled=false;modeSelect.disabled=false;data.status=message;render();show(message);}
async function runAll(mine){
 const placementEnd=now()+8000;
 while(active&&mine===token&&now()<placementEnd){show((data.mode==="bass-motion-route-aba"?"Route "+(routeIndex+1)+"/3 — "+currentRoute+" — ":"")+"Place phone flat now — automatic test starts in "+Math.max(1,Math.ceil((placementEnd-now())/1000))+" s. Keep Safari visible.");await wait(200);}
 if(!active||mine!==token)return;
 const eventStart=data.events.length;
 while(active&&mine===token&&phase<plans.length){
  await stage();
  if(!active||mine!==token)return;
  if(data.events.length!==eventStart)throw Error("Audio session or page interrupted during automatic sequence; rerun while stationary");
 }
 return active&&mine===token;
}
function bass(){const fs=ctx.sampleRate,b=ctx.createBuffer(1,Math.ceil(DURATION*fs),fs),d=b.getChannelData(0);for(let i=0;i<d.length;i++){const t=i/fs,k=Math.floor(t/SLOT),u=t-k*SLOT;if(!PATTERN[k])continue;const env=Math.max(0,Math.min(1,u/.02,(SLOT-u)/.02));d[i]=env*(.075*Math.sin(2*Math.PI*47*t)+.075*Math.sin(2*Math.PI*73*t)+.05*Math.sin(2*Math.PI*91*t));}return b;}
async function stage(){const mine=token,p=plans[phase];next.disabled=true;next.hidden=true;show((data.mode==="bass-motion-route-aba"?"Route "+(routeIndex+1)+"/3 — ":"")+"Step "+(phase+1)+"/5 — "+p.name+" — settling, keep phone still");const settleEvents=data.events.length;await wait(3000);if(!active||mine!==token)return;if(ctx.state!=="running"||document.hidden||data.events.length!==settleEvents)throw Error("Audio context or page interrupted before stage");
 rows=[];collect=true;const eventAt=data.events.length,base=ctx.currentTime+.8,wallStart=now(),buffer=bass();node=ctx.createBufferSource();node.buffer=buffer;gainNode=ctx.createGain();gainNode.gain.value=p.gain;node.connect(gainNode);gainNode.connect(ctx.destination);node.start(base+p.delay);
 const target=base+DURATION+1.8;while(active&&mine===token&&ctx.currentTime<target){if(now()-wallStart>(DURATION+8)*1000)throw Error("Audio clock did not advance");show((data.mode==="bass-motion-route-aba"?"Route "+(routeIndex+1)+"/3 — ":"")+"Step "+(phase+1)+"/5 — "+p.name+(p.gain===0?" (automatic silence)":"")+" — "+Math.max(1,Math.ceil(target-ctx.currentTime))+" s. Do not touch phone.");await wait(150);}
 if(!active||mine!==token)return;collect=false;const analysis=analyze(rows,base,PATTERN,SLOT);const events=data.events.slice(eventAt),interrupted=events.length>0||ctx.state!=="running";if(interrupted){analysis.valid=false;analysis.detected=false;}
 data.stages.push({name:p.name,confirmed:true,route:currentRoute,routeConfirmation:"user-confirmed at start of group; unchanged requested",testSignalGain:p.gain,mutedBy:p.gain===0?"WebAudio GainNode":null,scheduledReferenceCtx:base,scheduledAudioCtx:base+p.delay,insertedDelayMs:p.delay*1000,outputLatencyMs:number(ctx.outputLatency*1000),analysis,interrupted,events});raw.push({route:currentRoute,stage:p.name,rows:rows.slice()});try{node.disconnect();}catch(_){}node=null;try{gainNode.disconnect();}catch(_){}gainNode=null;render();phase++;}
next.onclick=null;
stop.onclick=()=>finish("Stopped — partial report, no timing applied");

async function beginGroup(mine,prompt){
 show(prompt+" Then tap below and place the phone flat. Keep the same position and surface for every run.");
 next.hidden=false;next.disabled=false;next.textContent="Confirm output / start automatic test";
 const ok=await new Promise((resolve,reject)=>{
  pendingConfirm=()=>resolve(false);
  next.onclick=()=>{
   if(!active||mine!==token)return;
   next.disabled=true;next.hidden=true;next.onclick=null;pendingConfirm=null;
   try{priorSession=navigator.audioSession?.type;if(navigator.audioSession)navigator.audioSession.type="playback";const C=window.AudioContext||window.webkitAudioContext;ctx=new C({latencyHint:"playback"});player=new WebAudioPlayer({ctx,el:new Audio(),route:"keepalive",keepaliveLevel:12});const a=player.unlock(),b=ctx.resume();Promise.all([a,b]).then(()=>resolve(true),reject);}catch(e){reject(e);}
  };
 });
 if(!ok||!active||mine!==token)return false;
 if(ctx.state!=="running")throw Error("Audio context unavailable");
 data.sampleRate=ctx.sampleRate;data.baseLatencyMs=number(ctx.baseLatency*1000);
 const count=data.eventCount;
 window.addEventListener("devicemotion",motion);document.addEventListener("visibilitychange",visibility);ctx.addEventListener("statechange",state);
 show("Checking motion sensor events — keep the phone still");await wait(1500);
 if(!active||mine!==token)return false;
 if(data.eventCount-count<15)throw Error("No usable motion events received");
 data.wakeLock="unavailable";
 if(navigator.wakeLock?.request){try{const lock=await navigator.wakeLock.request("screen");if(!active||mine!==token){await lock.release();return false;}wakeLock=lock;data.wakeLock="acquired";}catch(e){if(!active||mine!==token)return false;data.wakeLock=String(e);}}
 return runAll(mine);
}
start.onclick=async()=>{
 if(active)return;active=true;token++;const mine=token,aba=modeSelect.value==="aba";
 routeIndex=0;currentRoute=null;phase=0;raw=[];rows=[];collect=false;start.disabled=true;modeSelect.disabled=true;stop.hidden=false;
 data={build:"0.6.94",mode:aba?"bass-motion-route-aba":"bass-motion-relative-automatic",automatic:true,applied:false,absoluteLatencyMs:null,userAgent:navigator.userAgent,stages:[],events:[],eventCount:0,pattern:PATTERN,slotSec:SLOT,frequenciesHz:[47,73,91],notes:"Known envelope scheduled through Web Audio destination with xListen keepalive. DeviceMotion handler graph time, not physical sensor timestamp. Automatic zero gain on test source only. User confirms output once per group. No mic or camera. Route comparison uses a fresh context per route after user handoff; each group compares scheduled graph time to sensor handler graph time. Never an absolute speaker delay."};
 if(aba)data.groups=[];
 render();
 try{
  if(!window.DeviceMotionEvent)throw Error("DeviceMotion unavailable");if(!isSecureContext)throw Error("HTTPS required");
  const permission=typeof DeviceMotionEvent.requestPermission==="function"?DeviceMotionEvent.requestPermission():Promise.resolve("granted");
  const granted=await permission;if(!active||mine!==token)return;if(granted!=="granted")throw Error("Motion permission denied");
  if(!aba){currentRoute="carplay";if(await beginGroup(mine,"Confirm CarPlay is connected and stereo volume is comfortable.")){finish("Finished — copy report. No latency applied.");}return;}
  for(routeIndex=0;routeIndex<routes.length;routeIndex++){
   if(!active||mine!==token)return;
   const r=routes[routeIndex];currentRoute=r.id;phase=0;data.stages=[];const eventAt=data.events.length,countAt=data.eventCount;
   if(!await beginGroup(mine,"Route "+(routeIndex+1)+"/3: "+r.prompt))return;
   if(!active||mine!==token)return;
   data.groups.push({route:r.id,stages:data.stages.slice(),sampleRate:data.sampleRate,baseLatencyMs:data.baseLatencyMs,wakeLock:data.wakeLock,eventCount:data.eventCount-countAt,events:data.events.slice(eventAt)});
   data.stages=[];cleanup();render();
  }
  if(active&&mine===token){currentRoute=null;finish("All three routes finished — copy report. No latency applied.");}
 }catch(e){if(active&&mine===token)finish(String(e));}
};
$("copy").onclick=async()=>{render();try{await navigator.clipboard.writeText(report.value);show("Compact report copied");}catch(_){report.select();document.execCommand("copy");}};
$("export").onclick=()=>{if(!data)return;const u=URL.createObjectURL(new Blob([JSON.stringify({...result(),rawMotion:raw},null,2)],{type:"application/json"}));const a=document.createElement("a");a.href=u;a.download="xlisten-motion-"+Date.now()+".json";a.click();setTimeout(()=>URL.revokeObjectURL(u),30000);};
})();