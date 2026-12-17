/**
 * 断言：SSE 流式逐条到达，无缓冲、无中断。
 *
 * 同时验证「TTFB 超时不延伸到响应体」——上游每 1s 一条共 5 条，
 * 总时长 5s 远超任何合理的 TTFB 超时设置。
 *
 * 用法：node proxy-verify/test-sse.js
 */
import assert from "node:assert/strict";
import { startUpstream, startProxy, stopAll } from "./lib.js";

const UPSTREAM_PORT = 9301;
const PROXY_PORT = 18787;

const upstream = await startUpstream(UPSTREAM_PORT);
const proxy = await startProxy(PROXY_PORT, {
  PROXY_ALLOWED_HOSTS: "127.0.0.1",
  PROXY_UPSTREAM_HOSTS: "127.0.0.1",
  PROXY_UPSTREAM_PORTS: String(UPSTREAM_PORT),
  PROXY_UPSTREAM_PROTOCOL: "http",
  // 故意设成小于整条流时长：证明超时只杀握手，不杀流式正文
  PROXY_TIMEOUT_MS: "2000",
});

try {
  const res = await fetch(`http://127.0.0.1:${PROXY_PORT}/__sse`);
  assert.equal(res.status, 200);
  assert.match(res.headers.get("content-type") || "", /text\/event-stream/);

  /** @type {{ data: string, at: number }[]} */
  const events = [];
  let buffer = "";

  for await (const chunk of res.body) {
    buffer += Buffer.from(chunk).toString("utf8");
    let index;
    while ((index = buffer.indexOf("\n\n")) !== -1) {
      const block = buffer.slice(0, index);
      buffer = buffer.slice(index + 2);
      const dataLine = block.split("\n").find((line) => line.startsWith("data: "));
      if (dataLine) {
        events.push({ data: dataLine.slice("data: ".length), at: Date.now() });
      }
    }
  }

  assert.equal(events.length, 5, `应收到 5 条事件，实际 ${events.length}`);

  for (let index = 1; index < events.length; index += 1) {
    const gap = events[index].at - events[index - 1].at;
    assert.ok(gap >= 700, `第 ${index} 条事件间隔 ${gap}ms 过短，疑似被缓冲`);
    assert.ok(gap <= 1600, `第 ${index} 条事件间隔 ${gap}ms 过长，疑似被中断`);
  }

  console.log(`PASS  test-sse  (5 条事件，间隔 ${events.slice(1).map((e, i) => e.at - events[i].at).join("/")}ms)`);
} finally {
  stopAll(proxy, upstream);
}
