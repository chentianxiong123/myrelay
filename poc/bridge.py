#!/usr/bin/env python3
"""
zen-bridge: 轻量、可扩展的 OpenAI-compatible 反代桥。

- 内置 ZenProvider：curl_cffi + Bun cipher list + 抓包得到的官方 system prompt（已实测 200）
- 通用 OpenAI 兼容 provider：只用标准库，配置里填 base_url / api_key 即可
- 模型多了不用改代码：config.json 里加 provider，模型 id 用 provider/model 路由

依赖：pip install curl_cffi==0.9.0   （arm64 wheel ~7MB）
"""
from __future__ import annotations

import copy
import json
import os
import queue
import secrets
import string
import threading
import time
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

ROOT = os.path.dirname(os.path.abspath(__file__))
BUN_CIPHERS = ":".join([
    "TLS_AES_128_GCM_SHA256", "TLS_AES_256_GCM_SHA384", "TLS_CHACHA20_POLY1305_SHA256",
    "ECDHE-ECDSA-AES128-GCM-SHA256", "ECDHE-RSA-AES128-GCM-SHA256",
    "ECDHE-ECDSA-AES256-GCM-SHA384", "ECDHE-RSA-AES256-GCM-SHA384",
    "ECDHE-ECDSA-CHACHA20-POLY1305", "ECDHE-RSA-CHACHA20-POLY1305",
    "ECDHE-ECDSA-AES128-SHA", "ECDHE-RSA-AES128-SHA",
    "ECDHE-ECDSA-AES256-SHA", "ECDHE-RSA-AES256-SHA",
    "AES128-GCM-SHA256", "AES256-GCM-SHA384", "AES128-SHA", "AES256-SHA",
])
BASE62 = string.digits + string.ascii_uppercase + string.ascii_lowercase
LOG_LOCK = threading.Lock()


def log(*a):
    with LOG_LOCK:
        print(time.strftime("[%H:%M:%S]"), *a, flush=True)


def mint_session() -> str:
    """ses_ + 倒序时间戳(48bit) + 14 位 base62，9router/OFM 同款形状。"""
    v = ~(int(time.time() * 1000) * 0x1000 + 1) & ((1 << 48) - 1)
    return "ses_" + f"{v:012x}" + "".join(secrets.choice(BASE62) for _ in range(14))


class Sessions:
    """按会话稳定复用 session id；429 后丢弃重铸。"""

    def __init__(self, ttl=3600):
        self.ttl = ttl
        self.d = {}
        self.lock = threading.Lock()

    @staticmethod
    def key(body):
        msgs = body.get("messages") or []
        head = json.dumps(msgs[:2], ensure_ascii=False, sort_keys=True)
        return head[:2000]

    def get(self, body):
        k = self.key(body)
        with self.lock:
            rec = self.d.get(k)
            now = time.time()
            if rec and now - rec[1] < self.ttl:
                return rec[0]
            sid = mint_session()
            self.d[k] = (sid, now)
            if len(self.d) > 1000:
                self.d.pop(next(iter(self.d)))
            return sid

    def drop(self, body):
        with self.lock:
            self.d.pop(self.key(body), None)


def load_json(name, default=None):
    p = os.path.join(ROOT, name)
    with open(p, encoding="utf-8") as f:
        return json.load(f)


class Provider:
    """基类：模型列表 + chat 转发。"""

    kind = "base"

    def models(self):
        return []

    def chat(self, model, body, emit):
        """emit(status:int, payload:bytes|str) 由 HTTP 层提供。"""
        raise NotImplementedError


class OpenAIProvider(Provider):
    kind = "openai"

    def __init__(self, cfg):
        self.base = cfg["base_url"].rstrip("/")
        self.key = cfg.get("api_key", "")
        self.models_list = cfg.get("models", [])

    def models(self):
        return self.models_list

    def chat(self, model, body, emit):
        data = dict(body)
        data["model"] = model
        req = urllib.request.Request(
            self.base + "/chat/completions",
            data=json.dumps(data).encode(),
            headers={"Content-Type": "application/json", "Authorization": f"Bearer {self.key}"},
            method="POST",
        )
        try:
            with urllib.request.urlopen(req, timeout=120) as r:
                raw = r.read()
                emit(r.status, raw)
        except urllib.error.HTTPError as e:
            emit(e.code, e.read())


class ZenProvider(Provider):
    """OpenCode Zen 免费层：TLS 指纹 + 逐字 system prompt。"""

    kind = "zen"

    def __init__(self, cfg):
        from curl_cffi import curl
        self.curl = curl
        self.template = load_json(cfg.get("template", "wire_meta.json"))
        self.base_body = json.loads(self.template["b"])
        self.system = self.base_body["messages"][0]["content"]
        self.models_list = cfg.get("models", [
            "big-pickle", "mimo-v2.6-flash-free", "deepseek-v4.1-flash-free",
            "iceman-free", "beam-free", "flint-40b-free",
            "nemotron-3.5-super-vl-free", "jev-1.13-free",
            "nemotron-3.5-lightning-free", "hy4-flash-free", "seaglass-alpha-free",
        ])
        self.ua = cfg.get("user_agent", "opencode/latest/2.2.3/cli")
        self.upstream = cfg.get("upstream", "https://opencode.ai/inference/openai/v1")
        self.sessions = Sessions()

    def models(self):
        return self.models_list

    def _wire_body(self, model, body):
        b = copy.deepcopy(self.base_body)
        b["model"] = model.removeprefix("opencode/")
        b["stream"] = True
        b["max_tokens"] = body.get("max_tokens", b.get("max_tokens", 32000))
        msgs = [{"role": "system", "content": self.system}]
        for m in body.get("messages", []):
            if m.get("role") in ("system", "developer"):
                continue
            msgs.append(m)
        b["messages"] = msgs
        return b

    def chat(self, model, body, emit):
        C = self.curl
        wire = self._wire_body(model, body)
        sid = self.sessions.get(body)
        h = {
            "content-type": "application/json",
            "authorization": "Bearer public",
            "user-agent": self.ua,
            "x-opencode-client": "cli",
            "x-opencode-project": "global",
            "x-opencode-session": sid,
            "x-opencode-session-id": sid,
            "accept": "*/*",
        }
        state = {"status": None, "pending": []}
        chunks = queue.Queue()

        def hdr(line):
            s = line.decode("latin1").strip()
            if s.startswith("HTTP/"):
                try:
                    state["status"] = int(s.split()[1])
                except (IndexError, ValueError):
                    pass

        def wr(data):
            if state["status"] is None:
                state["pending"].append(data)
            elif state["status"] == 200:
                chunks.put(bytes(data))
            return len(data)

        c = C.Curl()
        c.impersonate("chrome")
        c.setopt(C.CurlOpt.URL, self.upstream + "/chat/completions")
        c.setopt(C.CurlOpt.HTTPHEADER, [f"{k}: {v}".encode() for k, v in h.items()])
        c.setopt(C.CurlOpt.POSTFIELDS, json.dumps(wire).encode())
        c.setopt(C.CurlOpt.SSL_CIPHER_LIST, BUN_CIPHERS)
        c.setopt(C.CurlOpt.HEADERFUNCTION, hdr)
        c.setopt(C.CurlOpt.WRITEFUNCTION, wr)
        t0 = time.time()
        c.perform()
        status = state["status"] or 0
        if status != 200:
            self.sessions.drop(body)
        log("zen", model, "status", status, "%.2fs" % (time.time() - t0))
        if status == 200:
            chunks.put(None)
            emit(200, chunks)
        else:
            emit(status, b"".join(state["pending"]))


class Router:
    def __init__(self, cfg):
        self.cfg = cfg
        self.providers = {}
        for name, pcfg in cfg.get("providers", {}).items():
            if pcfg.get("kind") == "zen":
                self.providers[name] = ZenProvider(pcfg)
            else:
                self.providers[name] = OpenAIProvider(pcfg)
        self.default = cfg.get("default") or next(iter(self.providers), "")

    def resolve(self, model):
        if "/" in model:
            p, m = model.split("/", 1)
            return self.providers.get(p), m
        return self.providers.get(self.default), model

    def model_list(self):
        out = []
        for pname, p in self.providers.items():
            for m in p.models():
                out.append({"id": f"{pname}/{m}", "object": "model", "owned_by": pname})
                if pname == self.default:
                    out.append({"id": m, "object": "model", "owned_by": pname})
        return out


class Handler(BaseHTTPRequestHandler):
    router: Router = None
    token: str = ""

    def log_message(self, fmt, *args):
        pass

    def _auth(self):
        if not self.token:
            return True
        return self.headers.get("Authorization") == f"Bearer {self.token}"

    def _json(self, status, obj):
        raw = json.dumps(obj).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(raw)))
        self.end_headers()
        self.wfile.write(raw)

    def do_GET(self):
        if not self._auth():
            return self._json(401, {"error": "unauthorized"})
        if self.path.startswith("/v1/models"):
            return self._json(200, {"object": "list", "data": self.router.model_list()})
        if self.path in ("/health", "/__health"):
            return self._json(200, {"status": "ok", "providers": list(self.router.providers)})
        return self._json(404, {"error": "not found"})

    def do_POST(self):
        if not self._auth():
            return self._json(401, {"error": "unauthorized"})
        if not self.path.startswith("/v1/chat/completions"):
            return self._json(404, {"error": "not found"})
        try:
            n = int(self.headers.get("Content-Length", 0))
            body = json.loads(self.rfile.read(n) or b"{}")
        except Exception as e:
            return self._json(400, {"error": str(e)})
        model = body.get("model", "")
        p, real = self.router.resolve(model)
        if not p:
            return self._json(404, {"error": f"unknown provider/model: {model}"})

        def emit(status, payload):
            if isinstance(payload, queue.Queue):
                self.send_response(200)
                self.send_header("Content-Type", "text/event-stream")
                self.send_header("Cache-Control", "no-cache")
                self.send_header("X-Accel-Buffering", "no")
                self.end_headers()
                try:
                    while True:
                        c = payload.get()
                        if c is None:
                            break
                        self.wfile.write(f"{len(c):X}\r\n".encode() + c + b"\r\n")
                        self.wfile.flush()
                    self.wfile.write(b"0\r\n\r\n")
                except (BrokenPipeError, ConnectionResetError):
                    pass
            else:
                self._json(status, json.loads(payload) if isinstance(payload, (bytes, str)) and payload else {"error": "upstream error"})

        try:
            p.chat(real, body, emit)
        except Exception as e:
            log("EXC", type(e).__name__, str(e)[:200])
            try:
                self._json(502, {"error": f"{type(e).__name__}: {e}"})
            except Exception:
                pass


def main():
    cfg = load_json("config.json")
    Handler.router = Router(cfg)
    Handler.token = cfg.get("token", "")
    srv = ThreadingHTTPServer((cfg.get("bind", "127.0.0.1"), cfg.get("port", 8787)), Handler)
    log("listening", srv.server_address, "providers", list(Handler.router.providers))
    srv.serve_forever()


if __name__ == "__main__":
    main()
