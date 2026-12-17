/**
 * 顺序执行全部 HTTP 侧验证脚本，汇总结果。
 *
 * 不包含 test-ws.js / ws-longevity.js —— 两者依赖 workerd 的 101 升级，
 * 需要 `wrangler dev`，见 proxy-verify/README.md。
 *
 * 用法：node proxy-verify/run-all.js
 */
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import path from "node:path";

const HERE = path.dirname(fileURLToPath(import.meta.url));

const SCRIPTS = [
  "test-headers.js",
  "test-cookies.js",
  "test-timeout.js",
  "test-sse.js",
  "test-doh.js",
  "test-grpc.js",
  "test-ports.js",
];

/**
 * @param {string} script
 * @returns {Promise<{ script: string, code: number }>}
 */
function run(script) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [path.join(HERE, script)], {
      stdio: "inherit",
    });
    child.on("exit", (code) => resolve({ script, code: code ?? 1 }));
  });
}

const results = [];
for (const script of SCRIPTS) {
  console.log(`\n=== ${script} ===`);
  // 顺序执行：每个脚本自带进程，串行避免端口竞争
  results.push(await run(script));
}

console.log("\n=== 汇总 ===");
for (const { script, code } of results) {
  console.log(`${code === 0 ? "PASS" : "FAIL"}  ${script}`);
}

const failed = results.filter((result) => result.code !== 0);
console.log(`\n${results.length - failed.length}/${results.length} 通过`);
process.exitCode = failed.length === 0 ? 0 : 1;
