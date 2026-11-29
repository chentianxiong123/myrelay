import json,sys
from curl_cffi import requests
sys.path.insert(0,'.')
from probe import mint_session, headers_v2, system_prompt, tool, ORDER
sid=mint_session()
h=headers_v2(sid)
body={'model':'big-pickle','messages':[{'role':'system','content':system_prompt()},{'role':'user','content':'Reply with exactly OK. Do not use tools.'}],'tools':[tool(n) for n in ORDER],'stream':True}
for imp in ['chrome','chrome124','safari17_0','firefox133']:
    try:
        r=requests.post('https://opencode.ai/inference/v1/chat/completions',headers=h,json=body,impersonate=imp,timeout=60)
        print(imp,r.status_code,r.headers.get('retry-after'),r.text[:300],flush=True)
        if r.status_code==200: break
    except Exception as e:
        print(imp,'EXC',type(e).__name__,str(e)[:200],flush=True)
