/* Optional visitor show control. PIN protection is determined only by the server. */
(function(){
  "use strict";
  const $=id=>document.getElementById(id), card=$("visitorcontrol"), fm=$("fm");
  if(!card||location.protocol!=="https:")return;
  const form=$("visitorform"), pin=$("visitorcode"), button=$("visitorstart"), note=$("visitorguidance");
  let busy=false, unavailable=false, pending=null, lastPoll=0, status=null, lastStatusAt=0, wasEligible=false;
  function eligible(){return !fm||!fm.hidden;}
  function listening(){return !!fm||!!(window.phonesync&&window.phonesync.listening);}
  function calibrating(){return !fm&&!!(window.phonesync&&window.phonesync.calibrating);}
  function hide(){card.hidden=true;form.hidden=true;pin.disabled=true;button.disabled=true;pin.value="";note.hidden=true;}
  function render(){
    if(!eligible()||!status||!status.enabled){hide();return;}
    card.hidden=false;
    const fresh=Date.now()-lastStatusAt<10000, ready=fresh&&status.canStart===true;
    const requireCode=status.requireCode!==false;
    const listeningNow=listening(), calibratingNow=calibrating();
    const allowed=ready&&listeningNow&&!calibratingNow&&!busy;
    form.hidden=!ready;
    pin.hidden=!requireCode;
    pin.required=requireCode;
    pin.disabled=!allowed||!requireCode;
    button.disabled=!allowed;
    if(!ready||!requireCode||!listeningNow)pin.value="";
    const hint=ready?(requireCode?"Enter the temporary code from the show owner.":"No access code is required for this show."):!fresh?"Show status unavailable.":status.state==="running"?"Show running — enjoy the show!":status.state==="busy"?"A show start is pending or playback is busy.":status.state==="unavailable"?"Show status unavailable.":status.reason==="no_code"?"Show start is not available. Ask the show owner for access.":"Checking show access…";
    if($("visitorhint").textContent!==hint)$("visitorhint").textContent=hint;
    note.hidden=!ready||!!fm;
    const ios=/iPhone|iPad|iPod/.test(navigator.userAgent)||(/Macintosh/.test(navigator.userAgent)&&navigator.maxTouchPoints>1);
    const phoneSpeaker=!ios&&/Android/.test(navigator.userAgent)&&new URLSearchParams(location.search).get("listen")==="phone";
    const guidance=phoneSpeaker?(!listeningNow?"Tap to listen first, then start the show when available.":calibratingNow?"Finish your current timing test first.":"Phone speaker uses automatic timing. Adjust only if the music does not match the lights."):ios?(!listeningNow?"Tap to listen first, then start the show when available.":calibratingNow?"Finish the current timing test first.":"Check that your listening output is selected. Confirm synchronization when the show plays."):!listeningNow?"Tap to listen first, then follow the Auto-sync guidance before starting the show.":calibratingNow?"Finish your Auto-sync calibration first.":"Use Auto-sync if available, or adjust the audio timing before starting the show.";
    if(!note.hidden&&note.textContent!==guidance)note.textContent=guidance;
    if(status.state==="running")$("visitormessage").textContent="";
  }
  async function poll(force){
    const e=eligible();
    if(!e){if(wasEligible){status=null;hide();}wasEligible=false;return;}
    if(!wasEligible){wasEligible=true;force=true;}
    render();
    if(unavailable&&!force)return;
    if(pending||busy||(!force&&Date.now()-lastPoll<4000))return;
    lastPoll=Date.now();
    if(typeof AbortController!=="function")return;
    const c=pending=new AbortController(), timer=setTimeout(()=>c.abort(),3500);
    try{
      const r=await fetch("/visitor/status",{cache:"no-store",signal:c.signal});
      if(pending!==c||!eligible()||busy)return;
      if(!r.ok){if(r.status===404||r.status===405)unavailable=true;status=null;render();return;}
      const s=await r.json();
      if(pending!==c||!eligible()||busy)return;
      status=s;lastStatusAt=Date.now();render();
    }catch(e){
      if(pending===c){if(status)status={enabled:status.enabled,state:"unavailable",canStart:false,requireCode:status.requireCode};render();}
    }finally{clearTimeout(timer);if(pending===c)pending=null;}
  }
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
      if(r.ok)status={enabled:true,state:"busy",canStart:false,requireCode};
    }catch(e){$("visitormessage").textContent="Request not confirmed. Check show status before retrying.";status={enabled:true,state:"unavailable",canStart:false,requireCode};}
    finally{clearTimeout(timer);busy=false;render();poll(true);}
  });
  setInterval(()=>poll(false),250);
  window.addEventListener("pagehide",()=>{if(pending)pending.abort();pending=null;status=null;hide();});
  poll(true);
})();
