"use strict";
const fs=require("node:fs"),path=require("node:path");
const page=fs.readFileSync(path.join(__dirname,"../www/index.html"),"utf8");
const choose=page.match(/function selectWebAudio\([^]*?\n\}/)[0];
const summary=page.match(/function liveSummary\([^]*?\n\}/)[0];
function tests(select,summary){
 const a=(v,m)=>{if(!v)throw Error(m);};
 a(select(true,null,null,true,false,false),"iOS auto Web Audio");
 a(!select(true,"element",null,true,false,false),"explicit fallback");
 a(!select(true,null,"failed",true,false,false),"auto failure fallback");
 a(select(true,"webaudio","failed",true,false,false),"explicit retry");
 for(const ac of [true,false])for(const chosen of [null,"element","webaudio"])for(const fail of [null,"failure"])for(const chrome of [true,false])for(const ff of [true,false]){
  const old=!!ac&&(chosen?chosen==="webaudio":(chrome||ff)&&!fail);
  a(select(ac,chosen,fail,false,chrome,ff)===old,"non-iOS behavior unchanged");
 }
 const rows=[{key:"a",at:1000,errMs:9,appliedMs:0,totalMs:160},{key:"b",at:2000,errMs:88},{key:"a",at:3000,errMs:-3,appliedMs:0,totalMs:160},{key:"a",at:5000,errMs:0,appliedMs:0,totalMs:160},{key:"a",at:-100000,errMs:999}];
 const s=summary(rows,"a",6000);a(s.samples===3&&s.errMs.median===0&&s.appliedMs.median===0&&s.totalMs.median===160,"filter samples and preserve zero");
 a(summary(rows,"a",100000).samples===0,"stale excluded");
 return "iOS default/fallback, all non-iOS combinations, diagnostic filtering and zero-value handling passed";
}
console.log(tests(new Function(choose+";return selectWebAudio")(),new Function(summary+";return liveSummary")()));

function testPreference(fn){for(const override of [null,"","reported","timestamp","unknown"]){if(fn(true,override)!==(override!=="timestamp"))throw Error("iOS default/override");if(fn(false,override)!==false)throw Error("non-iOS changed");}return "PASS: iOS reported default, timestamp override, non-iOS unchanged";}
const preference=page.match(/function preferIOSReported\([^\n]*\}/)[0];
console.log(testPreference(new Function(preference+";return preferIOSReported")()));
