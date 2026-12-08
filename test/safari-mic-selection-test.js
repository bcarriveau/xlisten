"use strict";
const assert=require("node:assert/strict");
const {openSafariBuiltInMic}=require("../www/auto-sync.js");
function fake(inputs, grants) {
  const calls=[],stopped=[],session={type:"playback"};
  const nav={audioSession:session,mediaDevices:{
    enumerateDevices:async()=>inputs.map(([deviceId,label])=>({kind:"audioinput",deviceId,label})),
    getUserMedia:async({audio})=>{
      const next=grants[calls.length];calls.push({audio,session:session.type});
      if(next instanceof Error)throw next;
      const [deviceId,label,sampleRate]=next;
      const track={label,getSettings:()=>({deviceId,sampleRate}),stop:()=>stopped.push(deviceId)};
      return {getAudioTracks:()=>[track],getTracks:()=>[track]};
    }
  }};
  return {nav,calls,stopped,session};
}
async function main(){
  const inputs=[["phone","iPhone Microphone"],["bt","W-KING D320"]];
  let m=fake(inputs,[["phone","iPhone Microphone",48000]]);
  let r=await openSafariBuiltInMic(m.nav);
  assert.equal(r.verified,true);assert.equal(m.calls[0].audio.deviceId.exact,"phone");
  assert.equal(m.calls[0].session,"auto");assert.equal(m.session.type,"play-and-record");
  m=fake(inputs,[["bt","W-KING D320",16000],["phone","iPhone Microphone",48000]]);
  r=await openSafariBuiltInMic(m.nav);assert.equal(r.verified,true);assert.equal(m.stopped.length,1);
  m=fake([inputs[1]],[["bt","W-KING D320",16000]]);
  let err;try{await openSafariBuiltInMic(m.nav)}catch(e){err=e}
  assert.ok(err);assert.equal(m.stopped.length,1);assert.equal(m.session.type,"playback");
  m=fake(inputs,[["bt","W-KING D320",16000],["bt","W-KING D320",16000]]);
  err=null;try{await openSafariBuiltInMic(m.nav)}catch(e){err=e}
  assert.ok(err);assert.equal(m.stopped.length,2);assert.equal(m.session.type,"playback");
  m=fake(inputs,[new Error("permission denied")]);err=null;
  try{await openSafariBuiltInMic(m.nav)}catch(e){err=e}
  assert.ok(err);assert.equal(m.session.type,"playback");
  console.log("Safari microphone selection, wrong input refusal and cleanup: PASS");
}
main().catch(e=>{console.error(e);process.exitCode=1;});
