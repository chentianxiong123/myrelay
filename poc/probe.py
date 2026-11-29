import asyncio, hashlib, json, os, random, re, secrets, string, sys, time
from datetime import datetime, timezone
import aiohttp

BASE = "/tmp/zenprobe"
TOOLS = json.load(open(f"{BASE}/tools.json"))
PROMPT = open(f"{BASE}/prompt.txt").read()
ALPHABET = string.digits + string.ascii_uppercase + string.ascii_lowercase
ORDER = ['edit','glob','grep','patch','question','read','shell','skill','subagent','todowrite','webfetch','websearch','write']

def mint_session():
    v = ~(int(time.time()*1000)*0x1000 + 1) & ((1<<48)-1)
    return 'ses_' + f'{v:012x}' + ''.join(secrets.choice(ALPHABET) for _ in range(14))

def headers_v2(sid):
    entropy = secrets.token_hex(32)
    trace, span, parent = entropy[:32], entropy[32:48], entropy[48:]
    project = hashlib.sha256(('opencode-project\0'+sid).encode()).hexdigest()[:40]
    return {
      'content-type':'application/json',
      'authorization':'Bearer public',
      'user-agent':'opencode/latest/2.2.3/cli',
      'accept':'*/*',
      'x-opencode-client':'cli',
      'x-opencode-session':sid,
      'x-opencode-session-id':sid,
      'x-session-affinity':sid,
      'x-session-id':sid,
      'x-opencode-project':project,
      'traceparent':f'00-{trace}-{span}-01',
      'b3':f'{trace}-{span}-1-{parent}',
    }

def tool(name):
    d = TOOLS[name]
    desc = d['description'].replace('${OS}','Linux').replace('${shell}','bash')
    return {'type':'function','function':{'name':name,'description':desc,'parameters':d['parameters'],'strict':False}}

GUIDANCE = '\n'.join([
 '- Prefer dedicated tools over shell commands; fall back to the shell when a tool cannot do what you need.',
 '- Do not chain shell commands with separators like `echo "====";` or `printf \'---\'`; the output becomes noisy in a way that makes the user\'s side of the conversation worse.',
 '- Use the write tool to create files or completely replace their content. Prefer using the edit tool for targeted changes.',
 '- Use the edit tool for targeted changes to existing text files. It replaces the exact text in `oldString` with `newString`, and the values must differ. By default, `oldString` must occur exactly once. If it occurs multiple times, include more surrounding context to make it unique or set `replaceAll` to true to replace every occurrence.',
])

def system_prompt():
    date = datetime.now(timezone.utc).strftime('%a, %d %b %Y %H:%M').replace(',','')
    env = f"Model: big-pickle\n<env>\n  Working directory: {BASE}\n  Workspace root folder: {BASE}\n  Platform: linux\n  Today's date: {date}\n</env>"
    skills = 'Use only skills explicitly provided by the host; do not assume built-in skills are available.'
    return PROMPT.replace('${OPENCODE_TOOL_GUIDANCE}', GUIDANCE) + '\n' + env + '\n' + skills

async def run(variant, url, model='big-pickle'):
    sid = mint_session()
    if variant == 'full':
        h, body = headers_v2(sid), {
          'model':model,
          'messages':[{'role':'system','content':system_prompt()},{'role':'user','content':'Reply with exactly OK. Do not use tools.'}],
          'tools':[tool(n) for n in ORDER], 'stream':True,
        }
    elif variant == 'minimal':
        h, body = headers_v2(sid), {
          'model':model,
          'messages':[{'role':'user','content':'Reply with exactly OK.'}],
          'tools':[tool('read'),tool('shell')], 'stream':True,
        }
    elif variant == 'v1':
        h = {'content-type':'application/json','accept':'text/event-stream','user-agent':'opencode/1.18.32','x-opencode-session':sid,'x-opencode-client':'cli','authorization':'Bearer public'}
        body = {'model':model,'messages':[{'role':'user','content':'Reply with exactly OK.'}],
                'tools':[{'type':'function','function':{'name':'bash','description':'Execute a shell command in the workspace.','parameters':{'type':'object','properties':{'command':{'type':'string','description':'The command to execute'}},'required':['command']}}},
                         {'type':'function','function':{'name':'read','description':'Read a file from the workspace.','parameters':{'type':'object','properties':{'filePath':{'type':'string','description':'Absolute path to the file'}},'required':['filePath']}}}],
                'stream':True}
    print(f'\n===== {variant} {url} session={sid} =====', flush=True)
    try:
        async with aiohttp.ClientSession(timeout=aiohttp.ClientTimeout(total=75)) as s:
            async with s.post(url, headers=h, json=body) as r:
                raw = await r.read()
                print('status',r.status,'ctype',r.headers.get('content-type'),'retry-after',r.headers.get('retry-after'),'bytes',len(raw),flush=True)
                print('body[:700]',raw[:700].decode('utf-8','replace'),flush=True)
                if r.status == 200:
                    texts=[]
                    for line in raw.decode('utf-8','replace').splitlines():
                        if line.startswith('data:'):
                            p=line[5:].strip()
                            if p=='[DONE]': break
                            try: c=json.loads(p)
                            except Exception: continue
                            for ch in c.get('choices') or []:
                                d=ch.get('delta') or {}
                                if d.get('content'): texts.append(d['content'])
                    print('TEXT:',''.join(texts)[:400],flush=True)
    except Exception as e:
        print('EXC',type(e).__name__,str(e)[:300],flush=True)

async def main():
    for spec in sys.argv[1:]:
        variant, url = spec.split('@',1)
        await run(variant, url)

asyncio.run(main())
