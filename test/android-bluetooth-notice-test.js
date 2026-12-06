"use strict";
const assert=require("node:assert/strict");
const page=require("node:fs").readFileSync(require("node:path").join(__dirname,"../www/index.html"),"utf8");
const start=page.indexOf("  let btNoticeShown = false;"),end=page.indexOf("  function renderPlayback(s)",start);
assert.ok(start>=0&&end>start);
const make=new Function("env",`let on=true,isAndroidChrome=env.chrome,wap=env.wap; const window={__xlSimRoom:env.sim},document={visibilityState:env.visibility||"visible"};const d={open:false,showModal(){this.open=true;env.shows++},close(){this.open=false}};const $=id=>id==="btdialog"?d:id==="syncdialog"?{open:false}:{addEventListener(n,f){env.dismiss=f}};const tlog={event(){}};`+page.slice(start,end)+`return {show:maybeShowBluetoothNotice,close:closeBluetoothNotice,d,reset(){btNoticeShown=false},stop(){on=false;closeBluetoothNotice()}};`);
let e={chrome:true,wap:{},shows:0};let a=make(e);
a.show("loading");assert.equal(e.shows,0);
a.show("playing");assert.equal(e.shows,1);assert.equal(a.d.open,true);
e.dismiss();assert.equal(a.d.open,false);
a.show("playing");assert.equal(e.shows,1);
a.reset();a.show("playing");assert.equal(e.shows,2);
a.stop();assert.equal(a.d.open,false);a.show("playing");assert.equal(e.shows,2);
for(const opts of [{chrome:false,wap:{}},{chrome:true,wap:null},{chrome:true,wap:{},sim:true},{chrome:true,wap:{},visibility:"hidden"}]){
 const x={...opts,shows:0};make(x).show("playing");assert.equal(x.shows,0);
}
assert.ok(page.includes("Turn Bluetooth back on and select your Bluetooth device."));
assert.ok(!page.includes("cycleDefaultSink("));assert.ok(!page.includes("primeMediaElement("));assert.ok(!page.includes("openFreshOutput("));
console.log("Android Bluetooth visitor notice: PASS");
