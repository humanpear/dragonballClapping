import { once } from "node:events";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { afterEach, describe, expect, it } from "vitest";
import { WebSocket } from "ws";
import { createServerApp, type ServerApp } from "./app.js";

let app: ServerApp | null = null;
let fixture: string | null = null;
afterEach(async () => {
  await app?.close(); app = null;
  if (fixture) {
    const absolute = resolve(fixture);
    if (!absolute.startsWith(join(tmpdir(), "clapping-static-test-"))) throw new Error("Unexpected fixture path");
    await rm(absolute, { recursive: true, force: true }); fixture = null;
  }
});

describe("production HTTP surface", () => {
  it("serves the built client, caches hashed assets, supports audio ranges and rejects traversal", async () => {
    fixture = await mkdtemp(join(tmpdir(), "clapping-static-test-"));
    await mkdir(join(fixture, "assets"));
    await writeFile(join(fixture, "index.html"), "<html lang=ko>게임</html>");
    await writeFile(join(fixture, "assets", "app-a1b2.js"), "export const game = true;");
    await writeFile(join(fixture, "menu.mp3"), "0123456789");
    app = createServerApp({ staticDir: fixture });
    app.httpServer.listen(0, "127.0.0.1"); await once(app.httpServer, "listening");
    const address = app.httpServer.address();
    if (!address || typeof address === "string") throw new Error("No port");
    const base = `http://127.0.0.1:${address.port}`;
    const home = await fetch(base);
    expect(await home.text()).toContain("게임");
    expect(home.headers.get("content-type")).toContain("text/html");
    expect(home.headers.get("cache-control")).toBe("no-cache");
    const asset = await fetch(`${base}/assets/app-a1b2.js`);
    expect(asset.headers.get("cache-control")).toContain("immutable");
    const range = await fetch(`${base}/menu.mp3`, { headers: { range: "bytes=2-5" } });
    expect(range.status).toBe(206);
    expect(range.headers.get("content-range")).toBe("bytes 2-5/10");
    expect(await range.text()).toBe("2345");
    expect((await fetch(`${base}/menu.mp3`, { headers: { range: "bytes=20-30" } })).status).toBe(416);
    expect((await fetch(`${base}/%2e%2e%2fpackage.json`)).status).toBe(404);
    const head = await fetch(`${base}/menu.mp3`, { method: "HEAD" });
    expect(head.headers.get("content-length")).toBe("10");
    expect(await head.text()).toBe("");
  });

  it("rejects unrelated browser origins and non-WebSocket paths", async () => {
    app = createServerApp({ staticDir: false });
    app.httpServer.listen(0, "127.0.0.1"); await once(app.httpServer, "listening");
    const address = app.httpServer.address();
    if (!address || typeof address === "string") throw new Error("No port");
    const base = `ws://127.0.0.1:${address.port}`;
    const rejected = (path: string, origin?: string) => new Promise<number>((resolveStatus, reject) => {
      const socket = new WebSocket(`${base}${path}`, origin ? { origin } : undefined);
      socket.on("error", () => {});
      socket.on("unexpected-response", (_req, response) => {
        resolveStatus(response.statusCode!); response.destroy(); socket.terminate();
      });
      socket.on("open", () => { socket.terminate(); reject(new Error("Unexpected upgrade")); });
    });
    expect(await rejected("/ws", "https://unrelated.example")).toBe(403);
    expect(await rejected("/other")).toBe(404);
  });
});
