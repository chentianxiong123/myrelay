import { afterEach, describe, expect, it } from "bun:test";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { echFetch } from "../src/net.ts";

let server: Server | null = null;
let oldProxy: string | undefined;

async function startMockProxy(handler: (req: IncomingMessage, res: ServerResponse) => void): Promise<string> {
  server = createServer(handler);
  await new Promise<void>((resolve) => server!.listen(0, "127.0.0.1", resolve));
  const addr = server.address();
  if (!addr || typeof addr === "string") throw new Error("no address");
  return `http://127.0.0.1:${addr.port}`;
}

afterEach(async () => {
  if (oldProxy === undefined) delete process.env.ECH_PROXY_URL;
  else process.env.ECH_PROXY_URL = oldProxy;
  oldProxy = undefined;
  if (server) {
    await new Promise<void>((resolve) => server!.close(() => resolve()));
    server = null;
  }
});

describe("echFetch → echproxy 绝对 URI 正向代理", () => {
  it("把完整目标 URL 作为请求行发给 echproxy，并透传方法/头/请求体/响应", async () => {
    let seen: { url?: string; method?: string; host?: string; auth?: string; body: string } = { body: "" };
    const proxyUrl = await startMockProxy((req, res) => {
      const chunks: Buffer[] = [];
      req.on("data", (c: Buffer | string) => chunks.push(Buffer.from(c)));
      req.on("end", () => {
        seen = {
          url: req.url,
          method: req.method,
          host: String(req.headers.host ?? ""),
          auth: String(req.headers.authorization ?? ""),
          body: Buffer.concat(chunks).toString("utf8"),
        };
        res.writeHead(201, { "content-type": "application/json", "x-echproxy": "1" });
        res.end(JSON.stringify({ ok: true }));
      });
    });
    oldProxy = process.env.ECH_PROXY_URL;
    process.env.ECH_PROXY_URL = proxyUrl;

    const resp = await echFetch("https://upstream.example/v1/chat?x=1#frag", {
      method: "POST",
      headers: { Authorization: "Bearer test-key", "Content-Type": "application/json" },
      body: '{"hello":"world"}',
    });

    expect(seen.url).toBe("https://upstream.example/v1/chat?x=1");
    expect(seen.method).toBe("POST");
    expect(seen.host).toBe("upstream.example");
    expect(seen.auth).toBe("Bearer test-key");
    expect(seen.body).toBe('{"hello":"world"}');
    expect(resp.status).toBe(201);
    expect(resp.headers.get("x-echproxy")).toBe("1");
    expect(await resp.json()).toEqual({ ok: true });
  });

  it("不跟随即重定向（与原有 curl 行为一致）", async () => {
    const proxyUrl = await startMockProxy((_req, res) => {
      res.writeHead(302, { location: "https://other.example/" });
      res.end();
    });
    oldProxy = process.env.ECH_PROXY_URL;
    process.env.ECH_PROXY_URL = proxyUrl;
    const resp = await echFetch("https://upstream.example/", { method: "GET" });
    expect(resp.status).toBe(302);
    expect(resp.headers.get("location")).toBe("https://other.example/");
  });

  it("echproxy 不可达时抛出 ECH proxy failed，且不回退直连", async () => {
    oldProxy = process.env.ECH_PROXY_URL;
    process.env.ECH_PROXY_URL = "http://127.0.0.1:1";
    await expect(echFetch("https://upstream.example/", { method: "GET" }))
      .rejects.toThrow(/ECH proxy failed/);
  });
});
