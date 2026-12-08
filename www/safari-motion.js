(()=>{"use strict";
const PATTERN=[1,0,1,1,0,0,1,0,0,0,1,1,1,0,1,0,1,0,0,1,1,0,1,1,1,0,0,1,0,1,0,0,1,1,0,1],SLOT=0.32,DURATION=PATTERN.length*SLOT;
function analyze(rows, start, pattern, slot, options={}){
 const end=start+pattern.length*slot, med=a=>{const s=a.slice().sort((x,y)=>x-y);return s.length?s[Math.floor(s.length/2)]:null;};
 const validVec=a=>Array.isArray(a)&&a.length===3&&a.every(Number.isFinite);
 const linear=rows.filter(r=>validVec(r.a)).length>=rows.length*.98;
 const rr=rows.filter(r=>Number.isFinite(r.t)&&validVec(linear?r.a:r.g)).sort((a,b)=>a.t-b.t);
 const dt=rr.slice(1).map((r,i)=>r.t-rr[i].t),positive=dt.filter(x=>x>0),hz=positive.length?1/med(positive):0;
 const maxGapMs=dt.length?1000*Math.max(...dt):null;
 const span=rr.length>1?rr[rr.length-1].t-rr[0].t:0;
 const base={samples:rr.length,source:linear?"linearAcceleration":"accelerationIncludingGravity",medianHz:hz,maxGapMs,spanSec:span,valid:false,detected:false,candidateLagMs:null,score:null,margin:null,rms:null};
 if(rr.length<(options.minSamples??200)||hz<25||maxGapMs>200||rr[0].t>start-.20||rr[rr.length-1].t<end+1.5||rows.some(r=>r.hidden||r.state!=="running"))return {...base,reason:"Insufficient or interrupted motion samples"};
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
// Experimental short motion diagnostics. No production calibration writes.
const QUICK_BANDS=[[47,73,91],[130],[220],[350],[550],[850],[1200],[1700]];
const QUICK_PATTERN=[1,0,1,1,0,0,0,1,0,1,1],QUICK_SLOT=.32;
const DISC_BLOCK=1.7, DISC_PULSES=[[0,.36],[.68,1.04]];
function quickEnergy(input){
 const vecOK=v=>Array.isArray(v)&&v.length===3&&v.every(Number.isFinite);
 const linear=input.length>0&&input.filter(r=>vecOK(r.a)).length>=input.length*.98;
 const rr=input.filter(r=>Number.isFinite(r.t)&&vecOK(linear?r.a:r.g)).sort((a,b)=>a.t-b.t);
 const gaps=rr.slice(1).map((r,i)=>r.t-rr[i].t),positive=gaps.filter(x=>x>0).sort((a,b)=>a-b);
 const hz=positive.length?1/positive[Math.floor(positive.length/2)]:0;
 const maxGapMs=gaps.length?1000*Math.max(...gaps):null;
 const out={valid:rr.length>=25&&hz>=25&&maxGapMs<=200&&!input.some(r=>r.hidden||r.state!=="running"),samples:rr.length,source:linear?"linearAcceleration":"accelerationIncludingGravity",medianHz:hz,maxGapMs,points:[]};
 if(!rr.length)return out;
 let avg=(linear?rr[0].a:rr[0].g).slice(),last=rr[0].t;
 for(const r of rr){const v=linear?r.a:r.g,alpha=1-Math.exp(-Math.max(0,r.t-last)/.18);last=r.t;let p=0;for(let k=0;k<3;k++){avg[k]+=alpha*(v[k]-avg[k]);p+=(v[k]-avg[k])**2;}out.points.push({t:r.t,p});}
 return out;
}
function quickRms(points,a=-Infinity,b=Infinity){const x=points.filter(r=>r.t>=a&&r.t<b);return x.length>=3?Math.sqrt(x.reduce((s,r)=>s+r.p,0)/x.length):null;}
function quickDb(a,b){return Number.isFinite(a)&&Number.isFinite(b)?20*Math.log10(Math.max(1e-7,a)/Math.max(1e-7,b)):null;}
function quickBackground(input){const {points,...quality}=quickEnergy(input);const v=points.slice(5).map(r=>Math.sqrt(r.p)).sort((a,b)=>a-b),q95=v.length?v[Math.floor(.95*(v.length-1))]:null;const rotation=input.map(r=>r.rotation).filter(v=>Array.isArray(v)&&v.every(Number.isFinite)).map(v=>Math.hypot(...v)).sort((a,b)=>a-b);const rotationP95=rotation.length?rotation[Math.floor(.95*(rotation.length-1))]:null;const rms=quickRms(points.slice(5));return {...quality,rms,p95:q95,rotationP95,highMotion:!!(q95>0.5||rotationP95>10),thresholds:{accelerationP95:0.5,rotationP95:10},warning:"Experimental gross-motion gate; moderate or periodic interference can still pass."};}
function discoverBands(input,base,background){
 const {points,...quality}=quickEnergy(input),duration=QUICK_BANDS.length*DISC_BLOCK;
 if(!quality.valid||!background.valid||quality.source!==background.source||points[0]?.t>base-.15||points.at(-1)?.t<base+duration+.8)return {...quality,valid:false,candidates:[],reason:"Insufficient, interrupted, or mismatched motion samples"};
 const bands=QUICK_BANDS.map((frequenciesHz,i)=>{
  const t=base+i*DISC_BLOCK,peaks=[];
  for(let ms=0;ms<=800;ms+=20){const x=t+ms/1000;
   const on=DISC_PULSES.map(([a,b])=>quickRms(points,x+a+.06,x+b-.035));
   const off=[quickRms(points,x+.43,x+.60),quickRms(points,x+1.14,x+1.48)];
   if([...on,...off].some(v=>!Number.isFinite(v)))continue;
   const noise=Math.max(...off,background.rms,1e-7),contrasts=on.map(v=>quickDb(v,noise));
   peaks.push({lagMs:ms,contrastDb:Math.min(...contrasts),pulseRms:on,offRms:off});
  }
  peaks.sort((a,b)=>b.contrastDb-a.contrastDb);const best=peaks[0];return {index:i,frequenciesHz,...best,provisional:!!best&&best.contrastDb>=6&&best.lagMs>0&&best.lagMs<800};
 });
 return {...quality,valid:true,bands,candidates:bands.filter(b=>b.provisional).sort((a,b)=>b.contrastDb-a.contrastDb).map(b=>b.index),warning:"Short discovery ranks candidates only; lag scan 0–800 ms, aliasing and mechanical cross-talk possible. Independent timing controls required."};
}
function quickControls(stages){
 const warning="Combined audio, mechanical and sensor/handler timing only. Never an absolute latency or applied offset.";
 if(stages.length!==4)return {passed:false,reason:"Incomplete timing check",warning};
 const [n,m,p,z]=stages.map(s=>s.analysis),on=[n,p,z],drops=on.map(a=>quickDb(a.rms,m.rms));
 const valid=[n,m,p,z].every(a=>a.valid&&a.source===n.source)&&stages.every(s=>!s.interrupted);
 const detected=on.every(a=>a.detected),mutedRejected=!m.detected;
 const added=detected?p.candidateLagMs-n.candidateLagMs:null,returned=detected?z.candidateLagMs-n.candidateLagMs:null;
 const corrected=detected?[n.candidateLagMs,p.candidateLagMs-100,z.candidateLagMs].sort((a,b)=>a-b):[];
 const passed=valid&&detected&&mutedRejected&&drops.every(d=>d!==null&&d>=6)&&Math.abs(added-100)<=35&&Math.abs(returned)<=40&&corrected[2]-corrected[0]<=40;
 return {passed,valid,detected,mutedRejected,dropsDb:drops,addedDifferenceMs:added,returnDifferenceMs:returned,correctedCandidateLagsMs:corrected,combinedCandidateMs:passed?corrected[1]:null,warning};
}

const CHANNELS=[["a-all","a",null,"Linear acceleration combined"],["a-x","a",0,"Linear X"],["a-y","a",1,"Linear Y"],["a-z","a",2,"Linear Z"],["g-all","g",null,"Gravity-inclusive combined"],["g-x","g",0,"Gravity-inclusive X"],["g-y","g",1,"Gravity-inclusive Y"],["g-z","g",2,"Gravity-inclusive Z"],["r-all","rotation",null,"Gyroscope combined"],["r-alpha","rotation",0,"Gyroscope alpha"],["r-beta","rotation",1,"Gyroscope beta"],["r-gamma","rotation",2,"Gyroscope gamma"]];
function projectChannel(input,id){
 const spec=CHANNELS.find(c=>c[0]===id);if(!spec)return [];
 const [,key,axis]=spec;
 return input.map(r=>{const v=r[key];const a=axis===null?(Array.isArray(v)&&v.length===3&&v.every(Number.isFinite)?v:null):(Number.isFinite(v?.[axis])?[v[axis],0,0]:null);return {...r,a,g:null};});
}
function timestampSummary(input){
 const stats=values=>{const v=values.filter(Number.isFinite).sort((a,b)=>a-b);return v.length?{n:v.length,p05:v[Math.floor(.05*(v.length-1))],median:v[Math.floor(.5*(v.length-1))],p95:v[Math.floor(.95*(v.length-1))]}:null;};
 const ages=input.map(r=>Number.isFinite(r.eventTime)&&Number.isFinite(r.perf)&&Math.abs(r.perf-r.eventTime)<10000?r.perf-r.eventTime:null);
 const eventSteps=input.slice(1).map((r,i)=>Number.isFinite(r.eventTime)&&Number.isFinite(input[i].eventTime)?r.eventTime-input[i].eventTime:null);
 const handlerSteps=input.slice(1).map((r,i)=>r.perf-input[i].perf);
 const graphSteps=input.slice(1).map((r,i)=>1000*(r.t-input[i].t));
 return {eventToHandlerMs:stats(ages),eventStepMs:stats(eventSteps),handlerStepMs:stats(handlerSteps),graphStepMs:stats(graphSteps),reportedIntervalMs:stats(input.map(r=>r.interval)),warning:"DOM event timestamp is not a verified native sensor measurement timestamp. No absolute sensor latency inferred."};
}
function channelBackground(input){
 return CHANNELS.map(([id])=>{const projected=projectChannel(input,id);const {points,...quality}=quickEnergy(projected);return {id,...quality,rms:quickRms(points.slice(5))};});
}
function discoverChannels(input,base,backgrounds){
 const results=[];
 for(const b of backgrounds){
  if(!b.valid||!Number.isFinite(b.rms))continue;
  const result=discoverBands(projectChannel(input,b.id),base,b);
  if(!result.valid)continue;
  for(const band of result.bands){if(!Number.isFinite(band.contrastDb))continue;results.push({band:band.index,frequenciesHz:band.frequenciesHz,channel:b.id,contrastDb:band.contrastDb,lagMs:band.lagMs,provisional:band.contrastDb>=3&&band.lagMs>0&&band.lagMs<800,strong:band.provisional});}
 }
 const ranked=results.sort((a,b)=>b.contrastDb-a.contrastDb),candidates=ranked.filter(r=>r.provisional);
 return {valid:ranked.length>0,channelsTested:new Set(ranked.map(r=>r.channel)).size,comparisons:ranked.length,candidates:candidates.slice(0,8),bestByBand:QUICK_BANDS.map((_,i)=>ranked.filter(x=>x.band===i).slice(0,3)),selected:candidates[0]??null,warning:"3 dB is an exploratory discovery threshold only; selection across channels/frequencies/lags can find chance peaks. Fixed channel and independent four-stage validation required."};
}
function enhancedAnalysis(input,base,channel){
 const a=analyze(projectChannel(input,channel),base,QUICK_PATTERN,QUICK_SLOT,{minSamples:Math.ceil((QUICK_PATTERN.length*QUICK_SLOT+1.7)*25*.85)});
 return {...a,source:channel,strictDetected:a.detected};
}
function enhancedControls(stages){
 const strict=quickControls(stages);
 if(stages.length!==4)return strict;
 const [n,m,p,z]=stages.map(x=>x.analysis);
 const strongCorrelation=[n,p,z].every(a=>a.detected&&a.score>=.60&&a.margin>=.15);
 const weakEvidence=!strict.passed&&strict.valid&&strict.detected&&strict.mutedRejected&&strongCorrelation&&strict.dropsDb.every(d=>Number.isFinite(d)&&d>=3)&&Math.abs(strict.addedDifferenceMs-100)<=35&&Math.abs(strict.returnDifferenceMs)<=40&&strict.correctedCandidateLagsMs[2]-strict.correctedCandidateLagsMs[0]<=40;
 return {...strict,weakEvidence,weakCombinedCandidateMs:weakEvidence?strict.correctedCandidateLagsMs[1]:null,weakEvidenceWarning:"Exploratory only; 3–6 dB evidence never passes the original 6 dB control gate or applies an offset."};
}
// Continuous experimental protocol: one scheduled buffer, fixed channel, no route switches.
const FAST_GAP=1.35, FAST_BLOCK=QUICK_PATTERN.length*QUICK_SLOT+FAST_GAP;
const FAST_PLANS=[{name:"normal",delay:0,gain:1},{name:"muted",delay:0,gain:0},{name:"plus100",delay:.1,gain:1},{name:"return",delay:0,gain:1}];
const FAST_KEY="xlMotionReference097",FAST_MAX_AGE=24*3600*1000;
function fastAnalyze(input,base,channel){
 const duration=QUICK_PATTERN.length*QUICK_SLOT;
 const projected=projectChannel(input,channel).filter(r=>r.t>=base-.27&&r.t<=base+duration+1.03);
 const {points,...quality}=quickEnergy(projected);
 const invalid={...quality,source:channel,valid:false,detected:false,candidateLagMs:null,score:null,margin:null,rms:null};
 if(!quality.valid||points.length<Math.ceil((duration+1.0)*25*.85)||points[0]?.t>base-.19||points.at(-1)?.t<base+duration+.96)return {...invalid,reason:"Incomplete sensor window"};
 // Symmetric smoothing and a similarly smoothed envelope template reduce edge bias.
 const sm=points.map((p,i)=>{let l=i,h=i;while(l>0&&p.t-points[l-1].t<=.040)l--;while(h+1<points.length&&points[h+1].t-p.t<=.040)h++;let q=0;for(let k=l;k<=h;k++)q+=points[k].p;return {t:p.t-base,e:Math.sqrt(q/(h-l+1))};}).filter(p=>p.t>=0&&p.t<=duration+.95);
 const sorted=sm.map(p=>p.e).sort((a,b)=>a-b),scale=Math.max(1e-7,sorted[Math.floor(sorted.length/2)]);
 const rms=Math.sqrt(sm.reduce((z,p)=>z+p.e*p.e,0)/sm.length);
 const yy=sm.map(p=>Math.log1p(p.e/scale)),mean=yy.reduce((a,b)=>a+b,0)/yy.length,dy=yy.map(y=>y-mean),varY=dy.reduce((a,b)=>a+b*b,0);
 const env=t=>{const k=Math.floor(t/QUICK_SLOT),u=t-k*QUICK_SLOT;return QUICK_PATTERN[k]?Math.max(0,Math.min(1,u/.02,(QUICK_SLOT-u)/.02)):0;};
 const candidates=[];
 for(let lag=-100;lag<=900;lag+=2){let sx=0,xx=0,xy=0;for(let i=0;i<sm.length;i++){const t=sm[i].t-lag/1000;let x=0;for(let j=-4;j<=4;j++)x+=env(t+j*.01);x/=9;sx+=x;xx+=x*x;xy+=x*dy[i];}const den=Math.sqrt(Math.max(0,(xx-sx*sx/sm.length)*varY));candidates.push({lag,score:den>1e-12?xy/den:0});}
 candidates.sort((a,b)=>b.score-a.score);const best=candidates[0],other=candidates.find(x=>Math.abs(x.lag-best.lag)>=150),margin=best.score-(other?.score??0);
 return {...quality,source:channel,valid:true,rms,candidateLagMs:best.lag,score:best.score,margin,detected:best.score>=.45&&margin>=.10&&best.lag>-100&&best.lag<900,searchStepMs:2,warning:"2 ms search grid is not 2 ms measurement accuracy; sensor delivery and mechanical bias remain."};
}
function fastControls(stages){
 const c=quickControls(stages);
 if(stages.length!==4)return c;
 const err=Math.abs(c.addedDifferenceMs-100),spread=c.correctedCandidateLagsMs.length===3?c.correctedCandidateLagsMs[2]-c.correctedCandidateLagsMs[0]:null;
 return {...c,injectionErrorMs:c.detected?err:null,correctedSpreadMs:spread,precisionTargetPassed:c.passed&&err<=20&&spread<=20};
}
function refCompatible(r,d,at){
 return !!r&&r.schema===1&&r.method===d.method&&r.userAgent===d.userAgent&&r.sampleRate===d.sampleRate&&r.channel===d.selectedChannel&&r.route==="phone"&&r.strictPassed===true&&Number.isFinite(r.combinedMs)&&r.combinedMs>=-100&&r.combinedMs<=900&&Number.isFinite(r.savedAt)&&at>=r.savedAt&&at-r.savedAt<=FAST_MAX_AGE;
}
function refCompare(refs,d,at){
 const good=refs.filter(r=>refCompatible(r,d,at)).sort((a,b)=>b.savedAt-a.savedAt);
 const groups={};for(const r of good){const key=r.frequenciesHz.join("/");(groups[key]??=[]).push(r);}
 const summaries=Object.entries(groups).map(([frequency,rs])=>{const last=rs.slice(0,2),v=last.map(r=>r.combinedMs),mean=v.reduce((a,b)=>a+b,0)/v.length;return {frequency,referenceMs:mean,count:v.length,driftMs:v.length===2?Math.abs(v[0]-v[1]):null,ageMs:at-last[0].savedAt,combinedDifferenceMs:d.quickControls?.passed?d.quickControls.combinedCandidateMs-mean:null,phoneBrowserOutputLatencyMs:last[0].browserOutputLatencyMs??null};});
 return {references:summaries,warning:"Local diagnostic references only; different frequencies, placement, mechanical coupling and phone audio latency can bias the difference. No absolute latency or production offset.",maxAgeHours:24};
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
function result(){if(data?.mode==="motion-frequency-discovery"||data?.mode==="motion-quick-timing"||data?.mode==="motion-continuous-timing")return {...data};return data?.mode==="bass-motion-route-aba"?{...data,currentRoute,controls:controls(data.stages),comparison:routeComparison(data.groups)}:{...data,controls:controls(data.stages)};}
function render(){if(data)report.value=JSON.stringify(result(),null,2);}
function cleanup(){try{wakeLock?.release()?.catch(()=>{});}catch(_){}wakeLock=null;try{gainNode?.disconnect();}catch(_){}gainNode=null;window.removeEventListener("devicemotion",motion);document.removeEventListener("visibilitychange",visibility);if(ctx)ctx.removeEventListener("statechange",state);clearInterval(monitor);try{node?.stop();}catch(_){}try{player?.release();}catch(_){}try{if(ctx&&ctx.state!=="closed")ctx.close();}catch(_){}try{if(navigator.audioSession&&priorSession)navigator.audioSession.type=priorSession;}catch(_){}node=null;player=null;ctx=null;}
function finish(message){if(!active)return;active=false;collect=false;token++;if(pendingConfirm){const cancel=pendingConfirm;pendingConfirm=null;cancel();}next.onclick=null;cleanup();next.hidden=true;stop.hidden=true;start.disabled=false;modeSelect.disabled=false;updateQuickUI();if(Number.isFinite(data.startedAtPerfMs)){data.totalElapsedMs=now()-data.startedAtPerfMs;data.measurementElapsedMs=Number.isFinite(data.measurementStartedAtPerfMs)?now()-data.measurementStartedAtPerfMs:null;}data.status=message;render();show(message);}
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
const quickRoute=$("quick-route"),quickBand=$("quick-band"),quickProfile=$("quick-profile"),quickChannel=$("quick-channel");
let lastDiscovery=null;
const enhanced=()=>quickProfile.value==="enhanced";
const isQuick=()=>["discover","quick","continuous"].includes(modeSelect.value);
function updateQuickUI(){const fast=modeSelect.value==="continuous",timing=fast||modeSelect.value==="quick";if(fast)quickProfile.value="enhanced";$("quick-options").hidden=!isQuick();quickBand.disabled=active||!timing;quickRoute.disabled=active;quickProfile.disabled=active||fast;quickChannel.disabled=active||!timing||!enhanced();$("clear-ref").disabled=active; }
quickProfile.addEventListener("change",updateQuickUI);
modeSelect.addEventListener("change",updateQuickUI);$("clear-ref").onclick=()=>{try{localStorage.removeItem(FAST_KEY);show("Local diagnostic references cleared.");}catch(e){show(String(e));}};updateQuickUI();
function quickBuffer(discovery,band){
 const fs=ctx.sampleRate,duration=discovery?QUICK_BANDS.length*DISC_BLOCK:QUICK_PATTERN.length*QUICK_SLOT;
 const b=ctx.createBuffer(1,Math.ceil(duration*fs),fs),d=b.getChannelData(0);
 for(let i=0;i<d.length;i++){
  const t=i/fs,block=discovery?DISC_BLOCK:QUICK_SLOT,k=Math.floor(t/block),u=t-k*block;
  const pulse=discovery?DISC_PULSES.find(([a,z])=>u>=a&&u<z):(QUICK_PATTERN[k]?[0,QUICK_SLOT]:null);
  if(!pulse)continue;const freqs=discovery?QUICK_BANDS[k]:QUICK_BANDS[band];
  const env=Math.max(0,Math.min(1,(u-pulse[0])/.02,(pulse[1]-u)/.02));
  // Higher single-tone amplitude only on the explicitly selected phone enhanced profile.
  const peak=enhanced()&&currentRoute==="phone"?.35:.12;
  d[i]=env*freqs.reduce((s,f,j)=>s+Math.sin(2*Math.PI*f*t)*(freqs.length===3?[.075,.075,.05][j]:peak),0);
 }return b;
}
function quickCheck(mine,eventAt){if(!active||mine!==token)return false;if(ctx.state!=="running"||document.hidden||data.events.length!==eventAt)throw Error("Audio or page interrupted — no timing applied");return true;}
async function quickCapture(mine,eventAt,seconds,label){const end=now()+seconds*1000;while(now()<end){if(!quickCheck(mine,eventAt))return false;show(label+" — "+Math.max(1,Math.ceil((end-now())/1000))+" s");await wait(80);}return quickCheck(mine,eventAt);}
async function quickStage(mine,eventAt,name,delay,gain,discovery,band){
 const buffer=quickBuffer(discovery,band),duration=buffer.duration;
 rows=[];collect=true;const base=ctx.currentTime+.45,wallStart=now(),target=base+duration+(discovery?1.05:1.8);
 node=ctx.createBufferSource();node.buffer=buffer;gainNode=ctx.createGain();gainNode.gain.value=gain;node.connect(gainNode);gainNode.connect(ctx.destination);node.start(base+delay);
 while(ctx.currentTime<target){if(!quickCheck(mine,eventAt))return null;if(now()-wallStart>(duration+4)*1000)throw Error("Audio clock stalled");show(name+" — "+Math.max(1,Math.ceil(target-ctx.currentTime))+" s. Keep still.");await wait(65);if(!active||mine!==token)return null;}
 if(!quickCheck(mine,eventAt))return null;collect=false;
 const captured=rows.slice();raw.push({route:currentRoute,stage:name,rows:captured});
 try{node.disconnect();gainNode.disconnect();}catch(_){}node=null;gainNode=null;
 return {base,captured};
}
function browserSnapshot(label){
 let stamp=null;try{const x=ctx.getOutputTimestamp?.();if(x)stamp={contextTime:number(x.contextTime),performanceTime:number(x.performanceTime),graphMinusOutputMs:number((ctx.currentTime-x.contextTime)*1000)};}catch(_){}
 return {label,ctxTime:ctx.currentTime,outputLatencyMs:number(ctx.outputLatency*1000),baseLatencyMs:number(ctx.baseLatency*1000),timestamp:stamp,warning:"Browser claims are not independently measured speaker latency."};
}
function readRefs(){try{const a=JSON.parse(localStorage.getItem(FAST_KEY)||"[]");return Array.isArray(a)?a.filter(r=>r&&Array.isArray(r.frequenciesHz)):[];}catch(_){return [];}}
function recordFastReference(){
 const at=Date.now(),refs=readRefs();data.referenceComparison=refCompare(refs,data,at);
 if(currentRoute!=="phone"||!data.quickControls?.passed)return;
 const claims=data.browserLatency.map(x=>x.outputLatencyMs).filter(Number.isFinite).sort((a,b)=>a-b);
 const ref={schema:1,method:data.method,route:"phone",strictPassed:true,userAgent:data.userAgent,sampleRate:data.sampleRate,channel:data.selectedChannel,frequenciesHz:data.frequenciesHz,combinedMs:data.quickControls.combinedCandidateMs,savedAt:at,browserOutputLatencyMs:claims.length?claims[Math.floor(claims.length/2)]:null,precisionTargetPassed:data.quickControls.precisionTargetPassed};
 const nextRefs=[ref,...refs.filter(r=>Number.isFinite(r.savedAt)&&at-r.savedAt<=FAST_MAX_AGE)].slice(0,16);
 try{localStorage.setItem(FAST_KEY,JSON.stringify(nextRefs));data.savedReference=ref;data.referenceStorage="saved locally";}catch(e){data.referenceStorage=String(e);}
 data.referenceComparison=refCompare(nextRefs,data,at);
}
async function continuousTiming(mine,eventAt,band,channel){
 const template=quickBuffer(false,band),fs=ctx.sampleRate,length=template.length,block=Math.round(FAST_BLOCK*fs),total=block*4;
 const buffer=ctx.createBuffer(1,total,fs),out=buffer.getChannelData(0),tone=template.getChannelData(0);
 for(let i=0;i<FAST_PLANS.length;i++){const p=FAST_PLANS[i];if(p.gain)out.set(tone,i*block+Math.round(p.delay*fs));}
 rows=[];collect=true;const base=ctx.currentTime+.45,wall=now();data.continuousSchedule={baseCtx:base,blockSec:block/fs,patternSec:length/fs,gapSec:FAST_GAP,plans:FAST_PLANS};node=ctx.createBufferSource();node.buffer=buffer;node.connect(ctx.destination);node.start(base);
 data.browserLatency.push(browserSnapshot("scheduled"));
 for(let i=0;i<FAST_PLANS.length;i++){
  const p=FAST_PLANS[i],ref=base+i*block/fs,target=ref+length/fs+1.08;
  while(ctx.currentTime<target){if(!quickCheck(mine,eventAt))return;if(now()-wall>buffer.duration*1000+4500)throw Error("Continuous audio clock stalled");show("Continuous "+p.name+" — "+Math.max(1,Math.ceil(target-ctx.currentTime))+" s");await wait(45);if(!active||mine!==token)return;}
  if(!quickCheck(mine,eventAt))return;
  const captured=rows.filter(r=>r.t>=ref-.27&&r.t<=ref+length/fs+1.03);
  const analysis=fastAnalyze(captured,ref,channel);
  data.stages.push({name:p.name,testSignalGain:p.gain,insertedDelayMs:p.delay*1000,scheduledReferenceCtx:ref,scheduledAudioCtx:ref+p.delay,analysis,interrupted:false,timestamps:timestampSummary(captured)});
  data.browserLatency.push(browserSnapshot(p.name));data.quickControls=fastControls(data.stages);render();
  if(!analysis.valid||(p.gain&&!analysis.detected)||(!p.gain&&(analysis.detected||quickDb(data.stages[0].analysis.rms,analysis.rms)<6))||(p.name==="plus100"&&Math.abs(analysis.candidateLagMs-data.stages[0].analysis.candidateLagMs-100)>35)){raw.push({route:currentRoute,stage:"continuous-partial",rows:rows.slice()});return finish("Continuous control failed at "+p.name+" — stopped. No offset applied.");}
 }
 collect=false;raw.push({route:currentRoute,stage:"continuous",rows:rows.slice()});
 data.quickControls=fastControls(data.stages);recordFastReference();
 return finish(data.quickControls.passed?"Continuous timing passed — diagnostic only, no offset applied.":"Continuous timing failed — no offset applied.");
}

async function runQuick(){
 if(active)return;active=true;token++;const mine=token,discovery=modeSelect.value==="discover",fast=modeSelect.value==="continuous",band=Number(quickBand.value),multi=enhanced(),channel=quickChannel.value;
 currentRoute=quickRoute.value;phase=0;raw=[];rows=[];collect=false;start.disabled=true;modeSelect.disabled=true;stop.hidden=false;updateQuickUI();
 data={method:fast?"continuous-v1":null,browserLatency:[],profile:multi?"enhanced":"legacy",selectedChannel:multi&&!discovery?channel:null,singleTonePeak:multi&&currentRoute==="phone"?.35:.12,discoverySelectionMatches:!discovery&&multi?!!(lastDiscovery&&lastDiscovery.route===currentRoute&&lastDiscovery.band===band&&lastDiscovery.channel===channel):null,build:"0.6.97",mode:discovery?"motion-frequency-discovery":fast?"motion-continuous-timing":"motion-quick-timing",automatic:true,applied:false,absoluteLatencyMs:null,route:currentRoute,routeConfirmation:"user selected before Start; not independently verified",userAgent:navigator.userAgent,events:[],eventCount:0,stages:[],frequencyBandsHz:QUICK_BANDS,frequenciesHz:discovery?null:QUICK_BANDS[band],targetSeconds:discovery?19:fast?23:27,startedAtPerfMs:now(),pattern:discovery?null:QUICK_PATTERN,slotSec:discovery?null:QUICK_SLOT,discoveryBlockSec:discovery?DISC_BLOCK:null,discoveryPulsesSec:discovery?DISC_PULSES:null,notes:"Development-only. DeviceMotion callback graph time includes unknown sensor and mechanical delay."};render();
 try{
  if(!window.DeviceMotionEvent||!isSecureContext)throw Error("DeviceMotion and trusted HTTPS required");
  // Both permission and audio unlock are initiated directly in the Start gesture.
  const permission=typeof DeviceMotionEvent.requestPermission==="function"?DeviceMotionEvent.requestPermission():Promise.resolve("granted");
  try{priorSession=navigator.audioSession?.type;if(navigator.audioSession)navigator.audioSession.type="playback";const C=window.AudioContext||window.webkitAudioContext;ctx=new C({latencyHint:"playback"});player=new WebAudioPlayer({ctx,el:new Audio(),route:"keepalive",keepaliveLevel:12});}catch(e){permission.catch(()=>{});throw e;}
  const audio=Promise.all([player.unlock(),ctx.resume()]);
  const [granted]=await Promise.all([permission,audio]);if(!active||mine!==token)return;if(granted!=="granted")throw Error("Motion permission denied");if(ctx.state!=="running")throw Error("Audio context unavailable");
  data.sampleRate=ctx.sampleRate;data.baseLatencyMs=number(ctx.baseLatency*1000);data.browserLatency.push(browserSnapshot("initial"));window.addEventListener("devicemotion",motion);document.addEventListener("visibilitychange",visibility);ctx.addEventListener("statechange",state);
  if(navigator.wakeLock?.request)navigator.wakeLock.request("screen").then(lock=>{if(active&&mine===token)wakeLock=lock;else lock.release().catch(()=>{});}).catch(()=>{});
  data.measurementStartedAtPerfMs=now();const eventAt=data.events.length;
  if(!await quickCapture(mine,eventAt,2,"Place phone flat now"))return;
  rows=[];collect=true;if(!await quickCapture(mine,eventAt,1.5,"Checking background vibration"))return;collect=false;
  raw.push({route:currentRoute,stage:"background",rows:rows.slice()});data.background=quickBackground(rows);if(multi){data.channelBackgrounds=channelBackground(rows);data.backgroundTimestamps=timestampSummary(rows);}render();
  if(!data.background.valid)return finish("No reliable motion samples — stopped early. No timing applied.");
  if(data.background.highMotion)return finish("Excess background motion — stopped early. Keep phone still and switch off vibration sources.");
  if(discovery){const r=await quickStage(mine,eventAt,"Scanning frequencies",0,1,true,0);if(!r)return;data.discovery=discoverBands(r.captured,r.base,data.background);lastDiscovery=null;
   if(multi){data.discoveryTimestamps=timestampSummary(r.captured);data.multiChannel=discoverChannels(r.captured,r.base,data.channelBackgrounds);const best=data.multiChannel.selected;
    if(best){quickBand.value=String(best.band);quickChannel.value=best.channel;lastDiscovery={route:currentRoute,band:best.band,channel:best.channel};return finish("Exploratory frequency/channel selected — run Quick timing to verify. No offset applied.");}
    return finish("No exploratory frequency/channel candidate — stopped. No timing applied.");
   }
   const best=data.discovery.candidates[0];if(best!==undefined){quickBand.value=String(best);finish("Frequency candidate found — selected for Quick timing. No timing applied.");}else finish("No reliable frequency candidate — stopped. No timing applied.");return;
  }
  if(multi&&!data.channelBackgrounds.some(x=>x.id===channel&&x.valid))return finish("Selected sensor channel unavailable — run discovery first.");
  if(fast)return await continuousTiming(mine,eventAt,band,channel);
  for(const p of [{name:"normal",delay:0,gain:1},{name:"muted",delay:0,gain:0},{name:"plus100",delay:.1,gain:1},{name:"return",delay:0,gain:1}]){
   const r=await quickStage(mine,eventAt,p.name,p.delay,p.gain,false,band);if(!r)return;
   const analysis=multi?enhancedAnalysis(r.captured,r.base,channel):analyze(r.captured,r.base,QUICK_PATTERN,QUICK_SLOT,{minSamples:Math.ceil((QUICK_PATTERN.length*QUICK_SLOT+1.7)*25*.85)});
   data.stages.push({name:p.name,testSignalGain:p.gain,insertedDelayMs:p.delay*1000,scheduledReferenceCtx:r.base,scheduledAudioCtx:r.base+p.delay,analysis,interrupted:false,...(multi?{timestamps:timestampSummary(r.captured)}:{})});data.quickControls=multi?enhancedControls(data.stages):quickControls(data.stages);data.browserLatency.push(browserSnapshot(p.name));render();
   if(!analysis.valid||analysis.source!==(multi?channel:data.background.source)||(p.gain===1&&!analysis.detected)||(p.gain===0&&(analysis.detected||quickDb(data.stages[0].analysis.rms,analysis.rms)<(multi?3:6))))return finish("Signal/control failed at "+p.name+" — stopped early. No timing applied.");
   if(p.name==="plus100"&&Math.abs(analysis.candidateLagMs-data.stages[0].analysis.candidateLagMs-100)>35)return finish("Injected delay control failed — stopped early. No timing applied.");
  }
  finish(data.quickControls.passed?"Quick timing controls passed — combined delay only. No offset applied.":data.quickControls.weakEvidence?"Weak exploratory timing evidence — strict controls not passed. No offset applied.":"Quick timing controls failed — no offset applied.");
 }catch(e){if(active&&mine===token)finish(String(e));}
}

start.onclick=async()=>{
 if(isQuick())return runQuick();
 if(active)return;active=true;token++;const mine=token,aba=modeSelect.value==="aba";
 routeIndex=0;currentRoute=null;phase=0;raw=[];rows=[];collect=false;start.disabled=true;modeSelect.disabled=true;stop.hidden=false;
 data={build:"0.6.97",mode:aba?"bass-motion-route-aba":"bass-motion-relative-automatic",automatic:true,applied:false,absoluteLatencyMs:null,userAgent:navigator.userAgent,stages:[],events:[],eventCount:0,pattern:PATTERN,slotSec:SLOT,frequenciesHz:[47,73,91],notes:"Known envelope scheduled through Web Audio destination with xListen keepalive. DeviceMotion handler graph time, not physical sensor timestamp. Automatic zero gain on test source only. User confirms output once per group. No mic or camera. Route comparison uses a fresh context per route after user handoff; each group compares scheduled graph time to sensor handler graph time. Never an absolute speaker delay."};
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