#!/usr/bin/env python3
"""在 ns-proxy 内运行：mock HTTP 代理。参数：监听 IP 端口。"""
import sys, socket, threading, time
PORT = int(sys.argv[2])
HOST = sys.argv[1]
def log(*a): print("[proxy]", *a, flush=True)
def relay(src, dst):
    try:
        while True:
            d = src.recv(65536)
            if not d: break
            dst.sendall(d)
    except Exception: pass
    finally:
        try: dst.shutdown(socket.SHUT_WR)
        except Exception: pass
def handle(c, srcip):
    try:
        buf = b""
        while b"\r\n\r\n" not in buf:
            b = c.recv(8192)
            if not b: break
            buf += b
        first = buf.split(b"\r\n")[0].decode(errors="replace")
        log(f"from={srcip} REQ={first}")
        parts = first.split()
        if parts[0].upper() == "CONNECT":
            host, port = parts[1].rsplit(":", 1)
            up = socket.create_connection((host, int(port)), timeout=15)
            c.sendall(b"HTTP/1.1 200 Connection Established\r\n\r\n")
            threading.Thread(target=relay, args=(c, up), daemon=True).start()
            relay(up, c)
        else:
            from urllib.parse import urlparse
            u = urlparse(parts[1])
            up = socket.create_connection((u.hostname, u.port or 80), timeout=15)
            lines = buf.split(b"\r\n")
            lines[0] = f"{parts[0]} {u.path or '/'} HTTP/1.1".encode()
            for i, l in enumerate(lines):
                if l.lower().startswith(b"host:"):
                    lines[i] = f"Host: {u.hostname}".encode()
            up.sendall(b"\r\n".join(lines))
            threading.Thread(target=relay, args=(c, up), daemon=True).start()
            relay(up, c)
    except Exception as e:
        log("ERR", str(e)[:80])
    finally:
        try: c.close()
        except Exception: pass
s = socket.socket(); s.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
s.bind((HOST, PORT)); s.listen(50)
log(f"LISTEN {HOST}:{PORT}")
while True:
    c, a = s.accept()
    threading.Thread(target=handle, args=(c, a[0]), daemon=True).start()
