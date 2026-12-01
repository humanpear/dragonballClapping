import { once } from "node:events";
import { createServer } from "node:http";
import { mkdir, writeFile } from "node:fs/promises";
import { setTimeout as sleep } from "node:timers/promises";
import { expect, it, vi } from "vitest";
import { WebSocket, WebSocketServer } from "ws";
import { DistributedOnlineService } from "./distributed.js";
import { MemoryDistributedStore, type DistributedCommand, type DistributedCommit } from "./distributedStore.js";
import { RULE_VERSION } from "../../shared/protocol.js";

class CountedStore extends MemoryDistributedStore {
  counts = { enqueue: 0, read: 0, commit: 0, events: 0 };
  override async enqueue(command: DistributedCommand, requestId: string) { this.counts.enqueue++; return super.enqueue(command, requestId); }
  override async read() { this.counts.read++; return super.read(); }
  override async commit(update: DistributedCommit) { this.counts.commit++; return super.commit(update); }
  override async readEvents(after: number) { this.counts.events++; return super.readEvents(after); }
}

it("measures two independent gateways handling twenty clock probes per guest", async () => {
  const store = new CountedStore();
  const gateways: Array<{ server: ReturnType<typeof createServer>; wss: WebSocketServer; service: DistributedOnlineService }> = [];
  const sockets: WebSocket[] = [];
  const inboxes: Array<Array<Record<string, any>>> = [];
  async function wait(client: number, predicate: (message: Record<string, any>) => boolean) {
    for (let attempt = 0; attempt < 1000; attempt++) {
      const message = inboxes[client].find(predicate);
      if (message) return message;
      await sleep(1);
    }
    throw new Error("Missing cost probe response");
  }
  try {
    for (let index = 0; index < 2; index++) {
      const server = createServer();
      const wss = new WebSocketServer({ server });
      const service = new DistributedOnlineService(wss, store, { heartbeatMs: 1e9 });
      gateways.push({ server, wss, service });
      server.listen(0, "127.0.0.1"); await once(server, "listening");
      const address = server.address();
      if (!address || typeof address === "string") throw new Error("Missing listener");
      const socket = new WebSocket(`ws://127.0.0.1:${address.port}`);
      sockets.push(socket); inboxes.push([]);
      socket.on("message", data => inboxes[index].push(JSON.parse(data.toString())));
      await once(socket, "open");
      socket.send(JSON.stringify({ type: "hello", ruleVersion: RULE_VERSION }));
      await wait(index, message => message.type === "state");
    }
    await Promise.all(gateways.map(gateway => gateway.service.flush()));
    await sleep(15);
    const before = { ...store.counts };
    for (let iteration = 0; iteration < 20; iteration++) {
      const sentAt = iteration + 1;
      for (const socket of sockets) socket.send(JSON.stringify({ type: "ping", sentAt }));
      const replies = await Promise.all(sockets.map((_, index) => wait(index, message => message.type === "pong" && message.sentAt === sentAt)));
      for (const reply of replies) expect(Math.abs(reply.serverTime - Date.now())).toBeLessThan(100);
    }
    await sleep(15);
    const delta = Object.fromEntries(Object.entries(store.counts).map(([key, value]) => [key, value - before[key as keyof typeof before]]));
    const measurement = { metric: "two-gateway-40-ping-store-calls", calls: delta,
      totalCalls: Object.values(delta).reduce((sum, count) => sum + count, 0) };
    await mkdir(new URL("../../test-results/", import.meta.url), { recursive: true });
    await writeFile(new URL("../../test-results/pvp-store-calls.json", import.meta.url), JSON.stringify(measurement));
    expect(delta).toEqual({ enqueue: 0, read: 0, commit: 0, events: 0 });
    expect(inboxes.every(messages => messages.filter(message => message.type === "pong").length === 20)).toBe(true);

    // A clock probe following an unsettled command must still wait for its commit.
    const beforeBarrier = store.counts.enqueue;
    sockets[0].send(JSON.stringify({ type: "visibility", hidden: false }));
    sockets[0].send(JSON.stringify({ type: "ping", sentAt: 1001 }));
    await wait(0, message => message.type === "pong" && message.sentAt === 1001);
    expect(store.counts.enqueue - beforeBarrier).toBe(2);

    // An old Redis sample cannot keep emitting healthy clock replies during an
    // outage: advancing the monotonic cache age forces a new shared-store command.
    const originalNow = performance.now.bind(performance);
    const beforeStale = store.counts.enqueue;
    const clock = vi.spyOn(performance, "now").mockImplementation(() => originalNow() + 6000);
    try {
      sockets[0].send(JSON.stringify({ type: "ping", sentAt: 1002 }));
      const reply = await wait(0, message => message.type === "pong" && message.sentAt === 1002);
      expect(store.counts.enqueue - beforeStale).toBe(1);
      expect(Math.abs(reply.serverTime - Date.now())).toBeLessThan(100);
    } finally { clock.mockRestore(); }
  } finally {
    for (const socket of sockets) socket.terminate();
    for (const gateway of gateways) {
      gateway.service.dispose();
      await new Promise<void>(done => gateway.wss.close(() => done()));
      await new Promise<void>(done => gateway.server.close(() => done()));
    }
    await store.close();
  }
});
