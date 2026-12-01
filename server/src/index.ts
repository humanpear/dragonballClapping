import { createServerApp } from "./app.js";

const configuredPort = Number(process.env.PORT ?? 8787);
const port = Number.isInteger(configuredPort) && configuredPort >= 0 && configuredPort <= 65535 ? configuredPort : 8787;
const host = process.env.HOST ?? "0.0.0.0";
const app = createServerApp({
  allowedOrigins: process.env.ALLOWED_ORIGINS?.split(",").map(value => value.trim()).filter(Boolean)
});
app.httpServer.listen(port, host, () => {
  console.log(`[server] listening on http://${host}:${port}`);
});

let closing = false;
const stop = () => {
  if (closing) return;
  closing = true;
  void app.close().then(() => { process.exitCode = 0; });
};
process.once("SIGINT", stop);
process.once("SIGTERM", stop);
