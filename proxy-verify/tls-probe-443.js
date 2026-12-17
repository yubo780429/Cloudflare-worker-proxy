/**
 * TLS 探针：确认 Worker 确实向配置的上游端口发起了 TLS 握手。
 *
 * 用途：验证「默认 https + 空端口 → 443」这条配置规则是否生效。
 * 在本地起一个 TCP 监听，让 Worker 指向它，然后检查收到的首字节。
 *
 * 期望：首字节 0x16（Handshake），随后 0x03 0x01/0x03（TLS 记录版本）。
 * 注意：探针不完成握手，Worker 侧最终会以 502 结束——这是预期行为，
 * 本探针只取「Worker 发出了 ClientHello」这一点作为证据。
 *
 * 用法：node proxy-verify/tls-probe-443.js [端口]
 */
import net from "node:net";

const PORT = Number(process.argv[2] || process.env.PROBE_PORT || 19443);

/** 构造最小 TLS 1.2 ClientHello（52 字节）。 */
function buildClientHello() {
  const body = Buffer.alloc(43);
  let offset = 0;

  body.writeUInt16BE(0x0303, offset); // TLS 1.2
  offset += 2;

  for (let index = 0; index < 32; index += 1) {
    body[offset + index] = Math.floor(Math.random() * 256); // random
  }
  offset += 32;

  body[offset] = 0; // session_id 长度
  offset += 1;

  body.writeUInt16BE(0x0002, offset); // cipher_suites 长度
  offset += 2;
  body.writeUInt16BE(0x002f, offset); // TLS_RSA_WITH_AES_128_CBC_SHA
  offset += 2;

  body[offset] = 1; // compression_methods 长度
  offset += 1;
  body[offset] = 0; // null
  offset += 1;

  body.writeUInt16BE(0x0000, offset); // extensions 长度

  const handshake = Buffer.alloc(4);
  handshake[0] = 0x01; // ClientHello
  handshake.writeUIntBE(body.length, 1, 3);

  const record = Buffer.alloc(5);
  record[0] = 0x16; // Handshake
  record.writeUInt16BE(0x0301, 1);
  record.writeUInt16BE(handshake.length + body.length, 3);

  return Buffer.concat([record, handshake, body]);
}

const server = net.createServer((socket) => {
  let received = Buffer.alloc(0);

  socket.once("data", (chunk) => {
    received = chunk;

    const isTls = received.length >= 3 && received[0] === 0x16 && received[1] === 0x03;
    console.log(
      `[probe] 收到 ${received.length}B，首字节 ${[...received.subarray(0, 5)]
        .map((byte) => `0x${byte.toString(16).padStart(2, "0")}`)
        .join(" ")}`,
    );

    if (isTls) {
      console.log("PASS  tls-probe  (Worker 发出了 TLS ClientHello)");
      process.exitCode = 0;
    } else {
      console.error("FAIL  tls-probe  (首字节不是 TLS 握手记录)");
      process.exitCode = 1;
    }

    socket.destroy();
    server.close();
  });

  // 探针不完成握手：给 Worker 一个明确的失败信号，避免挂起
  setTimeout(() => {
    if (!socket.destroyed && received.length === 0) {
      console.error("FAIL  tls-probe  (5s 内未收到任何字节)");
      process.exitCode = 1;
      socket.destroy();
      server.close();
    }
  }, 5000);
});

server.listen(PORT, "127.0.0.1", () => {
  console.log(`[probe] 监听 127.0.0.1:${PORT}`);
  console.log(`[probe] 请让 Worker 指向 127.0.0.1:${PORT}（PROXY_UPSTREAM_PORTS=${PORT}，协议留空=https）`);
  console.log(`[probe] 然后请求 http://127.0.0.1:18787/ 触发回源`);
  console.log(`[probe] 本探针会在收到首个 TCP 分片后退出\n`);
  console.log(`[probe] 也可以直接用它检查任意主机：改用 openssl s_client -connect host:443 更省事`);
});

// 若用户希望主动发起（而不是被动接收），提供一次性 ClientHello 发送模式
if (process.env.PROBE_TARGET) {
  const [host, port] = process.env.PROBE_TARGET.split(":");
  const socket = net.connect({ host, port: Number(port || 443) }, () => {
    socket.write(buildClientHello());
  });
  socket.once("data", (chunk) => {
    console.log(`[probe] 目标响应 ${chunk.length}B，首字节 0x${chunk[0].toString(16)}`);
    socket.destroy();
  });
  socket.on("error", (error) => console.error(`[probe] ${error.message}`));
}
