/**
 * 断言：gRPC 三种形态经反代的真实结果。
 *
 * 结论来自运行时能力边界，不是代码缺陷：
 *   - trailers-only    → 完全可用（grpc-status 在响应头，Worker 不重建头部）
 *   - gRPC-Web         → 完全可用（grpc-status 编码在正文尾帧，正文透传无损）
 *   - 原生 gRPC        → 不可用（workerd 的 Response API 不暴露 HTTP trailers，
 *                        grpc-status 在 END-TRAILERS 中丢失）
 *
 * 本脚本对前两者断言「可用」，对第三者断言「状态丢失」——
 * 一旦 workerd 支持 trailers，第三条会失败并提示升级结论。
 *
 * 用法：node proxy-verify/test-grpc.js
 */
import assert from "node:assert/strict";
import { startUpstream, startProxy, stopAll } from "./lib.js";

const UPSTREAM_PORT = 9301;
const PROXY_PORT = 18787;

/** 构造 gRPC 消息帧（未压缩）。 */
function grpcFrame(payload) {
  const header = Buffer.alloc(5);
  header[0] = 0;
  header.writeUInt32BE(payload.length, 1);
  return Buffer.concat([header, payload]);
}

const upstream = await startUpstream(UPSTREAM_PORT);
const proxy = await startProxy(PROXY_PORT, {
  PROXY_ALLOWED_HOSTS: "127.0.0.1",
  PROXY_UPSTREAM_HOSTS: "127.0.0.1",
  PROXY_UPSTREAM_PORTS: String(UPSTREAM_PORT),
  PROXY_UPSTREAM_PROTOCOL: "http",
});

try {
  // ---- trailers-only ----
  const trailersOnly = await fetch(`http://127.0.0.1:${PROXY_PORT}/grpc.test.Echo/TrailersOnly`, {
    method: "POST",
    headers: { "content-type": "application/grpc" },
  });
  assert.equal(trailersOnly.status, 200);
  assert.equal(trailersOnly.headers.get("grpc-status"), "0", "trailers-only 的 grpc-status 必须透传");
  assert.equal((await trailersOnly.arrayBuffer()).byteLength, 0, "trailers-only 无正文");

  // ---- gRPC-Web ----
  const web = await fetch(`http://127.0.0.1:${PROXY_PORT}/grpc.test.Echo/Web`, {
    method: "POST",
    headers: { "content-type": "application/grpc-web+proto" },
    body: grpcFrame(Buffer.from("req")),
  });
  assert.equal(web.status, 200);
  const webBody = Buffer.from(await web.arrayBuffer());
  assert.ok(webBody.length >= 10, "gRPC-Web 应包含消息帧与尾帧");

  const messageLength = webBody.readUInt32BE(1);
  const trailerOffset = 5 + messageLength;
  assert.ok(trailerOffset + 5 <= webBody.length, "应存在 trailer 帧");
  assert.equal(webBody[trailerOffset], 0x80, "trailer 帧首字节最高位应为 1");
  const trailerText = webBody.subarray(trailerOffset + 5, trailerOffset + 5 + webBody.readUInt32BE(trailerOffset + 1)).toString("ascii");
  assert.match(trailerText, /grpc-status: 0/, "gRPC-Web 的 grpc-status 必须随正文透传");

  // ---- 原生 gRPC（已知运行时限制）----
  const native = await fetch(`http://127.0.0.1:${PROXY_PORT}/grpc.test.Echo/Call`, {
    method: "POST",
    headers: { "content-type": "application/grpc" },
    body: grpcFrame(Buffer.from("req")),
  });
  assert.equal(native.status, 200);
  const nativeBody = Buffer.from(await native.arrayBuffer());
  assert.ok(nativeBody.length >= 5, "正文帧应透传");

  assert.equal(
    native.headers.get("grpc-status"),
    null,
    "workerd 不暴露 HTTP trailers：grpc-status 应丢失（已知运行时限制，非代码缺陷）",
  );

  console.log("PASS  test-grpc  (trailers-only ✅ / gRPC-Web ✅ / 原生 trailers 按预期丢失)");
} finally {
  stopAll(proxy, upstream);
}
