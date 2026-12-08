"use strict";
function coreTests(core){
  const assert=(v,m)=>{if(!v)throw Error(m);};
  for(const trueDelay of [-170,-90,0,100,315,600,900,1200,1370]){
    let s=core.initial();
    for(let n=0;n<6;n++){
      const p=core.pair(s,n%2===0);
      assert(p.A!==p.B,"distinct choices");
      assert(Math.abs(p.A-p.B)===(s.hi-s.lo)/2,"pair separation");
      const v=Math.abs(p.A-trueDelay)<Math.abs(p.B-trueDelay)?"A":"B";
      const next=core.vote(s,p,v);
      assert(next.lo<=trueDelay&&trueDelay<=next.hi,"bracket keeps true delay");
      assert(next.hi-next.lo===(s.hi-s.lo)/2,"bracket halves");
      s=next;
    }
    assert(s.hi-s.lo===25,"final bracket 25ms");
    assert(Math.abs(core.result(s)-trueDelay)<=13,"ideal convergence");
  }
  for(const d of [-200,1400,2500]){
    let s=core.initial();
    for(let n=0;n<6;n++){const p=core.pair(s);s=core.vote(s,p,Math.abs(p.A-d)<Math.abs(p.B-d)?"A":"B");}
    assert(core.result(s)===null,"range edge must not suggest a result");
  }
  assert(core.vote(core.initial(),core.pair(core.initial()),"neither")===null,"neither not a vote");
  for(const d of [-200,0,100,600,1400]){
    const t=core.schedule(10,d);
    assert(Math.abs((t.flashes[0]-t.beats[0])*1000-d)<1e-8,"schedule sign");
    assert(Math.min(...t.flashes,...t.beats)>=10.349999,"no past starts");
    assert(t.end>t.beats[1]+1.5,"tail guard");
  }
  // For a late car output, positive advance reduces the perceived lag.
  const zero=core.schedule(10,0), corrected=core.schedule(10,300);
  assert(Math.abs(corrected.beats[0]+.3-corrected.flashes[0])<1e-8,"300ms late output aligned by +300ms");
  assert(zero.beats[0]+.3>zero.flashes[0],"uncompensated beat late");
  return "Flash + Beat: ideal convergence, reversed A/B, sign, boundaries, neither, and schedule guards passed";
}
console.log(coreTests(require("../www/safari-flash-beat.js")));
