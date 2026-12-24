import {chromium} from "../agent-computer/node_modules/playwright/index.mjs";
const HTML='<!doctype html><title>none</title><input autofocus><script>const seen=[];const show=e=>{seen.push(e.type.slice(3)+":"+e.key);document.title=seen.join(" ")};addEventListener("keydown",e=>{const until=Date.now()+20;while(Date.now()<until){}show(e)});addEventListener("keyup",show)</script>';
const site=Bun.serve({port:0,fetch:()=>new Response(HTML,{headers:{"content-type":"text/html"}})});
const b=await chromium.launch({channel:"chromium",args:["--no-sandbox"]});
console.log(b.version());
for(const wait of ["commit","domcontentloaded","load"]) for(const throttle of [1,20]) { let r={};
 for(let i=0;i<10;i++){const c=await b.newContext();const p=await c.newPage();const s=await c.newCDPSession(p);
  if(throttle>1) await s.send("Emulation.setCPUThrottlingRate",{rate:throttle});
  const t=Date.now(); await p.goto(`http://127.0.0.1:${site.port}/`,{waitUntil:wait}); const nav=Date.now()-t;
  for(const k of "abcdef"){for(const type of ["keyDown","keyUp"]) await s.send("Input.dispatchKeyEvent",{type,key:k,code:"Key"+k.toUpperCase(),...(type=="keyDown"?{text:k}:{}),windowsVirtualKeyCode:k.toUpperCase().charCodeAt(0)});}
  const keys=Date.now()-t-nav; await Bun.sleep(150); const n=(await p.title()).split(" ").filter(x=>x!="none").length; r[n]=(r[n]||0)+1; if(n<12&&i<3)console.log("  perdu",{wait,throttle,nav,keys,n}); await c.close();}
 console.log(wait,"cpu/"+throttle,JSON.stringify(r)); }
await b.close(); site.stop(true);
