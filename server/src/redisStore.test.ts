import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { createServer, type Server } from "node:http";
import { setTimeout as sleep } from "node:timers/promises";
import { Redis } from "ioredis";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { WebSocket, WebSocketServer } from "ws";
import { DistributedOnlineService } from "./distributed.js";
import { RedisStore, type Delivery, type DistributedCommit } from "./distributedStore.js";
import type { OnlineOptions, OnlineServiceState } from "./online.js";
import { RULE_VERSION, type ClientMessage, type OnlineSnapshot, type ServerMessage } from "../../shared/protocol.js";

// CI supplies an isolated Redis 8 service. No network access occurs without this opt-in.
const redisUrl = process.env.REDIS_TEST_URL;
const emptyState = (stateSeq = 0): OnlineServiceState => ({
  schema: 1, sessions: [], rooms: [], matches: [], connections: [], pairCooldown: [], stateSeq
});

async function eventually(check: () => boolean | Promise<boolean>, timeout = 5000): Promise<void> {
  const deadline = performance.now() + timeout;
  while (performance.now() < deadline) {
    if (await check()) return;
    await sleep(10);
  }
  throw new Error("Redis integration condition did not become true before its deadline");
}

class TestClient {
  readonly messages: ServerMessage[] = [];
  token = "";
  constructor(readonly socket: WebSocket) {
    socket.on("message", data => this.messages.push(JSON.parse(data.toString()) as ServerMessage));
    socket.on("error", () => {});
  }
  send(message: ClientMessage): void { this.socket.send(JSON.stringify(message)); }
  async wait(predicate: (message: ServerMessage) => boolean, after = 0, timeout = 8000): Promise<ServerMessage> {
    let found: ServerMessage | undefined;
    await eventually(() => {
      found = this.messages.slice(after).find(predicate);
      return found !== undefined;
    }, timeout);
    return found!;
  }
  get state(): OnlineSnapshot {
    let latest: OnlineSnapshot | undefined;
    for (const message of this.messages) {
      if ((message.type === "state" || message.type === "result") && (!latest || message.snapshot.stateSeq > latest.stateSeq)) {
        latest = message.snapshot;
      }
    }
    if (!latest) throw new Error("No online snapshot received");
    return latest;
  }
}

interface Gateway {
  server: Server;
  sockets: WebSocketServer;
  service: DistributedOnlineService;
  store: RedisStore;
  url: string;
}

describe.skipIf(!redisUrl)("Redis 8 distributed store integration", () => {
  let admin: Redis;
  let prefix: string;
  const stores: RedisStore[] = [];
  const gateways: Gateway[] = [];
  const clients: TestClient[] = [];

  const key = (name: string) => `{${prefix}}:${name}`;
  async function store(): Promise<RedisStore> {
    const result = await RedisStore.create(redisUrl!, { prefix });
    stores.push(result);
    return result;
  }
  async function redisTime(): Promise<number> {
    const [seconds, microseconds] = await admin.time();
    return Number(seconds) * 1000 + Math.floor(Number(microseconds) / 1000);
  }
  async function updateFor(target: RedisStore, deliveries: Delivery[] = [], stateSeq = 1): Promise<DistributedCommit> {
    const head = await target.read();
    if (!head.commands.length) throw new Error("Expected queued test commands");
    return {
      revision: head.revision, throughId: head.commands.at(-1)!.id, commandCount: head.commands.length,
      state: emptyState(stateSeq), deliveries, nextWakeAt: head.now + 1234
    };
  }
  async function startGateway(options: OnlineOptions = {}): Promise<Gateway> {
    const shared = await store();
    const server = createServer();
    const sockets = new WebSocketServer({ server, maxPayload: 4096 });
    const service = new DistributedOnlineService(sockets, shared, { resultRetryMs: 100, heartbeatMs: 1000, heartbeatTimeoutMs: 3000, ...options });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("No gateway address");
    const gateway = { server, sockets, service, store: shared, url: `ws://127.0.0.1:${address.port}/ws` };
    gateways.push(gateway);
    return gateway;
  }
  async function connect(gateway: Gateway, token?: string, matchId?: string | null): Promise<TestClient> {
    const client = new TestClient(new WebSocket(gateway.url));
    clients.push(client);
    await once(client.socket, "open");
    client.send({ type: "hello", ruleVersion: RULE_VERSION, token, matchId, lastResultSeq: 0 });
    const welcome = await client.wait(message => message.type === "welcome");
    if (welcome.type !== "welcome") throw new Error("No welcome message");
    client.token = welcome.token;
    await client.wait(message => message.type === "state");
    return client;
  }
  function parseCommandStats(info: string): Record<string, number> {
    return Object.fromEntries([...info.matchAll(/^cmdstat_([^:]+):calls=(\d+),/gm)].map(match => [match[1], Number(match[2])]));
  }
  async function measureCommands(label: string, work: () => Promise<void>) {
    // This is a dedicated CI Redis service, not the production database. Never RESETSTAT.
    // INFO includes redis.call/pcall commands inside EVAL, as verified by calibration below.
    const before = parseCommandStats(await admin.info("commandstats"));
    await work();
    const after = parseCommandStats(await admin.info("commandstats"));
    const excluded = new Set(["auth", "hello", "reset", "ping", "select", "quit", "info", "config", "command"]);
    const byCommand = Object.fromEntries(Object.entries(after)
      .filter(([command]) => !excluded.has(command.split("|")[0]))
      .map(([command, calls]) => [command, calls - (before[command] ?? 0)] as const)
      .filter(([, calls]) => calls > 0));
    const result = {
      label,
      callsIncludingLua: Object.values(byCommand).reduce((total, calls) => total + calls, 0),
      scriptCalls: (byCommand.eval ?? 0) + (byCommand.evalsha ?? 0),
      byCommand
    };
    // CI retains this compact summary in its test log; it contains no keys or credentials.
    console.info("REDIS_COMMAND_USAGE", JSON.stringify(result));
    return result;
  }

  beforeEach(async () => {
    prefix = `clapping:redis-test:${randomUUID()}`;
    admin = new Redis(redisUrl!, { lazyConnect: true, connectTimeout: 5000, maxRetriesPerRequest: 1, retryStrategy: () => null });
    admin.on("error", () => {});
    await admin.connect();
  });

  afterEach(async () => {
    // Dispose gateways before closing transports so cleanup cannot enqueue new commands.
    for (const gateway of gateways) gateway.service.dispose();
    for (const client of clients.splice(0)) client.socket.terminate();
    for (const gateway of gateways.splice(0)) {
      for (const socket of gateway.sockets.clients) socket.terminate();
      await new Promise<void>(resolve => gateway.sockets.close(() => resolve()));
      await new Promise<void>(resolve => gateway.server.close(() => resolve()));
    }
    await Promise.all(stores.splice(0).map(shared => shared.close()));
    if (!admin) return;
    try {
      if (admin.status === "ready") {
        // Delete this test's UUID namespace only; never FLUSHDB or another run's keys.
        let cursor = "0";
        const keys: string[] = [];
        do {
          const page = await admin.scan(cursor, "MATCH", `{${prefix}}:*`, "COUNT", 256);
          cursor = page[0]; keys.push(...page[1]);
        } while (cursor !== "0");
        if (keys.length) await admin.unlink(...keys);
      }
    } finally { admin.disconnect(); }
  });

  it("uses Redis TIME and admits a concurrent retried request once, even after its prefix is consumed", async () => {
    const [a, b] = await Promise.all([store(), store()]);
    const before = await redisTime();
    const command = { kind: "message" as const, connectionId: "player-a", data: "first input" };
    const ids = await Promise.all(Array.from({ length: 12 }, (_, index) => (index % 2 ? a : b).enqueue(command, "same-request")));
    const head = await b.read();
    const after = await redisTime();
    expect(new Set(ids).size).toBe(1);
    expect(head.commands).toHaveLength(1);
    expect(head.commands[0]).toMatchObject({ id: ids[0], command });
    expect(head.commands[0].at).toBeGreaterThanOrEqual(before);
    expect(head.commands[0].at).toBeLessThanOrEqual(after);
    expect(head.now).toBeGreaterThanOrEqual(head.commands[0].at);
    expect(head.now).toBeLessThanOrEqual(after);
    expect(await a.commit(await updateFor(a))).toBe(true);
    expect(await b.enqueue({ kind: "close", connectionId: "different payload" }, "same-request")).toBe(ids[0]);
    expect((await a.read()).commands).toHaveLength(0);

    // Model a server-clock correction using only this test's persisted clock floor.
    const futureFloor = after + 60_000;
    await admin.set(key("clock"), futureFloor);
    await a.enqueue({ kind: "pulse" }, "after-clock-floor");
    const monotonic = await b.read();
    expect(monotonic.commands[0].at).toBe(futureFloor);
    expect(monotonic.now).toBe(futureFloor);
    expect(monotonic.commands[0].id).toBeGreaterThan(ids[0]);
  });

  it("commits exactly one racing CAS with its output and retains commands admitted after the read", async () => {
    const [a, b] = await Promise.all([store(), store()]);
    await a.enqueue({ kind: "open", connectionId: "a" }, "open-a");
    await b.enqueue({ kind: "open", connectionId: "b" }, "open-b");
    const first = await updateFor(a, [{ kind: "message", connectionId: "a", data: "winner-a" }], 101);
    const second = { ...first, state: emptyState(202), deliveries: [{ kind: "message" as const, connectionId: "b", data: "winner-b" }] };
    const later = await b.enqueue({ kind: "pulse" }, "queued-after-read");
    const results = await Promise.all([a.commit(first), b.commit(second)]);
    expect(results.filter(Boolean)).toHaveLength(1);
    const winning = results[0] ? first : second;
    const saved = await b.read();
    expect(saved).toMatchObject({ revision: 1, state: winning.state, nextWakeAt: winning.nextWakeAt });
    expect(saved.commands.map(command => command.id)).toEqual([later]);
    expect((await a.readEvents(0)).events).toEqual([{ ...winning.deliveries[0], id: 1 }]);
    expect(await a.commit(first)).toBe(false);
    const fresh = await store();
    expect((await fresh.read()).state).toEqual(winning.state);
    expect((await fresh.readEvents(0)).events).toHaveLength(1);
  });

  it("rejects an invalid command prefix without changing revision, state, queue, or outbox", async () => {
    const a = await store();
    await a.enqueue({ kind: "pulse" }, "first");
    const update = await updateFor(a, [{ kind: "message", connectionId: "a", data: "must not deliver" }]);
    expect(await a.commit({ ...update, throughId: update.throughId + 1 })).toBe(false);
    expect(await a.commit({ ...update, commandCount: 2 })).toBe(false);
    expect(await a.commit({ ...update, commandCount: 0 })).toBe(false);
    const unchanged = await a.read();
    expect(unchanged).toMatchObject({ revision: 0, state: null, nextWakeAt: null });
    expect(unchanged.commands).toHaveLength(1);
    expect((await a.readEvents(0)).events).toHaveLength(0);
  });

  it("publishes cross-client wakeup hints for admission and commit while keeping events durable", async () => {
    const [writer, observer] = await Promise.all([store(), store()]);
    let notifications = 0;
    const unsubscribe = observer.subscribe(() => { notifications++; });
    await writer.enqueue({ kind: "pulse" }, "publish-work");
    await eventually(() => notifications > 0);
    const afterAdmission = notifications;
    expect(await writer.commit(await updateFor(writer, [{ kind: "message", connectionId: "a", data: "persisted output" }]))).toBe(true);
    await eventually(() => notifications > afterAdmission);
    unsubscribe();
    // A subscriber created after the publication still obtains the durable event.
    const late = await store();
    expect(await late.readEvents(0)).toEqual({
      events: [{ id: 1, kind: "message", connectionId: "a", data: "persisted output" }], cursor: 1, gap: false
    });
  });

  it("reads Redis Streams in ordered pages and reports the exact trimmed-outbox gap", async () => {
    const writer = await store();
    await writer.enqueue({ kind: "pulse" }, "large-outbox");
    const deliveries: Delivery[] = Array.from({ length: 4100 }, (_, index) => ({
      kind: "message", connectionId: "a", data: JSON.stringify({ seq: index + 1 })
    }));
    expect(await writer.commit(await updateFor(writer, deliveries))).toBe(true);
    expect(await admin.type(key("events"))).toBe("stream");
    expect(await admin.xlen(key("events"))).toBe(4096);
    const reader = await store();
    const first = await reader.readEvents(0);
    expect(first.gap).toBe(true);
    expect(first.events).toHaveLength(512);
    expect(first.events[0].id).toBe(5);
    expect(first.cursor).toBe(516);
    expect((await reader.readEvents(4)).gap).toBe(false);
    const seen = [...first.events];
    let cursor = first.cursor;
    for (;;) {
      const page = await reader.readEvents(cursor);
      expect(page.gap).toBe(false);
      seen.push(...page.events);
      cursor = page.cursor;
      if (!page.events.length) break;
    }
    expect(seen.map(event => event.id)).toEqual(Array.from({ length: 4096 }, (_, index) => index + 5));
    expect(seen.every(event => event.kind === "message" && JSON.parse(event.data).seq === event.id)).toBe(true);
    expect(await reader.readEvents(cursor)).toEqual({ events: [], cursor: 4100, gap: false });
  });

  it("calibrates INFO commandstats to include the Lua command and its nested Redis calls", async () => {
    const usage = await measureCommands("calibration-one-eval-seven-gets", async () => {
      await admin.eval("for i = 1, 7 do redis.call('GET', KEYS[1]) end return 1", 1, key("calibration"));
    });
    expect(usage.byCommand.eval).toBe(1);
    expect(usage.byCommand.get).toBe(7);
    expect(usage.callsIncludingLua).toBe(8);
  });

  it("measures the full admission, reduction, and durable output cycle rather than only EVAL calls", async () => {
    const writer = await store();
    const iterations = 20;
    let cursor = 0;
    const usage = await measureCommands("twenty-commits-two-deliveries-each", async () => {
      for (let index = 0; index < iterations; index++) {
        await writer.enqueue({ kind: "pulse" }, `measured-cycle-${index}`);
        const deliveries: Delivery[] = ["a", "b"].map(connectionId => ({
          kind: "message", connectionId, data: JSON.stringify({ type: "state", sequence: index + 1 })
        }));
        expect(await writer.commit(await updateFor(writer, deliveries, index + 1))).toBe(true);
        const output = await writer.readEvents(cursor);
        expect(output.gap).toBe(false);
        expect(output.events.map(({ id: _id, ...event }) => event)).toEqual(deliveries);
        cursor = output.cursor;
      }
    });
    expect(cursor).toBe(iterations * 2);
    expect(usage.scriptCalls).toBeGreaterThan(0);
    expect(usage.callsIncludingLua).toBeGreaterThan(usage.scriptCalls);
    console.info("REDIS_COMMANDS_PER_CYCLE", usage.callsIncludingLua / iterations);
  });

  it("answers forty clock pings across two gateways without any Redis commands or state commits", async () => {
    const left = await startGateway({ heartbeatMs: 1e9 }), right = await startGateway({ heartbeatMs: 1e9 });
    const a = await connect(left), b = await connect(right);
    await sleep(30); // Let the initial subscribe/admission notifications arrive before measuring.
    await Promise.all([left.service.flush(), right.service.flush()]);
    const before = await left.store.read();
    const usage = await measureCommands("forty-clock-pings-two-gateways", async () => {
      for (let index = 1; index <= 20; index++) {
        const marks = [a.messages.length, b.messages.length];
        a.send({ type: "ping", sentAt: index });
        b.send({ type: "ping", sentAt: index });
        const replies = await Promise.all([a, b].map((client, player) =>
          client.wait(message => message.type === "pong" && message.sentAt === index, marks[player])));
        for (const reply of replies) {
          expect(reply.type).toBe("pong");
          if (reply.type === "pong") expect(reply.serverTime).toBeGreaterThanOrEqual(before.now - 100);
        }
      }
    });
    const after = await right.store.read();
    expect(usage.callsIncludingLua).toBe(0);
    expect(after.revision).toBe(before.revision);
    expect(after.commands).toHaveLength(0);
    expect(after.state).toEqual(before.state);
  }, 15_000);

  it("restores a live match and unacknowledged result on a fresh gateway using independent Redis clients", async () => {
    const left = await startGateway(), right = await startGateway();
    const a = await connect(left), b = await connect(right);
    a.send({ type: "create_room" });
    await a.wait(message => message.type === "state" && message.snapshot.status === "room");
    b.send({ type: "join_room", code: a.state.roomCode! });
    await Promise.all([a, b].map(client => client.wait(message => message.type === "state" && message.snapshot.status === "ready")));
    expect(a.state.matchId).toBe(b.state.matchId);
    a.send({ type: "ready" }); b.send({ type: "ready" });
    await Promise.all([a, b].map(client => client.wait(message => message.type === "state" &&
      message.snapshot.status === "battle" && !message.snapshot.battle?.isRoundIntro && message.snapshot.battle?.beatIndex === 1)));
    const matchId = a.state.matchId!, turnId = a.state.turnId!;
    a.send({ type: "action", matchId, turnId, action: "ki" });
    await a.wait(message => message.type === "action_ack" && message.turnId === turnId && message.action === "ki");
    const duplicateMark = a.messages.length;
    a.send({ type: "action", matchId, turnId, action: "guard" });
    expect(await a.wait(message => message.type === "action_ack" && message.turnId === turnId, duplicateMark)).toMatchObject({ action: "ki" });
    b.send({ type: "action", matchId, turnId, action: "guard" });
    await b.wait(message => message.type === "action_ack" && message.turnId === turnId);
    await Promise.all([a, b].map(client => client.wait(message => message.type === "result" && message.snapshot.resultSeq === 1)));
    expect(a.state.battle).toMatchObject({ playerEnergy: 1, cpuEnergy: 0 });
    expect(b.state.battle).toMatchObject({ playerEnergy: 0, cpuEnergy: 1 });
    const originalStateSeq = a.state.stateSeq;
    a.socket.close();
    await once(a.socket, "close");
    await b.wait(message => message.type === "state" && message.snapshot.paused);
    left.service.dispose();
    await left.store.close();

    // No in-memory service or Redis connection from the old gateway is reused.
    const replacement = await startGateway();
    const restored = await connect(replacement, a.token, matchId);
    await restored.wait(message => message.type === "result" && message.snapshot.resultSeq === 1);
    await eventually(() => !restored.state.paused && !b.state.paused);
    expect(restored.token).toBe(a.token);
    expect(restored.state).toMatchObject({ matchId, resultSeq: 1, battle: { playerEnergy: 1, cpuEnergy: 0 } });
    expect(restored.state.stateSeq).toBeGreaterThan(originalStateSeq);
    restored.send({ type: "ack", matchId, resultSeq: 1 });
    // A clock pong can be answered from a gateway cache, so observe durable acknowledgement.
    await eventually(async () => (await replacement.store.read()).state?.sessions.find(value => value.token === a.token)?.ackSeq === 1);
    const session = (await replacement.store.read()).state!.sessions.find(value => value.token === a.token);
    expect(session).toMatchObject({ ackSeq: 1, pendingResults: [] });
  }, 25_000);
});
