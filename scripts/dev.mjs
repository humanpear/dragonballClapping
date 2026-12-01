import { spawn } from "node:child_process";
import { resolve } from "node:path";

const children = [
  spawn(process.execPath, [resolve("server/node_modules/tsx/dist/cli.mjs"), "watch", resolve("server/src/index.ts")], { stdio: "inherit", windowsHide: true }),
  spawn(process.execPath, [resolve("client/node_modules/vite/bin/vite.js"), "client", "--host", "0.0.0.0"], { stdio: "inherit", windowsHide: true })
];
let stopping = false;
function stop(code = 0) {
  if (stopping) return;
  stopping = true;
  for (const child of children) {
    if (!child.pid || child.exitCode !== null) continue;
    if (process.platform === "win32") spawn("taskkill", ["/pid", String(child.pid), "/T", "/F"], { windowsHide: true, stdio: "ignore" });
    else child.kill("SIGTERM");
  }
  process.exitCode = code;
}
process.on("SIGINT", () => stop());
process.on("SIGTERM", () => stop());
children.forEach(child => {
  child.on("error", error => { console.error(error.message); stop(1); });
  child.on("exit", code => { if (!stopping) stop(code ?? 1); });
});
