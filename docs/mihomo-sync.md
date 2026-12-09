# mihomo 订阅同步到 myrelay 代理池

## 核心概念

**问题**：mihomo 用 `proxy-providers` 订阅管理节点（自动更新），但 myrelay 需要 `listeners`（固定端口）才能导入为代理池。

**解决方案**：在 mihomo 配置里同时使用两者：
- `proxy-providers` = 订阅源（自动更新节点列表）
- `proxy-groups` = 节点分组（引用 providers）
- `listeners` = 把节点组暴露在固定端口（引用 proxy-groups）

**关键点**：订阅更新时，proxy-group 里的节点列表自动变化，但 listener 的端口和名称不变，myrelay 无需重新同步。

## 配置示例

### 1. mihomo 配置（`/etc/mihomo/config.yaml`）

```yaml
# 订阅源（自动更新）
proxy-providers:
  机场A:
    type: http
    url: "https://订阅链接1"
    interval: 3600  # 每小时更新
    path: ./providers/机场A.yaml
    health-check:
      enable: true
      url: http://www.gstatic.com/generate_204
      interval: 3600
  机场B:
    type: http
    url: "https://订阅链接2"
    interval: 3600
    path: ./providers/机场B.yaml

# 节点分组（引用 providers）
proxy-groups:
  - name: 机场A-全部
    type: select
    use:
      - 机场A
  - name: 机场B-全部
    type: select
    use:
      - 机场B

# 监听器（暴露成本地端口，myrelay 同步用这些）
listeners:
  - name: 机场A池
    type: http
    port: 7891
    proxy: 机场A-全部
  - name: 机场B池
    type: http
    port: 7892
    proxy: 机场B-全部
```

### 2. 重启 mihomo

```bash
# 如果用 systemd
sudo systemctl restart mihomo

# 如果直接运行
pkill mihomo
nohup /opt/mihomo/mihomo -d /etc/mihomo > /tmp/mihomo.log 2>&1 &
```

### 3. 在 myrelay 面板同步

1. 打开 `#/proxies` 页面
2. 点击右上角「高级」按钮
3. 在「mihomo 同步」部分确认配置：
   - 来源模式：`本地文件`
   - 文件路径：`/etc/mihomo/config.yaml`
   - 出口主机：`127.0.0.1`
4. 点击「同步」按钮
5. 看到提示「同步完成：2 个池」

### 4. 验证

刷新页面，应该看到两个池：
- `机场A池` → `http://127.0.0.1:7891`
- `机场B池` → `http://127.0.0.1:7892`

## 工作原理

```
订阅链接 → proxy-providers（每小时更新节点列表）
         ↓
    proxy-groups（自动获得新节点）
         ↓
    listeners（端口固定，指向 group 名称）
         ↓
    myrelay 同步 → 代理池（端口不变，无需重新同步）
```

**订阅更新时**：
- proxy-provider 拉取新节点列表
- proxy-group 自动更新节点
- listener 端口和名称不变
- myrelay 代理池端口不变，照常用

## 高级用法

### 多个机场分组

如果一个订阅里有多个地区，可以用 `filter` 创建多个 group：

```yaml
proxy-providers:
  机场A:
    url: "https://..."
    filter: "(?=.*香港)"  # 只保留香港节点

proxy-groups:
  - name: 机场A-香港
    use: [机场A]
  - name: 机场A-日本
    use: [机场A]
    filter: "(?=.*日本)"

listeners:
  - name: 香港池
    port: 7891
    proxy: 机场A-香港
  - name: 日本池
    port: 7892
    proxy: 机场A-日本
```

### 池名前缀

如果多个 mihomo 实例或多个配置文件，可以用前缀区分：

```yaml
# myrelay 高级设置里填池名前缀：家宽-
# 同步后池名变成：家宽-机场A池、家宽-机场B池
```

### REST API 同步

如果 mihomo 开了 `external-controller`，可以用 API 模式：

```yaml
# mihomo 配置
external-controller: 0.0.0.0:9090
secret: "your-secret"
```

myrelay 高级设置：
- 来源模式：`REST API`
- 控制器：`127.0.0.1:9090`
- Secret：`your-secret`

## 常见问题

### Q: 订阅更新后需要重新同步吗？
A: 不需要。listener 端口不变，myrelay 代理池端口也不变。

### Q: 如何临时停用某个池？
A: 在 myrelay 代理池页面，点击池的「停用」按钮。池还在但不参与路由。

### Q: 如何删除池？
A: 点击「删除」按钮。如果池正被 Provider 使用，会提示先解绑。

### Q: listener 端口冲突怎么办？
A: 换一个端口（如 7891 → 7893），重新同步即可。

### Q: 能否直接导入订阅里的单个节点？
A: 不行。listeners 只暴露 proxy-group，不暴露单个节点。要导入单个节点，用「批量导入」功能手动粘贴节点列表。

## 参考资料

- [mihomo 官方文档](https://wiki.metacubex.one/)
- [listeners 配置说明](https://wiki.metacubex.one/config/listeners/)
- [proxy-providers 配置说明](https://wiki.metacubex.one/config/proxy-providers/)
