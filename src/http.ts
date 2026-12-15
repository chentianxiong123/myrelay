/** HTTP 小工具（原先是 server.ts 里的私有函数，抽出来给 routes 共用） */
export function json(status: number, obj: unknown, headers?: Record<string, string>): Response {
  return new Response(JSON.stringify(obj), {
    status,
    headers: { "content-type": "application/json", ...(headers ?? {}) },
  });
}
