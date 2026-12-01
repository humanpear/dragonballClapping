import { once } from "node:events";
import { createServer, type Server } from "node:http";
import { setTimeout as sleep } from "node:timers/promises";
import { afterEach, describe, expect, it } from "vitest";
import { WebSocket, WebSocketServer } from "ws";
import { DistributedOnlineService } from "./distributed.js";
import { MemoryDistributedStore, type DistributedCommit } from "./distributedStore.js";
import type { OnlineOptions } from "./online.js";
import { RULE_VERSION, type ClientMessage, type OnlineSnapshot, type ServerMessage } from "../../shared/protocol.js";
import type { Action } from "../../shared/game.js";

class Client {
  readonly messages: ServerMessage[] = [];
  token = "";
  constructor(readonly socket: WebSocket) {
    socket.on("message", data => this.messages.push(JSON.parse(data.toString()) as ServerMessage));
  }
  send(message: ClientMessage | object): void { this.socket.send(JSON.stringify(message)); }
  async wait(predicate: (message: ServerMessage) => boolean, after = 0): Promise<ServerMessage> {
    for (let attempt = 0; attempt < 600; attempt++) {
      const message = this.messages.slice(after).find(predicate);
      if (message) return message;
      await sleep(5);
    }
    throw new Error(`Distributed message missing: ${JSON.stringify(this.messages.slice(-4))}`);
  }
  get state(): OnlineSnapshot {
    let latest: OnlineSnapshot | undefined;
    for (const message of this.messages) {
      if ((message.type === "state" || message.type === "result") && (!latest || message.snapshot.stateSeq > latest.stateSeq)) {
        latest = message.snapshot;
      }
    }
    if (!latest) throw new Error("No online snapshot");
    return latest;
  }
}

interface Instance {
  server: Server;
  sockets: WebSocketServer;
  service: DistributedOnlineService;
  url: string;
}

let now = 100_000;
let store: MemoryDistributedStore;
const instances: Instance[] = [];
const clients: Client[] = [];

async function start(options: OnlineOptions = {}): Promise<Instance> {
  const server = createServer();
  const sockets = new WebSocketServer({ server, maxPayload: 4096 });
  const service = new DistributedOnlineService(sockets, store, { heartbeatMs: 1e12, resultRetryMs: 50, ...options });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("No test listener");
  const instance = { server, sockets, service, url: `ws://127.0.0.1:${address.port}/ws` };
  instances.push(instance);
  return instance;
}

async function boot(options: OnlineOptions = {}, createStore?: () => MemoryDistributedStore): Promise<readonly [Instance, Instance]> {
  now = 100_000;
  store = createStore?.() ?? new MemoryDistributedStore({ now: () => now });
  return [await start(options), await start(options)];
}

async function connect(instance: Instance, token?: string, matchId?: string | null, lastResultSeq = 0): Promise<Client> {
  const client = new Client(new WebSocket(instance.url));
  clients.push(client);
  await once(client.socket, "open");
  client.send({ type: "hello", ruleVersion: RULE_VERSION, token, matchId, lastResultSeq });
  const welcome = await client.wait(message => message.type === "welcome");
  if (welcome.type !== "welcome") throw new Error("Expected welcome");
  client.token = welcome.token;
  await client.wait(message => message.type === "state");
  return client;
}

async function drain(): Promise<void> {
  await Promise.all(instances.map(instance => instance.service.flush()));
  await Promise.all(clients.filter(client => client.socket.readyState === WebSocket.OPEN).map(async client => {
    const mark = client.messages.length;
    client.send({ type: "ping", sentAt: now });
    await client.wait(message => message.type === "pong", mark);
  }));
}

async function tick(time: number): Promise<void> {
  now = time;
  // Both independent function instances may race to advance the same deadline.
  await Promise.all(instances.map(instance => instance.service.tick()));
  await drain();
}

async function roomPair(left: Instance, right: Instance): Promise<readonly [Client, Client]> {
  const a = await connect(left);
  const b = await connect(right);
  a.send({ type: "create_room" });
  await a.wait(message => message.type === "state" && message.snapshot.status === "room");
  b.send({ type: "join_room", code: a.state.roomCode! });
  await Promise.all([a, b].map(client => client.wait(message => message.type === "state" && message.snapshot.status === "ready")));
  expect(a.state.matchId).toBe(b.state.matchId);
  return [a, b];
}

async function ready(a: Client, b: Client): Promise<void> {
  a.send({ type: "ready" }); b.send({ type: "ready" });
  await Promise.all([a, b].map(client => client.wait(message => message.type === "state" && message.snapshot.status === "battle")));
  await tick(a.state.deadline! + 1);
  expect(a.state.battle).toMatchObject({ beatIndex: 1, isRoundIntro: false });
  expect(b.state.battle).toMatchObject({ beatIndex: 1, isRoundIntro: false });
}

async function action(client: Client, selected: Action): Promise<void> {
  const mark = client.messages.length;
  const turnId = client.state.turnId!;
  client.send({ type: "action", matchId: client.state.matchId!, turnId, action: selected });
  await client.wait(message => message.type === "action_ack" && message.turnId === turnId, mark);
  await client.wait(message => message.type === "state" && message.snapshot.turnId === turnId && message.snapshot.battle?.lockedPlayerAction !== null, mark);
}

async function turn(a: Client, b: Client, first: Action, second: Action): Promise<void> {
  if (a.state.battle?.isRoundIntro) await tick(a.state.deadline! + 1);
  await Promise.all([action(a, first), action(b, second)]);
  while (a.state.battle?.beatIndex !== 4) await tick(a.state.deadline! + 1);
  await tick(a.state.deadline! + 1);
}

afterEach(async () => {
  for (const client of clients.splice(0)) client.socket.terminate();
  for (const instance of instances.splice(0)) {
    await instance.service.close();
    for (const socket of instance.sockets.clients) socket.terminate();
    await new Promise<void>(resolve => instance.sockets.close(() => resolve()));
    await new Promise<void>(resolve => instance.server.close(() => resolve()));
  }
});

describe("PvP across independent function instances", () => {
  it("shares rooms, completes three rounds, and rematches only after both agree", async () => {
    const [left, right] = await boot();
    const [a, b] = await roomPair(left, right);
    const code = a.state.roomCode;
    await ready(a, b);
    for (let round = 0; round < 3; round++) {
      await turn(a, b, "ki", "ki");
      await turn(a, b, "attack", "ki");
    }
    expect(a.state).toMatchObject({ status: "result", roomCode: null, battle: { playerWins: 3, cpuWins: 0, matchWinner: "player" } });
    expect(b.state).toMatchObject({ status: "result", battle: { playerWins: 0, cpuWins: 3, matchWinner: "cpu" } });
    const c = await connect(right);
    c.send({ type: "join_room", code });
    expect(await c.wait(message => message.type === "error")).toMatchObject({ code: "room_not_found" });
    const originalMatch = a.state.matchId;
    const mark = a.messages.length;
    a.send({ type: "rematch", accept: true });
    await a.wait(message => message.type === "state" && message.snapshot.rematch[0] === true, mark);
    expect(a.state.status).toBe("result");
    b.send({ type: "rematch", accept: true });
    await Promise.all([a, b].map(client => client.wait(message => message.type === "state" && message.snapshot.status === "battle" && message.snapshot.matchId !== originalMatch)));
    expect(a.state.matchId).toBe(b.state.matchId);
    expect(a.state.battle).toMatchObject({ playerEnergy: 0, cpuEnergy: 0, playerWins: 0, cpuWins: 0 });
  });

  it("matches a shared quick queue and excludes a player who already canceled", async () => {
    const [left, right] = await boot();
    const a = await connect(left), b = await connect(right), c = await connect(left);
    a.send({ type: "queue_join" });
    await a.wait(message => message.type === "state" && message.snapshot.status === "queue");
    a.send({ type: "leave" });
    await a.wait(message => message.type === "state" && message.snapshot.status === "lobby", 2);
    b.send({ type: "queue_join" });
    await b.wait(message => message.type === "state" && message.snapshot.status === "queue");
    c.send({ type: "queue_join" });
    await Promise.all([b, c].map(client => client.wait(message => message.type === "state" && message.snapshot.status === "ready")));
    expect(a.state.status).toBe("lobby");
    expect(b.state.matchId).toBe(c.state.matchId);
    expect(b.state.opponentName).toBe(c.state.selfName);
    await ready(b, c);
    await turn(b, c, "ki", "guard");
    expect(b.state.battle).toMatchObject({ playerEnergy: 1, cpuEnergy: 0 });
  });

  it("commits the first input once and does not double energy or results when ticks race", async () => {
    const [left, right] = await boot();
    const [a, b] = await roomPair(left, right);
    await ready(a, b);
    await action(a, "ki");
    await action(a, "guard");
    expect(a.state.battle?.lockedPlayerAction).toBe("ki");
    expect(a.state.battle?.playerEnergy).toBe(0);
    expect(b.state.battle?.lockedCpuAction).toBeNull();
    now = a.state.inputDeadline!;
    await action(b, "guard");
    await tick(now + 1);
    expect(a.state.battle).toMatchObject({ beatIndex: 3, playerEnergy: 1, cpuEnergy: 0 });
    await tick(a.state.deadline! + 1);
    expect(a.state.resultSeq).toBe(1);
    expect(b.state.resultSeq).toBe(1);
    const seq = a.state.stateSeq;
    await Promise.all([left.service.tick(), right.service.tick(), left.service.tick(), right.service.tick()]);
    await drain();
    expect(a.state.resultSeq).toBe(1);
    expect(a.state.stateSeq).toBeGreaterThanOrEqual(seq);
    expect(a.state.battle).toMatchObject({ playerEnergy: 1, cpuEnergy: 0 });
  });

  it("replaces a session on another instance without accepting the old connection or pausing", async () => {
    const [left, right] = await boot();
    const [a, b] = await roomPair(left, right);
    await ready(a, b);
    const previousSeq = a.state.stateSeq;
    const replacement = await connect(right, a.token, a.state.matchId);
    await a.wait(message => message.type === "replaced");
    await drain();
    expect(replacement.state.stateSeq).toBeGreaterThan(previousSeq);
    expect(replacement.state.matchId).toBe(b.state.matchId);
    expect(b.state.paused).toBe(false);
    await action(replacement, "guard");
    await tick(replacement.state.inputDeadline! + 1);
    expect(replacement.state.battle).toMatchObject({ playerEnergy: 0, cpuEnergy: 1, playerDisplayAction: "guard" });
    expect(b.state.paused).toBe(false);
    expect(a.socket.readyState).not.toBe(WebSocket.OPEN);
  });

  it("restores a match on a newly started instance and preserves acknowledged input and result sequence", async () => {
    const [left, right] = await boot();
    const [a, b] = await roomPair(left, right);
    await ready(a, b);
    await action(a, "ki");
    await tick(a.state.inputDeadline! + 1);
    await tick(a.state.deadline! + 1);
    const originalMatch = a.state.matchId;
    const previousSeq = a.state.stateSeq;
    a.socket.close();
    await once(a.socket, "close");
    await b.wait(message => message.type === "state" && message.snapshot.paused);
    left.service.dispose();
    now += 5_000;
    const fresh = await start();
    const restored = await connect(fresh, a.token, originalMatch, 0);
    await drain();
    expect(restored.token).toBe(a.token);
    expect(restored.state).toMatchObject({ matchId: originalMatch, resultSeq: 1, paused: false, battle: { playerEnergy: 1, cpuEnergy: 1 } });
    expect(restored.state.stateSeq).toBeGreaterThan(previousSeq);
    expect(b.state.paused).toBe(false);
    restored.send({ type: "ack", matchId: originalMatch!, resultSeq: 1 });
    await drain();
    const mark = restored.messages.length;
    await tick(now + 60);
    expect(restored.messages.slice(mark).filter(message => message.type === "result")).toHaveLength(0);
  });

  it("checks room-code uniqueness across instances and reuses an expired code", async () => {
    let attempts = 0;
    const [left, right] = await boot({ roomCode: () => { attempts++; return "123456"; }, roomTtlMs: 1_000 });
    const a = await connect(left), b = await connect(right);
    a.send({ type: "create_room" });
    await a.wait(message => message.type === "state" && message.snapshot.status === "room");
    b.send({ type: "create_room" });
    expect(await b.wait(message => message.type === "error")).toMatchObject({ code: "room_unavailable" });
    // CAS contenders can evaluate the same command speculatively; only the
    // committed room/error response is authoritative, not callback invocations.
    expect(attempts).toBeGreaterThanOrEqual(11);
    await tick(now + 1_001);
    expect(a.state.status).toBe("lobby");
    b.send({ type: "create_room" });
    await b.wait(message => message.type === "state" && message.snapshot.status === "room");
    expect(b.state.roomCode).toBe("123456");
  });

  it("recovers a committed action when the store reply is lost before delivery", async () => {
    class LostCommitReplyStore extends MemoryDistributedStore {
      armed = false;
      replyLost = false;
      override async commit(update: DistributedCommit): Promise<boolean> {
        const committed = await super.commit(update);
        if (committed && this.armed && update.deliveries.some(delivery => delivery.kind === "message" && JSON.parse(delivery.data).type === "action_ack")) {
          this.armed = false;
          this.replyLost = true;
          throw new Error("Simulated connection loss after Redis committed the action");
        }
        return committed;
      }
    }
    const interruptedStore = new LostCommitReplyStore({ now: () => now });
    const [left, right] = await boot({}, () => interruptedStore);
    const [a, b] = await roomPair(left, right);
    await ready(a, b);
    const matchId = a.state.matchId!;
    const turnId = a.state.turnId!;
    interruptedStore.armed = true;
    a.send({ type: "action", matchId, turnId, action: "ki" });
    for (let attempt = 0; attempt < 600 && !interruptedStore.replyLost; attempt++) await sleep(5);
    expect(interruptedStore.replyLost).toBe(true);
    const recovered = await connect(await start(), a.token, matchId);
    expect(recovered.state.battle).toMatchObject({ lockedPlayerAction: "ki", playerEnergy: 0 });
    await action(recovered, "guard");
    expect(recovered.state.battle?.lockedPlayerAction).toBe("ki");
    await tick(recovered.state.inputDeadline! + 1);
    expect(recovered.state.battle).toMatchObject({ playerEnergy: 1, cpuEnergy: 1 });
    await tick(recovered.state.deadline! + 1);
    expect(recovered.state.resultSeq).toBe(1);
    expect(b.state.resultSeq).toBe(1);
  });

  it("detects an abruptly lost instance, pauses for recovery, and ignores its late close", async () => {
    const timing = { heartbeatMs: 5_000, heartbeatTimeoutMs: 1_000 };
    const [left, right] = await boot(timing);
    const [a, b] = await roomPair(left, right);
    await ready(a, b);
    const matchId = a.state.matchId;
    const oldConnection = (await store.read()).state!.sessions.find(session => session.token === a.token)!.socketId!;
    // Abrupt Function loss does not have a chance to persist a disconnect command.
    left.service.dispose();
    a.socket.terminate();
    await once(a.socket, "close");
    await tick(now + 5_001);
    await sleep(10); // Give the surviving client's real protocol pong a network turn.
    await right.service.flush();
    await tick(now + 1_001);
    await b.wait(message => message.type === "state" && message.snapshot.paused);
    const pausedState = b.state;
    expect(pausedState).toMatchObject({ matchId, paused: true, reconnectDeadline: now + 15_000 });
    now += 3_000;
    const recovered = await connect(await start(timing), a.token, matchId);
    await drain();
    expect(recovered.state).toMatchObject({ matchId, paused: false });
    expect(b.state.paused).toBe(false);
    expect(recovered.state.deadline).toBe(pausedState.deadline! + 3_000);
    await store.enqueue({ kind: "close", connectionId: oldConnection }, "late-close-from-dead-instance");
    await drain();
    expect(recovered.state.paused).toBe(false);
    expect(b.state.paused).toBe(false);
  });
});

describe("shared-store admission contract", () => {
  it("admits a retried request once, preserves server order, and does not expose mutable state", async () => {
    let clock = 20_000;
    const shared = new MemoryDistributedStore({ now: () => clock });
    const ids = await Promise.all(Array.from({ length: 8 }, () => shared.enqueue({ kind: "message", connectionId: "a", data: "first" }, "same-request")));
    expect(new Set(ids).size).toBe(1);
    clock -= 100;
    await shared.enqueue({ kind: "pulse" }, "next-request");
    const firstRead = await shared.read();
    expect(firstRead.commands).toHaveLength(2);
    expect(firstRead.commands.map(command => command.at)).toEqual([20_000, 20_000]);
    expect(firstRead.commands[1].id).toBeGreaterThan(firstRead.commands[0].id);
    firstRead.commands[0].command = { kind: "close", connectionId: "different" };
    expect((await shared.read()).commands[0].command).toEqual({ kind: "message", connectionId: "a", data: "first" });
    await shared.close();
  });
});
