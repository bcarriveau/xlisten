const assert=require("node:assert/strict");
const {WebAudioPlayer}=require("../www/webaudio-player.js");
const {PhoneSyncClient}=require("../www/sync-engine.js");
(async()=>{
  const buf={duration:170}, url="/audio/next.mp3";
  const promote=async(enabled,ready)=>{
    const a=Object.create(WebAudioPlayer.prototype);
    Object.assign(a,{immediatePredecodedHandoff:enabled,_gen:1,_next:{url,p:Promise.resolve(buf),buf:ready?buf:null},_latEvent:()=>{},_discardBytes:()=>{},_decode:()=>{throw Error("unexpected decode");}});
    a._load(url,1,0);
    const synchronous=a.readyState===4;
    await Promise.resolve();
    assert.equal(a.readyState,4);
    return synchronous;
  };
  assert.equal(await promote(true,true),true);
  assert.equal(await promote(false,true),false);
  assert.equal(await promote(true,false),false);
  function tick(platform,ready,feature){
    const c=Object.create(PhoneSyncClient.prototype), statuses=[], logs=[];
    const a={exactSeek:true,immediatePredecodedHandoff:feature,readyState:0,paused:true,startLeadSec:.03,duration:170,load(){this.readyState=ready?4:0},play(){this.paused=false;return Promise.resolve()}};
    Object.assign(c,{audio:a,o:{platform,watchdog:false},state:{file:"next.mp3"},loadedFile:"old.mp3",audioBase:"/audio/",now:()=>10,showPosition:()=>.025,_songStart:()=>{},_seek:()=>{},_status:m=>statuses.push(m),log:m=>logs.push(m),wd:{},rateUnsafe:false,userOffsetSec:0,globalOffsetSec:0});
    c._tickBody();
    return {statuses,logs,paused:a.paused};
  }
  assert.deepEqual(tick("ios",true,true).statuses,["playing"]);
  assert.equal(tick("ios",true,true).paused,false);
  assert.deepEqual(tick("ios",false,true).statuses,["loading"]);
  assert.deepEqual(tick("android",true,true).statuses,["loading"]);
  assert.deepEqual(tick("ios",true,false).statuses,["loading"]);
  console.log("iOS predecoded handoff: PASS");
})().catch(e=>{console.error(e);process.exitCode=1});
