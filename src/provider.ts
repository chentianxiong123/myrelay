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
