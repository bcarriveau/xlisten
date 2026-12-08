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
