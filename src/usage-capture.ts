/**
 * 包装响应流，抓取 SSE 最后的 usage chunk（token / 缓存命中），回调给统计。
 * 透传不改字节，只旁路解析——不影响流式性能和工具名还原。
 */
export function withUsageCapture(
  stream: ReadableStream<Uint8Array> | null,
  onUsage: (u: { prompt?: number; completion?: number; cacheRead?: number }) => void,
): ReadableStream<Uint8Array> | null {
  if (!stream) return stream;
  const decoder = new TextDecoder();
  let buffer = "";
  let captured = false;

  return new ReadableStream<Uint8Array>({
    async start(controller) {
      const reader = stream.getReader();
      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          controller.enqueue(value); // 原样透传，零拷贝语义
          if (captured) continue;
          buffer += decoder.decode(value, { stream: true });
          const lines = buffer.split("\n");
          buffer = lines.pop() ?? "";
          for (const line of lines) {
            if (!line.startsWith("data: ") || line.includes("[DONE]")) continue;
            try {
              const d = JSON.parse(line.slice(6));
              if (d?.usage) {
                onUsage({
                  prompt: d.usage.prompt_tokens,
                  completion: d.usage.completion_tokens,
                  cacheRead: d.usage.prompt_tokens_details?.cached_tokens ?? d.usage.opencode?.tokens?.cache_read,
                });
                captured = true;
                break;
              }
            } catch { /* 非 JSON 行，忽略 */ }
          }
        }
      } finally {
        reader.releaseLock();
        controller.close();
      }
    },
  });
}
