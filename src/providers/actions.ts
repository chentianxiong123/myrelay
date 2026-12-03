/**
 * 供应商「特殊字段动作」注册表 —— 前端通用渲染的按钮背后，
 * 由这里按 `template.action` 分发到具体实现。
 *
 * 一个 action 签名：`(body) => Promise<{ ok: true; result: any } | { ok: false; error: string }>`
 * 前端把 draft 里 `uses` 列出的字段作为 body 发来，成功时把
 * `result` 里与 targetField 同名的值写回实例表单。
 */

export type ProviderAction = (
  body: Record<string, any>,
) => Promise<{ ok: true; result: Record<string, any> } | { ok: false; error: string }>;

export const providerActions: Record<string, Record<string, ProviderAction>> = {
  dumate: { exchange: dumateExchange },
};

export async function runProviderAction(
  template: string,
  action: string,
  body: Record<string, any>,
): Promise<{ ok: true; result: Record<string, any> } | { ok: false; error: string }> {
  const t = providerActions[template];
  if (!t?.[action]) return { ok: false, error: `未知动作：${template}.${action}` };
  return t[action](body);
}

/**
 * DuMate 换票：百度网页 cookie（含 BDUSS）→ 36 位 app token。
 *
 * 协议参考 wearetheone777/dumate2api（src/web-pool.js:204-215）：
 *   GET {host}/api/dumate/app/token/get   （Cookie: <cookie>）
 *   → { result: { token, expired_at } }
 * 401 = cookie 已失效；只有「域名本身不通」才换下一个候选域，
 * 凭证/参数/限流问题一律不换（避免同一份 Cookie 跨环境重放）。
 */
async function dumateExchange(body: Record<string, any>): Promise<{ ok: true; result: Record<string, any> } | { ok: false; error: string }> {
  const cookie = String(body.cookie ?? body.cookieHeader ?? "").trim();
  if (!cookie) return { ok: false, error: "需要先填百度网页 Cookie（含 BDUSS），实测缺它一律 401" };

  const hosts = ["https://www.dumate.cn", "https://console.bce.baidu.com"];
  for (const host of hosts) {
    try {
      const resp = await fetch(`${host}/api/dumate/app/token/get`, {
        method: "GET",
        headers: { cookie },
      });
      const text = await resp.text();
      let data: any = null;
      try { data = JSON.parse(text); } catch { /* 被墙/跳登录页的非 JSON 响应 → 当域不通 */ }

      if (resp.status === 200 && data?.result?.token) {
        return { ok: true, result: { token: String(data.result.token), expired_at: String(data.result.expired_at ?? "") } };
      }
      if (resp.status === 401) return { ok: false, error: "Cookie 已失效（401），请重新登录后复制新的" };
      if (resp.status === 403) return { ok: false, error: "Cookie 被拒（403），确认是否含 BDUSS" };
      // 400/404/429/3xx：换域也不会变好，停止
      return { ok: false, error: `token/get 返回 ${resp.status}，换域无济于事，请检查 cookie` };
    } catch {
      // 网络错误（status 0 / 连接失败）→ 换下一个候选域
    }
  }
  return { ok: false, error: "所有候选域都无法换取 token，检查 cookie 与网络" };
}