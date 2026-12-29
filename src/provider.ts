import type { InstanceConfig } from "./config.ts";

export interface ChatResult {
  status: number;
  body: ReadableStream<Uint8Array> | null;
  headers?: Record<string, string>;
  /**
   * 失败时的错误文本（fetch 异常信息，或上游错误体的前若干字节）。
   * 供冷却规则链按关键词匹配（invalid_api_key / insufficient balance 等）。
   * 非流式错误响应通常 body 为流，此处由 router 分流读取，不影响原 body 透传。
   */
  errorText?: string;
  /** 传输层失败（连不上/超时/代理错，没拿到上游响应）——供池内换出口重试与归因用 */
  transport?: boolean;
  /** 本次请求实际使用的出口名（绑池/单出口时由 router 填，供归因与测试冷却用） */
  exitName?: string;
}

/**
 * 从上游响应里挑出值得透传给下游的头。
 *
 * 各 provider 原来都各写一遍「取 content-type，没有就不放」，
 * 这里统一，顺便把 `Retry-After` 带出来 —— 上游的限流/过载窗口是真实信息，
 * 丢掉它只能给下游一个拍脑袋的固定值（30 秒），下游据此退避就可能撞上仍在冷却的上游。
 *
 * 只挑白名单里的头：上游的头不整体透传，避免泄露内部信息或产生非法头名。
 */
export function upstreamHeaders(resp: Response): Record<string, string> {
  const out: Record<string, string> = {};
  const ct = resp.headers.get("content-type");
  if (ct) out["content-type"] = ct;
  // Retry-After：上游给的退避秒数。两种写法都要认（秒数 / HTTP 日期）。
  const retryAfter = resp.headers.get("retry-after");
  if (retryAfter) out["retry-after"] = retryAfter;
  return out;
}

/**
 * 模板接口 —— 一种供应商的"怎么转发"逻辑。
 * 同一模板可被多个实例复用；chat 时传入具体实例（带它自己的 proxy/key）。
 *
 * 想加新供应商（workbuddy / qoder）：新建一个实现这个接口的模板文件即可。
 */
export interface Template {
  readonly type: string;
  models(): string[];
  chat(
    model: string,
    body: Record<string, unknown>,
    headers: Record<string, string> | undefined,
    instance: InstanceConfig,
  ): Promise<ChatResult>;
  /** 嵌入（OpenAI 兼容 /embeddings）。不支持嵌入的模板不实现（可选）。 */
  embed?(
    model: string,
    body: Record<string, unknown>,
    instance: InstanceConfig,
  ): Promise<ChatResult>;
}
