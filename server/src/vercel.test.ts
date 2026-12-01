import { once } from "node:events";
import { afterEach, describe, expect, it, vi } from "vitest";
import { WebSocket } from "ws";
import { RULE_VERSION } from "../../shared/protocol.js";
import { MemoryDistributedStore } from "./distributedStore.js";
import { createVercelServer, redisNamespace } from "./vercel.js";

let app: ReturnType<typeof createVercelServer> | undefined;
afterEach(async () => { await app?.close(); app = undefined; vi.restoreAllMocks(); });

async function listen() {
  app!.httpServer.listen(0, "127.0.0.1");
  await once(app!.httpServer, "listening");
  const address = app!.httpServer.address();
  if (!address || typeof address === "string") throw new Error("No listener");
  return `127.0.0.1:${address.port}`;
}

describe("Vercel deployment boundary", () => {
  it("fails closed without a shared store instead of silently splitting PvP", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    app = createVercelServer({ VERCEL_ENV: "production" });
    const host = await listen();
    const response = await fetch(`http://${host}/health`);
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({ ok: false, code: "pvp_unavailable" });
  });

  it("keeps production state across releases and isolates branch previews", () => {
    expect(redisNamespace({ VERCEL_ENV: "production", VERCEL_URL: "old.vercel.app" }))
      .toBe(redisNamespace({ VERCEL_ENV: "production", VERCEL_URL: "new.vercel.app" }));
    expect(redisNamespace({ VERCEL_ENV: "preview", VERCEL_GIT_COMMIT_REF: "feature/a" }))
      .not.toBe(redisNamespace({ VERCEL_ENV: "preview", VERCEL_GIT_COMMIT_REF: "feature/b" }));
    expect(redisNamespace({ VERCEL_ENV: "preview", VERCEL_GIT_COMMIT_REF: "main" }))
      .not.toBe(redisNamespace({ VERCEL_ENV: "production" }));
  });

  it("serves readiness and accepts both public and rewritten WebSocket paths", async () => {
    app = createVercelServer({ REDIS_URL: "redis://test", VERCEL_GIT_COMMIT_SHA: "tested-revision" },
      async () => new MemoryDistributedStore());
    const host = await listen();
    const response = await fetch(`http://${host}/api/ws`);
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ ok: true, transport: "redis-websocket", revision: "tested-revision" });
    for (const path of ["/ws", "/api/ws"]) {
      const socket = new WebSocket(`ws://${host}${path}`, { origin: `http://${host}` });
      await once(socket, "open");
      const welcome = once(socket, "message");
      socket.send(JSON.stringify({ type: "hello", ruleVersion: RULE_VERSION }));
      expect(JSON.parse(String((await welcome)[0])).type).toBe("welcome");
      socket.terminate();
    }
    const forbidden = new WebSocket(`ws://${host}/api/ws`, { origin: "https://unrelated.example" });
    forbidden.on("error", () => undefined);
    const [, rejected] = await once(forbidden, "unexpected-response");
    expect(rejected.statusCode).toBe(403);
    rejected.destroy(); forbidden.terminate();
  });
});
