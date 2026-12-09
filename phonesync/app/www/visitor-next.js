/* Read-only playlist lookahead. MultiSync alone authorizes actual playback. */
(function(){
  "use strict";
  if(!(/iPhone|iPad|iPod/.test(navigator.userAgent)||(/Macintosh/.test(navigator.userAgent)&&navigator.maxTouchPoints>1)))return;
  let enabled=false, pending=null, last=null, nextPoll=0;
  fetch("/config.json",{cache:"no-store"}).then(r=>r.ok?r.json():{}).then(c=>{enabled=c.nextSongEnabled===true;}).catch(()=>{});
  function client(){return window.phonesync && window.phonesync.client;}
  function clear(c){
    if(last && c && c.running && c.state && c.state.file===last.current && c.loadedFile===last.current)
      c.cancelLookahead(last.next);
    last=null;
  }
  function stop(){
    if(pending){pending.abort();pending=null;}
    last=null;
  }
  async function poll(){
    const c=client(), s=c&&c.state;
    if(!enabled||!c||!c.audio||!c.audio.exactSeek||!c.running||!s||!s.playing||!s.file||c.loadedFile!==s.file){
      if(!c||!c.running)stop();
      else if(last&&s&&s.file!==last.current)last=null;
      return;
    }
    if(pending||Date.now()<nextPoll)return;
    nextPoll=Date.now()+3000;
    if(typeof AbortController!=="function")return;
    const controller=pending=new AbortController();
    const epoch=s.epoch, current=s.file;
    const timer=setTimeout(()=>controller.abort(),2500);
    try {
      const r=await fetch("/next-song.json",{cache:"no-store",signal:controller.signal});
      const data=r.ok?await r.json():{};
      if(pending!==controller||!c.running||!c.state||c.state.epoch!==epoch||c.state.file!==current||c.loadedFile!==current)return;
      // Compare to server HTTP Date, not phone clock. Reject stale snapshots.
      const server=Date.parse(r.headers.get("Date")||"");
      const age=server/1000-Number(data.updatedAt);
      const valid=Number.isFinite(age)&&age>=-2&&age<=8&&data.current===current&&typeof data.next==="string"&&data.next&&data.next!==current&&Number(data.remaining)>0;
      if(!valid)return; // retain last validated preload through transient expiry; FPP prepare/state wins
      if(last&&last.current===current&&last.next===data.next)return;
      clear(c);
      last={current,next:data.next};
      c.prefetchLookahead(data.next);
    } catch(e) {
      // A transient HTTP failure must not discard a valid prefetch near a transition.
    } finally{
      clearTimeout(timer);
      if(pending===controller)pending=null;
    }
  }
  setInterval(poll,500);
  window.addEventListener("pagehide",stop);
})(); 
