/* Optional protected visitor control; no code is retained or logged. */
(function(){
  "use strict";
  const $=id=>document.getElementById(id), card=$("visitorcontrol"), fm=$("fm");
  if(!card||location.protocol!=="https:")return;
  let busy=false, visible=false, unavailable=false, pending=null, lastPoll=0;
  function eligible(){return !fm||!fm.hidden;}
  function hide(){card.hidden=true;$("visitorform").hidden=true;$("visitorcode").value="";}
  async function poll(force){
    if(!eligible()){hide();visible=false;return;}
    if(unavailable&&!force)return;
    if(pending||busy||(!force&&Date.now()-lastPoll<4000))return;
    lastPoll=Date.now();
    if(typeof AbortController!=="function")return;
    const c=pending=new AbortController(), timer=setTimeout(()=>c.abort(),3500);
    try {
      const r=await fetch("/visitor/status",{cache:"no-store",signal:c.signal});
      if(!r.ok){if(r.status===404||r.status===405)unavailable=true;hide();return;}
      const s=await r.json();
      if(pending!==c||!eligible()||busy)return;
      if(!s.enabled){hide();visible=false;return;}
      const show=!!s.canStart;
      if(!show){$("visitorcode").value="";$("visitorform").hidden=true;}
      card.hidden=false;
      $("visitorform").hidden=!show;
      $("visitorhint").textContent=show?"Enter the temporary code from the show owner.":s.state==="running"?"Show running — enjoy the show!":s.state==="busy"?"A show start is pending or playback is busy.":s.state==="unavailable"?"Show status unavailable.":s.reason==="no_code"?"Show start is not available. Ask the show owner for access.":"Checking show access…";
      if(show)visible=true;
      if(s.state==="running")$("visitormessage").textContent="";
    }catch(e){hide();}finally{clearTimeout(timer);if(pending===c)pending=null;}
  }
  $("visitorform").addEventListener("submit",async e=>{
    e.preventDefault();
    if(busy||!eligible()||$("visitorform").hidden)return;
    const code=$("visitorcode").value;
    $("visitorcode").value="";
    if(!/^[0-9]{6}$/.test(code)){ $("visitormessage").textContent="Enter the six-digit code.";return; }
    busy=true;$("visitorstart").disabled=true;
    $("visitormessage").textContent="Requesting show start…";
    const c=new AbortController(), timer=setTimeout(()=>c.abort(),9000);
    try{
      const r=await fetch("/visitor/start",{method:"POST",cache:"no-store",headers:{"Content-Type":"application/json"},body:JSON.stringify({code}),signal:c.signal});
      const result=await r.json();
      $("visitormessage").textContent=typeof result.message==="string"?result.message:"Show request unavailable.";
      if(r.ok)$("visitorform").hidden=true;
    }catch(e){$("visitormessage").textContent="Request not confirmed. Check show status before retrying.";}
    finally{clearTimeout(timer);busy=false;$("visitorstart").disabled=false;poll(true);}
  });
  setInterval(()=>poll(false),500);
  window.addEventListener("pagehide",()=>{if(pending)pending.abort();hide();});
  poll(true);
})();
