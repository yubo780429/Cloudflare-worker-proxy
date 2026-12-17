/**
 * 断言：WebSocket 长连接存活超过 TTFB 超时窗口。
 *
 * 语义：`upstreamTimeoutMs` 只约束「等待上游响应头」，拿到 101 后
 * 定时器立即清除，因此静默 33 秒（> 默认 30s 窗口）后连接仍应可用。
 *
 * 需要 `wrangler dev`（101 升级），用法同 test-ws.js。
 */
import assert from "node:assert/strict";

const PROXY_PORT = Number(process.env.PROXY_PORT || 18787);
const IDLE_MS = Number(process.env.IDLE_MS || 33000);

const socket = await new Promise((resolve, reject) => {
  const ws = new WebSocket(`ws://127.0.0.1:${PROXY_PORT}/ws`);
  const timer = setTimeout(() => reject(new Error("WebSocket 连接超时")), 10000);
  ws.addEventListener("open", () => {
    clearTimeout(timer);
    resolve(ws);
  });
  ws.addEventListener("error", () => {
    clearTimeout(timer);
    reject(new Error("WebSocket 连接失败"));
  });
});

try {
  console.log(`[ws-longevity] 静默 ${IDLE_MS}ms …`);
  await new Promise((resolve) => setTimeout(resolve, IDLE_MS));

  assert.equal(socket.readyState, WebSocket.OPEN, "静默后连接必须仍处于 OPEN");

  const echoed = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("静默后回显超时")), 5000);
    socket.addEventListener(
      "message",
      (event) => {
        clearTimeout(timer);
        resolve(String(event.data));
      },
      { once: true },
    );
    socket.send("after-idle");
  });

  assert.equal(echoed, "after-idle", "静默后仍必须正常收发");
  console.log(`PASS  ws-longevity  (静默 ${IDLE_MS}ms 后仍可收发)`);
} finally {
  socket.close();
}
