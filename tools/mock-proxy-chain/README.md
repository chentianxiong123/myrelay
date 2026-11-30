# 单机 mock 代理链（network namespace，无需 Docker）

在一台 Linux 上用 network namespace 模拟"代理是另一台设备"，验证出口 IP 替换。
等价于真实的多机代理链（本机 → win11 → redmi），但不需要多台机器或 Docker。

## 拓扑

```
host 10.0.1.10  <--veth-->  ns-proxy (10.0.1.1 + 10.0.2.1)  <--veth-->  ns-target 10.0.2.2
(client)                     mock代理 :18080                    目标服务 :18090
```

两段用**不同网段**（10.0.1.0/24 和 10.0.2.0/24），避免路由冲突。

从 host 经代理访问目标，目标看到的来源 IP 是代理出口 **10.0.2.1**，
而不是 host 的 10.0.1.10 —— 验证"出口 IP 被代理替换"。

## 运行

需要 root（sudo 免密或交互式都行）：

```bash
cd tools/mock-proxy-chain
sudo python3 run.py
```

期望输出：

```
=== 经代理（host -> ns-proxy -> ns-target）===
   CLIENT_IP=10.0.2.1
结论: ✅ 出口 IP 被代理替换为 10.0.2.1（非 host 的 10.0.1.10）
```

退出码 0 = 验证通过，非 0 = 失败（打印诊断）。脚本会自动创建并在结束时清理
namespace / veth，不会留下残留。

## 文件

- `run.py` —— 主脚本：建 ns/veth、启动服务、发请求、验证、清理
- `proxy_server.py` —— 在 ns-proxy 内运行的 mock HTTP 代理（支持普通转发 + CONNECT）
- `target_server.py` —— 在 ns-target 内运行的 HTTP 服务，回显来源 IP

## 与真实代理池的对应

这个 mock 验证了代理池的核心机制之一：**出口 IP 被代理替换**。
真实场景里把 `proxyUrl` 配成实际代理（如 `http://192.168.31.12:18080`），
myrelay 的 wreq-js 会把请求经该代理发出，上游看到的就是代理的出口 IP。

## 注意

- 需要 Linux + iproute2 + root；macOS/Windows 不适用
- 调试残留的 veth 会占用网段导致路由错误——`run.py` 的 cleanup 已处理常见残留名；
  若仍失败，手动 `ip netns list` / `ip link` 清理后重跑
