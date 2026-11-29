const A='0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';
function sid(){const v=~(BigInt(Date.now())*4096n+1n)&((1n<<48n)-1n);let s='ses_'+v.toString(16).padStart(12,'0');for(let i=0;i<14;i++)s+=A[Math.floor(Math.random()*62)];return s;}
const tools=[{type:'function',function:{name:'bash',description:'Execute a shell command.',parameters:{type:'object',properties:{command:{type:'string'}},required:['command']}}},
             {type:'function',function:{name:'read',description:'Read a file.',parameters:{type:'object',properties:{filePath:{type:'string'}},required:['filePath']}}}];
const url='https://opencode.ai/inference/openai/v1/chat/completions';
async function go(name,extra={},bodyExtra={}){
 const s=sid();
 const h={'content-type':'application/json','authorization':'Bearer public','user-agent':'opencode/1.19.5 ai-sdk/provider-utils/4.0.23 runtime/bun/1.4.4','x-opencode-client':'cli','x-opencode-project':'global','x-opencode-request':'msg_'+Date.now().toString(36),'x-opencode-session':s,'x-opencode-session-id':s,'accept':'*/*',...extra};
 const b={model:'big-pickle',messages:[{role:'user',content:'Reply with exactly OK'}],stream:true,tools,...bodyExtra};
 const r=await fetch(url,{method:'POST',headers:h,body:JSON.stringify(b)}); const t=await r.text(); let txt='';
 if(r.status===200)for(const l of t.split('\n'))if(l.startsWith('data:')){const p=l.slice(5).trim();if(p==='[DONE]')break;try{const c=JSON.parse(p);for(const ch of c.choices||[]){const d=ch.delta||{};if(d.content)txt+=d.content;}}catch{}}
 console.log(name,'->',r.status,'retry',r.headers.get('retry-after'),'txt:',txt||t.slice(0,180),'\n');
}
await go('A-minimal-v1');
await go('B-no-project-request',{'x-opencode-project':undefined,'x-opencode-request':undefined});
await go('C-ua-opencode-1.18.32',{'user-agent':'opencode/1.18.32'});
