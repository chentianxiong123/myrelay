import asyncio,json,aiohttp,secrets,string,time
from curl_cffi import requests as cr
m=json.load(open('/tmp/zenprobe/wire_meta.json')); H=m['h']; B=json.loads(m['b'])
A=string.digits+string.ascii_uppercase+string.ascii_lowercase
def mint():
 v=~(int(time.time()*1000)*0x1000+1)&((1<<48)-1)
 return 'ses_'+f'{v:012x}'+''.join(secrets.choice(A) for _ in range(14))
s=mint(); h={'content-type':'application/json','authorization':'Bearer public','user-agent':H['user-agent'],'x-opencode-session':s,'x-opencode-session-id':s,'accept':'*/*'}
B['messages'][1]['content']='Reply with exactly OK'
async def go():
 async with aiohttp.ClientSession(timeout=aiohttp.ClientTimeout(total=60)) as sess:
  async with sess.post('https://opencode.ai/inference/openai/v1/chat/completions',headers=h,json=B) as r:
   t=(await r.read()).decode('utf-8','replace');print('aiohttp',r.status,t[:200])
asyncio.run(go())
for imp in ['chrome','chrome124']:
 r=cr.post('https://opencode.ai/inference/openai/v1/chat/completions',headers=h,json=B,impersonate=imp,timeout=60)
 print('curl_cffi',imp,r.status_code,r.text[:200])
