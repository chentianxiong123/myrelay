/**
 * undici 在 Bun 里是内置模块（无独立 node_modules 包），这里补最小类型声明。
 * 只声明本项目用到的 ProxyAgent / fetch。
 */
declare module "undici" {
  export class ProxyAgent {
    constructor(opts: string | Record<string, unknown>);
    close(): Promise<void>;
  }
  export function fetch(
    url: string | URL,
    init?: Record<string, unknown>,
  ): Promise<{
    status: number;
    headers: Headers;
    body: ReadableStream<Uint8Array> | null;
    text(): Promise<string>;
    [key: string]: unknown;
  }>;
}
