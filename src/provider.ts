/**
 * Provider 抽象。接新 provider 就实现这个接口，路由层不用改。
 */

export interface ChatResult {
  status: number;
  /** 上游响应体流（通常是 SSE），原样透传给下游。 */
  body: ReadableStream<Uint8Array> | null;
  /** 需要保留的响应头（content-type 等）。 */
  headers?: Record<string, string>;
}

export interface Provider {
  readonly kind: string;
  /** 该 provider 提供的模型 id 列表。 */
  models(): string[];
  /**
   * 发起一次 chat 请求。
   * @param model 已剥离 provider 前缀的裸模型 id
   * @param body  下游发来的 OpenAI 兼容请求体
   */
  chat(
    model: string,
    body: Record<string, unknown>,
    /** 下游原始 header（小写键），用于识别客户端自带的 session id */
    headers?: Record<string, string>,
  ): Promise<ChatResult>;
}