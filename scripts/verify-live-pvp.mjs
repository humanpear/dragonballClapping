import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

const require = createRequire(new URL("../server/package.json", import.meta.url));
const { WebSocket } = require("ws");
const argv = process.argv.slice(2);
const option = (name, fallback) => { const index = argv.indexOf(name); return index < 0 ? fallback : argv[index + 1]; };
const baseUrl = new URL(option("--url", "https://dragonball-clapping.vercel.app"));
const durationSeconds = Number(option("--duration-seconds", "335"));
assert(Number.isFinite(durationSeconds) && durationSeconds >= 330, "The lifetime probe must run for at least 330 seconds");
const output = resolve(option("--output", "test-results/live-pvp.json"));
const requiredRevision = option("--revision", "");
const protocol = await readFile(new URL("../shared/protocol.ts", import.meta.url), "utf8");
const ruleVersion = protocol.match(/export const RULE_VERSION = "([^"]+)"/)?.[1];
assert(ruleVersion, "Cannot identify the local rule version");
const socketUrl = new URL("/ws", baseUrl); socketUrl.protocol = baseUrl.protocol === "https:" ? "wss:" : "ws:";
const startedAt = Date.now();
const report = { url: baseUrl.origin, startedAt: new Date(startedAt).toISOString(), revision: null, ok: false, stages: [], clients: [], comparisonCount: 0 };
const clients = [];
let fatal = null;
let activePair = null;
let stopping = false;

function fail(error) { fatal ??= error instanceof Error ? error : new Error(String(error)); }
process.once("SIGINT", () => fail(new Error("Probe interrupted; cleaning up owned rooms")));
process.once("SIGTERM", () => fail(new Error("Probe terminated; cleaning up owned rooms")));
function stage(name, details = {}) {
  const event = { stage: name, elapsedMs: Date.now() - startedAt, ...details };
  report.stages.push(event);
  // Deliberately never log protocol frames, room codes, session tokens, or credentials.
  console.log(JSON.stringify(event));
}
async function until(predicate, label, timeout = 15000) {
  const end = Date.now() + timeout;
  while (!predicate()) {
    if (fatal) throw fatal;
    if (Date.now() >= end) throw new Error(`Timed out: ${label}`);
    await sleep(30);
  }
  if (fatal) throw fatal;
}

function compareSnapshots(client, state) {
  if (!activePair?.includes(client) || !state.battle || !state.matchId) return;
  const [left, right] = activePair;
  const peer = client === left ? right : left;
  const other = peer.snapshots.get(phaseKey(state));
  if (!other) return;
  const a = state.battle, b = other.battle;
  assert.equal(a.playerEnergy, b.cpuEnergy, "Mirrored player energy differs");
  assert.equal(a.cpuEnergy, b.playerEnergy, "Mirrored opponent energy differs");
  assert.equal(a.playerWins, b.cpuWins, "Mirrored player score differs");
  assert.equal(a.cpuWins, b.playerWins, "Mirrored opponent score differs");
  assert.equal(a.beatDurationMs, b.beatDurationMs, "Beat durations differ");
  assert.equal(state.deadline, other.deadline, "Server deadlines differ");
  report.comparisonCount++;
}
const phaseKey = state => [state.matchId, state.turnId, state.battle?.beatIndex, state.battle?.isRoundIntro,
  state.resultSeq, state.paused, state.phaseStartedAt, state.deadline].join(":");

class Guest {
  constructor(name) {
    this.name = name;
    this.socket = null;
    this.token = null;
    this.state = null;
    this.lastResultSeq = 0;
    this.seenStateSeq = -1;
    this.acknowledged = new Map();
    this.snapshots = new Map();
    this.sentTurns = new Set();
    this.policy = null;
    this.pingTimer = null;
    this.reconnectTimer = null;
    this.pendingRestore = null;
    this.stopped = false;
    this.connected = false;
    this.openedAt = 0;
    this.firstOpenedAt = 0;
    this.manualClose = false;
    this.stats = { name, connections: 0, naturalDisconnects: [], forcedDisconnects: [], recoveries: [], results: 0,
      actionAcks: 0, errors: [], rttMs: [], pauses: 0 };
    clients.push(this); report.clients.push(this.stats);
  }
  send(message) { if (this.socket?.readyState === WebSocket.OPEN) this.socket.send(JSON.stringify(message)); }
  async open() {
    if (this.stopped || stopping) return;
    this.connected = false;
    const previousToken = this.token;
    const ws = new WebSocket(socketUrl, { origin: baseUrl.origin, handshakeTimeout: 10000, autoPong: true });
    this.socket = ws;
    ws.on("open", () => {
      if (this.socket !== ws) return;
      this.openedAt = Date.now(); this.firstOpenedAt ||= this.openedAt;
      this.acknowledged.clear();
      this.stats.connections++;
      this.send({ type: "hello", ruleVersion, ...(this.token ? { token: this.token } : {}),
        matchId: this.state?.matchId ?? null, lastResultSeq: this.lastResultSeq });
    });
    ws.on("message", data => {
      if (this.socket !== ws || this.stopped) return;
      try {
        const message = JSON.parse(data.toString());
        if (message.type === "welcome") {
          assert.equal(message.ruleVersion, ruleVersion, "Rule version differs");
          if (previousToken) assert.equal(message.token === previousToken, true, "Guest identity was not restored");
          this.token = message.token; this.connected = true;
          clearInterval(this.pingTimer);
          this.pingTimer = setInterval(() => this.send({ type: "ping", sentAt: Date.now() }), 2000);
        } else if (message.type === "pong") {
          this.stats.rttMs.push(Date.now() - message.sentAt);
        } else if (message.type === "action_ack") {
          this.stats.actionAcks++;
        } else if (message.type === "replaced") {
          throw new Error(`${this.name}: unexpected session replacement`);
        } else if (message.type === "error") {
          this.stats.errors.push(message.code);
          // A rollover can interrupt an input after its local send. The next snapshot
          // resynchronizes it; other protocol errors are never ignored by this probe.
          if (message.code !== "input_closed") throw new Error(`${this.name}: server error ${message.code}`);
        } else if (message.type === "state" || message.type === "result") {
          const state = message.snapshot;
          if (state.matchId && state.resultSeq > 0) {
            const previous = this.acknowledged.get(state.matchId) ?? 0;
            const latest = Math.max(previous, state.resultSeq);
            this.acknowledged.set(state.matchId, latest);
            if (latest > previous || message.type === "result") this.send({ type: "ack", matchId: state.matchId, resultSeq: latest });
          }
          if (state.stateSeq <= this.seenStateSeq) return;
          if (state.matchId === this.state?.matchId && state.resultSeq < this.lastResultSeq) return;
          if (state.paused && !this.state?.paused) this.stats.pauses++;
          if (state.matchId !== this.state?.matchId) this.lastResultSeq = 0;
          this.lastResultSeq = Math.max(this.lastResultSeq, state.resultSeq);
          this.seenStateSeq = state.stateSeq;
          this.state = state;
          if (message.type === "result") this.stats.results++;
          if (this.pendingRestore && state.matchId) {
            assert.equal(state.matchId === this.pendingRestore.matchId, true, "Reconnect changed the active match");
            assert(state.resultSeq >= this.pendingRestore.resultSeq, "Reconnect lost committed results");
            this.stats.recoveries.push({ afterMs: Date.now() - this.pendingRestore.at,
              resultSeqBefore: this.pendingRestore.resultSeq, resultSeqAfter: state.resultSeq,
              sameGuest: true, sameMatch: true, cause: this.pendingRestore.cause });
            this.pendingRestore = null;
          }
          this.snapshots.set(phaseKey(state), state);
          while (this.snapshots.size > 256) this.snapshots.delete(this.snapshots.keys().next().value);
          compareSnapshots(this, state);
          this.act();
        }
      } catch (error) { fail(error); }
    });
    ws.on("error", () => { /* close and bounded reconnect own transport recovery */ });
    ws.on("close", code => {
      if (this.socket !== ws) return;
      this.connected = false;
      clearInterval(this.pingTimer);
      if (this.stopped || stopping) return;
      const cause = this.manualClose ? "explicit-reconnect-check" : "server-or-network";
      const entry = { code, connectionLifetimeMs: this.openedAt ? Date.now() - this.openedAt : 0,
        elapsedMs: Date.now() - startedAt };
      (this.manualClose ? this.stats.forcedDisconnects : this.stats.naturalDisconnects).push(entry);
      this.manualClose = false;
      if (this.state?.matchId) this.pendingRestore ??= { matchId: this.state.matchId, resultSeq: this.lastResultSeq, at: Date.now(), cause };
      stage("transport-closed", { guest: this.name, ...entry, cause });
      this.reconnectTimer = setTimeout(() => { void this.open().catch(fail); }, 200);
    });
    await until(() => this.connected && this.state !== null, `${this.name} guest handshake`, 13000);
  }
  act() {
    const state = this.state;
    if (!this.connected || !this.policy || state?.status !== "battle" || state.paused || state.battle.isRoundIntro ||
      state.battle.beatIndex > 2 || state.battle.lockedPlayerAction) return;
    const key = `${state.matchId}:${state.turnId}:${state.inputDeadline}`;
    if (this.sentTurns.has(key)) return;
    this.sentTurns.add(key);
    this.send({ type: "action", matchId: state.matchId, turnId: state.turnId, action: this.policy(state) });
  }
  async stop() {
    this.stopped = true; this.policy = null;
    clearInterval(this.pingTimer); clearTimeout(this.reconnectTimer);
    if (this.socket?.readyState === WebSocket.OPEN) {
      this.send({ type: "leave" });
      await sleep(250);
      this.socket.close(1000, "probe complete");
      await sleep(100);
    }
    if (this.socket && this.socket.readyState !== WebSocket.CLOSED) this.socket.terminate();
  }
}

async function roomPair(prefix, leftPolicy, rightPolicy) {
  const a = new Guest(`${prefix}-A`), b = new Guest(`${prefix}-B`);
  await Promise.all([a.open(), b.open()]);
  activePair = [a, b];
  a.send({ type: "create_room" });
  await until(() => a.state?.status === "room" && /^\d{6}$/.test(a.state.roomCode), "private room creation");
  b.send({ type: "join_room", code: a.state.roomCode });
  await until(() => a.state?.status === "ready" && b.state?.status === "ready", "private room join");
  assert.equal(a.state.matchId, b.state.matchId, "Guests entered different matches");
  a.policy = leftPolicy; b.policy = rightPolicy;
  a.send({ type: "ready" }); b.send({ type: "ready" });
  await until(() => a.state?.status === "battle" && b.state?.status === "battle", "both ready");
  stage(`${prefix}-room-ready`);
  return [a, b];
}

try {
  const response = await fetch(new URL("/health", baseUrl), { signal: AbortSignal.timeout(15000) });
  assert.equal(response.status, 200, "Production health is not ready");
  const health = await response.json();
  assert.equal(health.ok, true); assert.equal(health.ruleVersion, ruleVersion);
  assert.equal(health.transport, "redis-websocket");
  if (requiredRevision) assert(health.revision?.startsWith(requiredRevision), "Deployment revision is not the requested revision");
  report.revision = health.revision;
  stage("health-ready", { revision: health.revision });

  const [a, b] = await roomPair("match", state => state.battle.playerEnergy >= 1 ? "attack" : "ki", () => "ki");
  await until(() => a.state?.status === "result" && b.state?.status === "result", "three round wins", 90000);
  assert.equal(a.state.battle.playerWins, 3); assert.equal(b.state.battle.cpuWins, 3);
  assert.equal(a.state.battle.matchWinner, "player"); assert.equal(b.state.battle.matchWinner, "cpu");
  assert(report.comparisonCount >= 12, "Too few mirrored snapshots were checked");
  stage("three-round-match-complete", { mirroredSnapshots: report.comparisonCount, winnerScore: 3, loserScore: b.state.battle.playerWins });
  const oldMatch = a.state.matchId;
  a.policy = () => "guard"; b.policy = () => "guard";
  a.send({ type: "rematch", accept: true });
  await until(() => a.state?.rematch[0] === true && b.state?.rematch[1] === true, "first rematch consent");
  assert.equal(a.state.status, "result", "A single rematch consent incorrectly restarted play");
  b.send({ type: "rematch", accept: true });
  await until(() => a.state?.status === "battle" && b.state?.status === "battle" && a.state.matchId !== oldMatch, "two-sided rematch");
  assert.equal(a.state.matchId, b.state.matchId);
  assert.equal(a.state.battle.playerWins, 0); assert.equal(b.state.battle.playerWins, 0);
  await until(() => a.lastResultSeq > 0 && b.lastResultSeq > 0, "rematch first result", 12000);
  stage("two-sided-rematch-complete");
  activePair = null;
  await Promise.all([a.stop(), b.stop()]);

  const [c, d] = await roomPair("lifetime", () => "guard", () => "guard");
  const holdStartedAt = Date.now();
  const holdMatch = c.state.matchId;
  let nextProgress = holdStartedAt + 30000;
  while (Date.now() - holdStartedAt < durationSeconds * 1000) {
    if (fatal) throw fatal;
    for (const guest of [c, d]) {
      assert.equal(guest.state?.matchId, holdMatch, "Long-running room lost its match");
      assert.equal(guest.state?.status, "battle", "Long-running draw match ended unexpectedly");
      assert.equal(guest.state.battle.playerWins, 0); assert.equal(guest.state.battle.cpuWins, 0);
      if (guest.pendingRestore && Date.now() - guest.pendingRestore.at > 14500) throw new Error("Reconnect exceeded the 15-second grace period");
    }
    if (Date.now() >= nextProgress) {
      stage("lifetime-progress", { heldSeconds: Math.round((Date.now() - holdStartedAt) / 1000), resultSeq: c.lastResultSeq,
        naturalDisconnects: c.stats.naturalDisconnects.length + d.stats.naturalDisconnects.length });
      nextProgress += 30000;
    }
    await sleep(100);
  }
  await until(() => c.connected && d.connected && !c.state.paused && !d.state.paused, "runtime recovery after lifetime hold");
  const natural = c.stats.naturalDisconnects.concat(d.stats.naturalDisconnects);
  const rollover = natural.filter(event => event.connectionLifetimeMs >= 275000 && event.connectionLifetimeMs <= 325000);
  report.runtime = { heldMs: Date.now() - holdStartedAt, configuredDurationSeconds: 300, naturalDisconnects: natural.length,
    observedNearConfiguredLimit: rollover.length, runtimeRolloverObserved: rollover.length > 0 };
  stage("lifetime-hold-complete", report.runtime);

  // A platform may keep upgraded sockets beyond maxDuration. Record that observation
  // honestly and still verify durable guest/result recovery with a separate reconnect.
  const recoveryCount = c.stats.recoveries.length;
  const seqBefore = c.lastResultSeq;
  c.manualClose = true; c.socket.terminate();
  await until(() => c.stats.recoveries.length > recoveryCount && c.connected && d.connected && !c.state.paused && !d.state.paused,
    "explicit transport recovery", 14500);
  assert.equal(c.state.matchId, holdMatch); assert(c.lastResultSeq >= seqBefore);
  await until(() => c.lastResultSeq > seqBefore && d.lastResultSeq > seqBefore, "continued results after reconnect", 12000);
  stage("durable-reconnect-complete", { resultSeqBefore: seqBefore, resultSeqAfter: c.lastResultSeq,
    recoveryMs: c.stats.recoveries.at(-1).afterMs, sameGuest: true, sameMatch: true });
  report.ok = true;
} catch (error) {
  report.error = error instanceof Error ? error.message : String(error);
  console.error(JSON.stringify({ stage: "failed", error: report.error }));
  process.exitCode = 1;
} finally {
  stopping = true; activePair = null;
  await Promise.allSettled(clients.map(client => client.stop()));
  for (const client of report.clients) {
    const rtts = client.rttMs.sort((a, b) => a - b);
    client.rtt = { samples: rtts.length, minMs: rtts[0] ?? null, p50Ms: rtts[Math.floor(rtts.length * 0.5)] ?? null,
      p95Ms: rtts[Math.floor(rtts.length * 0.95)] ?? null, maxMs: rtts.at(-1) ?? null };
    delete client.rttMs;
  }
  report.finishedAt = new Date().toISOString(); report.elapsedMs = Date.now() - startedAt;
  await mkdir(dirname(output), { recursive: true });
  await writeFile(output, `${JSON.stringify(report, null, 2)}\n`, "utf8");
  console.log(JSON.stringify({ stage: "finished", ok: report.ok, elapsedMs: report.elapsedMs, output }));
}
