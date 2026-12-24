/* Optional visitor show control. PIN protection is determined only by the server. */
(function(){
  "use strict";
  const $=id=>document.getElementById(id), card=$("visitorcontrol"), fm=$("fm");
  if(!card||location.protocol!=="https:")return;
  const form=$("visitorform"), pin=$("visitorcode"), button=$("visitorstart"), note=$("visitorguidance");
  const end=$("visitorend"), endNote=$("visitorendnote"), codePrompt=$("visitorcodeprompt");
  const listenDialog=$("listenfirstdialog"), listenMessage=$("listenfirstmessage"), listenDismiss=$("listenfirstdismiss");
  const endDialog=$("endshowdialog"),endForm=$("endshowform"),endPin=$("endshowcode"),endError=$("endshowerror"),endConfirm=$("endshowconfirm"),endCancel=$("endshowcancel");
  const skip=$("visitorskip"),skipNote=$("visitorskipnote"),actions=$("visitoractions");
  const skipDialog=$("skipshowdialog"),skipForm=$("skipshowform"),skipPin=$("skipshowcode"),skipError=$("skipshowerror"),skipConfirm=$("skipshowconfirm"),skipCancel=$("skipshowcancel"),skipNext=$("skipshownext");
  let confirmingRun="",endNotice="",skipRun="",skipTrack="",skipNotice="",skipNoticeUntil=0;
  const validRun=v=>typeof v==="string"&&/^[0-9a-f]{24}$/.test(v);
  const validPin=v=>/^[0-9]{6}$/.test(v);
  function endErrorMessage(msg){if(endError){endError.textContent=msg;endError.hidden=!msg;}}
  function closeEndDialog(){
    confirmingRun="";
    if(endPin)endPin.value="";
    endErrorMessage("");
    if(endDialog&&endDialog.open){if(typeof endDialog.close==="function")endDialog.close();else endDialog.removeAttribute("open");}
  }
  function skipErrorMessage(msg){if(skipError){skipError.textContent=msg;skipError.hidden=!msg;}}
  function closeSkipDialog(){
    skipRun="";skipTrack="";
    if(skipPin)skipPin.value="";
    skipErrorMessage("");
    if(skipDialog&&skipDialog.open){if(typeof skipDialog.close==="function")skipDialog.close();else skipDialog.removeAttribute("open");}
  }
  function showSkipNotice(msg){skipNotice=msg;skipNoticeUntil=Date.now()+10000;}
  let busy=false, retryAfter=0, pending=null, lastPoll=0, status=null, lastStatusAt=0, wasEligible=false, suspended=false;
  function eligible(){return !suspended&&(!fm||!fm.hidden);}
  function listening(){return !!fm||!!(window.phonesync&&window.phonesync.listening);}
  function calibrating(){return !fm&&!!(window.phonesync&&window.phonesync.calibrating);}
  function hide(){card.hidden=true;form.hidden=true;pin.disabled=true;button.disabled=true;pin.value="";note.hidden=true;if(codePrompt)codePrompt.hidden=true;if(end){end.hidden=true;end.disabled=true;}if(endNote)endNote.hidden=true;if(skip){skip.hidden=true;skip.disabled=true;}if(skipNote)skipNote.hidden=true;if(actions)actions.hidden=true;closeEndDialog();closeSkipDialog();}
  function renderEnd(fresh){
    if(!end||!endNote)return;
    const e=fresh&&status&&status.endState, run=fresh&&status&&status.endRunId;
    const show=!!(fresh&&status&&status.canEnd&&validRun(run));
    end.hidden=!show;end.disabled=!show||busy||calibrating();
    // Listening/output selection does not affect show control. A stale or
    // replaced run, or a calibration in progress, does close the dialog.
    if(!show||calibrating()||(confirmingRun&&confirmingRun!==run))closeEndDialog();
    if(endConfirm)endConfirm.disabled=end.disabled||!endPin||!validPin(endPin.value);
    if(endPin)endPin.disabled=busy;
    if(endCancel)endCancel.disabled=busy;
    const messages={starting:"Waiting for the show to start…",requested:"Stop requested — waiting for FPP to confirm.",pending:"The show will end when the current song finishes. Thank you for watching!",unconfirmed:"Stop request was not confirmed. Check the show or contact its owner."};
    const msg=messages[e]||endNotice;
    endNote.hidden=!msg;if(endNote.textContent!==msg)endNote.textContent=msg;
  }
  function renderSkip(fresh){
    if(!skip||!skipNote)return;
    const run=fresh&&status&&status.skipRunId, track=fresh&&status&&status.skipTrackId;
    const show=!!(fresh&&status&&status.canSkip&&validRun(run)&&validRun(track));
    skip.hidden=!show;skip.disabled=!show||busy||calibrating();
    if(!show||calibrating()||(skipRun&&(skipRun!==run||skipTrack!==track))){
      if(skipRun&&!busy&&!calibrating())showSkipNotice("The song changed or can no longer be skipped.");
      closeSkipDialog();
    }
    if(skipConfirm)skipConfirm.disabled=skip.disabled||!skipPin||!validPin(skipPin.value);
    if(skipPin)skipPin.disabled=busy;
    if(skipCancel)skipCancel.disabled=busy;
    const messages={requested:"Skip requested — waiting for the next song…",confirmed:"The next song is playing.",unconfirmed:"Skip request not confirmed. Check the show before trying again."};
    const msg=messages[fresh&&status&&status.skipState]||(Date.now()<skipNoticeUntil?skipNotice:"");
    skipNote.hidden=!msg;if(skipNote.textContent!==msg)skipNote.textContent=msg;
  }
  function renderActions(fresh){
    renderEnd(fresh);renderSkip(fresh);
    if(actions)actions.hidden=(!end||end.hidden)&&(!skip||skip.hidden);
  }
  function render(){
    if(!eligible()||!status||!status.enabled){hide();if(eligible()&&!status)renderActions(false);return;}
    card.hidden=false;
    const fresh=Date.now()-lastStatusAt<10000, ready=fresh&&status.canStart===true;
    const cooling=fresh&&!ready&&status.reason==="cooldown"&&Number.isFinite(status.retryAfterSeconds);
    const wait=cooling?Math.max(0,Math.ceil(status.retryAfterSeconds-(Date.now()-lastStatusAt)/1000)):0;
    const requireCode=status.requireCode!==false;
    const listeningNow=listening(), calibratingNow=calibrating();
    const allowed=ready&&listeningNow&&!calibratingNow&&!busy;
    form.hidden=!(ready||cooling);
    const promptNeeded=!!codePrompt&&ready&&requireCode&&!listeningNow&&!fm&&!busy&&!calibratingNow;
    if(codePrompt)codePrompt.hidden=!promptNeeded;
    pin.hidden=!requireCode||promptNeeded;
    pin.required=requireCode;
    pin.disabled=!allowed||!requireCode;
    button.disabled=!allowed;
    if(!ready||!requireCode||!listeningNow)pin.value="";
    const hint=ready?(requireCode?"Enter your access code to start the show.":"No access code is required for this show."):!fresh?"Show status unavailable. Reconnecting…":cooling?(wait>0?"Start available again in "+wait+"s.":"Checking if the show is ready…"):status.reason==="no_code"?"Show start is not available. Ask the show owner for access.":status.state==="running"?"Show running — enjoy the show!":status.state==="busy"?"Waiting for the show to finish or start.":status.state==="unavailable"?"Show status unavailable. Reconnecting…":"Checking show access…";
    if($("visitorhint").textContent!==hint)$("visitorhint").textContent=hint;
    const title=$("visitortitle"), heading=ready||cooling?"Start the Show":"Show Status";
    if(title&&title.textContent!==heading)title.textContent=heading;
    note.hidden=!ready||!!fm;
    const ios=/iPhone|iPad|iPod/.test(navigator.userAgent)||(/Macintosh/.test(navigator.userAgent)&&navigator.maxTouchPoints>1);
    const phoneSpeaker=!ios&&/Android/.test(navigator.userAgent)&&new URLSearchParams(location.search).get("listen")==="phone";
    const guidance=phoneSpeaker?(!listeningNow?"Tap to listen first, then start the show when available.":calibratingNow?"Finish your current timing test first.":"Phone speaker uses automatic timing. Adjust only if the music does not match the lights."):ios?(!listeningNow?"Tap to listen first, then start the show when available.":calibratingNow?"Finish the current timing test first.":"Check that your listening output is selected. Confirm synchronization when the show plays."):!listeningNow?"Tap to listen first, then follow the Auto-sync guidance before starting the show.":calibratingNow?"Finish your Auto-sync calibration first.":"Use Auto-sync if available, or adjust the audio timing before starting the show.";
    if(!note.hidden&&note.textContent!==guidance)note.textContent=guidance;
    if(status.state==="running")$("visitormessage").textContent="";
    renderActions(fresh);
  }
  function cancelPoll(){
    if(pending){const old=pending;pending=null;old.abort();}
  }
  async function poll(force){
    const e=eligible();
    if(!e){if(wasEligible){cancelPoll();status=null;hide();}wasEligible=false;return;}
    if(!wasEligible){wasEligible=true;force=true;}
    // Never let a stalled/aborted fetch permanently hold the poll lock.
    // A superseded reply cannot affect the page or enable any controls.
    if(pending&&Date.now()-lastPoll>=5000){cancelPoll();lastStatusAt=0;force=true;}
    render();
    if(pending||busy||(!force&&(Date.now()<retryAfter||Date.now()-lastPoll<4000)))return;
    lastPoll=Date.now();
    if(typeof AbortController!=="function")return;
    const c=pending=new AbortController(), timer=setTimeout(()=>c.abort(),3500);
    try{
      const r=await fetch("/visitor/status",{cache:"no-store",signal:c.signal});
      if(pending!==c||!eligible()||busy)return;
      if(!r.ok){
        // Missing endpoints can be transient during an add-on restart/update.
        // Back off rather than permanently disabling status until page refresh.
        retryAfter=Date.now()+(r.status===404||r.status===405?15000:4000);
        status=null;lastStatusAt=0;render();return;
      }
      const s=await r.json();
      if(pending!==c||!eligible()||busy)return;
      const rearmed=!!(status&&status.canStart!==true&&s.canStart===true);
      status=s;lastStatusAt=Date.now();retryAfter=0;
      if(rearmed){$("visitormessage").textContent="";endNotice="";skipNotice="";skipNoticeUntil=0;}
      if(s.endState||!s.canEnd)endNotice="";render();
    }catch(e){
      if(pending===c){lastStatusAt=0;if(status)status={enabled:status.enabled,state:"unavailable",canStart:false,requireCode:status.requireCode};render();}
    }finally{clearTimeout(timer);if(pending===c)pending=null;}
  }
  function focusListen(){
    const listen=$("go");
    if(listen){if(typeof listen.scrollIntoView==="function")listen.scrollIntoView({block:"center"});if(typeof listen.focus==="function")listen.focus({preventScroll:true});}
  }
  function closeListenReminder(){
    if(!listenDialog||!listenDialog.open)return;
    if(typeof listenDialog.close==="function")listenDialog.close();else listenDialog.removeAttribute("open");
    focusListen();
  }
  if(listenDismiss)listenDismiss.addEventListener("click",closeListenReminder);
  if(listenDialog)listenDialog.addEventListener("cancel",e=>{e.preventDefault();closeListenReminder();});
  if(codePrompt)codePrompt.addEventListener("click",()=>{
    render();
    if(codePrompt.hidden||listening()||calibrating())return;
    const androidCar=/Android/.test(navigator.userAgent)&&new URLSearchParams(location.search).get("listen")!=="phone";
    const message=androidCar?"This brings up the Auto-sync guidance for your car or Bluetooth audio. Then enter your access code to start the show.":"Start listening, then enter your access code to start the show.";
    if(listenDialog&&listenMessage&&listenDismiss){
      listenMessage.textContent=message;
      if(!listenDialog.open){try{if(typeof listenDialog.showModal==="function")listenDialog.showModal();else listenDialog.setAttribute("open","");}catch(_){listenDialog.setAttribute("open","");}}
    }else{ $("visitormessage").textContent="Tap to Listen first. "+message;focusListen(); }
  });
  form.addEventListener("submit",async e=>{
    e.preventDefault();
    render();
    if(busy||!eligible()||form.hidden||button.disabled)return;
    const requireCode=status.requireCode!==false, code=requireCode?pin.value:"";
    if(requireCode&&!/^[0-9]{6}$/.test(code)){$("visitormessage").textContent="Enter the six-digit code.";return;}
    pin.value="";busy=true;render();
    $("visitormessage").textContent="Requesting show start…";
    const c=new AbortController(),timer=setTimeout(()=>c.abort(),9000);
    try{
      const r=await fetch("/visitor/start",{method:"POST",cache:"no-store",headers:{"Content-Type":"application/json"},body:JSON.stringify({code}),signal:c.signal});
      const result=await r.json();
      $("visitormessage").textContent=typeof result.message==="string"?result.message:"Show request unavailable.";
      if(r.ok){endNotice="";status={enabled:true,state:"busy",canStart:false,requireCode};}
    }catch(e){$("visitormessage").textContent="Request not confirmed. Check show status before retrying.";status={enabled:true,state:"unavailable",canStart:false,requireCode};}
    finally{clearTimeout(timer);busy=false;render();poll(true);}
  });
  if(endCancel)endCancel.addEventListener("click",()=>{if(!busy)closeEndDialog();});
  if(endDialog)endDialog.addEventListener("cancel",e=>{e.preventDefault();if(!busy)closeEndDialog();});
  if(endPin)endPin.addEventListener("input",()=>{endErrorMessage("");render();});
  if(end)end.addEventListener("click",()=>{
    render();
    if(end.hidden||end.disabled||busy||!endDialog||!endForm||!endPin||!endConfirm||!endCancel||endDialog.open||(skipDialog&&skipDialog.open))return;
    confirmingRun=status.endRunId;endPin.value="";endErrorMessage("");render();
    try{if(typeof endDialog.showModal==="function")endDialog.showModal();else endDialog.setAttribute("open","");}catch(_){endDialog.setAttribute("open","");}
  });
  if(endForm)endForm.addEventListener("submit",async e=>{
    e.preventDefault();render();
    if(!endDialog||!endDialog.open||end.hidden||end.disabled||busy||!validRun(confirmingRun)||status.endRunId!==confirmingRun){if(!busy)closeEndDialog();return;}
    if(!validPin(endPin.value)){endErrorMessage("Enter the six-digit code used to start this show.");return;}
    const code=endPin.value,runId=confirmingRun;
    endPin.value="";endErrorMessage("Requesting graceful stop…");busy=true;render();
    const c=new AbortController(),timer=setTimeout(()=>c.abort(),9000);
    try{
      const r=await fetch("/visitor/end",{method:"POST",cache:"no-store",headers:{"Content-Type":"application/json"},body:JSON.stringify({code,runId}),signal:c.signal});
      let result={};try{result=await r.json();}catch(_){}
      const msg=typeof result.message==="string"?result.message:"Stop request not confirmed. Check show status before retrying.";
      if(r.ok){
        closeEndDialog();endNotice="";status=Object.assign({},status,{canEnd:false,canSkip:false,endState:"requested"});
      }else if(r.status===403||r.status===429){
        // Keep the themed dialog open for a corrected code, with no saved PIN.
        endErrorMessage(r.status===429?"Too many attempts. Try again later.":msg);
      }else{
        closeEndDialog();endNotice=msg;lastStatusAt=0;status=Object.assign({},status,{endState:null,canEnd:false});
      }
    }catch(_){
      closeEndDialog();endNotice="Stop request not confirmed. Check show status before retrying.";lastStatusAt=0;status=Object.assign({},status,{endState:null,canEnd:false});
    }
    finally{clearTimeout(timer);busy=false;render();if(endDialog.open&&endPin&&typeof endPin.focus==="function")endPin.focus();poll(true);}
  });
  if(skipCancel)skipCancel.addEventListener("click",()=>{if(!busy)closeSkipDialog();});
  if(skipDialog)skipDialog.addEventListener("cancel",e=>{e.preventDefault();if(!busy)closeSkipDialog();});
  if(skipPin)skipPin.addEventListener("input",()=>{skipErrorMessage("");render();});
  if(skip)skip.addEventListener("click",()=>{
    render();
    if(skip.hidden||skip.disabled||busy||!skipDialog||!skipForm||!skipPin||!skipConfirm||!skipCancel||skipDialog.open||(endDialog&&endDialog.open))return;
    skipRun=status.skipRunId;skipTrack=status.skipTrackId;skipPin.value="";skipErrorMessage("");
    if(skipNext){const next=typeof status.skipNextSong==="string"?status.skipNextSong:"";skipNext.hidden=!next;skipNext.textContent=next?"Next: "+next.replace(/\.[^.]+$/,""):"";}
    render();
    try{if(typeof skipDialog.showModal==="function")skipDialog.showModal();else skipDialog.setAttribute("open","");}catch(_){skipDialog.setAttribute("open","");}
  });
  if(skipForm)skipForm.addEventListener("submit",async e=>{
    e.preventDefault();render();
    if(!skipDialog||!skipDialog.open||skip.hidden||skip.disabled||busy||!validRun(skipRun)||!validRun(skipTrack)||status.skipRunId!==skipRun||status.skipTrackId!==skipTrack){if(!busy)closeSkipDialog();return;}
    if(!validPin(skipPin.value)){skipErrorMessage("Enter the six-digit code used to start this show.");return;}
    const code=skipPin.value,runId=skipRun,trackId=skipTrack;
    skipPin.value="";skipErrorMessage("Requesting next song…");busy=true;render();
    const c=new AbortController(),timer=setTimeout(()=>c.abort(),13000);
    try{
      const r=await fetch("/visitor/skip",{method:"POST",cache:"no-store",headers:{"Content-Type":"application/json"},body:JSON.stringify({code,runId,trackId}),signal:c.signal});
      let result={};try{result=await r.json();}catch(_){}
      const msg=typeof result.message==="string"?result.message:"Skip request not confirmed. Check the show.";
      if(r.ok){
        closeSkipDialog();skipNotice="";status=Object.assign({},status,{canSkip:false,canEnd:false,skipState:"requested"});
      }else if(r.status===403||r.status===429){
        skipErrorMessage(r.status===429?"Too many attempts. Try again later.":msg);
      }else{
        closeSkipDialog();showSkipNotice(msg);lastStatusAt=0;status=Object.assign({},status,{canSkip:false,canEnd:false,skipState:null});
      }
    }catch(_){
      closeSkipDialog();showSkipNotice("Skip request not confirmed. Check the show.");lastStatusAt=0;status=Object.assign({},status,{canSkip:false,canEnd:false,skipState:null});
    }
    finally{clearTimeout(timer);busy=false;render();if(skipDialog.open&&skipPin&&typeof skipPin.focus==="function")skipPin.focus();poll(true);}
  });
  setInterval(()=>poll(false),250);
  window.addEventListener("pagehide",()=>{suspended=true;cancelPoll();status=null;hide();});
  window.addEventListener("pageshow",()=>{suspended=false;poll(true);});
  // Mobile browsers may pause timers while the screen is locked or another app
  // is foregrounded. Recheck immediately on return, without reloading audio.
  if(typeof document.addEventListener==="function")
    document.addEventListener("visibilitychange",()=>{if(document.visibilityState==="visible")poll(true);});
  window.addEventListener("online",()=>poll(true));
  window.addEventListener("focus",()=>poll(true));
  poll(true);
})();
