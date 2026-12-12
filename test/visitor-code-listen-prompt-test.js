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
(async()=>{await scenario();await scenario({ua:"Android"});await scenario({ua:"Android",method:"phone"});await scenario({requireCode:false});await scenario({ready:false});await scenario({fm:true});console.log("Visitor code listening reminder and gates: PASS");})().catch(e=>{console.error(e);process.exitCode=1;});
