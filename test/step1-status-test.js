const assert=require("assert"),fs=require("fs");
const h=fs.readFileSync(__dirname+"/../www/index.html","utf8");
const data=new Map(),storage={getItem:k=>data.get(k)||null};
const nodes={};const $=id=>nodes[id]||(nodes[id]={hidden:false,textContent:"",classList:{toggle(){},contains(){return false;}}});
let cap=false,lat=null,status=null,step2=null,pending=false,offset=0;
const helpers=h.slice(h.indexOf("  function capBaseReady()"),h.indexOf("  // 0.6.11: Auto-sync's capture-timestamp measurement"));
const ui=h.slice(h.indexOf("  const step1Needed ="),h.indexOf('  $("calredo1").addEventListener'));
const resultHelper=h.slice(h.indexOf("  function timingAlreadyClose("),h.indexOf("  function showResult("));
const f=new Function("$","localStorage","XLAutoSync","capSupported","routeLatMs","stepSt","step2ConfirmButton","window","platform","curOff",helpers+resultHelper+ui+";return {calUi,step1Saved,btBaselineReady};")($,storage,{AutoSync:{capKey:()=>"cap",micKey:()=>"mic"}},()=>cap,()=>lat,(n,k,t)=>{if(n===1)status={k,t};else step2={k,t};},v=>pending=v,{}, "desktop",()=>offset);
f.calUi();assert.strictEqual(status.k,"todo");assert(status.t.includes("optional"));assert($("calredo1").hidden);assert(f.btBaselineReady());assert(!f.step1Saved());
data.set("mic",JSON.stringify({ms:40,claimMs:20}));f.calUi();assert.strictEqual(status.k,"ok");assert(!$("calredo1").hidden);
cap=true;f.calUi();assert.strictEqual(status.k,"todo");assert(!status.t.includes("optional"));assert($("calredo1").hidden);
data.set("cap",JSON.stringify({loopMs:23.2}));f.calUi();assert.strictEqual(status.k,"ok");assert(!$("calredo1").hidden);
cap=false;data.clear();lat=180;f.calUi();assert.strictEqual(status.k,"todo");assert(!status.t.includes("optional"));assert(!f.btBaselineReady());
assert.strictEqual($("cal1title").textContent,"Computer speaker");
console.log("Step 1 saved vs optional UI: PASS");
lat=null;for(const measuredMs of [-2.2,-8.3,-5.7]){f.calUi({ok:true,advisory:true,noCorrection:true,offsetMs:0,measuredMs},"own");assert.strictEqual(step2.k,"ok");assert(step2.t.includes("Already in sync"));assert(pending);}
offset=50;f.calUi({ok:true,advisory:true,noCorrection:true,offsetMs:0,measuredMs:-5.7},"own");assert.strictEqual(step2.k,"todo");assert(!pending);
offset=0;f.calUi({ok:true,advisory:true,noCorrection:false,offsetMs:100,measuredMs:100},"own");assert.strictEqual(step2.k,"todo");assert(!pending);
f.calUi({ok:false,noCorrection:true,offsetMs:0,routeChanged:true},"own");assert.strictEqual(step2.k,"bad");assert(!pending);
f.calUi({ok:true,applied:true,offsetMs:25},"own");assert.strictEqual(step2.k,"ok");assert(pending);
console.log("Step 2 standard-player measurement outcomes: PASS");

f.calUi({ok:false,outputChanged:true,routeUncertain:true,trialTotalMs:481,capDecision:{preClaimMs:95.2,postClaimMs:8.1}},"own");assert.strictEqual(step2.k,"todo");assert(!pending);assert($("calgo").textContent.includes("Try measured timing"));assert.strictEqual($("calgo")._trialPending.total,481);
console.log("Step 2 explicit trial UI: PASS");
