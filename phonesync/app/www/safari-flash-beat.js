/* Safari Lab only. No show sync, calibration writes, capture or sensor access. */
function flashBeatCore(){
  const initial=()=>({lo:-200,hi:1400,round:0});
  function pair(s,flip=false){
    const q=(s.hi-s.lo)/4;
    const a=s.lo+q,b=s.hi-q;
    return flip?{A:b,B:a}:{A:a,B:b};
  }
  function vote(s,p,choice){
    if(!["A","B"].includes(choice))return null;
    const mid=(p.A+p.B)/2;
    return {lo:p[choice]<mid?s.lo:mid,hi:p[choice]<mid?mid:s.hi,round:s.round+1};
  }
  function result(s){
    if(s.round!==6||s.lo===-200||s.hi===1400)return null;
    return Math.round((s.lo+s.hi)/2);
  }
  function schedule(now,advanceMs){
    // Positive advance = audio graph beat EARLIER than the visual reference.
    const advance=advanceMs/1000, flash=now+.35+Math.max(0,advance);
    const flashes=[flash,flash+.65],beats=flashes.map(t=>t-advance);
    return {flashes,beats,end:Math.max(flashes[1]+.12,beats[1]+1.5)+.12};
  }
  return {initial,pair,vote,result,schedule};
}
if(typeof module!=="undefined"&&module.exports)module.exports=flashBeatCore();
else (function flashBeatPage(core){
  "use strict";
  const $=id=>document.getElementById(id);
  const build="0.6.99";
  let ctx=null,player=null,el=null,priorSession=null,sources=[],buffer=null;
  let state=core.initial(),current=null,log=null,busy=false,session=0,active=false;
  const get=k=>{try{return localStorage.getItem(k);}catch(_){return null;}};
  const isIOS=/iPhone|iPad|iPod/.test(navigator.userAgent)||(/Macintosh/.test(navigator.userAgent)&&navigator.maxTouchPoints>1);
  const requestedShowEngine=()=>get("phonesync.engine")==="webaudio"?"webaudio":"element (default or saved)";
  const status=s=>{$("status").textContent=s;};
  function render(){
    $("round").textContent=active?"Round "+Math.min(state.round+1,6)+" of 6":"";
    $("start").disabled=active||!$("car").checked;
    $("car").disabled=active;
    for(const id of ["a","b","replay","neither"])$(id).disabled=!active||busy||!current||!current.played;
    $("stop").disabled=!active;
    $("copy").disabled=!log;
    $("report").value=log?JSON.stringify(log,null,2):"";
  }
  function clearSources(){
    for(const n of sources){try{n.stop();}catch(_){}try{n.disconnect();}catch(_){}}
    sources=[];
  }
  function close(){
    clearSources();$("marker").classList.remove("lit");$("option").textContent="—";
    if(player)try{player.release();}catch(_){}
    else if(ctx)try{ctx.close().catch(()=>{});}catch(_){}
    if(navigator.audioSession&&priorSession!=null)try{navigator.audioSession.type=priorSession;}catch(_){}
    player=null;ctx=null;el=null;buffer=null;priorSession=null;
  }
  function finish(reason,completed=false){
    session++;active=false;busy=false;
    if(log){
      log.status=reason;log.bracketMs=[state.lo,state.hi];
      log.suggestedAdvanceMs=completed?core.result(state):null;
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
    close();render();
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
      status("Which beat sounded closer to the flash? Your tap is just a vote.");
      render();
    }catch(e){if(id===session){p.plays.push(attempt);finish(String(e.message||e));}}
  }
  function nextPair(){
    current={...core.pair(state,Math.random()<.5),played:false,voted:false,plays:[]};
    render();playPair();
  }
  function choose(choice){
    if(!active||busy||!current||!current.played)return;
    const p=current;p.voted=true;
    log.votes.push({round:state.round+1,A:p.A,B:p.B,choice,plays:p.plays});
    if(choice==="neither"){finish("Neither / can’t tell");return;}
    state=core.vote(state,p,choice);
    if(state.round===6){finish(core.result(state)===null?"Search reached range edge":"Subjective estimate",true);return;}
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
    state=core.initial();current=null;active=true;busy=true;const id=++session;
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
  $("neither").onclick=()=>choose("neither");$("replay").onclick=()=>playPair();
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
