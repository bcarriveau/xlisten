#!/usr/bin/env node
// Screenshot the real importer template with synthetic data, without HA or FPP.
"use strict";
const fs = require("fs"), path = require("path"), http = require("http");
const { chromium } = require("playwright-core");
const ROOT = path.resolve(__dirname, ".."), OUT = path.join(ROOT, "docs/images");
const template = fs.readFileSync(path.join(ROOT, "phonesync/rootfs/usr/local/share/xlisten/playlist-import.html"), "utf8");
const form = '<input type="hidden" name="csrf" value="synthetic">';
const selection = '<form method="post" action="./">'+form+'<div class="choices"><label class="choice"><input type="checkbox" checked name="playlist" value="Christmas Show"><span>Christmas Show</span></label><label class="choice"><input type="checkbox" name="playlist" value="Opening"><span>Opening</span></label></div><button class="primary wide" name="action" value="sync">Import selected playlists</button></form>';
const connection={available:true,fpp_address:"192.168.1.100",relay_port:32399,active:"relay",protocol:2,clients:3,relay_packets:12400,playing:false};
const initial = {connection,busy:false,total:0,completed:0,counts:{},message:"Enter the FPP player's LAN IP to list playlists."};
const done = {connection,busy:false,total:14,completed:14,counts:{Imported:12,Updated:0,Unchanged:1,"Already on HA":1},message:"Finished checking 14 audio files.\nImported: 12 | Updated: 0 | Unchanged: 1 | Already on HA: 1\n\n"+Array.from({length:12},(_,i)=>"Imported: Example song "+String(i+1).padStart(2,"0")+".mp3").concat(["Unchanged: Example song 13.m4a","Already on HA — existing file kept (not compared with FPP): Example song 14.mp3"]).join("\n")};
let status = initial;
const server = http.createServer((req,res)=>{
 if (req.url === "/?status=1") { res.writeHead(200,{"Content-Type":"application/json","Cache-Control":"no-store"}); return res.end(JSON.stringify(status)); }
 const visitor_section='<section class="card"><h2>Visitor Start Show</h2><p class="hint">Code protection enabled · example code</p><div class="code-row"><div><strong>Example guest</strong><div class="visitor-pin">123456</div><small>Expires in 8 hours</small></div><button>Revoke</button></div><label class="field">Name / label (optional)</label><div class="row"><input id="visitor-label" type="text" placeholder="e.g. Family or neighbor"></div><div class="visitor-expiration"><label class="field" for="visitor-expiration">Expiration</label><select id="visitor-expiration" name="visitor_expiration"><option value="1h">1 hour</option><option value="8h" selected>8 hours (default)</option><option value="24h">24 hours (1 day)</option><option value="7d">7 days</option><option value="30d">30 days</option><option value="never">Never expires</option></select></div><button class="primary wide">Generate code</button></section>';
 const values = {visitor_section,csrf:form,host:"192.168.1.100",error:"",playlist_section:selection,state_text:"Ready",message:status.message.replace(/&/g,"&amp;").replace(/</g,"&lt;"),music_dir:"/media/phonesync"};
 const body = template.replace(/\$([a-z_]+)/g,(_,key)=>{if(!(key in values))throw Error("Unknown template key "+key);return values[key]});
 res.writeHead(200,{"Content-Type":"text/html; charset=utf-8"}); res.end(body);
});
(async()=>{
 let browser;
 try {
  await new Promise((resolve,reject)=>{server.once("error",reject);server.listen(0,"127.0.0.1",resolve)});
  browser=await chromium.launch({executablePath:process.env.CHROME||"/usr/bin/google-chrome",args:["--no-sandbox"]});
  fs.mkdirSync(OUT,{recursive:true});
  const page=await browser.newPage({viewport:{width:420,height:900},deviceScaleFactor:2});
  await page.goto("http://127.0.0.1:"+server.address().port+"/");
  await page.waitForFunction(()=>document.getElementById("import-state").dataset.kind==="ready");
  await page.screenshot({path:path.join(OUT,"music-import-select.png"),fullPage:true});
  status=done;
  await page.waitForFunction(()=>document.getElementById("import-state").dataset.kind==="done");
  await page.screenshot({path:path.join(OUT,"music-import-complete.png"),fullPage:true});
 } finally {if(browser)await browser.close();server.close();}
})().catch(e=>{console.error(e);process.exitCode=1});
