import { describe, expect, it } from "bun:test";
import { sseStream } from "../src/routes/panel.ts";
import { pickTestModel, runWithConcurrency } from "../src/test-run.ts";

/**
 * 面板批量测试 / 测速的流式出口。
 *
 * 为什么要有测试：这批端点改成 SSE 就是为了「一批一批出结果」——
 * 界面卡在「测速中…」不动，是因为原来一次性 json() 返回。协议细节
 * （`data: {...}\n\n` + `[DONE]` 收尾、出错也要收尾）错了前端就会永远等。
 */
async function readAll(res: Response): Promise<string> {
  return await new Response(res.body).text();
}

describe("sseStream：逐条推送 + [DONE] 收尾", () => {
  it("每条事件一行 data，按顺序到达，最后是 [DONE]", async () => {
    const res = sseStream(async (emit) => {
      emit({ type: "start", total: 2 });
      emit({ type: "result", instanceId: "a", ok: true });
      emit({ type: "result", instanceId: "b", ok: false });
    });
    expect(res.headers.get("content-type")).toContain("text/event-stream");
    const text = await readAll(res);
    expect(text).toBe(
      'data: {"type":"start","total":2}\n\n'
      + 'data: {"type":"result","instanceId":"a","ok":true}\n\n'
      + 'data: {"type":"result","instanceId":"b","ok":false}\n\n'
      + "data: [DONE]\n\n",
    );
  });

  it("中途抛错：发一条 error 事件，仍然以 [DONE] 收尾（前端不会卡死）", async () => {
    const res = sseStream(async (emit) => {
      emit({ type: "start", total: 1 });
      throw new Error("boom");
    });
    const text = await readAll(res);
    expect(text).toContain('"type":"error"');
    expect(text).toContain("boom");
    expect(text.trimEnd().endsWith("data: [DONE]")).toBe(true);
  });

  it("空任务也要有 start/done 之外的最小收尾", async () => {
    const res = sseStream(async () => { /* 没有目标：直接结束 */ });
    expect(await readAll(res)).toBe("data: [DONE]\n\n");
  });
});

describe("runWithConcurrency：限流但逐条回调", () => {
  it("并发不超过 limit，且每项完成立刻回调（不是攒到最后）", async () => {
    const items = [1, 2, 3, 4, 5, 6, 7];
    let running = 0;
    let peak = 0;
    const seen: number[] = [];
    await runWithConcurrency(items, 3, async (n) => {
      running++;
      peak = Math.max(peak, running);
      await new Promise(r => setTimeout(r, 5));
      running--;
      seen.push(n);
    });
    expect(peak).toBeLessThanOrEqual(3);
    expect(seen.sort((a, b) => a - b)).toEqual(items);
  });

  it("空数组不启动任何 worker", async () => {
    let calls = 0;
    await runWithConcurrency([], 4, async () => { calls++; });
    expect(calls).toBe(0);
  });
});

describe("pickTestModel：一键测试示例选哪个模型", () => {
  it("显式指定优先", () => {
    expect(pickTestModel({ models: ["a", "b"] }, { disabledModels: [] }, "z")).toBe("z");
  });

  it("默认取模板清单里第一个没被实例禁用的模型", () => {
    expect(pickTestModel({ models: ["a", "b", "c"] }, { disabledModels: ["a"] })).toBe("b");
  });

  it("模板没有模型清单时返回空串（调用方会报「没有可测的模型」）", () => {
    expect(pickTestModel(undefined, {})).toBe("");
    expect(pickTestModel({ models: [] }, {})).toBe("");
  });
});
