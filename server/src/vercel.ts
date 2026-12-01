import { createHash } from "node:crypto";
import { createServer } from "node:http";
import { WebSocketServer } from "ws";
import { RULE_VERSION } from "../../shared/protocol.js";
import { handleWsUpgrade } from "./app.js";
import { DistributedOnlineService } from "./distributed.js";
import { RedisStore } from "./distributedStore.js";

type Environment = Record<string, string | undefined>;
type Store = ConstructorParameters<typeof DistributedOnlineService>[1];
type StoreFactory = (url: string, options: { prefix: string }) => Promise<Store>;

/** Stable across production deployments, isolated from branch previews. */
export function redisNamespace(env: Environment): string {
  if (env.PVP_REDIS_PREFIX) return env.PVP_REDIS_PREFIX;
  const environment = env.VERCEL_ENV ?? "development";
  const branch = env.VERCEL_BRANCH_URL ?? env.VERCEL_GIT_COMMIT_REF ?? env.VERCEL_URL ?? "local";
  const suffix = environment === "production" ? "production" :
    `${environment}:${createHash("sha256").update(branch).digest("hex").slice(0, 16)}`;
  return `clapping:${RULE_VERSION}:${suffix}`;
}

/** Vercel owns listen()/the connection lifetime; Redis owns every match. */
export function createVercelServer(env: Environment = process.env, storeFactory: StoreFactory = RedisStore.create) {
  const wsServer = new WebSocketServer({ noServer: true, maxPayload: 4096, perMessageDeflate: false });
  const allowedOrigins = env.ALLOWED_ORIGINS?.split(",").map(value => value.trim()).filter(Boolean) ?? [];
  let initialization: Promise<{ store: Store; service: DistributedOnlineService }> | null = null;
  let closing = false;

  const ready = () => {
    if (closing) return Promise.reject(new Error("Server closing"));
    if (!initialization) {
      initialization = (async () => {
        const url = env.REDIS_URL ?? env.KV_URL;
        if (!url) throw new Error("REDIS_URL is required for online PvP");
        const store = await storeFactory(url, { prefix: redisNamespace(env) });
        const service = new DistributedOnlineService(wsServer, store);
        return { store, service };
      })().catch(error => {
        initialization = null;
        console.error("[PvP] Shared state unavailable. Check REDIS_URL and Redis connectivity.");
        throw error;
      });
    }
    return initialization;
  };

  const httpServer = createServer((req, res) => {
    res.setHeader("content-type", "application/json; charset=utf-8");
    res.setHeader("cache-control", "no-store");
    res.setHeader("x-content-type-options", "nosniff");
    if (req.method !== "GET" && req.method !== "HEAD") {
      res.writeHead(405, { allow: "GET, HEAD" }); res.end(); return;
    }
    void ready().then(async ({ store }) => {
      await store.ping();
      res.writeHead(200);
      res.end(req.method === "HEAD" ? undefined : JSON.stringify({
        ok: true, ruleVersion: RULE_VERSION, transport: "redis-websocket",
        revision: env.VERCEL_GIT_COMMIT_SHA ?? null
      }));
    }).catch(() => {
      res.writeHead(503);
      res.end(JSON.stringify({ ok: false, code: "pvp_unavailable" }));
    });
  });

  httpServer.on("upgrade", (req, socket, head) => {
    void ready().then(() => {
      if (!socket.destroyed) handleWsUpgrade(wsServer, req, socket, head, allowedOrigins, ["/ws", "/api/ws"]);
    }).catch(() => {
      socket.end("HTTP/1.1 503 Service Unavailable\r\nConnection: close\r\n\r\n");
    });
  });

  const close = async () => {
    closing = true;
    const initialized = await initialization?.catch(() => null);
    if (initialized) await initialized.service.close();
    for (const socket of wsServer.clients) socket.terminate();
    await new Promise<void>(resolve => wsServer.close(() => resolve()));
    if (initialized) await initialized.store.close();
    if (httpServer.listening) await new Promise<void>(resolve => httpServer.close(() => resolve()));
  };

  return { httpServer, wsServer, ready, close };
}
