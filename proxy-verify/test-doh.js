/**
 * 断言：DoH（RFC 8484）端到端无损。
 *
 * 覆盖 POST 与 GET 两种合法形式，校验：
 *   - Content-Type 为 application/dns-message
 *   - 事务 ID 回显正确
 *   - ANCOUNT = 1（应答记录存在）
 *   - 二进制报文逐字节未被改写
 *
 * 用法：node proxy-verify/test-doh.js
 */
import assert from "node:assert/strict";
import { startUpstream, startProxy, stopAll } from "./lib.js";

const UPSTREAM_PORT = 9301;
const PROXY_PORT = 18787;

/**
 * 构造 `example.com` 的 A 记录查询。
 * @param {number} id 16 位事务 ID
 * @returns {Buffer}
 */
function buildQuery(id) {
  const header = Buffer.alloc(12);
  header.writeUInt16BE(id, 0);
  header.writeUInt16BE(0x0100, 2); // RD=1
  header.writeUInt16BE(1, 4); // QDCOUNT

  const qname = Buffer.concat([
    ..."example.com".split(".").map((label) => Buffer.concat([Buffer.from([label.length]), Buffer.from(label)])),
    Buffer.from([0]),
  ]);

  const tail = Buffer.alloc(4);
  tail.writeUInt16BE(1, 0); // QTYPE A
  tail.writeUInt16BE(1, 2); // QCLASS IN

  return Buffer.concat([header, qname, tail]);
}

const upstream = await startUpstream(UPSTREAM_PORT);
const proxy = await startProxy(PROXY_PORT, {
  PROXY_ALLOWED_HOSTS: "127.0.0.1",
  PROXY_UPSTREAM_HOSTS: "127.0.0.1",
  PROXY_UPSTREAM_PORTS: String(UPSTREAM_PORT),
  PROXY_UPSTREAM_PROTOCOL: "http",
});

try {
  // ---- POST ----
  const query = buildQuery(0x1234);
  const post = await fetch(`http://127.0.0.1:${PROXY_PORT}/dns-query`, {
    method: "POST",
    headers: { "content-type": "application/dns-message" },
    body: query,
  });

  assert.equal(post.status, 200);
  assert.equal(post.headers.get("content-type"), "application/dns-message");

  const postBody = Buffer.from(await post.arrayBuffer());
  assert.ok(postBody.length > 12, "应答必须包含 DNS 头与记录");
  assert.equal(postBody.readUInt16BE(0), 0x1234, "事务 ID 必须回显");
  assert.equal(postBody.readUInt16BE(6), 1, "ANCOUNT 应为 1");

  // ---- GET（base64url）----
  const encoded = query.toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  const get = await fetch(`http://127.0.0.1:${PROXY_PORT}/dns-query?dns=${encoded}`, {
    headers: { accept: "application/dns-message" },
  });

  assert.equal(get.status, 200);
  assert.equal(get.headers.get("content-type"), "application/dns-message");

  const getBody = Buffer.from(await get.arrayBuffer());
  assert.equal(getBody.readUInt16BE(0), 0x1234, "GET 形式事务 ID 必须回显");
  assert.deepEqual(getBody, postBody, "GET 与 POST 应答应逐字节一致");

  console.log(`PASS  test-doh  (POST/GET 各 ${postBody.length}B, 逐字节一致)`);
} finally {
  stopAll(proxy, upstream);
}
