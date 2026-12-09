"use strict";
const assert=require("node:assert/strict");
const page=require("node:fs").readFileSync(require("node:path").join(__dirname,"../phonesync/app/www/index.html"),"utf8");
function part(a,b){let i=page.indexOf(a),j=page.indexOf(b,i);assert.ok(i>=0&&j>i);return page.slice(i,j);}
const source=part("  let chromeRecommendationSeen = false;","  function renderPlayback(s)")+
part("  function startListening() {","  // iPhone (element engine)")+
part("  function stopListening() {",'  for (const ev of ["progress"');
const make=new Function("env",`
 let legacyTrialPrevious=null; let on=false,isAndroidChrome=env.chrome,wap=env.wap,cal=null,lastS=null,actx={},ka=null,restoreAttempt=0,wakeLock=null,resumeCalibrationConfirm=false;
 const window={__xlSimRoom:env.sim},navigator={},el={play:()=>Promise.resolve()},silentWavUrl=()=>"silent"; const platform=env.platform||"desktop",ua=env.ua||"",location=env.location||{protocol:"https:",href:"https://show.example:8443/?name=abc%20def"};
 const isIOS=platform==="ios",qs=new URLSearchParams(location.href.split("?")[1]||"");
 const d={open:false,showModal(){if(env.throwModal)throw Error("modal");this.open=true;env.shows++},setAttribute(){this.open=true;env.shows++},removeAttribute(){this.open=false},close(){this.open=false}};
 const cd={open:false,showModal(){this.open=true;env.recommendations=(env.recommendations||0)+1;},close(){this.open=false;},removeAttribute(){this.open=false;},setAttribute(){this.open=true;}}; const nodes={};const $=id=>id==="chromedialog"?cd:id==="btdialog"?d:nodes[id]||(nodes[id]={classList:{add(){},remove(){},toggle(){}},addEventListener(n,f){this.click=f},scrollIntoView(){}});
 const tlog={event(s){env.logs.push(s)}},client={start(){env.starts++},kick(){},stop(){env.stops++}};
 const quickSupported=()=>!!env.quick,secureOk=()=>true,startCal=(m)=>{env.calMode=m;},routeMsg=()=>{}; const renderPlayback=()=>{},startRouteWatch=()=>{},startTimingLog=()=>{},stopRouteWatch=()=>{},stopTimingLog=()=>{},keepAwake=()=>{},setSession=()=>{},startKeepAlive=()=>{},stopVehicleAudio=()=>{},invalidateSessionCalibration=()=>{if(wap)wap.mode="automatic";env.invalidated=(env.invalidated||0)+1;},step2ConfirmButton=()=>{},closeSyncPopup=()=>{};
 `+source+`return {tap:()=>nodes.go.click(),dismiss:()=>nodes.btdismiss.click(),d,cd,nodes,chromeIntentUrl,isOn:()=>on};`);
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

for(const ua of ["Android Chrome/150 SamsungBrowser/30","Android Firefox/150","Android Chrome/150 EdgA/150"]){
 const e=env(false,{platform:"android",ua}), x=make(e);x.tap();
 assert.equal(x.cd.open,true);assert.equal(e.starts,0);assert.equal(x.isOn(),false);
 assert.equal(x.nodes.chromeopen.href,"intent://show.example:8443/?name=abc%20def#Intent;scheme=https;package=com.android.chrome;action=android.intent.action.VIEW;category=android.intent.category.BROWSABLE;S.browser_fallback_url="+encodeURIComponent("https://show.example:8443/?name=abc%20def")+";end");
 assert.equal(x.nodes.chromeurl.value,"https://show.example:8443/?name=abc%20def");
 x.nodes.chromecontinue.click();assert.equal(e.starts,1);assert.equal(x.cd.open,false);x.tap();x.tap();assert.equal(e.starts,2);assert.equal(e.recommendations,1);
}
for(const e of [env(true,{platform:"android",quick:true,ua:"Android Chrome/158"}),env(false,{platform:"ios",ua:"Mozilla/5.0 iPhone Version/27.2 Mobile/15E148 Safari/604.1"}),env(false,{platform:"desktop"}),env(false,{platform:"android",sim:true})]){
 const x=make(e);x.tap();assert.equal(e.starts,1);assert.equal(e.recommendations,undefined);
}
const webview=env(true,{platform:"android",ua:"Linux; Android 10; K; wv) Version/4.0 Chrome/158"});make(webview).tap();assert.equal(webview.starts,0);assert.equal(webview.recommendations,1);
const u=make(env()).chromeIntentUrl;
assert.ok(u({protocol:"http:",href:"http://192.168.1.20:8099/"}).startsWith("intent://192.168.1.20:8099/#Intent;scheme=http;"));
assert.equal(u({protocol:"file:",href:"file:///tmp/index.html"}),"");
console.log("Android Chrome recommendation before playback, native intent, optional continuation, platform exclusion: PASS");

for(const listen of ["phone","car"]){
 const e=env(true,{quick:true,platform:"android",location:{protocol:"https:",href:"https://show.example/?listen="+listen}}),x=make(e);x.tap();assert.equal(e.starts,1);assert.equal(e.shows,listen==="phone"?0:1);
}
console.log("Explicit phone speaker bypasses Bluetooth prompt; car still prompts: PASS");

for(const ua of ["iPhone CriOS/158 Mobile/15E148 Safari/604.1","iPhone FxiOS/150 Safari/605.1","iPhone AppleWebKit/605.1 Mobile/15E148","iPhone Version/27.2 Mobile Safari/604.1 Instagram","Macintosh Version/27.2 Safari/605.1 EdgiOS/150"]){
 const e=env(false,{platform:"ios",ua}),x=make(e);x.tap();assert.equal(x.cd.open,true);assert.equal(e.starts,0);assert.equal(x.nodes.chromeopen.hidden,true);assert.equal(x.nodes.chromestore.hidden,true);assert.ok(x.nodes.chrometitle.textContent.includes("Safari"));assert.equal(x.nodes.chromeurl.value,"https://show.example:8443/?name=abc%20def");x.nodes.chromecontinue.click();assert.equal(e.starts,1);x.tap();x.tap();assert.equal(e.starts,2);assert.equal(e.recommendations,1);
}
for(const ua of ["iPhone Version/27.2 Mobile/15E148 Safari/604.1","Macintosh Version/27.2 Safari/605.1"]){const e=env(false,{platform:"ios",ua}),x=make(e);x.tap();assert.equal(e.starts,1);assert.equal(e.recommendations,undefined);}
console.log("Safari recommendation, manual handoff, optional continuation, Safari exclusion: PASS");
