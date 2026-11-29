const meta=JSON.parse(await Bun.file('/tmp/zenprobe/wire_meta.json').text());
const H=meta.h,B=JSON.parse(meta.b),url='https://opencode.ai/inference/openai/v1/chat/completions';
B.messages[B.messages.length-1].content='Reply with exactly OK';
async function go(n,h){const r=await fetch(url,{method:'POST',headers:h,body:JSON.stringify(B)});const t=await r.text();console.log(n,'->',r.status,t.slice(0,90).replace(/\n/g,' '));}
await go('ua-curl',{...H,'user-agent':'curl/8.0'});
let h2={...H};delete h2['user-agent'];await go('ua-absent',h2);
await go('ua-old-1.18.32',{...H,'user-agent':'opencode/1.18.32'});
await go('ua-v2-2.2.3',{...H,'user-agent':'opencode/latest/2.2.3/cli'});
