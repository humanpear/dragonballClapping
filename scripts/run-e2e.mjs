import { spawn } from "node:child_process";
import { once } from "node:events";
import { resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

const external = process.env.E2E_BASE_URL;
const baseUrl = external ?? "http://127.0.0.1:4173";
const server = external ? null : spawn(process.execPath, [resolve("server/dist/server/src/index.js")], {
  env: { ...process.env, PORT: "4173" }, stdio: ["ignore", "pipe", "pipe"], windowsHide: true
});
let output = "";
server?.stdout.on("data", data => { output += data; });
server?.stderr.on("data", data => { output += data; });
try {
  let ready = false;
  for (let i = 0; i < 60; i++) {
    if (server && server.exitCode !== null) throw new Error(`Server exited before tests: ${output}`);
    try { if ((await fetch(new URL("/health", baseUrl))).ok) { ready = true; break; } } catch { /* starting */ }
    await delay(250);
  }
  if (!ready) throw new Error(`Server unavailable: ${baseUrl}\n${output}`);
  const child = spawn(process.execPath, [resolve("node_modules/@playwright/test/cli.js"), "test", ...process.argv.slice(2)], {
    stdio: "inherit", windowsHide: true
  });
  const [code] = await once(child, "exit");
  process.exitCode = code ?? 1;
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
} finally {
  if (server && server.exitCode === null) {
    server.kill("SIGTERM");
    await Promise.race([once(server, "exit"), delay(3000)]);
    if (server.exitCode === null && server.pid && process.platform === "win32") {
      const stop = spawn("taskkill", ["/pid", String(server.pid), "/T", "/F"], { windowsHide: true, stdio: "ignore" });
      await once(stop, "exit");
    }
  }
}
