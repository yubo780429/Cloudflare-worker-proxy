/**
 * 测试上游：零依赖 Node HTTP 服务器。
 *
 * 提供 verify-report.md 里全部协议端点：
 *   /__echo_headers        回显上游实际收到的请求头（断言伪造头是否被清除）
 *   /__echo                回显 method / url / body
 *   /__setcookie_multi     三条 Set-Cookie（含 Expires 逗号陷阱）
 *   /__slow?ms=            延迟响应（TTFB 超时用）
 *   /__sse                 SSE 流（5 条，间隔 1s）
 *   /__redirect            绝对 Location（自引用，指向本上游）
 *   /__redirect_relative   相对 Location
 *   /dns-query             DoH（RFC 8484，POST + GET）
 *   /grpc.test.Echo/*      gRPC 三形态（trailers / trailers-only / gRPC-Web）
 *   /ws                    WebSocket 回显（升级到 101）
 *
 * 用法：
 *   node proxy-verify/upstream-server.js
 *   UPSTREAM_PORT=9302 node proxy-verify/upstream-server.js
 */
import { createServer } from "node:http";
import { createHash } from "node:crypto";

const PORT = Number(process.env.UPSTREAM_PORT || 9301);
const HOST = process.env.UPSTREAM_HOST || "127.0.0.1";
const TEXT = "text/plain; charset=utf-8";

/** @param {import("node:http").ServerResponse} res */
function sendText(res, body, status = 200) {
  res.writeHead(status, { "content-type": TEXT, "content-length": Buffer.byteLength(body) });
  res.end(body);
}

/** @param {import("node:http").ServerResponse} res */
function sendJson(res, value, status = 200) {
  sendText(res, JSON.stringify(value, null, 2), status);
}

/** @param {import("node:http").IncomingMessage} req */
function readBody(req) {
  return new Promise((resolve, reject) => {
    /** @type {Buffer[]} */
    const chunks = [];
    req.on("data", (chunk) => chunks.push(chunk));
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", reject);
  });
}

/**
 * 构造最小合法 DNS 应答：回显事务 ID 与问题段，附一条 A 记录（127.0.0.1）。
 *
 * @param {Buffer} query
 * @returns {Buffer | null}
 */
function buildDnsResponse(query) {
  if (query.length < 12) {
    return null;
  }

  const header = Buffer.alloc(12);
  header.writeUInt16BE(query.readUInt16BE(0), 0); // 事务 ID 回显
  header.writeUInt16BE(0x8180, 2); // QR=1 RD=1 RA=1 RCODE=0
  header.writeUInt16BE(1, 4); // QDCOUNT
  header.writeUInt16BE(1, 6); // ANCOUNT
  header.writeUInt16BE(0, 8); // NSCOUNT
  header.writeUInt16BE(0, 10); // ARCOUNT

  // 逐标签跳过 QNAME，再带 4 字节 QTYPE/QCLASS
  let offset = 12;
  while (offset < query.length && query[offset] !== 0) {
    offset += /** @type {number} */ (query[offset]) + 1;
  }
  const question = query.subarray(12, Math.min(offset + 5, query.length));

  const answer = Buffer.from([
    0xc0, 0x0c, // NAME：指向偏移 12 的名字指针
    0x00, 0x01, // TYPE A
    0x00, 0x01, // CLASS IN
    0x00, 0x00, 0x00, 0x3c, // TTL 60
    0x00, 0x04, // RDLENGTH
    127, 0, 0, 1, // RDATA
  ]);

  return Buffer.concat([header, question, answer]);
}

/** gRPC 消息帧：1 字节压缩标志 + 4 字节长度 + 载荷。 */
function grpcFrame(payload) {
  const header = Buffer.alloc(5);
  header[0] = 0;
  header.writeUInt32BE(payload.length, 1);
  return Buffer.concat([header, payload]);
}

/** gRPC-Web trailer 帧：首字节最高位置 1。 */
function grpcWebTrailer(text) {
  const body = Buffer.from(text, "ascii");
  const header = Buffer.alloc(5);
  header[0] = 0x80;
  header.writeUInt32BE(body.length, 1);
  return Buffer.concat([header, body]);
}

const server = createServer(async (req, res) => {
  const url = new URL(req.url || "/", `http://${req.headers.host || `${HOST}:${PORT}`}`);

  switch (url.pathname) {
    case "/__echo_headers":
      return sendJson(res, { method: req.method, url: req.url, headers: req.headers });

    /** 回显监听端口，供多端口路由用例区分上游实例。 */
    case "/__port":
      return sendText(res, String(PORT));

    case "/__echo": {
      const body = await readBody(req);
      return sendJson(res, {
        method: req.method,
        url: req.url,
        body: body.toString("utf8"),
      });
    }

    case "/__setcookie_multi":
      res.writeHead(200, {
        "content-type": TEXT,
        "set-cookie": [
          "session=abc123; Path=/; Domain=upstream.example.com; HttpOnly",
          "prefs=dark; Path=/; Expires=Wed, 11 Nov 2027 00:00:00 GMT",
          "tracker=x; Domain=.upstream.example.com; SameSite=Lax",
        ],
      });
      return res.end("cookies");

    case "/__slow": {
      const ms = Number(url.searchParams.get("ms") || 5000);
      return setTimeout(() => sendText(res, `slow-${ms}`), ms);
    }

    case "/__sse": {
      res.writeHead(200, {
        "content-type": "text/event-stream",
        "cache-control": "no-cache",
        connection: "keep-alive",
      });
      let index = 0;
      const timer = setInterval(() => {
        index += 1;
        res.write(`data: event-${index} @ ${Date.now()}\n\n`);
        if (index >= 5) {
          clearInterval(timer);
          res.end();
        }
      }, 1000);
      return undefined;
    }

    case "/__redirect": {
      const host = req.headers.host || `${HOST}:${PORT}`;
      res.writeHead(302, { location: `http://${host}/login?next=%2Fhome` });
      return res.end();
    }

    case "/__redirect_relative":
      res.writeHead(302, { location: "/login" });
      return res.end();

    case "/dns-query": {
      let query;
      if (req.method === "POST") {
        query = await readBody(req);
      } else {
        const dns = url.searchParams.get("dns") || "";
        query = Buffer.from(dns.replace(/-/g, "+").replace(/_/g, "/"), "base64");
      }
      const response = buildDnsResponse(query);
      if (!response) {
        return sendText(res, "Bad Request", 400);
      }
      res.writeHead(200, {
        "content-type": "application/dns-message",
        "content-length": response.length,
      });
      return res.end(response);
    }

    /**
     * trailers-only：grpc-status 在响应头，无正文。
     * 经 Worker 反代可用——Worker 不重建头部，状态自然透传。
     */
    case "/grpc.test.Echo/TrailersOnly":
      res.writeHead(200, {
        "content-type": "application/grpc",
        "grpc-status": "0",
      });
      return res.end();

    /**
     * 原生 gRPC：grpc-status 在 END-TRAILERS。
     * 经 Worker 反代时 workerd 的 Response API 不暴露 trailers，状态会丢失。
     * 这里如实产生 trailers，供 test-grpc.js 复现该运行时限制。
     */
    case "/grpc.test.Echo/Call":
      res.writeHead(200, {
        "content-type": "application/grpc",
        trailer: "grpc-status, grpc-message",
      });
      res.write(grpcFrame(Buffer.from("ok")));
      res.addTrailers({ "grpc-status": "0", "grpc-message": "" });
      return res.end();

    /** gRPC-Web：grpc-status 编码进正文尾帧，正文透传无损。 */
    case "/grpc.test.Echo/Web":
      res.writeHead(200, { "content-type": "application/grpc-web+proto" });
      res.write(grpcFrame(Buffer.from("ok")));
      res.write(grpcWebTrailer("grpc-status: 0\r\n"));
      return res.end();

    default:
      return sendText(res, "Not Found", 404);
  }
});

/* ------------------------------------------------------------------ *
 * WebSocket：手写 RFC 6455 握手 + 帧编解码（零依赖）
 * ------------------------------------------------------------------ */

const WS_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";
const OP_CONTINUATION = 0x0;
const OP_TEXT = 0x1;
const OP_BINARY = 0x2;
const OP_CLOSE = 0x8;
const OP_PING = 0x9;
const OP_PONG = 0xa;

/** @param {string} key */
function wsAccept(key) {
  return createHash("sha1").update(key + WS_GUID).digest("base64");
}

/**
 * 编码单个服务端帧（服务端发出的帧不加掩码）。
 *
 * @param {number} opcode
 * @param {Buffer} payload
 * @returns {Buffer}
 */
function encodeFrame(opcode, payload) {
  const length = payload.length;
  /** @type {Buffer} */
  let header;

  if (length < 126) {
    header = Buffer.alloc(2);
    header[0] = 0x80 | opcode;
    header[1] = length;
  } else if (length < 65536) {
    header = Buffer.alloc(4);
    header[0] = 0x80 | opcode;
    header[1] = 126;
    header.writeUInt16BE(length, 2);
  } else {
    header = Buffer.alloc(10);
    header[0] = 0x80 | opcode;
    header[1] = 127;
    header.writeBigUInt64BE(BigInt(length), 2);
  }

  return Buffer.concat([header, payload]);
}

/**
 * 从缓冲区解出尽可能多的完整帧，返回剩余字节。
 *
 * @param {Buffer} buffer
 * @returns {{ frames: { opcode: number, payload: Buffer }[], rest: Buffer }}
 */
function decodeFrames(buffer) {
  /** @type {{ opcode: number, payload: Buffer }[]} */
  const frames = [];
  let offset = 0;

  while (offset + 2 <= buffer.length) {
    const first = buffer[offset];
    const second = buffer[offset + 1];
    const opcode = /** @type {number} */ (first) & 0x0f;
    const masked = (/** @type {number} */ (second) & 0x80) !== 0;
    let length = /** @type {number} */ (second) & 0x7f;
    let headerLength = 2;

    if (length === 126) {
      if (offset + 4 > buffer.length) break;
      length = buffer.readUInt16BE(offset + 2);
      headerLength = 4;
    } else if (length === 127) {
      if (offset + 10 > buffer.length) break;
      length = Number(buffer.readBigUInt64BE(offset + 2));
      headerLength = 10;
    }

    const maskLength = masked ? 4 : 0;
    const total = headerLength + maskLength + length;
    if (offset + total > buffer.length) break;

    let payload = buffer.subarray(offset + headerLength + maskLength, offset + total);
    if (masked) {
      const mask = buffer.subarray(offset + headerLength, offset + headerLength + 4);
      const unmasked = Buffer.alloc(length);
      for (let index = 0; index < length; index += 1) {
        unmasked[index] = /** @type {number} */ (payload[index]) ^ /** @type {number} */ (mask[index % 4]);
      }
      payload = unmasked;
    }

    frames.push({ opcode, payload: Buffer.from(payload) });
    offset += total;
  }

  return { frames, rest: buffer.subarray(offset) };
}

server.on("upgrade", (req, socket) => {
  const url = new URL(req.url || "/", `http://${req.headers.host || "127.0.0.1"}`);
  if (url.pathname !== "/ws") {
    socket.destroy();
    return;
  }

  const key = req.headers["sec-websocket-key"];
  if (typeof key !== "string") {
    socket.destroy();
    return;
  }

  socket.write(
    "HTTP/1.1 101 Switching Protocols\r\n" +
      "Upgrade: websocket\r\n" +
      "Connection: Upgrade\r\n" +
      `Sec-WebSocket-Accept: ${wsAccept(key)}\r\n` +
      "\r\n",
  );

  let buffer = Buffer.alloc(0);

  socket.on("data", (chunk) => {
    buffer = Buffer.concat([buffer, chunk]);
    const { frames, rest } = decodeFrames(buffer);
    buffer = rest;

    for (const frame of frames) {
      if (frame.opcode === OP_CLOSE) {
        socket.end(encodeFrame(OP_CLOSE, Buffer.alloc(0)));
        return;
      }
      if (frame.opcode === OP_PING) {
        socket.write(encodeFrame(OP_PONG, frame.payload));
        continue;
      }
      if (frame.opcode === OP_TEXT || frame.opcode === OP_BINARY || frame.opcode === OP_CONTINUATION) {
        socket.write(encodeFrame(frame.opcode === OP_CONTINUATION ? OP_TEXT : frame.opcode, frame.payload));
      }
    }
  });

  socket.on("error", () => socket.destroy());
});

server.listen(PORT, HOST, () => {
  console.log(`[upstream] http://${HOST}:${PORT}`);
});
