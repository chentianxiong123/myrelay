const meta = JSON.parse(await Bun.file('/tmp/zenprobe/wire_meta.json').text());
const H0 = meta.h, B0 = JSON.parse(meta.b);
const url = 'https://opencode.ai/inference/openai/v1/chat/completions';
async function go(name, h, b) {
  const r = await fetch(url, {method:'POST', headers:h, body:JSON.stringify(b)});
  const t = await r.text();
  let txt='';
  if (r.status===200) for (const line of t.split('\n')) if(line.startsWith('data:')){const p=line.slice(5).trim(); if(p==='[DONE]')break; try{const c=JSON.parse(p); for(const ch of c.choices||[]){const d=ch.delta||{}; if(d.content)txt+=d.content;}}catch{}}
  console.log(name, '->', r.status, 'retry-after',r.headers.get('retry-after'),'text:',txt||t.slice(0,200),'\n');
}
await go('captured-as-is', H0, B0);
let h1={...H0,'user-agent':'curl/8.0'}; delete h1['x-opencode-session']; delete h1['x-opencode-session-id']; delete h1['x-opencode-request']; delete h1['x-opencode-project']; delete h1['x-opencode-client'];
let b1={model:'big-pickle',messages:[{role:'user',content:'Reply with exactly OK'}],stream:false};
await go('broken-headers-body', h1, b1);
let b2={...B0, stream:false, tools:undefined};
await go('captured-but-stream-false-no-tools', H0, b2);
