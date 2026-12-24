import {chromium} from "../agent-computer/node_modules/playwright/index.mjs";
const js='<script>const seen=[];const show=e=>{seen.push(e.type.slice(3)+":"+e.key);document.title=seen.join(" ")};addEventListener("keydown",e=>{const until=Date.now()+20;while(Date.now()<until){}show(e)});addEventListener("keyup",show);RAF</script>';
const raf='requestAnimationFrame(()=>requestAnimationFrame(()=>{window.peinte=1}))';
const site=Bun.serve({port:0,async fetch(q){const u=new URL(q.url); if(u.pathname=="/lent.css"){await Bun.sleep(1200);return new Response("",{headers:{"content-type":"text/css"}})}
 return new Response(`<!doctype html><title>none</title>${js.replace("RAF",raf)}${u.searchParams.has("css")?'<link rel=stylesheet href=/lent.css>':''}<input autofocus>`,{headers:{"content-type":"text/html"}})}});
const b=await chromium.launch({channel:"chromium",args:["--no-sandbox"]});
for(const [q,throttle,attend] of [["",1,0],["",40,0],["?css",1,0],["?css",1,1],["",40,1]]){let r={},peint=0,frames=0;
 for(let i=0;i<10;i++){const c=await b.newContext();const p=await c.newPage();const s=await c.newCDPSession(p);
  if(throttle>1)await s.send("Emulation.setCPUThrottlingRate",{rate:throttle});
  await p.goto(`http://127.0.0.1:${site.port}/${q}`,{waitUntil:"domcontentloaded"});
  const f=new Promise(r=>s.once("Page.screencastFrame",r)); await s.send("Page.startScreencast",{format:"jpeg",everyNthFrame:1});
  frames+=await Promise.race([f.then(()=>1),Bun.sleep(attend?3000:1000).then(()=>0)]);
  if(attend) await p.waitForFunction("window.peinte"); else peint+=(await p.evaluate("window.peinte"))?1:0;
  for(const k of "abcdef")for(const type of ["keyDown","keyUp"])await s.send("Input.dispatchKeyEvent",{type,key:k,code:"Key"+k.toUpperCase(),...(type=="keyDown"?{text:k}:{}),windowsVirtualKeyCode:k.toUpperCase().charCodeAt(0)});
  await Bun.sleep(100);const n=(await p.title()).split(" ").filter(x=>x!="none").length;r[n]=(r[n]||0)+1;await c.close();}
 console.log(JSON.stringify({q,throttle,attend,dejaPeinte:peint,imagesRecues:frames,touches:r}));}
await b.close();site.stop(true);
