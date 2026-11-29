import { createSession } from 'wreq-js';
import { readFileSync } from 'node:fs';
const CIPHERS = [
 "TLS_AES_128_GCM_SHA256","TLS_AES_256_GCM_SHA384","TLS_CHACHA20_POLY1305_SHA256",
 "ECDHE-ECDSA-AES128-GCM-SHA256","ECDHE-RSA-AES128-GCM-SHA256","ECDHE-ECDSA-AES256-GCM-SHA384",
 "ECDHE-RSA-AES256-GCM-SHA384","ECDHE-ECDSA-CHACHA20-POLY1305","ECDHE-RSA-CHACHA20-POLY1305",
 "ECDHE-ECDSA-AES128-SHA","ECDHE-RSA-AES128-SHA","ECDHE-ECDSA-AES256-SHA","ECDHE-RSA-AES256-SHA",
 "AES128-GCM-SHA256","AES256-GCM-SHA384","AES128-SHA","AES256-SHA"].join(':');
const H=JSON.parse(readFileSync('/tmp/zenprobe/py_v2_headers.json','utf8'));
const B=JSON.parse(readFileSync('/tmp/zenprobe/py_v2_body.json','utf8'));
const s=await createSession({emulation:{tlsOptions:{cipherList:CIPHERS}}});
try {
  const r=await s.fetch('https://opencode.ai/inference/openai/v1/chat/completions',{method:'POST',headers:H,body:JSON.stringify(B),timeout:60000});
  const t=await r.text();console.log('wreq custom Bun cipher list ->',r.status,t.slice(0,300).replace(/\n/g,' '));
} finally { await s.close(); }
