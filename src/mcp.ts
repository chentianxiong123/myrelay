/** 最小 MCP 服务器（JSON-RPC over Streamable HTTP），暴露 relay 自身的工具（search / embed）。 */

export interface McpTool {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  call(args: Record<string, unknown>): Promise<unknown>;
}

const json = (obj: unknown, status = 200): Response =>
  new Response(JSON.stringify(obj), { status, headers: { "content-type": "application/json" } });

/**
 * MCP 请求入口：POST /api/mcp，body 为 JSON-RPC 2.0 消息。
 * 支持 initialize / notifications/initialized / tools/list / tools/call。
 */
export async function handleMcp(request: Request, tools: McpTool[]): Promise<Response> {
  let body: any;
  try {
    body = await request.json();
  } catch {
    return json({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } }, 400);
  }
  const id = body?.id ?? null;
  const method = body?.method ?? "";
  const params = body?.params ?? {};
  const respond = (result?: unknown, error?: unknown): Response =>
    json({ jsonrpc: "2.0", id, ...(error ? { error } : { result }) });

  switch (method) {
    case "initialize":
      return respond({
        protocolVersion: params?.protocolVersion ?? "2024-11-05",
        capabilities: { tools: {} },
        serverInfo: { name: "myrelay", version: "1.0.0" },
      });
    case "notifications/initialized":
      return new Response(null, { status: 202 });
    case "tools/list":
      return respond({
        tools: tools.map(t => ({ name: t.name, description: t.description, inputSchema: t.inputSchema })),
      });
    case "tools/call": {
      const tool = tools.find(t => t.name === params?.name);
      if (!tool) return respond(undefined, { code: -32602, message: `unknown tool: ${params?.name}` });
      try {
        const result = await tool.call(params?.arguments ?? {});
        const text = typeof result === "string" ? result : JSON.stringify(result);
        return respond({ content: [{ type: "text", text }] });
      } catch (e) {
        return respond(undefined, { code: -32603, message: String(e).slice(0, 300) });
      }
    }
    default:
      return respond(undefined, { code: -32601, message: `unknown method: ${method}` });
  }
}
