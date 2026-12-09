"use strict";
function tests(c){
 const a=(x,m)=>{if(!x)throw Error(m);};
 for(const d of [-200,-95,0,100,315,600,900,1200,1400]){
   let s=c.initial();
   for(let n=0;n<2;n++){
     const p=c.pair(s,n%2===0);const choice=Math.abs(p.A-d)<Math.abs(p.B-d)?"A":"B";
     const next=c.vote(s,p,choice);
     a(next.lo<=d&&next.hi>=d,"coarse bracket");a(next.hi-next.lo===(s.hi-s.lo)/2,"halve");
     s=next;a(c.fineReady(s,choice)===(n===1),"two coarse choices");
   }
   a(s.hi-s.lo===400,"fine range");
   a(c.clamp(s,s.lo-100)===s.lo&&c.clamp(s,s.hi+100)===s.hi,"clamp");
   a(c.fineResult(s,s.lo,3)===null&&c.fineResult(s,s.hi,3)===null,"edge rejection");
   const mid=c.clamp(s,(s.lo+s.hi)/2);
   a(c.fineResult(s,mid,1)===null&&c.fineResult(s,mid,2)===mid,"settled gate");
 }
 const s=c.initial(),p=c.pair(s,true),same=c.vote(s,p,"same");
 a(same.lo===200&&same.hi===1000&&c.fineReady(same,"same"),"equal enters fine");
 a(c.vote(s,p,"neither")===null,"inconclusive no vote");
 for(const d of [-200,0,100,600,1400]){
   const t=c.schedule(10,d),f=c.finePulse(10,d),g=c.finePulse(10+c.period,d);
   a(Math.abs((t.flashes[0]-t.beats[0])*1000-d)<1e-8,"coarse sign");
   a(Math.abs((f.flash-f.beat)*1000-d)<1e-8,"fine sign");
   a(Math.abs(g.beat-f.beat-c.period)<1e-8,"constant cadence");
   a(f.done>=f.flash+.11999&&f.done>=f.beat+1.49999,"settle");
 }
 a(Math.abs(c.finePulse(10,300).flash-(10+.3))<1e-8,"positive 300 compensates 300ms output");
 a(c.period>1.6,"no full range phase wrap");
 return "Coarse/equal transition, fine clamp, cadence, signed phase, settled and boundary gates passed";
}
console.log(tests(require("../www/safari-flash-beat.js")));

function nativeTests(c){
 const a=(v,m)=>{if(!v)throw Error(m);};
 for(const now of [0,1.7,2,17.5,89.9])for(const ms of [-200,0,100,1400]){
   const t=c.nativeBeatAfter(now,ms),p=c.finePulse(t,ms);
   a(t-now>=.399999&&p.flash-now>=.399999,"native future lead");
   a(Math.abs(t/c.period-Math.round(t/c.period))<1e-8,"grid");
   a(Math.abs((p.flash-t)*1000-ms)<1e-8,"native sign");
 }
 const b=c.makeBeatWav(6,24000),d=new DataView(b);
 a(d.getUint32(40,true)===6*24000*2,"PCM size");
 a(d.getUint32(24,true)===24000,"rate");
 a(d.getInt16(44+2*100,true)===0,"silent lead");
 for(const beat of [1.8,3.6,5.4]){
   const i=Math.round(beat*24000);
   a(d.getInt16(44+2*(i+30),true)!==0,"beat on exact grid");
   a(d.getInt16(44+2*(i+3000),true)===0,"silence between beats");
 }
 return "Native WAV grid, future visual scheduling and phase sign passed";
}
console.log(nativeTests(require("../www/safari-flash-beat.js")));

function unrestrictedTests(c){
 const assert=(v,m)=>{if(!v)throw Error(m);};
 let state=c.initial();
 for(let n=0;n<2;n++){const p=c.pair(state);state=c.vote(state,p,n===0?"A":"B");}
 assert(state.lo===200&&state.hi===600,"reproduce coarse bracket");
 const range=c.fineRange();
 const start=c.clamp(state,(state.lo+state.hi)/2);
 assert(start===400,"starting midpoint");
 assert(c.clamp(range,180)===180,"allow 180 below bracket");
 assert(c.clamp(range,170)===170,"allow 170 below bracket");
 assert(c.fineResult(range,180,3)===180,"accept 180");
 assert(c.fineResult(range,200,3)===200,"old edge valid");
 assert(c.fineResult(range,180,1)===null,"settled gate");
 assert(c.clamp(range,-300)===-200&&c.clamp(range,1500)===1400,"safe bounds");
 assert(c.fineResult(range,-200,3)===null&&c.fineResult(range,1400,3)===null,"true edge rejection");
 const look=.25+Math.max(0,-range.lo/1000);
 for(const d of [-200,0,180,1400]){
   const pulse=c.finePulse(10+look,d);
   assert(pulse.flash-10>=.249999,"negative shift scheduled ahead");
   assert(Math.abs((pulse.flash-pulse.beat)*1000-d)<1e-8,"phase sign");
   assert(pulse.done< pulse.beat+c.period,"settles within beat cycle");
 }
 return "Unrestricted fine range, 180ms regression, true boundaries and scheduling passed";
}
console.log(unrestrictedTests(require("../www/safari-flash-beat.js")));

function miniShowTests(m){
 const a=(x,msg)=>{if(!x)throw Error(msg);};
 const p=m.phrase();a(p.length===Math.round(m.period*m.fs),"phrase size");
 for(const c of m.cues){const i=Math.round(c.t*m.fs);a(p.slice(i,i+240).some(x=>x!==0),"audible cue "+c.prop);}
 a(p.slice(Math.round(4.2*m.fs)).every(x=>x===0),"silent tail");
 const d=new DataView(m.wav(14));
 for(let k=0;k<2;k++){const i=Math.round((m.lead+k*m.period)*m.fs);for(let j=0;j<p.length;j+=97)a(d.getInt16(44+(i+j)*2,true)===p[j],"same PCM for both engines");}
 for(const now of [0,.5,1.49,5,18])for(const ms of [-200,0,110,1400]){
  const start=m.nextStart(now),q=m.phase(start,ms);
  a(q.visuals.length===m.cues.length,"all cues");
  a(q.visuals[0].at-now>=.39999,"future phase");
  a(q.done<start+m.period,"no overlapping phrases");
  for(let j=0;j<m.cues.length;j++)a(Math.abs((q.visuals[j].at-start-m.cues[j].t)*1000-ms)<1e-7,"signed cue phase");
 }
 return "8 audible cues, identical PCM, full signed range and nonoverlapping phrases passed";
}
console.log(miniShowTests(require("../www/safari-flash-beat.js").mini));
