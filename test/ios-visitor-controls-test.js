"use strict";
const assert=require("node:assert/strict");
const page=require("node:fs").readFileSync(require("node:path").join(__dirname,"../phonesync/app/www/index.html"),"utf8");
function part(a,b){const i=page.indexOf(a),j=page.indexOf(b,i);assert.ok(i>=0&&j>i);return page.slice(i,j);}
const make=new Function("env",`
 const nodes={}, $=id=>nodes[id]||(nodes[id]={style:{},dataset:{phase:"playing"},setAttribute(k,v){this[k]=v}});
 let isIOS=true,wap=env.standard?null:{mode:"calibrated",verifiedMs:310,route:"keepalive",setExperimentalLatencySource(){env.estimates++}},on=true,cal=null,iosSpeaker=false,iosReported=true,confirmUntil=0,quickUiActive=false,engineNote="",curRoute=null,calRouteId=null,calUndoFn=null,calPrev=null;
 const iosEstimator=()=>iosSpeaker?"phone":iosReported?"reported":"timestamp",curOff=()=>env.offset;
 const defaultIOSOffset=()=>iosEstimator()==="reported"?175:0;
 const invalidateSessionCalibration=()=>{env.invalidations++;wap.mode="automatic";env.offset=defaultIOSOffset();};
 const showOff=()=>{}; const client={resync(){env.resyncs++}},tlog={event(){}},step2ConfirmButton=()=>{env.confirms++},routeMsg=x=>{env.message=x},calMsg=()=>{},appliedClaimMs=()=>0,setOff=()=>{},stepSt=()=>{},showSyncPopup=()=>{};
 `+part("  function showPlayer()","  showPlayer();")+part("  function paintIOSOutput()",'  $("ioslatselect").addEventListener')+part("  async function verifyNow()","  function confirmClick()")+`
 return {showPlayer,chooseIOSOutput,verifyNow,nodes,player:()=>wap};`);
function env(standard=false){return {standard,offset:25,invalidations:0,resyncs:0,estimates:0,confirms:0};}
(async()=>{
 let e=env(),x=make(e);x.showPlayer();x.chooseIOSOutput("reported",true);
 assert.equal(x.player().verifiedMs,310);assert.equal(x.player().mode,"calibrated");assert.equal(e.offset,25);assert.equal(e.invalidations,0);assert.equal(e.resyncs,0);assert.equal(e.confirms,0);
 x.chooseIOSOutput("phone",true);assert.equal(e.invalidations,1);assert.equal(e.resyncs,1);assert.equal(e.estimates,1);assert.equal(e.confirms,1);
 x.chooseIOSOutput("phone",true);assert.equal(e.invalidations,1);assert.equal(e.resyncs,1);assert.equal(e.offset,0);
 x.chooseIOSOutput("reported",true);assert.equal(e.offset,175);assert.equal(e.invalidations,2);assert.equal(e.resyncs,2);
 x.chooseIOSOutput("reported",true);assert.equal(e.offset,175);assert.equal(e.invalidations,2);
 e=env(true);x=make(e);x.showPlayer();assert.equal(x.nodes.iosoutput.hidden,true);assert.equal(x.nodes.iosestimator.hidden,true);assert.equal(x.nodes.iosoutmsg.hidden,false);assert.equal(x.nodes.visitoradjust.open,true);assert.equal(x.nodes.offverify.style.display,"");
 x.nodes.playstate={dataset:{phase:"idle"}};assert.equal(await x.verifyNow(),false);
 x.nodes.playstate.dataset.phase="playing";assert.equal(await x.verifyNow(),true);assert.equal(e.offset,25);assert.ok(e.message.includes("does not measure or lock"));
 console.log("iOS selected output no-op and Standard Audio manual confirmation: PASS");
})().catch(e=>{console.error(e);process.exitCode=1;});
