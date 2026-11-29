import json
from curl_cffi import curl
H=json.load(open('py_v2_headers.json')); B=open('py_v2_body.json').read()
CIPHERS="TLS_AES_128_GCM_SHA256:TLS_AES_256_GCM_SHA384:TLS_CHACHA20_POLY1305_SHA256:ECDHE-ECDSA-AES128-GCM-SHA256:ECDHE-RSA-AES128-GCM-SHA256:ECDHE-ECDSA-AES256-GCM-SHA384:ECDHE-RSA-AES256-GCM-SHA384:ECDHE-ECDSA-CHACHA20-POLY1305:ECDHE-RSA-CHACHA20-POLY1305:ECDHE-ECDSA-AES128-SHA:ECDHE-RSA-AES128-SHA:ECDHE-ECDSA-AES256-SHA:ECDHE-RSA-AES256-SHA:AES128-GCM-SHA256:AES256-GCM-SHA384:AES128-SHA:AES256-SHA"
out=[]
def wr(b): out.append(b); return len(b)
c=curl.Curl()
c.setopt(curl.CurlOpt.URL,'https://opencode.ai/inference/openai/v1/chat/completions')
c.impersonate('chrome')
c.setopt(curl.CurlOpt.HTTPHEADER,[f'{k}: {v}'.encode() for k,v in H.items()])
c.setopt(curl.CurlOpt.POSTFIELDS,B.encode())
c.setopt(curl.CurlOpt.WRITEFUNCTION,wr)
c.setopt(curl.CurlOpt.SSL_CIPHER_LIST,CIPHERS)
c.perform()
print('status',c.getinfo(curl.CurlInfo.RESPONSE_CODE))
print('body',b''.join(out)[:300].decode('utf-8','replace'))
