#!/usr/bin/env node
// Render packaged visitor pages with a synthetic show configuration. No acoustic tests.
"use strict";
const fs=require("node:fs"),path=require("node:path"),http=require("node:http");
const {chromium}=require("playwright-core");
const root=path.resolve(__dirname,"../phonesync/app/www"),out=path.resolve(__dirname,"../docs/images");
const mime={".html":"text/html",".js":"application/javascript",".json":"application/json"};
const server=http.createServer((req,res)=>{
 const u=new URL(req.url,"http://localhost"),p=u.pathname;
 if(p==="/config.json"||p==="/visitor/status"){res.writeHead(200,{"Content-Type":"application/json"});return res.end(JSON.stringify(p==="/config.json"?{fmFrequency:"88.5"}:{enabled:true,canStart:true,requireCode:true,state:"ready"}));}
 const name=p==="/"?"welcome.html":p.slice(1);
 if(!/^[a-zA-Z0-9_.-]+$/.test(name))return res.writeHead(404).end();
 const file=path.join(root,name);if(!fs.existsSync(file))return res.writeHead(404).end();
 res.writeHead(200,{"Content-Type":mime[path.extname(file)]||"application/octet-stream"});res.end(fs.readFileSync(file));
});
const android="Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Mobile Safari/537.36";
const ios="Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1";
(async()=>{let browser;try{
 await new Promise(resolve=>server.listen(0,"127.0.0.1",resolve));
 browser=await chromium.launch({executablePath:process.env.CHROME||"/usr/bin/google-chrome",args:["--no-sandbox"]});fs.mkdirSync(out,{recursive:true});
 const origin="http://127.0.0.1:"+server.address().port;
 // HTTPS routing permits the real visitor-code UI without external services.
 async function page(ua,url){const ctx=await browser.newContext({userAgent:ua,viewport:{width:390,height:844},deviceScaleFactor:2,isMobile:true,hasTouch:true});await ctx.route("https://show.example/**",async route=>{const u=new URL(route.request().url());const r=await fetch(origin+u.pathname+u.search);await route.fulfill({status:r.status,headers:{"content-type":r.headers.get("content-type")||"text/plain"},body:Buffer.from(await r.arrayBuffer())});});const p=await ctx.newPage();await p.goto("https://show.example"+url);return p;}
 const snap=(p,name)=>p.screenshot({path:path.join(out,name+".png"),fullPage:true});
 let p=await page(android,"/welcome.html");await snap(p,"visitor-welcome");await p.click("#fmchoice");await p.waitForFunction(()=>document.getElementById("station").textContent.includes("88.5"));await snap(p,"visitor-fm");await p.context().close();
 p=await page(android,"/index.html?listen=phone");await snap(p,"visitor-android-phone");await p.context().close();
 p=await page(android,"/index.html?listen=car");await p.click("#go");await p.locator("#btdialog").waitFor({state:"visible"});await snap(p,"visitor-android-car");await p.context().close();
 p=await page(ios,"/index.html?listen=car");await snap(p,"visitor-iphone-car");await p.context().close();
 p=await page(ios.replace("Version/18.0","CriOS/126.0"),"/index.html?listen=car");await p.click("#go");await p.locator("#chromedialog").waitFor({state:"visible"});await snap(p,"visitor-safari-recommendation");await p.context().close();
 }finally{if(browser)await browser.close();server.close();}})().catch(e=>{console.error(e);process.exitCode=1;});
