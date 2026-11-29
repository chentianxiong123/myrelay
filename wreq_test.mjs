import { fetch } from 'wreq-js';
import { readFileSync } from 'node:fs';
const meta=JSON.parse(readFileSync('/tmp/zenprobe/wire_meta.json','utf8'));
const H=meta.h,B=JSON.parse(meta.b);
B.messages[1].content='Reply with exactly OK';
const h={'content-type':'application/json','authorization':'Bearer public','user-agent':H['user-agent'],'x-opencode-session':H['x-opencode-session'],'x-opencode-session-id':H['x-opencode-session-id'],'accept':'*/*'};
for (const browser of ['chrome_149','chrome_131']) {
 try {
  const r=await fetch('https://opencode.ai/inference/openai/v1/chat/completions',{method:'POST',headers:h,body:JSON.stringify(B),browser,os:'linux'});
  const t=await r.text();
  console.log(browser,r.status,r.headers.get('retry-after'),t.slice(0,180).replace(/\n/g,' '));
 } catch(e){ console.log(browser,'EXC',e.message?.slice(0,200)); }
}
