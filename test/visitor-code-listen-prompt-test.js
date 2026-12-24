"use strict";
const assert=require("node:assert/strict");
const fs=require("node:fs");
const path=require("node:path");
const root=path.join(__dirname,"../www");
const source=fs.readFileSync(path.join(root,"visitor-control.js"),"utf8");
const page=fs.readFileSync(path.join(root,"index.html"),"utf8");
assert.ok(page.includes('id="visitorcodeprompt" type="button" hidden'));assert.ok(page.includes('<dialog id="listenfirstdialog"'));
async function scenario({fm=false,requireCode=true,ready=true,ua="iPhone",method="car"}={}){
 const nodes={},alerts=[],posts=[],intervals=[];let opens=0;
 let scrolls=0,focuses=0;
 const node=id=>nodes[id]||(nodes[id]={hidden:false,disabled:false,value:"",textContent:"",handlers:{},addEventListener(k,f){this.handlers[k]=f;}});
 const document={getElementById(id){if(id==="fm"&&!fm)return null;if(id==="visitorcodeprompt"&&fm)return null;return node(id);}};
 const window={phonesync:{listening:false,calibrating:false},addEventListener(){},alert(s){alerts.push(s);}};
 node("go").scrollIntoView=()=>scrolls++;node("go").focus=()=>focuses++;
 const dialog=node("listenfirstdialog");dialog.open=false;dialog.showModal=()=>{dialog.open=true;opens++;};dialog.close=()=>{dialog.open=false;};
 const status={enabled:true,state:ready?"ready":"running",canStart:ready,requireCode};
 const fetch=async(url,opts)=>{if(opts.method==="POST")posts.push(url);return {ok:true,json:async()=>status};};
 new Function("document","window","location","navigator","sessionStorage","fetch","setInterval","setTimeout","clearTimeout","AbortController","URLSearchParams",source)(document,window,{protocol:"https:",search:"?listen="+method},{userAgent:ua},{getItem(){return null;}},fetch,fn=>{intervals.push(fn);},()=>0,()=>{},class{abort(){}},class{get(k){return k==="listen"?method:null;}});
 for(let i=0;i<12;i++)await null;
 if(fm){assert.equal(node("visitorcode").disabled,!ready||!requireCode);return;}
 const prompt=node("visitorcodeprompt"),pin=node("visitorcode"),start=node("visitorstart");
 assert.equal(prompt.hidden,!(requireCode&&ready));assert.equal(pin.disabled,true);assert.equal(start.disabled,true);
 assert.equal(pin.hidden,!requireCode||ready);
 if(requireCode&&ready){
   prompt.handlers.click();assert.equal(alerts.length,0);assert.equal(dialog.open,true);assert.equal(opens,1);assert.equal(node("listenfirstmessage").textContent.includes("Auto-sync"),ua.includes("Android")&&method!=="phone");assert.equal(scrolls,0);assert.equal(focuses,0);assert.equal(posts.length,0);
   node("listenfirstdismiss").handlers.click();assert.equal(dialog.open,false);assert.equal(scrolls,1);assert.equal(focuses,1);assert.equal(posts.length,0);
   prompt.handlers.click();assert.equal(opens,2);dialog.handlers.cancel({preventDefault(){}});assert.equal(dialog.open,false);assert.equal(scrolls,2);
   assert.equal(window.phonesync.listening,false);
   window.phonesync.listening=true;intervals[0]();
   assert.equal(prompt.hidden,true);assert.equal(pin.hidden,false);assert.equal(pin.disabled,false);assert.equal(start.disabled,false);
   prompt.handlers.click();assert.equal(alerts.length,0);assert.equal(opens,2);
   window.phonesync.calibrating=true;intervals[0]();assert.equal(pin.disabled,true);assert.equal(start.disabled,true);assert.equal(prompt.hidden,true);
   window.phonesync.calibrating=false;window.phonesync.listening=false;intervals[0]();assert.equal(prompt.hidden,false);assert.equal(pin.disabled,true);assert.equal(start.disabled,true);
 }
}
async function rearm({fm=false,requireCode=true}={}){
 const nodes={},timers=[],events={},pageEvents={},posts=[];
 const node=id=>nodes[id]||(nodes[id]={hidden:false,disabled:false,value:"",textContent:"",open:false,handlers:{},addEventListener(k,f){this.handlers[k]=f;},close(){this.open=false;}});
 const document={visibilityState:"visible",getElementById(id){if(id==="fm"&&!fm)return null;if(id==="visitorcodeprompt"&&fm)return null;return node(id);},addEventListener(k,f){events[k]=f;}};
 const window={phonesync:{listening:true,calibrating:false,verifiedMs:310},addEventListener(k,f){pageEvents[k]=f;}};
 let now=100000,calls=0,hang=false,lateResolve=null,code=200;
 let status={enabled:true,state:"running",canStart:false,requireCode,canSkip:true,skipRunId:"a".repeat(24),skipTrackId:"b".repeat(24)};
 const getStatus=()=>({ok:code===200,status:code,json:async()=>status});
 const fetch=async(url,opts)=>{
   if(opts.method==="POST"){posts.push(url);status={enabled:true,state:"busy",canStart:false,requireCode};return {ok:true,json:async()=>({message:"Show start requested."})};}
   calls++;
   if(hang){hang=false;return new Promise(resolve=>{lateResolve=resolve;});}
   return getStatus();
 };
 const DateMock={now:()=>now};
 new Function("document","window","location","navigator","sessionStorage","fetch","setInterval","setTimeout","clearTimeout","AbortController","URLSearchParams","Date",source)(document,window,{protocol:"https:",search:"?listen=car"},{userAgent:"Android"},{getItem(){return null;}},fetch,fn=>timers.push(fn),()=>0,()=>{},class{abort(){}},class{get(){return "car";}},DateMock);
 const settle=async()=>{for(let i=0;i<20;i++)await null;};
 const tick=async(ms=4100)=>{now+=ms;timers[0]();await settle();};
 await settle();
 const form=node("visitorform"),pin=node("visitorcode"),start=node("visitorstart"),hint=node("visitorhint");
 assert.equal(form.hidden,true);assert.equal(node("visitorskip").hidden,false);
 status={enabled:true,state:"busy",reason:"cooldown",retryAfterSeconds:35,canStart:false,requireCode};
 await tick();assert.equal(form.hidden,false);assert.equal(pin.disabled,true);assert.equal(start.disabled,true);assert.match(hint.textContent,/35s/);
 await tick(1000);assert.match(hint.textContent,/34s/);
 status={enabled:true,state:"ready",canStart:true,requireCode};
 await tick();assert.equal(form.hidden,false);assert.equal(start.disabled,false);assert.equal(pin.disabled,!requireCode);
 assert.equal(node("visitorskip").hidden,true);assert.equal(window.phonesync.verifiedMs,310);
 if(requireCode)pin.value="123456";
 await form.handlers.submit({preventDefault(){}});await settle();assert.equal(posts.length,1);assert.equal(form.hidden,true);
 // A natural second show completes without page navigation.
 status={enabled:true,state:"running",canStart:false,requireCode};await tick();
 status={enabled:true,state:"ready",canStart:true,requireCode};await tick();
 assert.equal(form.hidden,false);assert.equal(start.disabled,false);assert.equal(pin.value,"");
 // Recover from a temporary 404 while the add-on is updating.
 code=404;await tick();assert.equal(form.hidden,true);
 code=200;const afterError=calls;await tick(4000);assert.equal(calls,afterError);
 await tick(12000);assert.equal(start.disabled,false);
 // An aborted browser request that never settles cannot block subsequent polls.
 hang=true;await tick();const stalled=calls;await tick(5100);assert.equal(calls,stalled+1);
 assert.equal(start.disabled,false);
 lateResolve({ok:true,json:async()=>({enabled:true,state:"running",canStart:false,requireCode})});
 await settle();assert.equal(form.hidden,false);
 // Waking, reconnecting, and returning from back/forward cache refresh status.
 status={enabled:true,state:"running",canStart:false,requireCode};pageEvents.online();await settle();assert.equal(form.hidden,true);
 status={enabled:true,state:"ready",canStart:true,requireCode};events.visibilitychange();await settle();assert.equal(form.hidden,false);
 pageEvents.pagehide();assert.equal(form.hidden,true);await tick();assert.equal(form.hidden,true);
 pageEvents.pageshow();await settle();assert.equal(form.hidden,false);
 if(!fm){window.phonesync.listening=false;await tick(250);assert.equal(node("visitorcodeprompt").hidden,!requireCode);assert.equal(start.disabled,true);}
}
(async()=>{await scenario();await scenario({ua:"Android"});await scenario({ua:"Android",method:"phone"});await scenario({requireCode:false});await scenario({ready:false});await scenario({fm:true});await rearm();await rearm({fm:true});await rearm({requireCode:false});console.log("Visitor code listening reminder, re-arm, cooldown and recovery: PASS");})().catch(e=>{console.error(e);process.exitCode=1;});
