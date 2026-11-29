/**
 * Session 铸造与稳定复用。
 *
 * 上游免费层额度按 session 计（见 poc/README.md）。每请求铸新 session 会烧光额度，
 * 表现为 429 FreeUsageLimitError + 重置延迟越来越长。真实 CLI 是一个会话复用一个长命 session。
 */

const MASK48 = (1n << 48n) - 1n;
const BASE62 = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";

/** ses_ + 倒序时间戳(48bit) + 14 位 base62，与真实 CLI 同款形状。 */
export function mintSession(nowMs: number = Date.now()): string {
  const v = (~(BigInt(nowMs) * 0x1000n + 1n) & MASK48).toString(16).padStart(12, "0");
  const bytes = crypto.getRandomValues(new Uint8Array(14));
  let rand = "";
  for (const b of bytes) rand += BASE62[b % 62];
  return `ses_${v}${rand}`;
}

interface Entry {
  sid: string;
  ts: number;
}

/** 按会话稳定复用 session id；非 200 后丢弃重铸。 */
export class Sessions {
  private d = new Map<string, Entry>();

  constructor(private ttlMs = 3600_000, private max = 1000) {}

  /** 取对话头（前 2 条消息）做稳定 key，与 Python 版一致。 */
  static key(messages: unknown): string {
    const head = JSON.stringify(((messages as any[]) ?? []).slice(0, 2));
    return head.slice(0, 2000);
  }

  get(messages: unknown): string {
    const k = Sessions.key(messages);
    const now = Date.now();
    const rec = this.d.get(k);
    if (rec && now - rec.ts < this.ttlMs) return rec.sid;
    const sid = mintSession();
    this.d.set(k, { sid, ts: now });
    if (this.d.size > this.max) this.d.delete(this.d.keys().next().value!);
    return sid;
  }

  /** 上游非 200 时调用：丢弃该会话的 session，下次重铸。 */
  drop(messages: unknown): void {
    this.d.delete(Sessions.key(messages));
  }
}