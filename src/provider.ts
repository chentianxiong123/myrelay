import type { InstanceConfig } from "./config.ts";

export interface ChatResult {
  status: number;
  body: ReadableStream<Uint8Array> | null;
  headers?: Record<string, string>;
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
