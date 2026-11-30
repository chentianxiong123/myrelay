import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

export interface ProviderConfig {
  kind: "zen" | "openai";
  /** zen: 抓包模板文件名（含官方 system prompt） */
  template?: string;
  /** zen: 上游 base，如 https://opencode.ai/inference/openai/v1 */
  upstream?: string;
  /** openai: 上游 base_url */
  base_url?: string;
  /** openai: api key；zen: 覆盖默认 Bearer public，用自己的 Zen key */
  api_key?: string;
  /** zen: 伪造的 User-Agent */
  user_agent?: string;
  /** zen: 追加 read/shell fingerprint tools（默认 false，抓包路径带 tools 会 429） */
  fingerprint_tools?: boolean;
  /** 该 provider 暴露的模型列表 */
  models?: string[];
}

export interface AppConfig {
  bind: string;
  port: number;
  /** 空 = 无鉴权（仅靠 LAN 隔离） */
  token: string;
  /** 默认 provider 名 */
  default: string;
  /** "fallback" | "round-robin" */
  strategy: string;
  /** 同一模型连续服务几个请求后前进；1 = 纯 round-robin */
  stickyLimit: number;
  /** session 缓存 TTL（毫秒） */
  sessionTtlMs: number;
  providers: Record<string, ProviderConfig>;
  /** 多元路由：多条 Connection（身份×出口），按策略选路（照 9router） */
  proxy?: {
    /** 代理池（9router 风格，可复用）：Connection 的 egress.poolId 引用这里 */
    pools?: Array<{
      id: string;
      name?: string;
      proxyUrl: string;
      noProxy?: string;
      isActive?: boolean;
      strictProxy?: boolean;
      /** 最近一次测试状态：ok / error / untested */
      testStatus?: string;
      lastTestedAt?: string;
    }>;
    connections: Array<{
      id: string;
      name?: string;
      isActive?: boolean;
      auth?: { type: "public" | "key"; apiKey?: string };
      sessionSeed?: string;
      egress?: {
        type: "direct" | "proxy";
        /** 引用 proxy.pools 的池 id（优先于内联 proxyUrl） */
        poolId?: string;
        proxyUrl?: string;
        noProxy?: string;
        strictProxy?: boolean;
      };
      models?: string[];
      weight?: number;
    }>;
    strategy?: "round-robin" | "random" | "sticky" | "health";
    cooldownMs?: number;
  };
}

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));

export function projectRoot(): string {
  return ROOT;
}

export function loadJson<T>(name: string, fallback: T): T {
  const p = join(ROOT, name);
  try {
    return JSON.parse(readFileSync(p, "utf8")) as T;
  } catch {
    return fallback;
  }
}

/** 读 config.json，缺失字段用默认值兜底。 */
export function loadConfig(): AppConfig {
  const raw = loadJson<Partial<AppConfig>>("config.json", {});
  return {
    bind: raw.bind ?? "127.0.0.1",
    port: raw.port ?? 8787,
    token: raw.token ?? "",
    default: raw.default ?? Object.keys(raw.providers ?? {}).at(0) ?? "",
    strategy: raw.strategy ?? "fallback",
    stickyLimit: raw.stickyLimit ?? 1,
    sessionTtlMs: raw.sessionTtlMs ?? 2 * 60 * 60 * 1000,
    providers: raw.providers ?? {},
    proxy: raw.proxy,
  };
}