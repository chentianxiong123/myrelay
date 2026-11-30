#!/usr/bin/env python3
"""在 ns-target 内运行：记录来源 IP 的目标服务。参数：监听 IP。"""
import sys
from http.server import HTTPServer, BaseHTTPRequestHandler
import time
class H(BaseHTTPRequestHandler):
    def do_GET(self):
        ip = self.client_address[0]
        print(f"[target] 来源IP={ip}", flush=True)
        b = f"CLIENT_IP={ip}".encode()
        self.send_response(200); self.send_header("Content-Length", str(len(b))); self.end_headers(); self.wfile.write(b)
    def log_message(self, *a): pass
HTTPServer((sys.argv[1], int(sys.argv[2])), H).serve_forever()
