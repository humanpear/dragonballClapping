import { createServer, type IncomingMessage, type Server as HttpServer, type ServerResponse } from "node:http";
import { createReadStream, existsSync } from "node:fs";
import { stat } from "node:fs/promises";
import { extname, resolve, sep } from "node:path";
import type { Duplex } from "node:stream";
import { WebSocketServer } from "ws";
import { OnlineService, type OnlineOptions } from "./online.js";

export interface ServerApp {
  httpServer: HttpServer;
  wsServer: WebSocketServer;
  online: OnlineService;
  close: () => Promise<void>;
}

export interface ServerOptions extends OnlineOptions {
  staticDir?: string | false;
  allowedOrigins?: string[];
}

const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8", ".json": "application/json; charset=utf-8",
  ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg",
  ".webp": "image/webp", ".avif": "image/avif", ".svg": "image/svg+xml",
  ".ico": "image/x-icon", ".mp3": "audio/mpeg", ".ogg": "audio/ogg",
  ".mp4": "video/mp4", ".woff2": "font/woff2", ".ttf": "font/ttf"
};

function json(res: ServerResponse, status: number, value: unknown): void {
  res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" });
  res.end(JSON.stringify(value));
}

async function serveStatic(req: IncomingMessage, res: ServerResponse, root: string, pathname: string): Promise<boolean> {
  if (req.method !== "GET" && req.method !== "HEAD") return false;
  let decoded: string;
  try { decoded = decodeURIComponent(pathname); } catch { return false; }
  if (decoded.includes("\0") || decoded.includes("\\")) return false;
  const path = resolve(root, `.${decoded === "/" ? "/index.html" : decoded}`);
  if (!path.startsWith(`${resolve(root)}${sep}`)) return false;
  let info;
  try { info = await stat(path); } catch { return false; }
  if (!info.isFile()) return false;
  const headers = {
    "content-type": MIME[extname(path)] ?? "application/octet-stream",
    "cache-control": path.endsWith(".html") ? "no-cache" : pathname.startsWith("/assets/") ? "public, max-age=31536000, immutable" : "public, max-age=3600",
    "accept-ranges": "bytes"
  };
  let start = 0;
  let end = info.size - 1;
  let partial = false;
  if (req.headers.range) {
    const range = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range);
    if (!range || (!range[1] && !range[2])) {
      res.writeHead(416, { "content-range": `bytes */${info.size}` }); res.end(); return true;
    }
    if (!range[1]) start = Math.max(0, info.size - Number(range[2]));
    else { start = Number(range[1]); if (range[2]) end = Math.min(Number(range[2]), end); }
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start > end || start >= info.size) {
      res.writeHead(416, { "content-range": `bytes */${info.size}` }); res.end(); return true;
    }
    partial = true;
  }
  res.writeHead(partial ? 206 : 200, {
    ...headers, "content-length": Math.max(0, end - start + 1),
    ...(partial ? { "content-range": `bytes ${start}-${end}/${info.size}` } : {})
  });
  if (req.method === "HEAD" || !info.size) { res.end(); return true; }
  const stream = createReadStream(path, { start, end });
  stream.on("error", () => res.destroy());
  res.on("close", () => stream.destroy());
  stream.pipe(res);
  return true;
}

export function createServerApp(options: ServerOptions = {}): ServerApp {
  const staticDir = options.staticDir === false ? null : options.staticDir ??
    [resolve(process.cwd(), "client/dist"), resolve(process.cwd(), "../client/dist")].find(p => existsSync(resolve(p, "index.html"))) ?? null;
  const httpServer = createServer((req, res) => {
    res.setHeader("x-content-type-options", "nosniff");
    let pathname: string;
    try { pathname = new URL(req.url ?? "/", "http://localhost").pathname; }
    catch { json(res, 400, { ok: false, message: "Bad Request" }); return; }
    if (pathname === "/health") { json(res, 200, { ok: true }); return; }
    void (async () => {
      if (staticDir && await serveStatic(req, res, staticDir, pathname)) return;
      json(res, 404, { ok: false, message: "Not Found" });
    })().catch(() => {
      if (!res.headersSent) json(res, 500, { ok: false, message: "Request failed" });
      else res.destroy();
    });
  });
  httpServer.headersTimeout = 10000;
  httpServer.requestTimeout = 15000;
  const wsServer = new WebSocketServer({ noServer: true, maxPayload: 4096, perMessageDeflate: false });
  const online = new OnlineService(wsServer, options);
  httpServer.on("upgrade", (req, socket, head) => handleWsUpgrade(wsServer, req, socket, head, options.allowedOrigins));
  const close = async (): Promise<void> => {
    online.dispose();
    for (const socket of wsServer.clients) socket.terminate();
    await Promise.all([
      new Promise<void>(resolveClose => wsServer.close(() => resolveClose())),
      new Promise<void>(resolveClose => {
        if (!httpServer.listening) { resolveClose(); return; }
        httpServer.close(() => resolveClose());
        httpServer.closeIdleConnections();
      })
    ]);
  };
  return { httpServer, wsServer, online, close };
}

export function handleWsUpgrade(
  wsServer: WebSocketServer,
  req: IncomingMessage,
  socket: Duplex,
  head: Buffer,
  allowedOrigins: string[] = [],
  paths: readonly string[] = ["/ws"]
): void {
  if (!paths.includes((req.url ?? "").split("?")[0])) {
    socket.write("HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n"); socket.destroy(); return;
  }
  const origin = req.headers.origin;
  if (origin) {
    let accepted = allowedOrigins.includes(origin);
    try {
      const parsed = new URL(origin);
      const host = new URL(`http://${req.headers.host}`).host;
      const loopback = new Set(["localhost", "127.0.0.1", "[::1]"]);
      accepted ||= ["http:", "https:"].includes(parsed.protocol) &&
        (parsed.host === host || (loopback.has(parsed.hostname) && loopback.has(new URL(`http://${host}`).hostname)));
    } catch { /* invalid origins are rejected */ }
    if (!accepted) {
      socket.write("HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n"); socket.destroy(); return;
    }
  }
  wsServer.handleUpgrade(req, socket, head, wsSocket => wsServer.emit("connection", wsSocket, req));
}
