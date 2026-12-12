"use strict";
const assert=require("node:assert/strict"),fs=require("node:fs"),path=require("node:path");
const root=path.join(__dirname,"../www"),source=fs.readFileSync(path.join(root,"visitor-control.js"),"utf8");
for(const name of ["index.html","welcome.html"]){
 const html=fs.readFileSync(path.join(root,name),"utf8");
 assert.ok(html.includes('<dialog id="endshowdialog"'));assert.ok(html.includes('id="endshowcancel" autofocus')||html.includes('id="endshowcancel" type="button" autofocus'));assert.ok(html.includes('id="endshowconfirm"'));
}
async function run(fm,authorized){
 const nodes={},posts=[],timers=[],token="A".repeat(43);let status={enabled:true,state:"running",canStart:false,requireCode:true,canEnd:authorized};
 const node=id=>nodes[id]||(nodes[id]={hidden:false,disabled:false,value:"",textContent:"",open:false,handlers:{},addEventListener(k,f){this.handlers[k]=f;},showModal(){this.open=true;},close(){this.open=false;}});
 const document={getElementById(id){if(id==="fm"&&!fm)return null;if(id==="visitorcodeprompt"&&fm)return null;return node(id);}};
 const window={phonesync:{listening:false,calibrating:false},addEventListener(){},confirm(){throw Error("native confirmation used");}};
 const fetch=async(url,opts)=>{if(opts.method==="POST"){posts.push({url,opts});return {ok:true,json:async()=>({message:"pending"})};}return {ok:true,json:async()=>status};};
 new Function("document","window","location","navigator","sessionStorage","fetch","setInterval","setTimeout","clearTimeout","AbortController","URLSearchParams",source)(document,window,{protocol:"https:",search:"?listen=car"},{userAgent:"Android"},{getItem(){return authorized?token:null;},setItem(){},removeItem(){}},fetch,fn=>timers.push(fn),()=>0,()=>{},class{abort(){}},class{get(){return "car";}});
 for(let i=0;i<15;i++)await null;
 const end=node("visitorend"),d=node("endshowdialog"),confirm=node("endshowconfirm"),cancel=node("endshowcancel");
 end.handlers.click();assert.equal(d.open,authorized);assert.equal(posts.length,0);
 if(!authorized){await confirm.handlers.click();assert.equal(posts.length,0);return;}
 cancel.handlers.click();assert.equal(d.open,false);await confirm.handlers.click();assert.equal(posts.length,0);
 end.handlers.click();d.handlers.cancel({preventDefault(){}});assert.equal(d.open,false);assert.equal(posts.length,0);
 if(!fm){end.handlers.click();window.phonesync.listening=true;timers[0]();assert.equal(d.open,false);await confirm.handlers.click();assert.equal(posts.length,0);window.phonesync.listening=false;timers[0]();}
 end.handlers.click();assert.equal(d.open,true);await confirm.handlers.click();assert.equal(d.open,false);assert.equal(posts.length,1);assert.equal(posts[0].url,"/visitor/end");assert.equal(posts[0].opts.headers.Authorization,"Bearer "+token);
}
(async()=>{await run(false,true);await run(true,true);await run(false,false);await run(true,false);console.log("Themed End Show: Cancel, streaming/FM, authorization and single POST: PASS");})().catch(e=>{console.error(e);process.exitCode=1;});