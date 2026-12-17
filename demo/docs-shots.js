#!/usr/bin/env node
// Documentation captures of production HTML, JS and CSS. No physical audio measurements.
"use strict";
const fs=require("node:fs"),path=require("node:path"),assert=require("node:assert/strict"),{performance}=require("node:perf_hooks");
const {chromium}=require("playwright-core");
const ROOT=path.resolve(__dirname,".."), WEB=path.join(ROOT,"phonesync/app/www"), OUT=path.join(ROOT,"docs/images/current");
const admin=fs.readFileSync(path.join(ROOT,"phonesync/rootfs/usr/local/share/xlisten/playlist-import.html"),"utf8");
const android="Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Mobile Safari/537.36";
const ios="Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1";
const JSONHeaders={"content-type":"application/json","cache-control":"no-store"};
const files=[];
let browser;
const form='<input type="hidden" name="csrf" value="example">';
const selection='<form method="post" action="./">'+form+'<div class="choices">'+["Christmas Show","Opening","Static Display"].map((n,i)=>'<label class="choice"><input type="checkbox" name="playlist" value="'+n+'"'+(i===0?" checked":"")+'><span>'+n+'</span></label>').join("")+'</div><button class="primary wide" name="action" value="sync">Import selected playlists</button></form>';
const visitor='<section class="card"><h2>Visitor Start Show</h2><p class="hint">Code protection enabled · example data</p>'+["Example guest","Example family"].map((n,i)=>'<div class="code-row"><div><strong>'+n+'</strong><div class="visitor-pin">'+(i?"827144":"123456")+'</div><small>'+(i?"Never expires":"Expires in 8 hours")+'</small></div><form method="post" action="./">'+form+'<input type="hidden" name="code_id" value="example-'+i+'"><button name="action" value="visitor-revoke">Revoke</button></form></div>').join("")+'<form method="post" action="./">'+form+'<label class="field" for="visitor-label">Name / label (optional)</label><div class="row"><input id="visitor-label" name="visitor_label" type="text" maxlength="80" placeholder="e.g. Family or neighbor" autocomplete="off"></div><div class="visitor-expiration"><label class="field" for="visitor-expiration">Expiration</label><select id="visitor-expiration" name="visitor_expiration"><option value="1h">1 hour</option><option value="8h" selected>8 hours (default)</option><option value="24h">24 hours (1 day)</option><option value="7d">7 days</option><option value="30d">30 days</option><option value="never">Never expires</option></select></div><button class="primary wide" name="action" value="visitor-generate">Generate code</button></form><form method="post" action="./">'+form+'<button class="wide" name="action" value="visitor-revoke-all">Revoke all codes</button></form><p class="hint">Codes remain visible here until expiry or revocation. Share only with people you authorize to start the show. Reload this page to update the expiry list.</p></section>';
const connection={available:true,fpp_address:"192.0.2.100",relay_port:32399,active:"relay",protocol:2,clients:3,relay_packets:12400,playing:false};
let status={connection,busy:false,total:0,completed:0,counts:{},message:"Enter the FPP player's LAN IP to list playlists."};
const adminPage=()=>admin.replace(/\$([a-z_]+)/g,(_,k)=>{const values={csrf:form,host:"192.0.2.100",error:"",playlist_section:selection,visitor_section:visitor,state_text:"Ready",message:status.message,music_dir:"/media/phonesync"};assert(k in values,"Unexpected template variable "+k);return values[k];});
function json(route,data){return route.fulfill({status:200,headers:JSONHeaders,body:JSON.stringify(data)});}
async function page(ua,url,{fmActive=false,desktop=false,visitorEnabled=true}={}){
 const ctx=await browser.newContext({userAgent:ua,viewport:desktop?{width:940,height:900}:{width:390,height:844},deviceScaleFactor:2,isMobile:!desktop,hasTouch:!desktop,serviceWorkers:"block",permissions:["microphone"]});
 await ctx.route("**/*",async route=>{
  const u=new URL(route.request().url()),p=u.pathname;
  if(u.hostname==="admin.example"){
   if(u.searchParams.get("status")==="1")return json(route,status);
   return route.fulfill({status:200,contentType:"text/html; charset=utf-8",body:adminPage()});
  }
  if(u.hostname!=="show.example")return route.abort();
  if(p==="/config.json")return json(route,{fmFrequency:"88.5"});
  if(p==="/visitor/status")return json(route,{enabled:visitorEnabled,canStart:visitorEnabled,requireCode:true,state:"ready"});
  if(p==="/next-song.json")return route.fulfill({status:404,body:""});
  const name=p==="/"?"welcome.html":p.slice(1);
  if(!/^[a-zA-Z0-9_.-]+$/.test(name))return route.fulfill({status:404,body:""});
  const file=path.join(WEB,name);
  if(!fs.existsSync(file))return route.fulfill({status:404,body:""});
  return route.fulfill({status:200,contentType:{".html":"text/html; charset=utf-8",".js":"application/javascript",".json":"application/json"}[path.extname(file)]||"application/octet-stream",body:fs.readFileSync(file)});
 });
 await ctx.routeWebSocket("wss://show.example/ws",ws=>{
  const t=performance.now();
  ws.send(JSON.stringify({t:"hello",proto:1,version:"0.7.14",audioBase:"/audio/",globalOffsetMs:0,s:t}));
  ws.send(JSON.stringify({t:"state",seq:1,epoch:1,file:"",playing:fmActive,pos:0,at:t,cb:t,s:t,rate:1}));
  ws.onMessage(raw=>{try{const m=JSON.parse(String(raw));if(m.t==="ping"){const n=performance.now();ws.send(JSON.stringify({t:"pong",id:m.id,c:m.c,s:n,r:n}));}}catch(e){}});
 });
 const p=await ctx.newPage();p.on("pageerror",e=>console.warn("Page error:",e.message));
 await p.goto(url,{waitUntil:"load",timeout:15000});
 return p;
}
async function snap(p,name,locator=null){
 const file=path.join(OUT,name+".png");
 if(locator){await locator.waitFor({state:"visible",timeout:10000});await locator.screenshot({path:file,animations:"disabled",timeout:10000});}
 else await p.screenshot({path:file,fullPage:true,animations:"disabled",timeout:10000});
 const b=fs.readFileSync(file);assert(b.length>5000&&b.subarray(0,8).toString("hex")==="89504e470d0a1a0a","Invalid image: "+name);
 assert(b.readUInt32BE(16)>=500&&b.readUInt32BE(20)>=100,"Unexpected image dimensions: "+name);
 files.push(name);console.log(name,b.readUInt32BE(16)+"x"+b.readUInt32BE(20),b.length+" bytes");
}
const loaded=p=>p.waitForFunction(()=>!!window.phonesync,null,{timeout:10000});
async function run(){
 fs.mkdirSync(OUT,{recursive:true});
 browser=await chromium.launch({executablePath:process.env.CHROME||"/usr/bin/google-chrome",args:["--no-sandbox","--use-fake-device-for-media-stream","--use-fake-ui-for-media-stream"]});
 let p=await page(android,"https://show.example/welcome.html",{fmActive:true,visitorEnabled:false});
 await snap(p,"visitor-welcome");await p.click("#fmchoice");await p.waitForFunction(()=>document.getElementById("station").textContent==="88.5 FM"&&document.getElementById("fmstatus").textContent==="Show playback active",null,{timeout:10000});await snap(p,"visitor-fm");await p.context().close();
 p=await page(android,"https://show.example/index.html?listen=phone");await loaded(p);await p.click("#go");await p.waitForFunction(()=>window.phonesync.listening&&!document.getElementById("visitorstart").disabled,null,{timeout:10000});assert(!await p.locator("#btdialog").isVisible());assert(!await p.locator("#visitoradjust").evaluate(e=>e.open));await snap(p,"android-phone");await snap(p,"visitor-start-code",p.locator("#visitorcontrol"));await p.context().close();
 p=await page(android,"https://show.example/index.html?listen=car",{visitorEnabled:false});await loaded(p);await p.click("#go");await p.locator("#btquick").waitFor({state:"visible",timeout:10000});await snap(p,"android-quick-autosync",p.locator("#btdialog"));await p.click("#btdismiss");await snap(p,"android-car-controls");await p.context().close();
 p=await page(android+" SamsungBrowser/30.0","https://show.example/index.html?listen=car",{visitorEnabled:false});await loaded(p);await p.click("#go");await snap(p,"android-browser-recommendation",p.locator("#chromedialog"));await p.context().close();
 p=await page(ios,"https://show.example/index.html?listen=car",{visitorEnabled:false});await loaded(p);await p.locator("#iosoutput").waitFor({state:"visible",timeout:10000});await p.click("#go");assert(!await p.locator("#chromedialog").isVisible());await snap(p,"iphone-car-controls");await p.click('button[data-d="5"]');await snap(p,"iphone-manual-timing",p.locator("#timing"));await p.context().close();
 p=await page(ios.replace("Version/18.0","CriOS/126.0"),"https://show.example/index.html?listen=car",{visitorEnabled:false});await loaded(p);await p.click("#go");await snap(p,"iphone-safari-recommendation",p.locator("#chromedialog"));await p.context().close();
 p=await page(android,"https://admin.example/",{desktop:true});
 await p.waitForFunction(()=>document.getElementById("connection-state").textContent==="Receiving relay",null,{timeout:10000});
 await snap(p,"admin-setup");
 const card=title=>p.locator("section.card").filter({has:p.getByRole("heading",{name:title,exact:true})});
 await snap(p,"admin-playlists",card("Select playlists"));await snap(p,"admin-visitor-codes",card("Visitor Start Show"));await snap(p,"admin-fpp-connection",card("FPP connection"));
 status={...status,total:5,completed:5,counts:{Imported:3,Updated:0,Unchanged:1,"Already on HA":1},message:"Finished checking 5 audio files.\nImported: 3 | Updated: 0 | Unchanged: 1 | Already on HA: 1\nImported: Example song 01.mp3\nImported: Example song 02.mp3\nImported: Example song 03.mp3\nUnchanged: Example song 04.m4a\nAlready on HA — existing file kept (not compared with FPP): Example song 05.mp3"};
 await p.waitForFunction(()=>document.getElementById("import-state").dataset.kind==="done",null,{timeout:10000});await snap(p,"admin-import-complete",card("Import status"));await p.context().close();
 assert.equal(files.length,15);
}
run().catch(e=>{console.error(e);process.exitCode=1;}).finally(async()=>{if(browser)await browser.close();});
