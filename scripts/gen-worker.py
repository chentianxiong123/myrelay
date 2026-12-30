#!/usr/bin/env python3
"""从 mihomo 的池订阅节点生成 IN-USER worker 配置（幂等）。"""
import json, re, sys, subprocess, yaml

CONF = "/etc/mihomo/config.yaml"
API = "http://127.0.0.1:9090"
SECRET = json.load(open("/opt/myrelay/config.json"))["mihomoSync"]["secret"]
POOL = {"Au1rxx", "NoMoreWalls", "ermaozi", "ikuuu"}
PORT = 10030
PASS = "pass"

def api(path):
    out = subprocess.run(["curl","-s","--max-time","60","-H",f"Authorization: Bearer {SECRET}",API+path],
                         capture_output=True, text=True).stdout
    return json.loads(out)

cfg = yaml.safe_load(open(CONF, encoding="utf-8"))
providers = api("/providers/proxies")["providers"]
nodes = []
for name, p in providers.items():
    if p.get("vehicleType") != "HTTP" or name not in POOL:
        continue
    for n in p.get("proxies", []):
        nodes.append({"provider": name, "name": n["name"]})

# 清理旧的生成物
cfg["proxy-groups"] = [g for g in cfg.get("proxy-groups", []) if not str(g.get("name", "")).startswith("w")]
cfg.setdefault("sub-rules", {}).pop("worker", None)
cfg["listeners"] = [l for l in cfg.get("listeners", []) if l.get("name") != "worker"]

groups, users, rules = [], [], []
for i, n in enumerate(nodes):
    groups.append({"name": f"w{i+1}", "type": "select", "use": [n["provider"]],
                   "filter": "^" + re.escape(n["name"]) + "$"})
    users.append({"username": f"u{i+1}", "password": PASS})
    rules.append(f"IN-USER,u{i+1},w{i+1}")

cfg["proxy-groups"] += groups
cfg.setdefault("sub-rules", {})["worker"] = rules + ["MATCH,DIRECT"]
cfg.setdefault("listeners", []).append({
    "name": "worker", "type": "http", "port": PORT, "listen": "127.0.0.1",
    "rule": "worker", "users": users,
})
cfg["mode"] = "rule"

open(CONF, "w", encoding="utf-8").write(yaml.safe_dump(cfg, allow_unicode=True, sort_keys=False))

# 给 myrelay 的映射表：用户名 → 节点/订阅
import time
json.dump({
    "port": PORT, "password": PASS, "updatedAt": int(time.time()*1000),
    "nodes": [{"user": f"u{i+1}", "provider": n["provider"], "name": n["name"]} for i, n in enumerate(nodes)],
}, open("/opt/myrelay/worker-map.json", "w", encoding="utf-8"), ensure_ascii=False)

print(f"生成 {len(nodes)} 个节点：{len(groups)} 组 / {len(users)} 用户 / {len(rules)} 规则")
