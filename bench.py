import json,time,concurrent.futures,secrets,string
from curl_cffi import curl
H=json.load(open('py_v2_headers.json')); B=json.loads(open('py_v2_body.json').read())
CIPHERS="TLS_AES_128_GCM_SHA256:TLS_AES_256_GCM_SHA384:TLS_CHACHA20_POLY1305_SHA256:ECDHE-ECDSA-AES128-GCM-SHA256:ECDHE-RSA-AES128-GCM-SHA256:ECDHE-ECDSA-AES256-GCM-SHA384:ECDHE-RSA-AES256-GCM-SHA384:ECDHE-ECDSA-CHACHA20-POLY1305:ECDHE-RSA-CHACHA20-POLY1305:ECDHE-ECDSA-AES128-SHA:ECDHE-RSA-AES128-SHA:ECDHE-ECDSA-AES256-SHA:ECDHE-RSA-AES256-SHA:AES128-GCM-SHA256:AES256-GCM-SHA384:AES128-SHA:AES256-SHA"
A=string.digits+string.ascii_uppercase+string.ascii_lowercase
def mint():
 v=~(int(time.time()*1000)*0x1000+1)&((1<<48)-1)
 return 'ses_'+f'{v:012x}'+''.join(secrets.choice(A) for _ in range(14))
def one(i):
 h=dict(H); s=mint(); h['x-opencode-session']=s; h['x-opencode-session-id']=s
 b=dict(B); b['messages']=list(B['messages']); b['messages'][-1]={'role':'user','content':f'ping {i}'}
 out=[]
 c=curl.Curl(); c.impersonate('chrome')
 c.setopt(curl.CurlOpt.URL,'https://opencode.ai/inference/openai/v1/chat/completions')
 c.setopt(curl.CurlOpt.HTTPHEADER,[f'{k}: {v}'.encode() for k,v in h.items()])
 c.setopt(curl.CurlOpt.POSTFIELDS,json.dumps(b).encode())
 c.setopt(curl.CurlOpt.WRITEFUNCTION,lambda x:(out.append(x),len(x))[1])
 c.setopt(curl.CurlOpt.SSL_CIPHER_LIST,CIPHERS)
 t=time.time(); c.perform(); dt=time.time()-t
 st=c.getinfo(curl.CurlInfo.RESPONSE_CODE); body=b''.join(out)[:90].decode('utf8','replace')
 c.close(); return i,st,round(dt,2),body
for n in [5,10]:
 print('=== concurrency',n,'===')
 t=time.time()
 with concurrent.futures.ThreadPoolExecutor(max_workers=n) as ex:
  for r in ex.map(one,range(n)): print(r)
 print('wall',round(time.time()-t,2),'s',flush=True)
 time.sleep(3)
