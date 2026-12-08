/* Safari Lab only. No show sync, calibration writes, capture or sensor access. */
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
  return {initial,pair,vote,schedule,period,step,fineReady,clamp,finePulse,fineResult};
}
if(typeof module!=="undefined"&&module.exports)module.exports=flashBeatCore();
else (function flashBeatPage(core){
  "use strict";
  const $=id=>document.getElementById(id);
  const build="0.7.00";
  let ctx=null,player=null,el=null,priorSession=null,sources=[],buffer=null;
  let state=core.initial(),current=null,log=null,busy=false,session=0,active=false,fine=null,raf=0;
  const get=k=>{try{return localStorage.getItem(k);}catch(_){return null;}};
  const isIOS=/iPhone|iPad|iPod/.test(navigator.userAgent)||(/Macintosh/.test(navigator.userAgent)&&navigator.maxTouchPoints>1);
  const requestedShowEngine=()=>get("phonesync.engine")==="webaudio"?"webaudio":"element (default or saved)";
  const status=s=>{$("status").textContent=s;};
  function render(){
    $("round").textContent=active?(fine?"Fine tuning":"Quick comparison "+Math.min(state.round+1,2)+" of 2"):"";
    $("coarse").hidden=!!fine;
    $("fine").hidden=!fine;
    $("start").disabled=active||!$("car").checked;
    $("car").disabled=active;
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
    cancelAnimationFrame(raf);raf=0;clearSources();$("marker").classList.remove("lit");$("option").textContent="—";
    if(player)try{player.release();}catch(_){}
    else if(ctx)try{ctx.close().catch(()=>{});}catch(_){}
    if(navigator.audioSession&&priorSession!=null)try{navigator.audioSession.type=priorSession;}catch(_){}
    player=null;ctx=null;el=null;buffer=null;priorSession=null;
  }
  function finish(reason,completed=false){
    session++;active=false;busy=false;
    if(log){
      log.status=reason;log.bracketMs=[state.lo,state.hi];
      log.suggestedAdvanceMs=completed&&fine?core.fineResult(state,fine.ms,fine.settled):null;
      if(fine)log.fine={startMs:fine.startMs,selectedMs:fine.ms,stepMs:core.step,periodMs:core.period*1000,settledPulses:fine.settled,adjustments:fine.adjustments,pulseCount:fine.count,maxFlashFrameLateMs:fine.maxLate,maxGraphWallDeviationMs:fine.maxClock};
      if(current&&!current.voted)log.unfinishedRound={A:current.A,B:current.B,plays:current.plays};
      const n=log.suggestedAdvanceMs;
      if(n!==null){
        $("result").textContent=(n>=0?"+":"")+n+" ms suggested graph audio advance (report only)";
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
      const env=Math.min(1,t/.002)*Math.exp(-t/.017)*Math.min(1,(d.length-i)/(c.sampleRate*.005));
      d[i]=.25*env*(.65*Math.sin(2*Math.PI*155*t)+.35*Math.sin(2*Math.PI*880*t));
    }
    return b;
  }
  function check(id){
    if(!active||id!==session)throw Error("Stopped");
    if(document.hidden||!ctx||ctx.state!=="running"||el.paused)throw Error("Playback or screen interrupted; restart");
    if(navigator.audioSession&&navigator.audioSession.type!=="playback")throw Error("Audio session changed; restart");
  }
  async function playOption(label,ms,id){
    check(id);$("option").textContent=label;
    const c=ctx,t=core.schedule(c.currentTime,ms);
    const originCtx=c.currentTime,originWall=performance.now();
    const errors=[];
    for(const at of t.beats){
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
    return {option:label,flashFrameLateMs:errors,maxGraphWallDeviationMs:Math.round(maxClockError)};
  }
  async function playPair(){
    if(!active||busy)return;
    const id=session,p=current;
    busy=true;p.played=false;render();
    status("Watch the marker and listen. A, then B.");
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
    $("adjust").min=state.lo;$("adjust").max=state.hi;$("adjust").step=core.step;
    $("adjust").value=fine.ms;
    $("fineValue").textContent=(fine.ms>=0?"+":"")+fine.ms+" ms";
    $("minus").disabled=fine.ms<=state.lo;$("plus").disabled=fine.ms>=state.hi;
    $("done").disabled=fine.settled<2;
  }
  function adjust(ms){
    if(!active||!fine||!Number.isFinite(ms))return;
    const v=core.clamp(state,ms);
    if(v===fine.ms)return;
    fine.ms=v;fine.revision++;fine.settled=0;fine.adjustments++;
    status("Listen to the next beats after adjusting. Positive moves audio earlier relative to the flash.");
    renderFine();
  }
  function startFine(){
    const id=session,c=ctx,ms=core.clamp(state,(state.lo+state.hi)/2);
    const f=fine={ms,startMs:ms,revision:0,settled:0,adjustments:0,count:0,maxLate:0,maxClock:0};
    busy=false;clearSources();$("option").textContent="Fine tune";render();
    status("Keep watching and listening. Tap − or + (10 ms), or move the slider. Confirm when the beat and flash match.");
    // Latch each adjustment before scheduling its cycle; never skip or restart audio.
    const look=.25+Math.max(0,-state.lo/1000);
    let nextBeat=c.currentTime+look+.12,queue=[],litUntil=-1;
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
          const n=c.createBufferSource();n.buffer=buffer;n.connect(player.outputNode());sources.push(n);
          n.onended=()=>{sources=sources.filter(x=>x!==n);try{n.disconnect();}catch(_){}};
          n.start(pulse.beat);queue.push(pulse);nextBeat+=core.period;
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
    const route=get("phonesync.route")==="stream"?"stream":"keepalive";
    const storedHint=get("phonesync.latency");
    const hint=/^(interactive|balanced|playback)$/.test(storedHint||"")?storedHint:"playback";
    const level=parseInt(get("phonesync.kaLevel")||"12",10);
    const streamMs=parseInt(get("phonesync.streamMs")||"40",10);
    state=core.initial();current=null;fine=null;active=true;busy=true;const id=++session;
    log={build,mode:"flash-beat-ab",applied:false,absoluteLatencyMs:null,suggestedAdvanceMs:null,
      sign:"positive = graph beat earlier than flash; not a verified total or a residual offset",
      routeConfirmation:"CarPlay selected by user; actual physical output not independently verified",
      engine:"webaudio/"+route,engineBuild:typeof WebAudioPlayer==="undefined"?null:WebAudioPlayer.build,requestedLatencyHint:hint,
      savedShowEngine:showEngine,showEngineMatches:showEngine==="webaudio",iosDetected:isIOS,
      userAgent:navigator.userAgent,votes:[],status:"running"};
    $("result").textContent="";status("Opening the Web Audio show path…");render();
    try{
      priorSession=navigator.audioSession?.type;
      if(navigator.audioSession)navigator.audioSession.type="playback";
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
      buffer=beatBuffer(ctx);
      busy=false;nextPair();
    }catch(e){if(id===session)finish(String(e.message||e));}
  };
  $("a").onclick=()=>choose("A");$("b").onclick=()=>choose("B");
  $("same").onclick=()=>choose("same");$("neither").onclick=()=>choose("neither");$("replay").onclick=()=>playPair();
  $("adjust").oninput=()=>adjust(Number($("adjust").value));
  $("minus").onclick=()=>{if(fine)adjust(fine.ms-core.step);};
  $("plus").onclick=()=>{if(fine)adjust(fine.ms+core.step);};
  $("done").onclick=()=>{if(active&&fine&&fine.settled>=2)finish(core.fineResult(state,fine.ms,fine.settled)===null?"Fine adjustment reached range edge":"Subjective fine-tuned estimate",true);};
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
  status("Ready — check CarPlay and tap Start. "+(requestedShowEngine()==="webaudio"?"Saved Web Audio player matched.":"Lab uses Web Audio; normal player is not saved as Web Audio on this origin."));
  render();
  window.__xlFlashBeatReady=true;
})(flashBeatCore());
