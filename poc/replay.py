import asyncio,re,json,aiohttp
s=open('/tmp/zenprobe/wire.log').read()
blocks=re.split(r'\n=== [^\n]+ ===\n',s)
items=[]
for b in blocks:
    m0=re.search(r'^POST (\S+)',b,re.M)
    if not m0: continue
    path=m0.group(1)
    hm=re.search(r'(\{\n .*?\n\})\nBODY:\n',b,re.S)
    h=json.loads(hm.group(1))
    body=hm.string[hm.end():]
    items.append((path,h,body))
print('captured',len(items),'requests',flush=True)

async def main():
  async with aiohttp.ClientSession(timeout=aiohttp.ClientTimeout(total=90)) as s:
    for i,(path,h,body) in enumerate(items):
      h=dict(h); h.pop('connection',None); h.pop('host',None); h.pop('content-length',None); h.pop('accept-encoding',None)
      url='https://opencode.ai'+path
      print('replay',i,path,'bodylen',len(body.encode()),flush=True)
      async with s.post(url,headers=h,data=body.encode()) as r:
        raw=await r.read()
        print(' status',r.status,'retry-after',r.headers.get('retry-after'),'bytes',len(raw),flush=True)
        print(' body',raw[:400].decode('utf-8','replace'),flush=True)
        if r.status==200:
          texts=[]
          for line in raw.decode().splitlines():
            if line.startswith('data:'):
              p=line[5:].strip()
              if p=='[DONE]':break
              try:c=json.loads(p)
              except:continue
              for ch in c.get('choices') or []:
                d=ch.get('delta') or {}
                if d.get('content'):texts.append(d['content'])
          print(' TEXT:',''.join(texts)[:200],flush=True)
asyncio.run(main())
