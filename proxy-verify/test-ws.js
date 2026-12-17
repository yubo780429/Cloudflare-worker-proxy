/**
 * 断言：WebSocket 握手与双向回显。
 *
 * 需要 workerd 的 101 升级能力，因此**必须**对着 `wrangler dev` 运行，
 * 不能用 run-local.js（Node 的 http.Server 没有 webSocket 对象）。
 *
 * 用法：
 *   # 终端 1
 *   node proxy-verify/upstream-server.js
 *   # 终端 2
 *   npx wrangler dev worker.js --ip 127.0.0.1 --port 8787 \
 *     --var PROXY_ALLOWED_HOSTS:127.0.0.1 \
 *     --var PROXY_UPSTREAM_HOSTS:127.0.0.1 \
 *     --var PROXY_UPSTREAM_PORTS:9301 \
 *     --var PROXY_UPSTREAM_PROTOCOL:http
 *   # 终端 3
 *   node proxy-verify/test-ws.js
 */
import assert from "node:assert/strict";

const PROXY_PORT = Number(process.env.PROXY_PORT || 18787);

function connect() {
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(`ws://127.0.0.1:${PROXY_PORT}/ws`);
    const timer = setTimeout(() => reject(new Error("WebSocket 连接超时")), 10000);

    socket.addEventListener("open", () => {
      clearTimeout(timer);
      resolve(socket);
    });
    socket.addEventListener("error", (event) => {
      clearTimeout(timer);
      reject(new Error(`WebSocket 错误：${event?.message ?? "unknown"}`));
    });
  });
}

function roundTrip(socket, message) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`回显超时：${message}`)), 5000);
    socket.addEventListener(
      "message",
      (event) => {
        clearTimeout(timer);
        resolve(String(event.data));
      },
      { once: true },
    );
    socket.send(message);
  });
}

const socket = await connect();

try {
  assert.equal(await roundTrip(socket, "hello"), "hello", "文本回显必须逐字节一致");
  assert.equal(await roundTrip(socket, "第二条消息"), "第二条消息", "中文回显必须正确");

  console.log("PASS  test-ws  (握手 + 双向回显)");
} finally {
  socket.close();
}
