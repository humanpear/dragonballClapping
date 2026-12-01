import { once } from "node:events";
import { setTimeout as sleep } from "node:timers/promises";
import { afterEach, describe, expect, it } from "vitest";
import { WebSocket } from "ws";
import { createServerApp, type ServerApp, type ServerOptions } from "./app.js";
import { RULE_VERSION, type ClientMessage, type OnlineSnapshot, type ServerMessage } from "../../shared/protocol.js";
import type { Action } from "../../shared/game.js";

class Client {
  messages: ServerMessage[] = [];
  token = "";
  constructor(public socket: WebSocket) {
    socket.on("message", data => this.messages.push(JSON.parse(data.toString())));
  }
  send(message: ClientMessage | object) { this.socket.send(JSON.stringify(message)); }
  async wait(predicate: (message: ServerMessage) => boolean, after = 0): Promise<ServerMessage> {
    for (let i = 0; i < 500; i++) {
      const match = this.messages.slice(after).find(predicate);
      if (match) return match;
      await sleep(5);
    }
    throw new Error(`Message not received; recent=${JSON.stringify(this.messages.slice(-3))}`);
  }
  get state(): OnlineSnapshot {
    const message = [...this.messages].reverse().find(m => m.type === "state" || m.type === "result");
    if (!message || (message.type !== "state" && message.type !== "result")) throw new Error("No snapshot");
    // Retransmitted results can be older than a more recent state.
    return this.messages.reduce((best, m) => (m.type === "state" || m.type === "result") && m.snapshot.stateSeq > best.stateSeq ? m.snapshot : best, message.snapshot);
  }
}

let app: ServerApp;
let now = 100000;
let url = "";
const clients: Client[] = [];
async function boot(options: ServerOptions = {}) {
  now = 100000;
  app = createServerApp({ staticDir: false, now: () => now, autoTick: false, heartbeatMs: 1e12, resultRetryMs: 50, ...options });
  app.httpServer.listen(0, "127.0.0.1");
  await once(app.httpServer, "listening");
  const address = app.httpServer.address();
  if (!address || typeof address === "string") throw new Error("No port");
  url = `ws://127.0.0.1:${address.port}/ws`;
}
async function connect(token?: string, lastResultSeq = 0, matchId?: string | null): Promise<Client> {
  const client = new Client(new WebSocket(url)); clients.push(client);
  await once(client.socket, "open");
  client.send({ type: "hello", ruleVersion: RULE_VERSION, token, lastResultSeq, matchId });
  const welcome = await client.wait(m => m.type === "welcome");
  if (welcome.type === "welcome") client.token = welcome.token;
  await client.wait(m => m.type === "state");
  return client;
}
async function tick(time: number) {
  now = time; app.online.tick();
  // A protocol round-trip drains previous server frames without wall-clock timing assumptions.
  await Promise.all(clients.filter(c => c.token && c.socket.readyState === WebSocket.OPEN).map(async c => {
    const mark = c.messages.length; c.send({ type: "ping", sentAt: now });
    await c.wait(m => m.type === "pong", mark);
  }));
}
async function roomPair() {
  const a = await connect(); const b = await connect();
  a.send({ type: "create_room" }); await a.wait(m => m.type === "state" && m.snapshot.status === "room");
  b.send({ type: "join_room", code: a.state.roomCode! });
  await b.wait(m => m.type === "state" && m.snapshot.status === "ready");
  await a.wait(m => m.type === "state" && m.snapshot.status === "ready");
  return [a, b] as const;
}
async function readyPair(a: Client, b: Client) {
  a.send({ type: "ready" }); b.send({ type: "ready" });
  await a.wait(m => m.type === "state" && m.snapshot.status === "battle");
  await b.wait(m => m.type === "state" && m.snapshot.status === "battle");
  await tick(a.state.deadline! + 1);
  expect(a.state.battle?.beatIndex).toBe(1);
  expect(a.state.battle?.isRoundIntro).toBe(false);
}
async function input(client: Client, action: Action) {
  const mark = client.messages.length;
  client.send({ type: "action", matchId: client.state.matchId!, turnId: client.state.turnId!, action });
  await client.wait(m => m.type === "action_ack", mark);
  await client.wait(m => m.type === "state", mark);
}
async function turn(a: Client, b: Client, left: Action, right: Action) {
  if (a.state.battle?.isRoundIntro) await tick(a.state.deadline! + 1);
  await input(a, left); await input(b, right);
  while (a.state.battle?.beatIndex !== 4) await tick(a.state.deadline! + 1);
  await tick(a.state.deadline! + 1);
}

afterEach(async () => {
  for (const client of clients.splice(0)) client.socket.terminate();
  if (app) await app.close();
});

describe("authoritative online play", () => {
  it("rejects a rule mismatch before admission and survives malformed messages", async () => {
    await boot();
    const socket = new WebSocket(url); const client = new Client(socket); clients.push(client);
    await once(socket, "open"); client.send({ type: "hello", ruleVersion: "old" });
    expect(await client.wait(m => m.type === "error")).toMatchObject({ type: "error", code: "rule_version_mismatch" });
    await client.wait(m => m.type === "error");
    const valid = await connect(); valid.socket.send("{");
    expect(await valid.wait(m => m.type === "error")).toMatchObject({ code: "invalid_message" });
    valid.send({ type: "create_room" });
    await valid.wait(m => m.type === "state" && m.snapshot.status === "room");
    expect(app.online.counts.sessions).toBe(1);
  });

  it("keeps the first input, hides the rival choice, and applies energy only at the inclusive deadline", async () => {
    await boot(); const [a, b] = await roomPair(); await readyPair(a, b);
    const deadline = a.state.inputDeadline!;
    const phaseDeadline = a.state.deadline;
    await input(a, "ki"); await input(a, "guard");
    expect(a.state.battle?.lockedPlayerAction).toBe("ki");
    expect(a.state.deadline).toBe(phaseDeadline);
    expect(a.state.battle?.playerEnergy).toBe(0);
    b.send({ type: "ping", sentAt: now }); await b.wait(m => m.type === "pong");
    expect(b.state.battle?.lockedCpuAction).toBeNull();
    now = deadline;
    await input(b, "guard");
    expect(b.state.battle?.lockedPlayerAction).toBe("guard");
    await tick(deadline + 1);
    expect(a.state.battle).toMatchObject({ beatIndex: 3, playerEnergy: 1, cpuEnergy: 0, cpuDisplayAction: "guard" });
    expect(b.state.battle).toMatchObject({ playerEnergy: 0, cpuEnergy: 1, playerDisplayAction: "guard" });
    const mark = a.messages.length;
    a.send({ type: "action", matchId: a.state.matchId!, turnId: "1:1", action: "attack" });
    expect(await a.wait(m => m.type === "action_ack", mark)).toMatchObject({ action: "ki", turnId: "1:1" });
    expect(a.state.battle?.playerEnergy).toBe(1);
  });

  it("rejects undefined actions, substitutes unaffordable actions and defaults missing input", async () => {
    await boot(); const [a, b] = await roomPair(); await readyPair(a, b);
    a.send({ type: "action", matchId: a.state.matchId, turnId: a.state.turnId, action: "cheat" });
    expect(await a.wait(m => m.type === "error")).toMatchObject({ code: "invalid_action" });
    await input(a, "kamehameha");
    expect(a.state.battle?.lockedPlayerAction).toBe("ki");
    await tick(a.state.inputDeadline! + 1);
    expect(a.state.battle).toMatchObject({ playerEnergy: 1, cpuEnergy: 1, playerDisplayAction: "ki", cpuDisplayAction: "ki" });
  });

  it("finishes three rounds with mirrored scores, expires the code, and rematches only after both agree", async () => {
    await boot(); const [a, b] = await roomPair(); const code = a.state.roomCode!;
    await readyPair(a, b);
    for (let round = 0; round < 3; round++) { await turn(a, b, "ki", "ki"); await turn(a, b, "attack", "ki"); }
    expect(a.state).toMatchObject({ status: "result", roomCode: null, battle: { matchWinner: "player", playerWins: 3, cpuWins: 0 } });
    expect(b.state.battle).toMatchObject({ matchWinner: "cpu", playerWins: 0, cpuWins: 3 });
    const c = await connect(); c.send({ type: "join_room", code });
    expect(await c.wait(m => m.type === "error")).toMatchObject({ code: "room_not_found" });
    const firstMatch = a.state.matchId;
    const accepted = a.messages.length;
    a.send({ type: "rematch", accept: true });
    await a.wait(m => m.type === "state" && m.snapshot.rematch[0] === true, accepted);
    expect(a.state.status).toBe("result"); expect(a.state.rematch).toEqual([true, null]);
    b.send({ type: "rematch", accept: true });
    await a.wait(m => m.type === "state" && m.snapshot.status === "battle" && m.snapshot.matchId !== firstMatch);
    expect(a.state.battle).toMatchObject({ playerEnergy: 0, cpuEnergy: 0, playerWins: 0, cpuWins: 0, isRoundIntro: true });
    expect(a.state.resultSeq).toBe(0);
  });

  it("retransmits unacknowledged results and resumes from a latest snapshot without duplicate energy", async () => {
    await boot(); const [a, b] = await roomPair(); await readyPair(a, b);
    await tick(a.state.inputDeadline! + 1); await tick(a.state.deadline! + 1);
    expect(a.state.resultSeq).toBe(1);
    const mark = a.messages.length; await tick(now + 60);
    expect(a.messages.slice(mark).filter(m => m.type === "result")).toHaveLength(1);
    a.send({ type: "ack", matchId: a.state.matchId!, resultSeq: 1 }); await sleep(10);
    const acked = a.messages.length; await tick(now + 60);
    expect(a.messages.slice(acked).filter(m => m.type === "result")).toHaveLength(0);
    const token = a.token, matchId = a.state.matchId;
    a.socket.close(); await once(a.socket, "close"); await sleep(10);
    const restored = await connect(token, 0, matchId);
    expect(restored.state).toMatchObject({ matchId, resultSeq: 1, battle: { playerEnergy: 1, cpuEnergy: 1 } });
  });

  it("pauses a turn for disconnect and shifts both phase and input deadlines on reconnect", async () => {
    await boot(); const [a, b] = await roomPair(); await readyPair(a, b);
    const original = a.state.inputDeadline!;
    await input(a, "ki"); b.socket.close(); await once(b.socket, "close");
    await a.wait(m => m.type === "state" && m.snapshot.paused);
    expect(a.state.paused).toBe(true);
    await tick(now + 5000);
    expect(a.state.battle?.beatIndex).toBe(1);
    const resumeMark = a.messages.length;
    const restored = await connect(b.token, 0, b.state.matchId);
    await a.wait(m => m.type === "state" && !m.snapshot.paused, resumeMark);
    expect(a.state.paused).toBe(false);
    expect(a.state.inputDeadline).toBe(original + 5000);
    expect(restored.state.battle?.lockedCpuAction).toBeNull();
    await tick(a.state.inputDeadline! + 1);
    expect(a.state.battle?.playerEnergy).toBe(1);
  });

  it("awards a forfeit after 15 seconds and a late reconnect cannot reclaim the turn", async () => {
    await boot(); const [a, b] = await roomPair(); await readyPair(a, b);
    b.socket.close(); await once(b.socket, "close");
    await a.wait(m => m.type === "state" && m.snapshot.paused);
    await tick(now + 15001);
    expect(a.state).toMatchObject({ status: "result", reason: "forfeit", battle: { matchWinner: "player", playerWins: 3 } });
    const restored = await connect(b.token, 0, b.state.matchId);
    expect(restored.state).toMatchObject({ status: "result", battle: { matchWinner: "cpu" } });
  });

  it("replaces an old connection without pausing the match or accepting its inputs", async () => {
    await boot(); const [a, b] = await roomPair(); await readyPair(a, b);
    const replacement = await connect(a.token, 0, a.state.matchId);
    await a.wait(m => m.type === "replaced");
    expect(b.state.paused).toBe(false);
    await input(replacement, "guard");
    expect(replacement.state.battle?.lockedPlayerAction).toBe("guard");
    expect(a.socket.readyState).not.toBe(WebSocket.OPEN);
  });

  it("keeps a room after Ready timeout and permits another preparation attempt", async () => {
    await boot(); const [a, b] = await roomPair(); const code = a.state.roomCode;
    a.send({ type: "ready" }); await sleep(10); await tick(a.state.deadline! + 1);
    expect(a.state).toMatchObject({ status: "room", roomCode: code, ready: [false, false], reason: "ready_timeout" });
    a.send({ type: "ready" }); b.send({ type: "ready" });
    await a.wait(m => m.type === "state" && m.snapshot.status === "battle");
    expect(b.state.status).toBe("battle");
  });

  it("returns a ready quick-match player to immediate matching and avoids repeating the failed pair", async () => {
    await boot(); const a = await connect(), b = await connect(), c = await connect();
    a.send({ type: "queue_join" }); b.send({ type: "queue_join" });
    await a.wait(m => m.type === "state" && m.snapshot.status === "ready");
    a.send({ type: "ready" }); c.send({ type: "queue_join" }); await sleep(10);
    await tick(a.state.deadline! + 1);
    expect(a.state.status).toBe("ready"); expect(c.state.status).toBe("ready");
    expect(a.state.opponentName).toBe(c.state.selfName);
    expect(b.state.status).toBe("queue");
  });

  it("removes canceled and late-background queue entries before matching", async () => {
    await boot(); const a = await connect(), b = await connect();
    a.send({ type: "queue_join" }); await sleep(10); a.send({ type: "leave" }); await sleep(10);
    b.send({ type: "queue_join" }); await sleep(10);
    expect(a.state.status).toBe("lobby"); expect(b.state.status).toBe("queue");
    b.send({ type: "visibility", hidden: true }); await sleep(10);
    now += 30001; b.send({ type: "visibility", hidden: false }); await sleep(10);
    expect(b.state).toMatchObject({ status: "lobby", reason: "queue_background" });
    a.send({ type: "queue_join" }); await sleep(10);
    expect(a.state.status).toBe("queue");
  });

  it("limits code collisions to ten attempts, expires rooms, and reuses expired codes", async () => {
    let attempts = 0;
    await boot({ roomCode: () => { attempts++; return "123456"; }, roomTtlMs: 1000 });
    const a = await connect(), b = await connect();
    a.send({ type: "create_room" }); await sleep(10); b.send({ type: "create_room" });
    expect(await b.wait(m => m.type === "error")).toMatchObject({ code: "room_unavailable" });
    expect(attempts).toBe(11);
    await tick(now + 1001); expect(a.state.status).toBe("lobby");
    b.send({ type: "create_room" }); await b.wait(m => m.type === "state" && m.snapshot.status === "room");
    expect(b.state.roomCode).toBe("123456");
  });

  it("expires only the join code during an active match and closes a waiting room on host departure", async () => {
    await boot({ roomTtlMs: 1500 }); const [a, b] = await roomPair();
    await readyPair(a, b); await tick(101501);
    expect(a.state).toMatchObject({ status: "battle", roomCode: null });
    expect(b.state.status).toBe("battle");
    const c = await connect(), d = await connect();
    c.send({ type: "create_room" }); await c.wait(m => m.type === "state" && m.snapshot.status === "room");
    const code = c.state.roomCode;
    d.send({ type: "join_room", code }); await d.wait(m => m.type === "state" && m.snapshot.status === "ready");
    c.send({ type: "leave" }); await sleep(10);
    expect(d.state).toMatchObject({ status: "lobby", reason: "room_closed" });
  });

  it("returns both players to lobby on rematch rejection or timeout", async () => {
    await boot(); const [a, b] = await roomPair(); await readyPair(a, b);
    a.send({ type: "leave" });
    await b.wait(m => m.type === "result" && m.snapshot.status === "result");
    expect(b.state.status).toBe("result");
    const mark = b.messages.length;
    b.send({ type: "rematch", accept: true });
    await b.wait(m => m.type === "state" && m.snapshot.status === "lobby", mark);
    expect(b.state.status).toBe("lobby");
    const [c, d] = await roomPair(); await readyPair(c, d);
    d.socket.close(); await once(d.socket, "close");
    await c.wait(m => m.type === "state" && m.snapshot.paused);
    await tick(now + 15001);
    await tick(c.state.deadline! + 1);
    expect(c.state).toMatchObject({ status: "lobby", reason: "rematch_timeout" });
  });

  it("removes a disconnected queue member and cleans expired guest sessions", async () => {
    await boot({ sessionTtlMs: 1000 });
    const a = await connect();
    a.send({ type: "queue_join" });
    await a.wait(m => m.type === "state" && m.snapshot.status === "queue");
    a.socket.close(); await once(a.socket, "close");
    const b = await connect(); b.send({ type: "queue_join" });
    await b.wait(m => m.type === "state" && m.snapshot.status === "queue");
    await tick(now + 1001);
    expect(b.state.status).toBe("queue");
    expect(app.online.counts.sessions).toBe(1);
  });

  it("keeps the host's code when a guest leaves preparation", async () => {
    await boot(); const [a, b] = await roomPair(); const code = a.state.roomCode;
    const mark = a.messages.length;
    b.send({ type: "leave" });
    await a.wait(m => m.type === "state" && m.snapshot.status === "room", mark);
    expect(a.state).toMatchObject({ roomCode: code, matchId: null, opponentName: "" });
    const c = await connect(); c.send({ type: "join_room", code });
    await c.wait(m => m.type === "state" && m.snapshot.status === "ready");
    expect(c.state.roomCode).toBe(code);
  });

  it("detects a silent transport, then grants the reconnect grace period", async () => {
    await boot({ heartbeatMs: 100, heartbeatTimeoutMs: 100 });
    const [a, b] = await roomPair(); await readyPair(a, b);
    // ws supports disabling its automatic protocol pong, modelling a silent network.
    (b.socket as WebSocket & { _autoPong: boolean })._autoPong = false;
    now += 101; app.online.tick();
    const mark = a.messages.length; a.send({ type: "ping", sentAt: now });
    await a.wait(m => m.type === "pong", mark);
    now += 101; app.online.tick();
    await a.wait(m => m.type === "state" && m.snapshot.paused);
    expect(a.state.reconnectDeadline).toBe(now + 15000);
  });
});
