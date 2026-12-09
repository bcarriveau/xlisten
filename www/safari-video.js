(()=>{"use strict";
function summary(rows){
 const med=a=>{const v=a.filter(Number.isFinite).sort((a,b)=>a-b);return v.length?(v[Math.floor((v.length-1)/2)]+v[Math.floor(v.length/2)])/2:null;};
 const stat=a=>{const v=a.filter(Number.isFinite).sort((a,b)=>a-b);if(!v.length)return null;const m=med(v);return {n:v.length,median:m,p10:v[Math.floor((v.length-1)*.1)],p90:v[Math.floor((v.length-1)*.9)],mad:med(v.map(x=>Math.abs(x-m)))};};
 if(rows.length<2)return {frames:rows.length,valid:false};
 const first=rows[0],last=rows[rows.length-1],elapsed=last.now-first.now,advance=(last.media-first.media)*1000;
 const gaps=rows.slice(1).map((r,i)=>r.now-rows[i].now);
 const skipped=rows.slice(1).reduce((n,r,i)=>n+Math.max(0,(r.frames-rows[i].frames)-1),0);
 const frameOffset=stat(rows.map(r=>r.expected-r.media*1000));
 const clockOffset=stat(rows.map(r=>r.read-r.current*1000));
 return {frames:rows.length,elapsedMs:elapsed,mediaAdvanceMs:advance,rate:advance/elapsed,maxCallbackGapMs:Math.max(...gaps),skippedFrames:skipped,valid:rows.length>=100&&elapsed>=11000&&Math.abs(advance/elapsed-1)<.01&&Math.max(...gaps)<500&&rows.every(r=>!r.paused&&!r.hidden&&!r.seeking&&r.ready>=2&&[r.expected,r.present,r.media,r.current,r.now,r.read].every(Number.isFinite)),frameClockEpochMs:frameOffset,mediaClockEpochMs:clockOffset,frameAheadOfCallbackMs:stat(rows.map(r=>r.expected-r.now)),presentationVsExpectedMs:stat(rows.map(r=>r.present-r.expected)),frameVsPlayerMs:stat(rows.map(r=>(r.media-r.current)*1000)),frameVsPlayerAtExpectedMs:stat(rows.map(r=>(r.media-r.current)*1000-(r.expected-r.read))),decodeMs:stat(rows.map(r=>r.decode))};
}
function compare(stages){
 if(stages.length!==3||!stages.every(s=>s.stats.valid&&s.confirmed))return {status:"Inconclusive — incomplete or unstable route sections"};
 const keys=["frameClockEpochMs","mediaClockEpochMs","frameAheadOfCallbackMs","frameVsPlayerMs","frameVsPlayerAtExpectedMs","presentationVsExpectedMs"];
 const metrics={};
 for(const k of keys){const [a,b,c]=stages.map(s=>s.stats[k]?.median);if(![a,b,c].every(Number.isFinite))continue;metrics[k]={phone1:a,carplay:b,phone2:c,carMinusPhone1:b-a,carMinusPhone2:b-c,phoneReturn:c-a};}
 return {status:"Three stable sections captured — clock comparison only",metrics,warning:"Global epoch changes can reflect pauses or handoff buffering. Local frame-vs-player differences are not independent measurements of sound output. No automatic latency inference."};
}

const $=id=>document.getElementById(id),v=$("video"),start=$("start"),next=$("next"),stop=$("stop"),status=$("status"),report=$("report");
const routeNames=["iPhone speaker — first","CarPlay vehicle speakers","iPhone speaker — return"];
let data=null,rows=[],allRows=[],active=false,token=0,callback=0,assetUrl="",phase=-1,collect=false,phaseEvents=0,prepAt=0;
const clock=()=>performance.now();
function show(s){status.textContent=s;}
function render(){if(data)report.value=JSON.stringify({...data,comparison:compare(data.stages)},null,2);}
function log(type,extra={}){if(!data||!active)return;data.events.push({type,atMs:clock(),mediaTime:v.currentTime,phase,...extra});}
for(const type of ["play","playing","pause","waiting","stalled","seeking","seeked","ended","ratechange","error"])v.addEventListener(type,()=>log(type));
document.addEventListener("visibilitychange",()=>log("visibility",{hidden:document.hidden}));
v.addEventListener("webkitcurrentplaybacktargetiswirelesschanged",()=>log("wireless-target",{wireless:v.webkitCurrentPlaybackTargetIsWireless}));
function frame(now,m){if(!active)return;const before=clock(),current=v.currentTime,after=clock();if(collect)rows.push({now,read:(before+after)/2,current,media:m.mediaTime,expected:m.expectedDisplayTime,present:m.presentationTime,frames:m.presentedFrames,decode:Number.isFinite(m.processingDuration)?m.processingDuration*1000:null,paused:v.paused,hidden:document.hidden,seeking:v.seeking,ready:v.readyState});callback=v.requestVideoFrameCallback(frame);}
const wait=ms=>new Promise(r=>setTimeout(r,ms));
function finish(reason){if(!active)return;active=false;token++;collect=false;try{v.cancelVideoFrameCallback(callback);}catch(_){}v.pause();next.hidden=true;stop.hidden=true;start.disabled=false;data.status=reason;data.finishedAtMs=clock();render();show(reason);}
function prompt(){if(phase>=3){finish("Finished — no latency estimate or offset applied");return;}next.hidden=false;next.disabled=false;next.textContent="Confirm "+routeNames[phase];show("Step "+(phase+1)+" of 3: switch audio output to "+routeNames[phase]+" in Control Center, return here, listen, and tap Confirm. Keep the SAME video playing; do not seek or pause.");}
async function section(){
 const mine=token;next.disabled=true;next.hidden=true;const chosen=phase;
 const confirmAt=clock(),confirmMedia=v.currentTime;
 log("route-confirmed",{route:routeNames[phase]});
 if(v.paused){log("handoff-paused");try{await v.play();}catch(e){finish("Could not resume video after handoff: "+e);return;}}
 if(v.duration-v.currentTime<20){finish("Not enough video remaining; restart the test");return;}
 show("Settling "+routeNames[chosen]+" — keep Safari visible, 4 seconds");
 await wait(4000);if(!active||mine!==token)return;
 rows=[];collect=true;phaseEvents=data.events.length;prepAt=clock();
 while(active&&mine===token&&clock()-prepAt<12000){show("Measuring "+routeNames[chosen]+" — "+Math.max(1,Math.ceil((12000-clock()+prepAt)/1000))+" s; keep Safari open");await wait(200);}
 if(!active||mine!==token)return;
 collect=false;const stats=summary(rows);const interruptions=data.events.slice(phaseEvents).filter(e=>["pause","waiting","stalled","seeking","seeked","ended","ratechange","error","visibility","wireless-target"].includes(e.type));if(interruptions.length)stats.valid=false;
 data.stages.push({route:routeNames[chosen],confirmed:true,confirmAtMs:confirmAt,confirmMediaSec:confirmMedia,stats,interruptions});allRows.push({route:routeNames[chosen],rows:rows.slice()});render();phase++;
 prompt();
}
next.onclick=()=>{section().catch(e=>finish(String(e)));};
stop.onclick=()=>finish("Stopped — partial report only");
start.onclick=async()=>{if(active||!assetUrl)return;start.disabled=true;stop.hidden=false;active=true;token++;phase=0;rows=[];allRows=[];data={build:"0.6.91",mode:"native-video-route-aba",applied:false,absoluteLatencyMs:null,userAgent:navigator.userAgent,asset:{durationSec:v.duration,video:"H.264 30 fps",audio:"AAC 48 kHz, 440 Hz pulsed tone",fullyPreloaded:true},events:[],stages:[],notes:"One native MP4 element. No microphone, camera, WebAudio, seek or restart between sections requested. User verifies actual audible route. Frame timing is not physical audio output timing."};render();
 try{if(!v.requestVideoFrameCallback)throw Error("requestVideoFrameCallback not available");v.currentTime=0;await v.play();callback=v.requestVideoFrameCallback(frame);prompt();}catch(e){finish("Cannot start video: "+e);}};
$("copy").onclick=async()=>{render();try{await navigator.clipboard.writeText(report.value);show("Compact report copied");}catch(_){report.select();document.execCommand("copy");}};
$("export").onclick=()=>{if(!data)return;const u=URL.createObjectURL(new Blob([JSON.stringify({...data,comparison:compare(data.stages),rawFrames:allRows},null,2)],{type:"application/json"}));const a=document.createElement("a");a.href=u;a.download="xlisten-video-timing-"+Date.now()+".json";a.click();setTimeout(()=>URL.revokeObjectURL(u),30000);};
(async()=>{try{show("Preloading the entire MP4…");const r=await fetch("safari-video-test.mp4?v=0.6.91",{cache:"no-store"});if(!r.ok)throw Error("MP4 HTTP "+r.status);const b=await r.blob();if(b.size<1000)throw Error("MP4 too small");assetUrl=URL.createObjectURL(new Blob([b],{type:"video/mp4"}));v.src=assetUrl;await new Promise((resolve,reject)=>{if(v.readyState>=1)return resolve();v.addEventListener("loadedmetadata",resolve,{once:true});v.addEventListener("error",()=>reject(Error("MP4 decode failed")),{once:true});setTimeout(()=>reject(Error("MP4 metadata timeout")),15000);});if(v.duration<150)throw Error("Unexpected MP4 duration");if(!v.requestVideoFrameCallback)throw Error("Video frame callbacks unavailable");start.disabled=false;show("Ready. Choose iPhone speaker in Control Center before starting, or switch at step 1. Keep volume comfortable.");}catch(e){show(String(e));}})();
})();