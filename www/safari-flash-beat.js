/* Safari Lab only. No show sync, calibration writes, capture or sensor access. */
function sample(t,length=.085){
  const env=Math.min(1,t/.002)*Math.exp(-t/.017)*Math.min(1,Math.max(0,(length-t)/.005));
  return .25*env*(.65*Math.sin(2*Math.PI*155*t)+.35*Math.sin(2*Math.PI*880*t));
}
function nativeBeatAfter(now,advanceMs,period=1.8){
  // First beat at 1.8 s, then an exact grid. Both beat and flash must be future.
  const lead=.40+Math.max(0,-advanceMs/1000);
  return Math.max(1,Math.ceil((now+lead)/period))*period;
}
function makeBeatWav(seconds=180,fs=24000,period=1.8){
  const n=Math.round(seconds*fs),b=new ArrayBuffer(44+n*2),d=new DataView(b);
  function str(at,s){for(let i=0;i<s.length;i++)d.setUint8(at+i,s.charCodeAt(i));}
  str(0,"RIFF");d.setUint32(4,36+n*2,true);str(8,"WAVE");str(12,"fmt ");
  d.setUint32(16,16,true);d.setUint16(20,1,true);d.setUint16(22,1,true);
  d.setUint32(24,fs,true);d.setUint32(28,fs*2,true);d.setUint16(32,2,true);d.setUint16(34,16,true);
  str(36,"data");d.setUint32(40,n*2,true);
  const stride=Math.round(period*fs),len=Math.ceil(.085*fs);
  for(let at=stride;at+len<=n;at+=stride)for(let i=0;i<len;i++)d.setInt16(44+2*(at+i),Math.round(sample(i/fs)*32767),true);
  return b;
}
function miniShowCore(){
 const period=5.6,lead=1.5,fs=24000,seconds=170,hold=.20;
 // Original asymmetric phrase: pitch and timbre change with each prop.
 const cues=[
  {t:0,prop:"tree",hz:130.81,kind:"kick"},
  {t:.48,prop:"arch1",hz:523.25,kind:"bell"},
  {t:.96,prop:"arch2",hz:659.25,kind:"bell"},
  {t:1.52,prop:"windows",hz:196,kind:"snare"},
  {t:2.24,prop:"canes",hz:783.99,kind:"bell"},
  {t:2.56,prop:"star",hz:1046.5,kind:"bell"},
  {t:3.28,prop:"tree",hz:146.83,kind:"kick"},
  {t:3.76,prop:"all",hz:523.25,kind:"chord"}
 ];
 const props=["tree","arch1","arch2","windows","canes","star"];
 const nextStart=(now,lo=-200)=>lead+Math.max(0,Math.ceil((now+.40+Math.max(0,-lo/1000)-lead)/period))*period;
 function phase(start,ms){const advance=ms/1000;return {beat:start,visuals:cues.map(c=>({at:start+c.t+advance,prop:c.prop,shown:false})),done:Math.max(start+4.14,start+cues[cues.length-1].t+advance+hold)};}
 function phrase(){
  const d=new Int16Array(Math.round(period*fs));
  for(const cue of cues){
   const at=Math.round(cue.t*fs),n=Math.round((cue.kind==="chord"?.32:cue.kind==="bell"?.23:.16)*fs);
   for(let i=0;i<n;i++){
    const t=i/fs,env=Math.min(1,t/.002)*Math.min(1,(n-i)/(fs*.008));
    let y=0;
    if(cue.kind==="kick")y=.40*Math.sin(2*Math.PI*(52*t+1.1*(1-Math.exp(-t/.018))))*Math.exp(-t/.045)+.08*Math.sin(2*Math.PI*cue.hz*t)*Math.exp(-t/.035);
    else if(cue.kind==="snare"){const noise=(Math.sin((i+1)*78.233)*43758.5453)%1;y=.20*noise*Math.exp(-t/.035)+.15*Math.sin(2*Math.PI*cue.hz*t)*Math.exp(-t/.045);}
    else if(cue.kind==="chord")y=.15*(Math.sin(2*Math.PI*cue.hz*t)+Math.sin(2*Math.PI*cue.hz*1.25*t)+Math.sin(2*Math.PI*cue.hz*1.5*t))*Math.exp(-t/.09);
    else y=.27*(Math.sin(2*Math.PI*cue.hz*t)+.28*Math.sin(2*Math.PI*cue.hz*2.01*t))*Math.exp(-t/.065);
    d[at+i]=Math.max(-32767,Math.min(32767,d[at+i]+Math.round(y*env*32767)));
   }
  }
  return d;
 }
 function wav(duration=seconds){
  const n=Math.round(duration*fs),b=new ArrayBuffer(44+n*2),d=new DataView(b),p=phrase();
  function str(at,s){for(let i=0;i<s.length;i++)d.setUint8(at+i,s.charCodeAt(i));}
  str(0,"RIFF");d.setUint32(4,36+n*2,true);str(8,"WAVE");str(12,"fmt ");d.setUint32(16,16,true);d.setUint16(20,1,true);d.setUint16(22,1,true);d.setUint32(24,fs,true);d.setUint32(28,fs*2,true);d.setUint16(32,2,true);d.setUint16(34,16,true);str(36,"data");d.setUint32(40,n*2,true);
  for(let at=Math.round(lead*fs);at+p.length<=n;at+=p.length)for(let i=0;i<p.length;i++)d.setInt16(44+2*(at+i),p[i],true);
  return b;
 }
 return {period,lead,fs,seconds,hold,cues,props,nextStart,phase,phrase,wav};
}
function flashBeatCore(){
  const initial=()=>({lo:-200,hi:1400,round:0});
  function pair(s,flip=false){
    const q=(s.hi-s.lo)/4,a=s.lo+q,b=s.hi-q;
    return flip?{A:b,B:a}:{A:a,B:b};
  }
  function vote(s,p,choice){
    const mid=(p.A+p.B)/2;
    if(choice==="same")return {lo:Math.min(p.A,p.B),hi:Math.max(p.A,p.B),round:s.round+1};
    if(!["A","B"].includes(choice))return null;
    return {lo:p[choice]<mid?s.lo:mid,hi:p[choice]<mid?mid:s.hi,round:s.round+1};
  }
  function schedule(now,advanceMs){
    const advance=advanceMs/1000,flash=now+.35+Math.max(0,advance);
    const flashes=[flash,flash+.65],beats=flashes.map(t=>t-advance);
    return {flashes,beats,end:Math.max(flashes[1]+.12,beats[1]+1.5)+.12};
  }
  const period=1.8,step=10;
  // Coarse votes determine the initial position only. Preserve the full safe phase range.
  const fineRange=()=>({lo:-200,hi:1400});
  const fineReady=(s,choice)=>choice==="same"||s.round>=2;
  const clamp=(s,ms)=>Math.max(s.lo,Math.min(s.hi,Math.round(ms/step)*step));
  function finePulse(beat,advanceMs){
    // Fixed audio cadence; shift visual reference by the equivalent phase.
    const flash=beat+advanceMs/1000;
    return {beat,flash,done:Math.max(beat+1.5,flash+.12)};
  }
  function fineResult(s,ms,settled){
    if(settled<2||!Number.isFinite(ms)||ms<=s.lo||ms>=s.hi)return null;
    return ms;
  }
  return {initial,pair,vote,schedule,period,step,fineReady,fineRange,clamp,finePulse,fineResult,sample,nativeBeatAfter,makeBeatWav,mini:miniShowCore()};
}
if(typeof module!=="undefined"&&module.exports)module.exports=flashBeatCore();
else (function flashBeatPage(core){
  "use strict";
  const $=id=>document.getElementById(id);
  const build="0.7.15";
  let ctx=null,player=null,el=null,priorSession=null,sources=[],buffer=null,ka=null,mediaUrl=null,kaUrl=null,native=false,mini=false;
  let state=core.initial(),current=null,log=null,busy=false,session=0,active=false,fine=null,raf=0;
  const get=k=>{try{return localStorage.getItem(k);}catch(_){return null;}};
  const isIOS=/iPhone|iPad|iPod/.test(navigator.userAgent)||(/Macintosh/.test(navigator.userAgent)&&navigator.maxTouchPoints>1);
  const requestedShowEngine=()=>{const chosen=get("phonesync.engine");return (chosen?chosen==="webaudio":isIOS&&!get("phonesync.waFail")&&!!(window.AudioContext||window.webkitAudioContext))?"webaudio":"element (default or saved)";};
  const status=s=>{$("status").textContent=s;};
  function render(){
    $("round").textContent=active?(fine?"Fine tuning":mini?"Starting mini-show":"Quick comparison "+Math.min(state.round+1,2)+" of 2"):"";
    $("coarse").hidden=mini||!!fine;
    $("marker").hidden=mini;$("miniStage").hidden=!mini;
    $("testMode").disabled=active;
    $("fine").hidden=!fine;
    $("start").disabled=active||!$("car").checked;
    $("car").disabled=active;$("engine").disabled=active;$("output").disabled=active;
    for(const id of ["a","b","same","replay","neither"])$(id).disabled=!active||!!fine||busy||!current||!current.played;
    if(fine)renderFine();
    $("stop").disabled=!active;
    $("copy").disabled=!log;
    $("report").value=log?JSON.stringify(log,null,2):"";
  }
  function clearSources(){
    for(const n of sources){try{n.stop();}catch(_){}try{n.disconnect();}catch(_){}}
    sources=[];
  }
  function close(){
    cancelAnimationFrame(raf);raf=0;clearSources();$("marker").classList.remove("lit");paintMini(null,0);$("option").textContent="—";
    if(native){for(const a of [el,ka])if(a)try{a.pause();a.removeAttribute('src');a.load();}catch(_){}if(mediaUrl)URL.revokeObjectURL(mediaUrl);if(kaUrl)URL.revokeObjectURL(kaUrl);}
    ka=null;mediaUrl=null;kaUrl=null;
    if(player)try{player.release();}catch(_){}
    else if(ctx)try{ctx.close().catch(()=>{});}catch(_){}
    if(navigator.audioSession&&priorSession!=null)try{navigator.audioSession.type=priorSession;}catch(_){}
    player=null;ctx=null;el=null;buffer=null;priorSession=null;
  }
  function finish(reason,completed=false){
    session++;active=false;busy=false;
    if(log){
      log.status=reason;log.bracketMs=[state.lo,state.hi];
      log.suggestedAdvanceMs=completed&&fine?core.fineResult(core.fineRange(),fine.ms,fine.settled):null;
      if(fine)log.fine={allowedRangeMs:[core.fineRange().lo,core.fineRange().hi],startMs:fine.startMs,selectedMs:fine.ms,stepMs:core.step,periodMs:(mini?core.mini.period:core.period)*1000,settledPulses:fine.settled,adjustments:fine.adjustments,pulseCount:fine.count,maxFlashFrameLateMs:fine.maxLate,...(native?{maxMediaWallDeviationMs:fine.maxClock}:{maxGraphWallDeviationMs:fine.maxClock})};
      if(mini&&fine)log.mini={phraseCount:fine.count,settledPhrases:fine.settled,visualCueCount:fine.cueCount,adjustmentHistory:fine.history,maxCueFrameLateMs:fine.maxLate};
      if(current&&!current.voted)log.unfinishedRound={A:current.A,B:current.B,plays:current.plays};
      const n=log.suggestedAdvanceMs;
      if(n!==null){
        $("result").textContent=(n>=0?"+":"")+n+" ms suggested "+(native?"media-clock":"graph")+" audio advance (report only)";
        status("Finished. Copy the log. Nothing was applied.");
      }else{
        $("result").textContent="No reliable suggestion — "+reason;
        status(reason+" — Nothing was applied. Copy the log or restart.");
      }
    }
    close();fine=null;render();
  }
  function beatBuffer(c){
    const b=c.createBuffer(1,Math.ceil(c.sampleRate*.085),c.sampleRate),d=b.getChannelData(0);
    for(let i=0;i<d.length;i++){
      const t=i/c.sampleRate;
      d[i]=core.sample(t,d.length/c.sampleRate);
    }
    return b;
  }
  function check(id){
    if(!active||id!==session)throw Error("Stopped");
    if(document.hidden||!el||el.paused||el.ended||(native?(el.seeking||el.readyState<2||el.playbackRate!==1):(!ctx||ctx.state!=="running")))throw Error("Playback or screen interrupted; restart");
    if(native&&ka&&ka.paused)throw Error("Standard audio keepalive interrupted; restart");
    if(navigator.audioSession&&navigator.audioSession.type!=="playback")throw Error("Audio session changed; restart");
  }
  async function playOption(label,ms,id){
    check(id);$("option").textContent=label;
    const c=native?el:ctx;
    const first=native?core.nativeBeatAfter(c.currentTime,ms):null;
    const t=native?{beats:[first,first+core.period],flashes:[first+ms/1000,first+core.period+ms/1000],end:Math.max(first+core.period+1.5,first+core.period+ms/1000+.12)+.12}:core.schedule(c.currentTime,ms);
    const originCtx=c.currentTime,originWall=performance.now();
    const errors=[];
    if(!native)for(const at of t.beats){
      const n=c.createBufferSource();n.buffer=buffer;n.connect(player.outputNode());sources.push(n);n.start(at);
    }
    let next=0,litUntil=-1,maxClockError=0;
    await new Promise((resolve,reject)=>{
      function frame(){
        try{
          check(id);
          const now=c.currentTime;
          const clockError=Math.abs((now-originCtx)*1000-(performance.now()-originWall));
          maxClockError=Math.max(maxClockError,clockError);
          if(clockError>100)throw Error("Audio clock interrupted; restart");
          if(next<t.flashes.length&&now>=t.flashes[next]){
            const late=(now-t.flashes[next])*1000;
            if(late>55)throw Error("Screen frame was late; restart");
            errors.push(Math.round(late));litUntil=now+.10;next++;
          }
          $("marker").classList.toggle("lit",now<litUntil);
          if(now>=t.end){
            if(errors.length!==2)throw Error("Missing visual marker");
            resolve();
          }else requestAnimationFrame(frame);
        }catch(e){reject(e);}
      }
      requestAnimationFrame(frame);
    });
    clearSources();$("marker").classList.remove("lit");
    return {option:label,flashFrameLateMs:errors,...(native?{maxMediaWallDeviationMs:Math.round(maxClockError)}:{maxGraphWallDeviationMs:Math.round(maxClockError)})};
  }
  async function playPair(){
    if(!active||busy)return;
    const id=session,p=current;
    busy=true;p.played=false;render();
    status(native?"The beat keeps playing. Compare the two flashes during A and B; ignore beats without flashes.":"Watch the marker and listen. A, then B.");
    const attempt=[];
    try{
      attempt.push(await playOption("A",p.A,id));
      attempt.push(await playOption("B",p.B,id));
      check(id);p.plays.push(attempt);p.played=true;busy=false;
      $("option").textContent="A or B?";
      status("Which sounded closer? If A and B seem the same, choose Both close to start fine tuning.");
      render();
    }catch(e){if(id===session){p.plays.push(attempt);finish(String(e.message||e));}}
  }
  function nextPair(){
    current={...core.pair(state,Math.random()<.5),played:false,voted:false,plays:[]};
    render();playPair();
  }

  function renderFine(){
    const range=core.fineRange();
    $("adjust").min=range.lo;$("adjust").max=range.hi;$("adjust").step=core.step;
    $("adjust").value=fine.ms;
    $("fineValue").textContent=(fine.ms>=0?"+":"")+fine.ms+" ms";
    $("minus").disabled=fine.ms<=range.lo;$("plus").disabled=fine.ms>=range.hi;
    $("done").disabled=fine.settled<2;
  }
  function adjust(ms){
    if(!active||!fine||!Number.isFinite(ms))return;
    const v=core.clamp(core.fineRange(),ms);
    if(v===fine.ms)return;
    fine.ms=v;fine.revision++;fine.settled=0;fine.adjustments++;
    if(mini)fine.history.push({ms:v,phraseCount:fine.count});
    status(mini?"Watch the next complete phrase. Positive moves audio earlier relative to the lights.":"Listen to the next beats after adjusting. Positive moves audio earlier relative to the flash.");
    renderFine();
  }
  function startFine(){
    const id=session,c=native?el:ctx,ms=core.clamp(state,(state.lo+state.hi)/2);
    const f=fine={ms,startMs:ms,revision:0,settled:0,adjustments:0,count:0,maxLate:0,maxClock:0};
    busy=false;clearSources();$("option").textContent="Fine tune";render();
    status("Keep watching and listening. Tap − or + (10 ms), or move the slider. Confirm when the beat and flash match.");
    // Latch each adjustment before scheduling its cycle; never skip or restart audio.
    const lo=core.fineRange().lo;
    const look=.25+Math.max(0,-lo/1000);
    let nextBeat=native?core.nativeBeatAfter(c.currentTime,lo):c.currentTime+look+.12,queue=[],litUntil=-1;
    let clockCtx=c.currentTime,clockWall=performance.now();
    function frame(){
      try{
        check(id);const now=c.currentTime,wall=performance.now();
        const err=Math.abs((now-clockCtx)*1000-(wall-clockWall));
        f.maxClock=Math.max(f.maxClock,Math.round(err));
        if(err>100)throw Error("Audio clock interrupted; restart");
        if(wall-clockWall>=1000){clockCtx=now;clockWall=wall;}
        if(nextBeat-now<=look){
          const pulse=core.finePulse(nextBeat,f.ms);
          if(nextBeat-now<.06||pulse.flash-now<.06)throw Error("Beat scheduling interrupted; restart");
          pulse.revision=f.revision;pulse.flashed=false;
          if(!native){
            const n=c.createBufferSource();n.buffer=buffer;n.connect(player.outputNode());sources.push(n);
            n.onended=()=>{sources=sources.filter(x=>x!==n);try{n.disconnect();}catch(_){}};
            n.start(pulse.beat);
          }
          queue.push(pulse);nextBeat+=core.period;
        }
        for(const p of queue){
          if(!p.flashed&&now>=p.flash){
            const late=(now-p.flash)*1000;
            if(late>55)throw Error("Screen frame was late; restart");
            f.maxLate=Math.max(f.maxLate,Math.round(late));
            p.flashed=true;litUntil=now+.10;
          }
        }
        $("marker").classList.toggle("lit",now<litUntil);
        while(queue.length&&now>=queue[0].done){
          const p=queue.shift();
          if(!p.flashed)throw Error("Missing visual marker");
          f.count++;
          if(p.revision===f.revision){f.settled++;if(f.settled===2){renderFine();status("If the beat and flash match, tap Matches. Otherwise keep adjusting.");}}
        }
        raf=requestAnimationFrame(frame);
      }catch(e){if(id===session)finish(String(e.message||e));}
    }
    raf=requestAnimationFrame(frame);
  }

  function paintMini(prop,brightness){
    for(const name of core.mini.props){
      const node=$("prop-"+name);
      node.style.opacity=(prop==="all"||prop===name)?String(.18+.82*brightness):".18";
    }
  }
  function miniBuffer(c){
    const p=core.mini.phrase(),b=c.createBuffer(1,p.length,core.mini.fs),d=b.getChannelData(0);
    for(let i=0;i<p.length;i++)d[i]=p[i]/32768;
    return b;
  }
  function startMini(){
    const id=session,c=native?el:ctx,m=core.mini;
    const f=fine={ms:0,startMs:0,revision:0,settled:0,adjustments:0,count:0,maxLate:0,maxClock:0,cueCount:0,history:[]};
    busy=false;clearSources();$("option").textContent="Mini light show";render();
    status("Watch the lights and listen to the musical hits. Adjust −/+ until they match.");
    const look=.45;
    let next=native?m.nextStart(c.currentTime):c.currentTime+.65,queue=[],clockCtx=c.currentTime,clockWall=performance.now();
    let last=null;
    function frame(){
      try{
        check(id);const now=c.currentTime,wall=performance.now(),err=Math.abs((now-clockCtx)*1000-(wall-clockWall));
        f.maxClock=Math.max(f.maxClock,Math.round(err));
        if(err>100)throw Error("Audio clock interrupted; restart");
        if(wall-clockWall>=1000){clockCtx=now;clockWall=wall;}
        if(next-now<=look){
          const p=m.phase(next,f.ms);p.revision=f.revision;
          if(next-now<.06||p.visuals[0].at-now<.06)throw Error("Phrase scheduling interrupted; restart");
          if(!native){
            const n=c.createBufferSource();n.buffer=buffer;n.connect(player.outputNode());sources.push(n);
            n.onended=()=>{sources=sources.filter(x=>x!==n);try{n.disconnect();}catch(_){}};
            n.start(next);
          }
          queue.push(p);next+=m.period;
        }
        for(const p of queue)for(const cue of p.visuals){
          if(!cue.shown&&now>=cue.at){
            const late=(now-cue.at)*1000;
            if(late>55)throw Error("Light cue frame was late; restart");
            cue.shown=true;f.cueCount++;f.maxLate=Math.max(f.maxLate,Math.round(late));last=cue;
          }
        }
        const age=last?now-last.at:Infinity;
        paintMini(age<m.hold?last.prop:null,Math.max(0,1-age/m.hold));
        while(queue.length&&now>=queue[0].done){
          const p=queue.shift();
          if(p.visuals.some(x=>!x.shown))throw Error("Missing light cue");
          f.count++;
          if(p.revision===f.revision){f.settled++;if(f.settled===2){renderFine();status("If the lights and music match, tap Matches. Otherwise keep adjusting.");}}
        }
        raf=requestAnimationFrame(frame);
      }catch(e){if(id===session)finish(String(e.message||e));}
    }
    raf=requestAnimationFrame(frame);
  }

  function choose(choice){
    if(!active||fine||busy||!current||!current.played)return;
    const p=current;p.voted=true;
    log.votes.push({round:state.round+1,A:p.A,B:p.B,choice,plays:p.plays});
    if(choice==="neither"){finish("Neither / can’t tell");return;}
    state=core.vote(state,p,choice);
    if(core.fineReady(state,choice)){startFine();return;}
    nextPair();
  }
  $("start").onclick=async()=>{
    if(active||!$("car").checked)return;
    // Lab explicitly exercises the existing WebAudioPlayer even when the normal page
    // has no saved engine. Report the mismatch; never change the normal player setting.
    const showEngine=requestedShowEngine();
    native=$("engine").value==="element";mini=$("testMode").value==="mini";
    const route=get("phonesync.route")==="stream"?"stream":"keepalive";
    const storedHint=get("phonesync.latency");
    const hint=/^(interactive|balanced|playback)$/.test(storedHint||"")?storedHint:"playback";
    const level=parseInt(get("phonesync.kaLevel")||"12",10);
    const streamMs=parseInt(get("phonesync.streamMs")||"40",10);
    state=core.initial();current=null;fine=null;active=true;busy=true;const id=++session;
    log={build,mode:mini?"mini-show-fine":"flash-beat-ab",applied:false,absoluteLatencyMs:null,suggestedAdvanceMs:null,
      sign:"positive = scheduled beat earlier than flash; not a verified total or a residual offset",
      routeConfirmation:$("output").value+" selected by user; actual physical output not independently verified",
      engine:native?"element":"webaudio/"+route,engineBuild:native?null:(typeof WebAudioPlayer==="undefined"?null:WebAudioPlayer.build),requestedLatencyHint:native?null:hint,
      savedShowEngine:showEngine,showEngineMatches:native?showEngine!=="webaudio":showEngine==="webaudio",iosDetected:isIOS,
      userAgent:navigator.userAgent,votes:[],status:"running"};
    if(mini)log.sequence={id:"original-mini-1",periodMs:5600,cues:core.mini.cues.map(c=>({ms:Math.round(c.t*1000),prop:c.prop,kind:c.kind})),startAdvanceMs:0};
    $("result").textContent="";status(native?"Opening the standard HTML audio path…":"Opening the Web Audio show path…");render();
    try{
      priorSession=navigator.audioSession?.type;
      if(navigator.audioSession)navigator.audioSession.type="playback";

      if(native){
        // Real HTMLAudioElement playback, never connected to an AudioContext.
        // WAV is generated locally; its currentTime is the nominal media timeline.
        el=new Audio();el.preload="auto";el.setAttribute("playsinline","");
        el.preservesPitch=false;el.webkitPreservesPitch=false;el.mozPreservesPitch=false;
        mediaUrl=URL.createObjectURL(new Blob([mini?core.mini.wav():core.makeBeatWav()],{type:"audio/wav"}));
        el.src=mediaUrl;
        const pref=get("phonesync.ka");
        let keepalive=Promise.resolve();
        if(pref==="1"||(isIOS&&pref!=="0")){
          ka=new Audio();ka.loop=true;ka.setAttribute("playsinline","");
          kaUrl=keepaliveWavUrl(level);ka.src=kaUrl;
          keepalive=ka.play();
        }
        const play=el.play();
        let timer;
        try{await Promise.race([Promise.all([play,keepalive]),new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error("Standard audio startup timed out")),5000);})]);}finally{clearTimeout(timer);}
        await new Promise(r=>setTimeout(r,500));if(id!==session)return;
        check(id);
        log.startup={elementPaused:el.paused,readyState:el.readyState,sessionType:navigator.audioSession?.type||null,keepalive:!!ka};
        log.browserOutputLatencyMs=null;log.media={format:"PCM WAV",sampleRate:24000,periodMs:mini?5600:1800,clock:"HTMLMediaElement.currentTime",durationSec:mini?170:180,source:mini?"local original musical phrase; not show MP3":"local generated beat; not show MP3"};
        busy=false;if(mini)startMini();else nextPair();return;
      }
      const C=window.AudioContext||window.webkitAudioContext;
      if(!C)throw Error("Web Audio unavailable");
      if(typeof WebAudioPlayer!=="function")throw Error("Show audio engine script did not load. Refresh the page.");
      try{ctx=new C({latencyHint:hint});log.actualLatencyHint=hint;}catch(_){ctx=new C();log.actualLatencyHint="default";}
      log.sampleRate=ctx.sampleRate;
      el=new Audio();el.preload="auto";el.setAttribute("playsinline","");
      el.preservesPitch=false;el.webkitPreservesPitch=false;
      player=new WebAudioPlayer({ctx,el,route,keepaliveLevel:level,streamExtraMs:streamMs});
      // Same gesture-based unlock, media session, keepalive/stream and outputNode as show.
      const unlock=player.unlock(),resume=ctx.resume();
      let startupTimer;
      try{
        await Promise.race([Promise.all([unlock,resume]),new Promise((_,reject)=>{startupTimer=setTimeout(()=>reject(Error("Audio startup timed out. Check CarPlay, then restart.")),5000);})]);
      }finally{clearTimeout(startupTimer);}
      await new Promise(r=>setTimeout(r,500));
      if(id!==session)return;
      log.startup={contextState:ctx.state,elementPaused:el.paused,sessionType:navigator.audioSession?.type||null};
      check(id);
      if(player.route!==route)throw Error("Requested show route unavailable");
      log.browserOutputLatencyMs=Number.isFinite(ctx.outputLatency)?Math.round(ctx.outputLatency*1000):null;
      buffer=mini?miniBuffer(ctx):beatBuffer(ctx);
      busy=false;if(mini)startMini();else nextPair();
    }catch(e){if(id===session)finish(String(e.message||e));}
  };
  $("a").onclick=()=>choose("A");$("b").onclick=()=>choose("B");
  $("same").onclick=()=>choose("same");$("neither").onclick=()=>choose("neither");$("replay").onclick=()=>playPair();
  $("adjust").oninput=()=>adjust(Number($("adjust").value));
  $("minus").onclick=()=>{if(fine)adjust(fine.ms-core.step);};
  $("plus").onclick=()=>{if(fine)adjust(fine.ms+core.step);};
  $("done").onclick=()=>{if(active&&fine&&fine.settled>=2)finish(core.fineResult(core.fineRange(),fine.ms,fine.settled)===null?"Fine adjustment reached range edge":"Subjective fine-tuned estimate",true);};
  $("fineNeither").onclick=()=>{if(active&&fine)finish("Can’t tell in fine tuning");};
  $("stop").onclick=()=>{if(active)finish("Stopped by user");};
  $("car").onchange=render;
  $("copy").onclick=async()=>{
    const value=$("report").value;
    try{await navigator.clipboard.writeText(value);status("Log copied.");}
    catch(_){$("report").focus();$("report").select();$("report").setSelectionRange(0,value.length);try{status(document.execCommand("copy")?"Log copied.":"Select and copy the log.");}catch(_){status("Select and copy the log.");}}
  };
  document.addEventListener("visibilitychange",()=>{if(document.hidden&&active)finish("Screen hidden; interrupted");});
  window.addEventListener("pagehide",()=>{if(active)finish("Page closed; interrupted");});
  mini=$("testMode").value==="mini";
  $("testMode").onchange=()=>{mini=$("testMode").value==="mini";render();};
  $("engine").value=requestedShowEngine()==="webaudio"?"webaudio":"element";
  $("engine").onchange=()=>status("Ready — selected "+($("engine").value==="element"?"Standard Audio":"Web Audio")+". No show settings changed.");
  status("Ready — select output, confirm route and tap Start. Default matches the saved show engine.");
  render();
  window.__xlFlashBeatReady=true;
})(flashBeatCore());
