/**
 * SSE（Server-Sent Events）公共解析。
 *
 * 背景：协议转换层有 8 处各自手写同一套「读块 → 解码 → 按 \n 切行 →
 * 保留残余 → 逐行取 data → JSON.parse」的样板。行为基本一致，但细节已经
 * 漂移（`slice(5)` vs `slice(6)`、变量名 payload/data、有的跳 `[DONE]` 有的不跳），
 * 改一处 bug 要改 8 处，且漏改只会表现为「模型不输出」这种难查症状。
 *
 * 这里把**真正共享的部分**收拢：
 *   - 行提取（`data:` 前缀 → 载荷字符串）
 *   - JSON 解析（空 / `[DONE]` / 非法 JSON 一律跳过）
 *   - 流式读取与切行（含跨块残余的处理）
 *
 * 协议各自的**事件语义**（Anthropic 的 `ev.type`、Responses 的
 * `response.output_text.delta`、Trae 的 `event:`/`data:` 字段聚合）仍留在各自文件里 ——
 * 那些是真正的差异，不该被强行统一。
 */

/** SSE 行的字段分隔符：`data:` 之后可选一个空格（RFC 规定省略首空格）。 */
const DATA_PREFIX = "data:";

/**
 * 从一行 SSE 里取出 data 字段的载荷。
 *
 * - 非 data 行（含 `event:` / `id:` / `retry:` / `:` 开头的注释心跳）→ null
 * - `data:` 后跟一个空格时跳过该空格（RFC 规定省略前导单空格）
 * - 空载荷 → ""（区别于 null：调用方可能自己判断）
 */
export function sseData(line: string): string | null {
  const t = line.trim();
  if (!t.startsWith(DATA_PREFIX)) return null;
  let rest = t.slice(DATA_PREFIX.length);
  if (rest.startsWith(" ")) rest = rest.slice(1);
  return rest.trim();
}

/**
 * 解析一行 SSE 为事件对象。
 *
 * 返回 null 表示「这一行不含可用事件」，调用方应跳过：
 *   - 不是 data 行
 *   - 空载荷
 *   - `[DONE]` 哨兵
 *   - 非法 JSON（上游偶尔发半截/非 JSON 心跳）
 */
export function parseSseEvent(line: string): any | null {
  const data = sseData(line);
  if (data === null) return null;
  if (!data || data === "[DONE]") return null;
  try {
    return JSON.parse(data);
  } catch {
    return null;
  }
}

/**
 * 读取上游 SSE 流，逐行回调。
 *
 * 行为与原先手写样板一致：
 *   - 按 `\n` 切行；最后一行可能是半截，留在 buffer 里等下一块
 *   - 流结束后，残余 buffer **不再补处理**（与原实现一致：上游 SSE 以 \n 结尾）
 *
 * @param upstream  上游响应体流
 * @param onLine    每一整行的回调；返回值忽略
 */
export async function readSseLines(
  upstream: ReadableStream<Uint8Array>,
  onLine: (line: string, isResidual?: boolean) => void,
  opts?: { residual?: boolean },
): Promise<void> {
  const reader = upstream.getReader();
  const dec = new TextDecoder();
  let buf = "";
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buf += dec.decode(value, { stream: true });
      const lines = buf.split("\n");
      buf = lines.pop() ?? "";
      for (const line of lines) onLine(line);
    }
    // 流结束时的残余：默认**不**处理（协议层按 \n 结尾的 SSE 解析），
    // 但逐行透传改写的场景需要（上游最后一行可能没有换行符）。
    // isResidual=true 表示这是没有结尾换行符的残余行 —— 调用方据此决定要不要补 \n。
    if (opts?.residual && buf) onLine(buf, true);
  } finally {
    try { reader.releaseLock(); } catch { /* ignore */ }
  }
}

/**
 * 读取上游 SSE 流，逐**事件**回调（已解析成 JSON 对象）。
 *
 * 解析失败 / 非 data 行 / `[DONE]` 会被跳过，不触发回调。
 */
export async function readSseEvents(
  upstream: ReadableStream<Uint8Array>,
  onEvent: (event: any) => void,
): Promise<void> {
  await readSseLines(upstream, (line) => {
    const ev = parseSseEvent(line);
    if (ev !== null) onEvent(ev);
  });
}

/**
 * 从**已经拿到 reader** 的地方继续读 SSE 事件。
 *
 * 用于「先读第一块判断上游是 SSE 还是一次性 JSON」的场景：调用方已经读过
 * 第一块并拿到了首段文本，这里从第二块接着读，首段文本由调用方自己处理。
 *
 * @param reader    已获取的 reader（调用方负责在提前退出时 releaseLock）
 * @param onEvent   逐事件回调
 */
export async function readSseEventsFrom(
  // 用结构类型而不是 DOM 的 ReadableStreamDefaultReader：Bun 的 reader 与
  // DOM lib 的不是同一个类型（DOM 那个多一个 readMany），直接引用会类型不匹配。
  reader: { read(): Promise<{ done: boolean; value?: Uint8Array }>; releaseLock(): void },
  firstText: string,
  onEvent: (event: any) => void,
): Promise<void> {
  const dec = new TextDecoder();
  // 首段文本（调用方已经读到的第一块）先切行处理，残余留给后续块
  let buf = "";
  let lines = firstText.split("\n");
  buf = lines.pop() ?? "";
  for (const line of lines) {
    const ev = parseSseEvent(line);
    if (ev !== null) onEvent(ev);
  }
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buf += dec.decode(value, { stream: true });
      const lines = buf.split("\n");
      buf = lines.pop() ?? "";
      for (const line of lines) {
        const ev = parseSseEvent(line);
        if (ev !== null) onEvent(ev);
      }
    }
  } finally {
    try { reader.releaseLock(); } catch { /* ignore */ }
  }
}

/**
 * 一个 SSE 事件（按 SSE 规范解析字段）。
 */
export interface SseFieldEvent {
  /** `event:` 字段的值；没有则为 "" */
  event: string;
  /** `data:` 字段的多行内容，用 \n 连接 */
  data: string;
}

/**
 * 读取上游 SSE 流，按 **SSE 规范**逐事件回调。
 *
 * 与 `readSseEvents` 的区别：这里解析的是**字段**而不是「data: 行里的 JSON」——
 *   - `event: xxx` 给出事件名
 *   - `data: a` / `data: b` 多行累积，空行结束本事件（data = "a\nb"）
 *   - `:` 开头的行是注释/心跳，忽略
 *   - `id:` / `retry:` 忽略
 *
 * 用于上游走「事件名 + 负载」形态的协议（Trae 的 output / token_usage / done / reasoning）。
 */
export async function readSseFields(
  upstream: ReadableStream<Uint8Array>,
  onEvent: (event: SseFieldEvent) => void,
): Promise<void> {
  let evName = "";
  let dataLines: string[] = [];

  const flush = () => {
    // 与原实现一致：**只有真的攒到了 data 才清事件名**。
    // 原代码是 `if (dataLines.length) { dispatch(...); evName = ""; dataLines = []; }`
    // —— 空事件块不碰 evName，下一个 data 行仍会带上上一个 event 名。
    if (!dataLines.length) return;
    onEvent({ event: evName, data: dataLines.join("\n") });
    evName = "";
    dataLines = [];
  };

  await readSseLines(upstream, (line) => {
    const t = line.trim();
    if (!t) { flush(); return; }          // 空行 = 事件结束
    if (t.startsWith(":")) return;        // 注释 / 心跳
    const i = t.indexOf(":");
    const field = i === -1 ? t : t.slice(0, i).trim();
    let value = i === -1 ? "" : t.slice(i + 1);
    if (value.startsWith(" ")) value = value.slice(1);
    if (field === "event") evName = value.trim();
    else if (field === "data") dataLines.push(value);
    // id / retry 与协议无关，忽略
  });
  // 流结束：上游可能没发最后的空行，残余事件要补发
  // （原 trae 实现里是 `if (dataLines.length) { dispatch(...); }`）
  flush();
}
