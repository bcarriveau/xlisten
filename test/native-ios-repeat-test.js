const assert = require("node:assert/strict");
const {PhoneSyncClient} = require("../www/sync-engine.js");
function scenario({platform="ios",exactSeek=false,oldPos=99,newPos=0.5,oldPlaying=true,ended=true,epoch=2,oldFile="repeat.mp3",newFile="repeat.mp3"}={}){
  let reloads=0,wakes=0;const logs=[];
  const a={duration:100,readyState:4,paused:true,ended,exactSeek,currentTime:100,playbackRate:1,load(){reloads++;},play(){this.paused=false;return Promise.resolve();},pause(){this.paused=true;}};
  const c=new PhoneSyncClient({audio:a,now:()=>2000,tuning:{platform},log:x=>logs.push(x)});
  c.state={t:"state",file:oldFile,playing:oldPlaying,pos:oldPos,at:1000,epoch:1};
  c.loadedFile=oldFile;
  c.showPosition=()=>newPos;
  c._wake=()=>{wakes++;c._tickBody();};
  c._onMessage(JSON.stringify({t:"state",file:newFile,playing:true,pos:newPos,at:2000,epoch}));
  return {c,a,logs,wakes,reloads};
}
const r=scenario();
assert.equal(r.reloads,1);assert.equal(r.a.src,"audio/repeat.mp3");assert.equal(r.c.loadedFile,"repeat.mp3");assert.equal(r.logs.some(x=>x.includes("same-song restart")),true);
assert.equal(r.c.userOffsetSec,0);
const repeatPaused=scenario({oldPlaying:false});assert.equal(repeatPaused.reloads,1);
const mid=scenario({oldPos:40,newPos:5,ended:false});assert.equal(mid.reloads,0);
const wa=scenario({exactSeek:true});assert.equal(wa.reloads,0);
const android=scenario({platform:"android"});assert.equal(android.reloads,0);
const steady=scenario({oldPos:99,newPos:99.5,ended:false});assert.equal(steady.reloads,0);
const unchanged=scenario({epoch:1});assert.equal(unchanged.reloads,0);
const other=scenario({newFile:"next.mp3"});assert.equal(other.reloads,1);assert.equal(other.a.src,"audio/next.mp3");
console.log("Native iOS repeat transition: PASS");
