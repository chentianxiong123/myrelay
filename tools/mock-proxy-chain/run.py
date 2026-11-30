#!/usr/bin/env python3
"""
单机 mock 代理链（Linux network namespace，无需 Docker / 多台机器）。

拓扑（两段不同网段，避免路由冲突）：
    host 10.0.1.10  <--veth-->  ns-proxy (10.0.1.1 + 10.0.2.1)  <--veth-->  ns-target 10.0.2.2
    (client)                    (mock代理 :18080)                 (目标 :18090)

从 host 经代理访问目标，目标看到的来源 IP 应是代理出口 10.0.2.1，
而不是 host 的 10.0.1.10 —— 验证"出口 IP 被代理替换"。

用法：sudo python3 run.py
"""
import os, sys, subprocess, time

NS_P, NS_T = "mrl-proxy", "mrl-target"
V1, V1P = "mrl-v1", "mrl-v1p"   # host <-> proxy  (10.0.1.0/24)
V2, V2P = "mrl-v2", "mrl-v2p"   # proxy <-> target (10.0.2.0/24)
HERE = os.path.dirname(os.path.abspath(__file__))

def run(cmd, check=True):
    p = subprocess.run(cmd, shell=True, capture_output=True, text=True)
    if check and p.returncode:
        raise RuntimeError(f"失败: {cmd}\n{p.stdout}{p.stderr}")
    return p

def cleanup():
    for ns in (NS_P, NS_T, "tp", "tt", "tx", "ty", "tt2", "rt"):
        subprocess.run(f"ip netns del {ns}", shell=True, capture_output=True)
    for v in (V1, V2, "vt", "yv", "xv", "dv", "a1"):
        subprocess.run(f"ip link del {v}", shell=True, capture_output=True)

def main():
    if os.geteuid() != 0:
        print("需要 root: sudo python3 run.py", file=sys.stderr); sys.exit(2)
    cleanup()
    procs = []
    try:
        run(f"ip netns add {NS_P}"); run(f"ip netns add {NS_T}")
        run(f"ip netns exec {NS_P} ip link set lo up")
        run(f"ip netns exec {NS_T} ip link set lo up")

        # host <-> proxy：10.0.1.0/24
        run(f"ip link add {V1} type veth peer name {V1P}")
        run(f"ip link set {V1P} netns {NS_P}")
        run(f"ip addr add 10.0.1.10/24 dev {V1}"); run(f"ip link set {V1} up")
        run(f"ip netns exec {NS_P} ip addr add 10.0.1.1/24 dev {V1P}")
        run(f"ip netns exec {NS_P} ip link set {V1P} up")

        # proxy <-> target：10.0.2.0/24
        run(f"ip link add {V2} type veth peer name {V2P}")
        run(f"ip link set {V2} netns {NS_P}")
        run(f"ip link set {V2P} netns {NS_T}")
        run(f"ip netns exec {NS_P} ip addr add 10.0.2.1/24 dev {V2}")
        run(f"ip netns exec {NS_P} ip link set {V2} up")
        run(f"ip netns exec {NS_T} ip addr add 10.0.2.2/24 dev {V2P}")
        run(f"ip netns exec {NS_T} ip link set {V2P} up")

        t_log = open("/tmp/mrl-target.log", "w")
        p_log = open("/tmp/mrl-proxy.log", "w")
        procs.append(subprocess.Popen(
            f"ip netns exec {NS_T} python3 {HERE}/target_server.py 0.0.0.0 18090",
            shell=True, stdout=t_log, stderr=subprocess.STDOUT))
        procs.append(subprocess.Popen(
            f"ip netns exec {NS_P} python3 {HERE}/proxy_server.py 0.0.0.0 18080",
            shell=True, stdout=p_log, stderr=subprocess.STDOUT))
        time.sleep(1.5)

        print("=== 直连基线（host 直接访问 target）===")
        direct = subprocess.run(["curl","-s","-m","8","http://10.0.2.2:18090/"],
                                capture_output=True, text=True).stdout.strip()
        print("  ", direct or "(空)")

        print("=== 经代理（host -> ns-proxy -> ns-target）===")
        proxied = subprocess.run(["curl","-s","-m","8","-x","http://10.0.1.1:18080",
                                  "http://10.0.2.2:18090/"], capture_output=True, text=True).stdout.strip()
        print("  ", proxied or "(空)")

        print("=== 服务日志 ===")
        t_log.flush(); p_log.flush()
        print(open("/tmp/mrl-target.log").read().strip())
        print(open("/tmp/mrl-proxy.log").read().strip())

        ok = "CLIENT_IP=10.0.2.1" in proxied
        print("\n结论:", "✅ 出口 IP 被代理替换为 10.0.2.1（非 host 的 10.0.1.10）" if ok
              else f"❌ 出口 IP 未替换（返回 {proxied!r}）")
        sys.exit(0 if ok else 1)
    finally:
        for p in procs:
            p.terminate()
        cleanup()

if __name__ == "__main__":
    main()
