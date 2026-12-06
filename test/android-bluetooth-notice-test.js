"use strict";
const assert=require("node:assert/strict");
const page=require("node:fs").readFileSync(require("node:path").join(__dirname,"../www/index.html"),"utf8");
function part(a,b){let i=page.indexOf(a),j=page.indexOf(b,i);assert.ok(i>=0&&j>i);return page.slice(i,j);}
const source=part("  let btNoticeShown = false;","  function renderPlayback(s)")+
part("  function startListening() {","  // iPhone (element engine)")+
part("  function stopListening() {",'  for (const ev of ["progress"');
const make=new Function("env",`
 let legacyTrialPrevious=null; let on=false,isAndroidChrome=env.chrome,wap=env.wap,cal=null,lastS=null,actx={},ka=null,restoreAttempt=0,wakeLock=null,resumeCalibrationConfirm=false;
 const window={__xlSimRoom:env.sim},navigator={},el={play:()=>Promise.resolve()},silentWavUrl=()=>"silent";
 const d={open:false,showModal(){if(env.throwModal)throw Error("modal");this.open=true;env.shows++},setAttribute(){this.open=true;env.shows++},removeAttribute(){this.open=false},close(){this.open=false}};
 const nodes={};const $=id=>id==="btdialog"?d:nodes[id]||(nodes[id]={classList:{add(){},remove(){},toggle(){}},addEventListener(n,f){this.click=f},scrollIntoView(){}});
 const tlog={event(s){env.logs.push(s)}},client={start(){env.starts++},kick(){},stop(){env.stops++}};
 const quickSupported=()=>!!env.quick,secureOk=()=>true,startCal=(m)=>{env.calMode=m;},routeMsg=()=>{}; const renderPlayback=()=>{},startRouteWatch=()=>{},startTimingLog=()=>{},stopRouteWatch=()=>{},stopTimingLog=()=>{},keepAwake=()=>{},setSession=()=>{},startKeepAlive=()=>{},stopVehicleAudio=()=>{},invalidateSessionCalibration=()=>{if(wap)wap.mode="automatic";env.invalidated=(env.invalidated||0)+1;},step2ConfirmButton=()=>{},closeSyncPopup=()=>{};
 `+source+`return {tap:()=>nodes.go.click(),dismiss:()=>nodes.btdismiss.click(),d,nodes,isOn:()=>on};`);
function env(chrome=true,extra={}){return {chrome,wap:null,shows:0,starts:0,stops:0,logs:[],...extra};}
let e=env(),a=make(e);a.tap();assert.equal(e.starts,1);assert.equal(e.shows,1);assert.equal(a.d.open,true);assert.equal(a.isOn(),true);
a.dismiss();assert.equal(a.d.open,false);assert.equal(e.stops,0);assert.equal(a.isOn(),true);
a.tap();assert.equal(e.stops,1);a.tap();assert.equal(e.shows,2);a.tap();assert.equal(a.d.open,false);
for(const x of [env(false),env(true,{sim:true})]){make(x).tap();assert.equal(x.starts,1);assert.equal(x.shows,0);}
const x=env(true,{throwModal:true});make(x).tap();assert.equal(x.shows,1);
assert.ok(page.includes("Turn Bluetooth back on and select your Bluetooth device."));
assert.ok(!page.includes("maybeShowBluetoothNotice(v.phase)"));
console.log("Android Bluetooth notice — actual Listen/Stop handler and dismissal: PASS");

let q=env(true,{quick:true}),b=make(q);b.tap();
assert.equal(b.nodes.btquick.hidden,false);assert.equal(b.nodes.btlegacyintro.hidden,true);
b.nodes.btquick.click();assert.equal(q.calMode,"quick");assert.equal(b.d.open,false);
let kept={mode:"calibrated",verifiedMs:310,unlock:()=>Promise.resolve(),shutdown(){}};
q=env(true,{quick:true,wap:kept});b=make(q);b.tap();assert.equal(q.shows,0);b.tap();assert.equal(kept.mode,"calibrated");assert.equal(kept.verifiedMs,310);assert.equal(q.invalidated,undefined);b.tap();assert.equal(q.shows,0);assert.equal(kept.verifiedMs,310);
console.log("Quick Listen popup and calibrated Stop/Listen retention: PASS");
