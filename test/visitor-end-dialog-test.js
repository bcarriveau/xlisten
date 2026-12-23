"use strict";
const assert=require("node:assert/strict"),fs=require("node:fs"),path=require("node:path");
const root=path.join(__dirname,"../www"),source=fs.readFileSync(path.join(root,"visitor-control.js"),"utf8");
for(const name of ["index.html","welcome.html"]){
 const html=fs.readFileSync(path.join(root,name),"utf8");
 assert.ok(html.includes('<dialog id="endshowdialog"'));
 assert.ok(html.includes('<dialog id="skipshowdialog"'));
 assert.ok(html.includes("You cannot undo this skip or go back to the previous song from xListen."));
 assert.ok(html.includes('id="skipshowcancel" autofocus'));
 assert.ok(html.includes('id="endshowcancel" autofocus'));
 assert.ok(html.includes('type="submit" id="endshowconfirm" disabled'));
 assert.ok(html.includes('id="endshowcode" type="password" inputmode="numeric" maxlength="6"'));
 assert.ok(html.includes('id="endshowerror" role="status"'));
}
const runId="a".repeat(24),nextId="b".repeat(24),pin="012345";
const event={preventDefault(){}};
async function settle(){for(let i=0;i<20;i++)await null;}
async function run(fm,authorized){
 const nodes={},posts=[],timers=[],pageEvents={};
 let status={enabled:true,state:"running",canStart:false,requireCode:true,canEnd:authorized,endRunId:authorized?runId:undefined};
 const node=id=>nodes[id]||(nodes[id]={hidden:false,disabled:false,value:"",textContent:"",open:false,handlers:{},addEventListener(k,f){this.handlers[k]=f;},showModal(){this.open=true;},close(){this.open=false;}});
 const document={getElementById(id){if(id==="fm"&&!fm)return null;if(id==="visitorcodeprompt"&&fm)return null;return node(id);}};
 const window={phonesync:{listening:!fm,calibrating:false},addEventListener(k,fn){pageEvents[k]=fn;},confirm(){throw Error("native confirmation used");}};
 const fetch=async(url,opts)=>{
   assert.ok(!(opts.headers||{}).Authorization);
   if(opts.method==="POST"){
     posts.push({url,opts});
     const {code,runId:requested}=JSON.parse(opts.body);
     if(requested!==status.endRunId)return {ok:false,status:409,json:async()=>({message:"Show changed."})};
     if(code!==pin)return {ok:false,status:403,json:async()=>({message:"That is not the code used to start this show."})};
     status={...status,canEnd:false,endRunId:undefined,endState:"pending"};
     return {ok:true,status:200,json:async()=>({message:"pending"})};
   }
   return {ok:true,json:async()=>status};
 };
 // No stored permission is necessary, even for a completely fresh browser.
 const storage={getItem(){throw Error("read browser storage");},setItem(){throw Error("saved PIN");},removeItem(){throw Error("changed browser storage");}};
 new Function("document","window","location","navigator","sessionStorage","fetch","setInterval","setTimeout","clearTimeout","AbortController","URLSearchParams",source)(document,window,{protocol:"https:",search:"?listen=car"},{userAgent:"Android"},storage,fetch,fn=>timers.push(fn),()=>0,()=>{},class{abort(){}},class{get(){return "car";}});
 await settle();
 const end=node("visitorend"),d=node("endshowdialog"),confirm=node("endshowconfirm"),cancel=node("endshowcancel"),code=node("endshowcode"),form=node("endshowform"),err=node("endshowerror");
 const enter=value=>{code.value=value;code.handlers.input();};
 end.handlers.click();assert.equal(d.open,authorized);assert.equal(posts.length,0);
 if(!authorized){await form.handlers.submit(event);assert.equal(posts.length,0);return;}
 assert.equal(confirm.disabled,true);
 enter("012");assert.equal(confirm.disabled,true);await form.handlers.submit(event);assert.equal(posts.length,0);assert.equal(err.hidden,false);
 enter(pin);assert.equal(confirm.disabled,false);
 cancel.handlers.click();assert.equal(d.open,false);assert.equal(code.value,"");await form.handlers.submit(event);assert.equal(posts.length,0);
 end.handlers.click();d.handlers.cancel(event);assert.equal(d.open,false);assert.equal(posts.length,0);
 if(!fm){
   end.handlers.click();window.phonesync.listening=false;timers[0]();assert.equal(d.open,true);assert.equal(end.hidden,false);
   window.phonesync.listening=true;timers[0]();assert.equal(d.open,true);
   window.phonesync.calibrating=true;timers[0]();assert.equal(d.open,false);assert.equal(end.disabled,true);
   window.phonesync.calibrating=false;timers[0]();assert.equal(end.disabled,false);
 }else{
   end.handlers.click();node("fm").hidden=true;timers[0]();assert.equal(d.open,false);
   node("fm").hidden=false;timers[0]();await settle();assert.equal(end.hidden,false);
 }
 // If the same tab is refreshed or returns, permission comes from public status.
 pageEvents.pagehide();assert.equal(end.hidden,true);pageEvents.pageshow();await settle();assert.equal(end.hidden,false);
 // A new show while the dialog is open invalidates the old run, clears the PIN.
 end.handlers.click();enter(pin);status={...status,endRunId:nextId};pageEvents.pageshow();await settle();
 assert.equal(d.open,false);assert.equal(code.value,"");await form.handlers.submit(event);assert.equal(posts.length,0);
 end.handlers.click();enter("111111");await form.handlers.submit(event);await settle();
 assert.equal(d.open,true);assert.equal(err.hidden,false);assert.match(err.textContent,/not the code/);assert.equal(code.value,"");
 assert.equal(posts.length,1);assert.equal(confirm.disabled,true);
 enter(pin);assert.equal(err.hidden,true);
 const stopping=form.handlers.submit(event);await form.handlers.submit(event);await stopping;await settle();
 assert.equal(d.open,false);assert.equal(code.value,"");assert.equal(posts.length,2);
 assert.equal(posts[1].url,"/visitor/end");assert.deepEqual(JSON.parse(posts[1].opts.body),{code:pin,runId:nextId});
 assert.equal(end.hidden,true);assert.match(node("visitorendnote").textContent,/current song finishes/);
}
async function runSkip(fm){
 const nodes={},posts=[],timers=[],pageEvents={};
 let status={enabled:true,state:"running",canStart:false,requireCode:true,canEnd:true,endRunId:runId,
   canSkip:true,skipRunId:runId,skipTrackId:nextId,skipCurrentSong:"a.mp3",skipNextSong:"b.mp3"};
 const node=id=>nodes[id]||(nodes[id]={hidden:false,disabled:false,value:"",textContent:"",open:false,handlers:{},addEventListener(k,f){this.handlers[k]=f;},showModal(){this.open=true;},close(){this.open=false;}});
 const document={getElementById(id){if(id==="fm"&&!fm)return null;if(id==="visitorcodeprompt"&&fm)return null;return node(id);}};
 const window={phonesync:{listening:!fm,calibrating:false},addEventListener(k,fn){pageEvents[k]=fn;}};
 const fetch=async(url,opts)=>{
   if(opts.method==="POST"){
     posts.push({url,body:JSON.parse(opts.body)});
     if(posts.at(-1).body.code!==pin)return {ok:false,status:403,json:async()=>({message:"That is not the code used to start this show."})};
     status={...status,canSkip:false,canEnd:false,skipState:"requested"};
     return {ok:true,status:200,json:async()=>({message:"pending"})};
   }
   return {ok:true,json:async()=>status};
 };
 const storage={getItem(){throw Error("read browser storage");},setItem(){throw Error("saved PIN");}};
 new Function("document","window","location","navigator","sessionStorage","fetch","setInterval","setTimeout","clearTimeout","AbortController","URLSearchParams",source)(document,window,{protocol:"https:",search:"?listen=car"},{userAgent:"Android"},storage,fetch,fn=>timers.push(fn),()=>0,()=>{},class{abort(){}},class{get(){return "car";}});
 await settle();
 const skip=node("visitorskip"),end=node("visitorend"),d=node("skipshowdialog"),confirm=node("skipshowconfirm"),cancel=node("skipshowcancel"),code=node("skipshowcode"),form=node("skipshowform"),err=node("skipshowerror");
 const enter=value=>{code.value=value;code.handlers.input();};
 assert.equal(skip.hidden,false);assert.equal(end.hidden,false);
 skip.handlers.click();assert.equal(d.open,true);assert.equal(node("skipshownext").textContent,"Next: b");
 assert.equal(confirm.disabled,true);enter("012");assert.equal(confirm.disabled,true);
 await form.handlers.submit(event);assert.equal(posts.length,0);
 enter(pin);assert.equal(confirm.disabled,false);
 cancel.handlers.click();assert.equal(d.open,false);assert.equal(code.value,"");
 skip.handlers.click();node("visitorend").handlers.click();assert.equal(node("endshowdialog").open,false);
 if(!fm){
   window.phonesync.listening=false;timers[0]();assert.equal(d.open,true);
   window.phonesync.calibrating=true;timers[0]();assert.equal(d.open,false);
   window.phonesync.calibrating=false;timers[0]();
 }else{
   node("fm").hidden=true;timers[0]();assert.equal(d.open,false);
   node("fm").hidden=false;timers[0]();await settle();
 }
 pageEvents.pagehide();assert.equal(skip.hidden,true);pageEvents.pageshow();await settle();assert.equal(skip.hidden,false);
 skip.handlers.click();enter(pin);status={...status,skipTrackId:"c".repeat(24),skipNextSong:"c.mp3"};
 pageEvents.pageshow();await settle();assert.equal(d.open,false);assert.equal(code.value,"");await form.handlers.submit(event);assert.equal(posts.length,0);
 skip.handlers.click();assert.equal(node("skipshownext").textContent,"Next: c");
 enter("111111");await form.handlers.submit(event);await settle();assert.equal(d.open,true);assert.match(err.textContent,/not the code/);
 enter(pin);const sending=form.handlers.submit(event);await form.handlers.submit(event);await sending;await settle();
 assert.equal(posts.length,2);assert.deepEqual(posts[1],{url:"/visitor/skip",body:{code:pin,runId,trackId:"c".repeat(24)}});
 assert.equal(d.open,false);assert.equal(skip.hidden,true);assert.equal(end.hidden,true);assert.match(node("visitorskipnote").textContent,/waiting for the next song/);
 status={...status,canEnd:true,skipState:"confirmed"};pageEvents.pageshow();await settle();
 assert.equal(end.hidden,false);assert.equal(skip.hidden,true);assert.match(node("visitorskipnote").textContent,/next song is playing/);
}
(async()=>{for(const fm of [false,true])for(const enabled of [true,false])await run(fm,enabled);for(const fm of [false,true])await runSkip(fm);console.log("Skip Song: styled FM/streaming confirmation, stale tracks, code, cancellation, and single skip PASS");console.log("End Show: same-code prompt, streaming/FM, refresh, stale-run, invalid code and single graceful stop PASS");})().catch(e=>{console.error(e);process.exitCode=1;});
