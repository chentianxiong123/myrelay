const meta=JSON.parse(await Bun.file('/tmp/zenprobe/wire_meta.json').text());
const H=meta.h,B=JSON.parse(meta.b),url='https://opencode.ai'+'/inference/openai/v1/chat/completions';
const A='0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';
function mint(){const v=~(BigInt(Date.now())*4096n+1n)&((1n<<48n)-1n);let s='ses_'+v.toString(16).padStart(12,'0');for(let i=0;i<14;i++)s+=A[(Math.random()*62)|0];return s;}
async function go(n,h,b){const r=await fetch(url,{method:'POST',headers:h,body:JSON.stringify(b)});const t=await r.text();let txt='';if(r.status===200)for(const l of t.split('\n'))if(l.startsWith('data:')){const p=l.slice(5).trim();if(p==='[DONE]')break;try{const c=JSON.parse(p);for(const ch of c.choices||[]){const d=ch.delta||{};if(d.content)txt+=d.content;if(d.reasoning_content&&!txt)txt='[reason]'+d.reasoning_content;}}catch{}}console.log(n,'->',r.status,'txt:',(txt||t.slice(0,120)).replace(/\n/g,' '),'\n');}
await go('baseline',H,B);
let b1=structuredClone(B); b1.messages[0].content='You are a helpful assistant.'; await go('system-replaced',H,b1);
let b2=structuredClone(B); b2.messages[1].content='Reply with exactly OK'; await go('user-replaced',H,b2);
let h3={'content-type':'application/json','authorization':'Bearer public','user-agent':H['user-agent'],'x-opencode-session':H['x-opencode-session'],'x-opencode-session-id':H['x-opencode-session-id'],'accept':'*/*'};await go('headers-minimal',h3,B);
let h4={...H,'x-opencode-session':mint(),'x-opencode-session-id':H['x-opencode-session']};await go('session-mismatch',h4,B);
let h5={...H};h5['x-opencode-session']=mint();h5['x-opencode-session-id']=h5['x-opencode-session'];await go('session-fresh',h5,B);
