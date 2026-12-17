/**
 * 验证脚手架公共库：子进程管理 + 端口就绪等待。
 *
 * 每个 test-*.js 自带依赖的进程，跑完即杀——不依赖外部已启动的服务，
 * 也不受执行顺序影响。这样 `node proxy-verify/test-xxx.js` 单独跑
 * 与 `node proxy-verify/run-all.js` 批量跑行为一致。
 */
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import net from "node:net";
import path from "node:path";

const HERE = path.dirname(fileURLToPath(import.meta.url));

/**
 * 等待端口可连接。
 *
 * @param {number} port
 * @param {number} [timeoutMs]
 * @returns {Promise<void>}
 */
export function waitForPort(port, timeoutMs = 15000) {
  const deadline = Date.now() + timeoutMs;

  return new Promise((resolve, reject) => {
    const attempt = () => {
      const socket = net.connect({ host: "127.0.0.1", port }, () => {
        socket.destroy();
        resolve();
      });
      socket.on("error", () => {
        socket.destroy();
        if (Date.now() > deadline) {
          reject(new Error(`端口 ${port} 在 ${timeoutMs}ms 内未就绪`));
        } else {
          setTimeout(attempt, 100);
        }
      });
    };
    attempt();
  });
}

/**
 * @param {string} script
 * @param {Record<string, string>} env
 * @param {number} port
 * @returns {Promise<import("node:child_process").ChildProcess>}
 */
async function startNode(script, env, port) {
  const child = spawn(process.execPath, [path.join(HERE, script)], {
    env: { ...process.env, ...env },
    stdio: ["ignore", "pipe", "pipe"],
  });

  /** @type {string[]} */
  const logs = [];
  child.stdout?.on("data", (chunk) => logs.push(String(chunk)));
  child.stderr?.on("data", (chunk) => logs.push(String(chunk)));
  child.on("exit", (code) => {
    if (code !== 0 && code !== null) {
      console.error(`[${script}] 退出码 ${code}\n${logs.join("")}`);
    }
  });

  await waitForPort(port);
  return child;
}

/**
 * 启动测试上游。
 * @param {number} [port]
 */
export function startUpstream(port = 9301) {
  return startNode("upstream-server.js", { UPSTREAM_PORT: String(port) }, port);
}

/**
 * 以 Node HTTP 服务器形态运行 worker.js 入口。
 *
 * 注意：WebSocket（101 升级）无法在此形态下工作——workerd 的 101
 * 响应携带 `webSocket` 属性，Node 的 http.Server 没有对应能力。
 * WS 用例请用 wrangler dev（见 proxy-verify/README.md）。
 *
 * @param {number} [port]
 * @param {Record<string, string>} [env]
 */
export function startProxy(port = 8787, env = {}) {
  return startNode("run-local.js", { PROXY_PORT: String(port), ...env }, port);
}

/**
 * 顺序执行一组用例，任一失败即标记退出码。
 *
 * @param {string} name
 * @param {() => Promise<void>} fn
 */
export async function runCase(name, fn) {
  try {
    await fn();
    console.log(`  PASS  ${name}`);
  } catch (error) {
    console.error(`  FAIL  ${name}`);
    console.error(error instanceof Error ? error.stack : error);
    process.exitCode = 1;
  }
}

/**
 * 进程退出前统一清理。
 * @param {...(import("node:child_process").ChildProcess | undefined)[]} children
 */
export function stopAll(...children) {
  for (const child of children) {
    if (child && !child.killed) {
      child.kill();
    }
  }
}
