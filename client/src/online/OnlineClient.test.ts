import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { OnlineClient } from "./OnlineClient";
import { createInitialBattleState } from "../game/battleState";
import { RULE_VERSION, type OnlineSnapshot } from "../../../shared/protocol";

class Socket {
  static OPEN = 1;
  static CONNECTING = 0;
  static instances: Socket[] = [];
  readyState = 0;
  sent: Record<string, unknown>[] = [];
  onopen: (() => void) | null = null;
  onclose: (() => void) | null = null;
  onerror: (() => void) | null = null;
  onmessage: ((event: { data: string }) => void) | null = null;
  constructor() { Socket.instances.push(this); }
  send(raw: string) { this.sent.push(JSON.parse(raw)); }
  close() { this.readyState = 3; this.onclose?.(); }
  open() { this.readyState = 1; this.onopen?.(); }
  receive(message: unknown) { this.onmessage?.({ data: JSON.stringify(message) }); }
  welcome() { this.open(); this.receive({ type: "welcome", token: "opaque-session-token", playerId: "p1", ruleVersion: RULE_VERSION, serverTime: Date.now() }); }
}
const clients: OnlineClient[] = [];
function client() { const c = new OnlineClient(); clients.push(c); return c; }
function snapshot(patch: Partial<OnlineSnapshot> = {}): OnlineSnapshot {
  return { status: "battle", mode: "room", roomCode: "123456", matchId: "match1", turnId: "1:1", battle: { ...createInitialBattleState(), isRoundIntro: false }, selfName: "나", opponentName: "상대", ready: [true, true], rematch: [null, null], serverTime: 0, phaseStartedAt: 0, deadline: 1000, inputDeadline: 2000, paused: false, reconnectDeadline: null, resultSeq: 0, stateSeq: 1, reason: null, ...patch };
}
beforeEach(() => { sessionStorage.clear(); Socket.instances = []; vi.useFakeTimers(); vi.setSystemTime(0); vi.stubGlobal("WebSocket", Socket); });
afterEach(() => { clients.splice(0).forEach(c => c.dispose()); vi.useRealTimers(); vi.unstubAllGlobals(); });

describe("online session recovery and ordered delivery", () => {
  it("handshakes before joining and retains the initial lobby snapshot", () => {
    const c = client(); c.begin({ type: "create_room" });
    const s = Socket.instances[0]; s.open();
    expect(s.sent[0]).toMatchObject({ type: "hello", ruleVersion: RULE_VERSION });
    expect(s.sent.some(m => m.type === "create_room")).toBe(false);
    s.receive({ type: "welcome", token: "guest", serverTime: 0 });
    expect(s.sent.some(m => m.type === "create_room")).toBe(true);
    s.receive({ type: "state", snapshot: snapshot({ status: "lobby", matchId: null, battle: null }) });
    expect(c.getSnapshot().active).toBe(true);
  });
  it("ignores duplicated and reversed results but acknowledges the latest sequence", () => {
    const c = client(); c.begin({ type: "queue_join" }); const s = Socket.instances[0]; s.welcome();
    s.receive({ type: "result", snapshot: snapshot({ resultSeq: 3, stateSeq: 10 }) });
    s.receive({ type: "result", snapshot: snapshot({ resultSeq: 2, stateSeq: 9 }) });
    s.receive({ type: "result", snapshot: snapshot({ resultSeq: 2, stateSeq: 11 }) });
    expect(c.getSnapshot().snapshot?.resultSeq).toBe(3);
    expect(s.sent.filter(m => m.type === "ack").map(m => m.resultSeq)).toEqual([3, 3, 3]);
  });
  it("resends the same action key until acknowledged, never a replacement choice", () => {
    const c = client(); c.begin({ type: "queue_join" }); const s = Socket.instances[0]; s.welcome();
    s.receive({ type: "state", snapshot: snapshot() });
    c.action("ki"); c.action("guard");
    vi.advanceTimersByTime(600);
    const actions = s.sent.filter(m => m.type === "action");
    expect(actions).toHaveLength(2); expect(actions[0]).toEqual(actions[1]);
    s.receive({ type: "action_ack", matchId: "match1", turnId: "1:1", action: "ki" });
    expect(c.getSnapshot().pendingAction).toBeNull();
    expect(c.getSnapshot().snapshot?.battle?.lockedPlayerAction).toBe("ki");
    vi.advanceTimersByTime(600);
    expect(s.sent.filter(m => m.type === "action")).toHaveLength(2);
  });
  it("avoids repeat state acknowledgements while retrying lost result acknowledgements", () => {
    const c = client(); c.begin({ type: "queue_join" }); const s = Socket.instances[0]; s.welcome();
    s.receive({ type: "state", snapshot: snapshot({ resultSeq: 1, stateSeq: 2 }) });
    s.receive({ type: "state", snapshot: snapshot({ resultSeq: 1, stateSeq: 3 }) });
    s.receive({ type: "state", snapshot: snapshot({ resultSeq: 1, stateSeq: 4 }) });
    expect(s.sent.filter(m => m.type === "ack")).toHaveLength(1);
    s.receive({ type: "result", snapshot: snapshot({ resultSeq: 1, stateSeq: 2 }) });
    s.receive({ type: "result", snapshot: snapshot({ resultSeq: 2, stateSeq: 5 }) });
    expect(s.sent.filter(m => m.type === "ack").map(m => m.resultSeq)).toEqual([1, 1, 2]);
    s.close(); vi.advanceTimersByTime(300);
    const next = Socket.instances[1]; next.welcome();
    next.receive({ type: "state", snapshot: snapshot({ resultSeq: 2, stateSeq: 6 }) });
    expect(next.sent.filter(m => m.type === "ack")).toEqual([{ type: "ack", matchId: "match1", resultSeq: 2 }]);
  });
  it("samples the clock less often without delaying input retries or dead-connection detection", () => {
    const c = client(); c.begin({ type: "queue_join" }); const s = Socket.instances[0]; s.welcome();
    expect(s.sent.filter(m => m.type === "ping")).toHaveLength(1);
    vi.advanceTimersByTime(1800);
    expect(s.sent.filter(m => m.type === "ping")).toHaveLength(1);
    vi.advanceTimersByTime(600);
    expect(s.sent.filter(m => m.type === "ping")).toHaveLength(2);
    vi.advanceTimersByTime(4200);
    expect(s.readyState).toBe(3);
    expect(c.getSnapshot().connection).toBe("reconnecting");
  });
  it("reconnects with the same token and last received result", () => {
    const c = client(); c.begin({ type: "queue_join" }); const s = Socket.instances[0]; s.welcome();
    s.receive({ type: "result", snapshot: snapshot({ resultSeq: 4 }) }); s.close();
    vi.advanceTimersByTime(300);
    const replacement = Socket.instances[1]; replacement.open();
    expect(replacement.sent[0]).toMatchObject({ type: "hello", token: "opaque-session-token", lastResultSeq: 4, matchId: "match1" });
  });
  it("does not reconnect an invalidated old session", () => {
    const c = client(); c.begin({ type: "queue_join" }); const s = Socket.instances[0]; s.welcome();
    s.receive({ type: "replaced" }); vi.advanceTimersByTime(30000);
    expect(Socket.instances).toHaveLength(1);
    expect(c.getSnapshot().connection).toBe("replaced");
  });
  it("can start again after a server-driven return to the lobby", () => {
    const c = client(); c.begin({ type: "queue_join" }); const s = Socket.instances[0]; s.welcome();
    s.receive({ type: "state", snapshot: snapshot() });
    s.receive({ type: "state", snapshot: snapshot({ status: "lobby", matchId: null, resultSeq: 0, stateSeq: 2 }) });
    expect(c.getSnapshot().active).toBe(false);
    c.begin({ type: "create_room" });
    expect(Socket.instances).toHaveLength(2);
    Socket.instances[1].welcome();
    expect(Socket.instances[1].sent.some(m => m.type === "create_room")).toBe(true);
  });
  it("returns to the lobby if a restored session has expired", () => {
    sessionStorage.setItem("clapping.online.v2", JSON.stringify({ token: "old-token", active: true, matchId: "old-match", lastResultSeq: 4 }));
    const c = client(); c.resume(); const s = Socket.instances[0]; s.welcome();
    s.receive({ type: "state", snapshot: snapshot({ status: "lobby", matchId: null, battle: null }) });
    expect(c.getSnapshot().active).toBe(false);
    expect(c.getSnapshot().snapshot?.reason).toBe("session_expired");
  });
  it("recovers a corrupted stored token with a fresh handshake", () => {
    sessionStorage.setItem("clapping.online.v2", JSON.stringify({ token: "broken", active: true }));
    const c = client(); c.resume(); const s = Socket.instances[0]; s.open();
    s.receive({ type: "error", code: "invalid_session", message: "invalid token" });
    const fresh = Socket.instances[1]; fresh.open();
    expect(fresh.sent[0].token).toBeUndefined();
    fresh.receive({ type: "welcome", token: "fresh", serverTime: 0 });
    fresh.receive({ type: "state", snapshot: snapshot({ status: "lobby", matchId: null, battle: null }) });
    expect(c.getSnapshot().active).toBe(false);
  });
  it("cancels an abandoned battle before joining again after an offline leave", () => {
    const c = client(); c.begin({ type: "queue_join" }); const old = Socket.instances[0]; old.welcome();
    old.receive({ type: "state", snapshot: snapshot() }); old.close();
    c.leave(); c.begin({ type: "create_room" });
    const next = Socket.instances[1]; next.welcome();
    expect(next.sent.filter(m => ["leave", "create_room"].includes(String(m.type)))).toEqual([{ type: "leave" }]);
    next.receive({ type: "state", snapshot: snapshot({ paused: true, stateSeq: 2 }) });
    expect(c.getSnapshot().snapshot).toBeNull();
    next.receive({ type: "state", snapshot: snapshot({ status: "lobby", matchId: null, battle: null, stateSeq: 3 }) });
    expect(next.sent.filter(m => ["leave", "create_room"].includes(String(m.type)))).toEqual([{ type: "leave" }, { type: "create_room" }]);
    next.receive({ type: "state", snapshot: snapshot({ status: "room", matchId: null, battle: null, stateSeq: 4 }) });
    expect(c.getSnapshot().active).toBe(true); expect(c.getSnapshot().snapshot?.status).toBe("room");
    expect(JSON.parse(sessionStorage.getItem("clapping.online.v2")!).pendingLeave).toBe(false);
  });
  it("persists cancellation across reload and ignores frames from the old socket", () => {
    const c = client(); c.begin({ type: "queue_join" }); const old = Socket.instances[0]; old.welcome();
    old.receive({ type: "state", snapshot: snapshot() }); c.leave();
    const restored = client(); restored.resume();
    expect(Socket.instances).toHaveLength(1);
    restored.begin({ type: "join_room", code: "654321" }); const next = Socket.instances[1]; next.welcome();
    expect(next.sent.some(m => m.type === "join_room")).toBe(false);
    old.receive({ type: "state", snapshot: snapshot({ status: "lobby", stateSeq: 50 }) });
    old.close(); vi.advanceTimersByTime(300);
    expect(Socket.instances).toHaveLength(2);
    next.receive({ type: "state", snapshot: snapshot({ status: "lobby", matchId: null, battle: null, stateSeq: 2 }) });
    expect(next.sent.filter(m => ["leave", "join_room"].includes(String(m.type)))).toEqual([{ type: "leave" }, { type: "join_room", code: "654321" }]);
    // This is the acknowledgement to leave, after an already-idle hello snapshot.
    next.receive({ type: "state", snapshot: snapshot({ status: "lobby", matchId: null, battle: null, stateSeq: 3 }) });
    next.receive({ type: "state", snapshot: snapshot({ status: "ready", matchId: "new-match", battle: null, stateSeq: 4 }) });
    expect(restored.getSnapshot().active).toBe(true);
    expect(restored.getSnapshot().snapshot?.matchId).toBe("new-match");
  });
  it("retries cancellation when the replacement connection drops before its acknowledgement", () => {
    sessionStorage.setItem("clapping.online.v2", JSON.stringify({ token: "guest", active: false, pendingLeave: true }));
    const c = client(); c.begin({ type: "queue_join" }); const first = Socket.instances[0]; first.welcome();
    first.close(); vi.advanceTimersByTime(300);
    const retry = Socket.instances[1]; retry.welcome();
    expect(retry.sent.filter(m => ["leave", "queue_join"].includes(String(m.type)))).toEqual([{ type: "leave" }]);
    retry.receive({ type: "state", snapshot: snapshot({ status: "lobby", matchId: null, battle: null }) });
    expect(retry.sent.filter(m => ["leave", "queue_join"].includes(String(m.type)))).toEqual([{ type: "leave" }, { type: "queue_join" }]);
  });
  it("finishes a cancellation after reload without reopening the abandoned battle", () => {
    sessionStorage.setItem("clapping.online.v2", JSON.stringify({ token: "guest", active: true, pendingLeave: true }));
    const c = client(); c.resume(); const s = Socket.instances[0]; s.welcome();
    s.receive({ type: "state", snapshot: snapshot() });
    expect(c.getSnapshot().snapshot).toBeNull();
    s.receive({ type: "state", snapshot: snapshot({ status: "lobby", matchId: null, battle: null, stateSeq: 2 }) });
    expect(c.getSnapshot().active).toBe(false); expect(c.getSnapshot().snapshot?.reason).toBeNull();
    expect(JSON.parse(sessionStorage.getItem("clapping.online.v2")!)).toMatchObject({ active: false, pendingLeave: false });
  });
});
