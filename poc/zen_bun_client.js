// Minimal direct-to-Zen free-tier client: Bun TLS + verbatim CLI system prompt.
import { readFileSync } from 'node:fs';
const meta = JSON.parse(readFileSync('/tmp/zenprobe/wire_meta.json', 'utf8'));
const H = meta.h, B = JSON.parse(meta.b);
const A = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';
function mintSession() {
  const v = ~(BigInt(Date.now()) * 4096n + 1n) & ((1n << 48n) - 1n);
  let s = 'ses_' + v.toString(16).padStart(12, '0');
  for (let i = 0; i < 14; i++) s += A[(Math.random() * 62) | 0];
  return s;
}
const sid = mintSession();
const headers = {
  'content-type': 'application/json',
  'authorization': 'Bearer public',
  'user-agent': H['user-agent'],
  'x-opencode-client': 'cli',
  'x-opencode-project': 'global',
  'x-opencode-session': sid,
  'x-opencode-session-id': sid,
  'accept': '*/*',
};
B.messages[B.messages.length - 1].content = process.argv[2] || 'Reply with exactly OK';
const r = await fetch('https://opencode.ai/inference/openai/v1/chat/completions', {
  method: 'POST', headers, body: JSON.stringify(B),
});
console.log('HTTP', r.status, 'session', sid);
let out = '';
for await (const line of r.body.pipeThrough(new TextDecoderStream())) {
  for (const l of line.split('\n')) {
    if (!l.startsWith('data:')) continue;
    const p = l.slice(5).trim();
    if (p === '[DONE]') continue;
    try { for (const c of JSON.parse(p).choices || []) { const d = c.delta || {}; if (d.content) out += d.content; if (d.reasoning_content) process.stdout.write(d.reasoning_content); } } catch {}
  }
}
console.log('\nANSWER:', out.trim() || '(no text)');
