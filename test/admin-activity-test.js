const vm=require('node:vm'),fs=require('node:fs'),assert=require('node:assert/strict'),path=require('node:path');
const elements={};
class El{
 constructor(){this.children=[];this.dataset={};this.hidden=false;this.className='';this.textContent='';this.disabled=false;this.listeners={};}
 append(...nodes){this.children.push(...nodes)}
 replaceChildren(){this.children=[]}
 addEventListener(type,fn){this.listeners[type]=fn}
 get childElementCount(){return this.children.length}
}
const document={getElementById:id=>elements[id]??=(new El()),createElement:()=>new El(),querySelectorAll:()=>[]};
let next,confirm=false;
const context={document,window:{confirm:()=>confirm},fetch:async()=>({ok:true,json:async()=>next}),setTimeout:f=>context.poll=f};
const render=async entries=>{next={visitorActivity:{entries,storageWarning:false},counts:{},connection:{},message:''};context.poll();await new Promise(r=>setImmediate(r));};
next={visitorActivity:{entries:[],storageWarning:false},counts:{},connection:{},message:''};
const template=fs.readFileSync(path.resolve(__dirname,'../phonesync/rootfs/usr/local/share/xlisten/playlist-import.html'),'utf8');
const script=template.split('<script>')[1].split('</script>')[0];
vm.runInNewContext(script,context);
(async()=>{
await new Promise(r=>setImmediate(r));
assert.equal(elements['activity-empty'].textContent,'No visitor activity yet.');
assert.equal(elements['activity-clear'].disabled,true);
const entry={time:1800000000,label:'<img src=x onerror=alert(1)>',key:'a1b2c3d4',action:'start',result:'acknowledged'};
await render([entry]);
const list=elements['activity-list'];
assert.equal(list.children.length,1);
assert.equal(list.children[0].children[0].children[0].textContent,entry.label);
assert.equal(list.children[0].children[1].children[1].textContent,'FPP acknowledged');
assert.equal(elements['activity-clear'].disabled,false);
const first=list.children[0];
await render([entry]);assert.equal(list.children[0],first); // avoid redraw every second
await render([{...entry,action:'skip',result:'unconfirmed'},entry]);
assert.equal(list.children.length,2);
assert.equal(list.children[0].children[1].children[1].textContent,'Not confirmed');
let prevented=false;
elements['activity-clear-form'].listeners.submit({preventDefault:()=>prevented=true});
assert.equal(prevented,true);
confirm=true;prevented=false;
elements['activity-clear-form'].listeners.submit({preventDefault:()=>prevented=true});
assert.equal(prevented,false);
await render([]);assert.equal(list.hidden,true);
console.log('Activity UI rendering, polling updates, safe text, no redraw and clear confirmation: PASS');
})().catch(e=>{console.error(e);process.exit(1)})
