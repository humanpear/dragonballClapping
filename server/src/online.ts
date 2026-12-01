import { randomBytes, randomInt } from "node:crypto";
import { WebSocket, type RawData } from "ws";
import {
  ACTIONS,
  advanceBattleState,
  confirmActionByEnergy,
  createInitialBattleState,
  getRoundSlots,
  ROUND_INTRO_DURATION_MS,
  type Action,
  type BattleState
} from "../../shared/game.js";
import {
  RULE_VERSION,
  type OnlineMode,
  type OnlineSnapshot,
  type OnlineStatus,
  type ServerMessage
} from "../../shared/protocol.js";

/** The domain can use a real socket or a persisted connection's transport proxy. */
export interface OnlineSocket {
  readyState: number;
  bufferedAmount: number;
  send(data: string): void;
  close(code?: number, reason?: string): void;
  terminate(): void;
  ping(): void;
  on(event: string, listener: (...args: any[]) => void): unknown;
}

export interface OnlineSocketServer {
  on(event: "connection", listener: (socket: OnlineSocket) => void): unknown;
  on(event: "close", listener: () => void): unknown;
}

export interface OnlineOptions {
  now?: () => number;
  roomCode?: () => string;
  autoTick?: boolean;
  tickMs?: number;
  readyMs?: number;
  reconnectMs?: number;
  rematchMs?: number;
  roomTtlMs?: number;
  backgroundMs?: number;
  resultRetryMs?: number;
  heartbeatMs?: number;
  heartbeatTimeoutMs?: number;
  sessionTtlMs?: number;
  maxSessions?: number;
}

interface Session {
  token: string;
  id: string;
  name: string;
  socket: OnlineSocket | null;
  status: OnlineStatus;
  mode: OnlineMode | null;
  roomCode: string | null;
  matchId: string | null;
  hiddenAt: number | null;
  eligibleAt: number;
  lastSeen: number;
  reason: string | null;
  ackSeq: number;
  pendingResults: Map<number, OnlineSnapshot>;
  lastResultSent: number;
}

interface Room {
  code: string;
  host: string;
  guest: string | null;
  expiresAt: number;
  matchId: string | null;
}

interface Match {
  id: string;
  players: [string, string];
  mode: OnlineMode;
  roomCode: string | null;
  stage: "room" | "ready" | "battle" | "result";
  battle: BattleState;
  ready: [boolean, boolean];
  rematch: [boolean | null, boolean | null];
  phaseStartedAt: number;
  deadline: number | null;
  inputDeadline: number | null;
  pausedAt: number | null;
  disconnected: Map<string, number>;
  inputs: Map<string, [Action | null, Action | null]>;
  resultSeq: number;
  reason: string | null;
}

interface Connection {
  session: Session | null;
  openedAt: number;
  pingAt: number;
  awaitingPong: boolean;
  windowAt: number;
  messages: number;
}

export interface OnlineServiceState {
  schema: 1;
  sessions: Array<Omit<Session, "socket" | "pendingResults"> & { socketId: string | null; pendingResults: Array<[number, OnlineSnapshot]> }>;
  rooms: Room[];
  matches: Array<Omit<Match, "disconnected" | "inputs"> & { disconnected: Array<[string, number]>; inputs: Array<[string, [Action | null, Action | null]]> }>;
  connections: Array<Omit<Connection, "session"> & { socketId: string; sessionToken: string | null }>;
  pairCooldown: Array<[string, number]>;
  stateSeq: number;
}

const id = () => randomBytes(18).toString("hex");
const actionSet = new Set<string>(ACTIONS);
const validInt = (value: unknown): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
const invertWinner = <T extends "player" | "cpu" | "draw" | null>(winner: T): T =>
  (winner === "player" ? "cpu" : winner === "cpu" ? "player" : winner) as T;

/** In-memory authoritative room/match service. A single process owns every match. */
export class OnlineService {
  private sessions = new Map<string, Session>();
  private rooms = new Map<string, Room>();
  private matches = new Map<string, Match>();
  private connections = new Map<OnlineSocket, Connection>();
  private pairCooldown = new Map<string, number>();
  private timer: ReturnType<typeof setInterval> | null = null;
  private stateSeq = 0;
  private disposed = false;
  private readonly now: () => number;
  private readonly options: Required<Omit<OnlineOptions, "now">>;

  constructor(private readonly wsServer: OnlineSocketServer, options: OnlineOptions = {}) {
    const epoch = Date.now();
    const monotonicStart = performance.now();
    // Keep an epoch-shaped clock for clients without letting OS time adjustments move deadlines.
    this.now = options.now ?? (() => epoch + performance.now() - monotonicStart);
    this.options = {
      roomCode: options.roomCode ?? (() => String(randomInt(100000, 1000000))),
      autoTick: options.autoTick ?? true,
      tickMs: options.tickMs ?? 25,
      readyMs: options.readyMs ?? 10000,
      reconnectMs: options.reconnectMs ?? 15000,
      rematchMs: options.rematchMs ?? 10000,
      roomTtlMs: options.roomTtlMs ?? 600000,
      backgroundMs: options.backgroundMs ?? 30000,
      resultRetryMs: options.resultRetryMs ?? 750,
      heartbeatMs: options.heartbeatMs ?? 5000,
      heartbeatTimeoutMs: options.heartbeatTimeoutMs ?? 6000,
      sessionTtlMs: options.sessionTtlMs ?? 1200000,
      maxSessions: options.maxSessions ?? 2000
    };
    wsServer.on("connection", (socket) => this.connect(socket));
    wsServer.on("close", () => this.dispose());
    if (this.options.autoTick) {
      this.timer = setInterval(() => this.tick(), this.options.tickMs);
      this.timer.unref();
    }
  }

  dispose(): void {
    this.disposed = true;
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  /** Serializable domain state; transports are referenced only by their connection epoch. */
  exportState(socketId: (socket: OnlineSocket) => string): OnlineServiceState {
    return {
      schema: 1,
      sessions: [...this.sessions.values()].map(({ socket, pendingResults, ...session }) => ({
        ...session, socketId: socket ? socketId(socket) : null, pendingResults: [...pendingResults]
      })),
      rooms: [...this.rooms.values()],
      matches: [...this.matches.values()].map(({ disconnected, inputs, ...match }) => ({
        ...match, disconnected: [...disconnected], inputs: [...inputs]
      })),
      connections: [...this.connections].map(([socket, { session, ...connection }]) => ({
        ...connection, socketId: socketId(socket), sessionToken: session?.token ?? null
      })),
      pairCooldown: [...this.pairCooldown], stateSeq: this.stateSeq
    };
  }

  /** Called on a fresh reducer before processing the next globally ordered commands. */
  restoreState(state: OnlineServiceState, socketForId: (id: string) => OnlineSocket): void {
    if (state.schema !== 1) throw new Error("Unsupported online state schema");
    this.sessions = new Map(state.sessions.map(({ socketId, pendingResults, ...session }) => [session.token, {
      ...session, socket: socketId ? socketForId(socketId) : null, pendingResults: new Map(pendingResults)
    }]));
    this.rooms = new Map(state.rooms.map(room => [room.code, room]));
    this.matches = new Map(state.matches.map(({ disconnected, inputs, ...match }) => [match.id, {
      ...match, disconnected: new Map(disconnected), inputs: new Map(inputs)
    }]));
    this.pairCooldown = new Map(state.pairCooldown);
    this.stateSeq = state.stateSeq;
    for (const { socketId, sessionToken, ...saved } of state.connections) {
      const socket = socketForId(socketId);
      this.connect(socket);
      Object.assign(this.connections.get(socket)!, saved, { session: sessionToken ? this.sessions.get(sessionToken) ?? null : null });
    }
  }

  resyncConnection(socket: OnlineSocket): void {
    const session = this.connections.get(socket)?.session;
    if (session?.socket === socket) this.push(session);
  }

  /** No polling: wake only for an actual game, delivery, lease, or cleanup deadline. */
  nextWakeAt(): number | null {
    const now = this.now();
    const times: number[] = [];
    for (const room of this.rooms.values()) times.push(room.expiresAt + 1);
    for (const match of this.matches.values()) {
      if (match.pausedAt !== null) times.push(...[...match.disconnected.values()].map(at => at + 1));
      else if (match.deadline !== null) times.push(match.deadline + 1);
    }
    for (const session of this.sessions.values()) {
      if (session.socket && session.pendingResults.size) times.push(session.lastResultSent + this.options.resultRetryMs);
      if (!session.socket && !session.matchId) times.push(session.lastSeen + this.options.sessionTtlMs + 1);
      if (session.status === "queue") {
        if (session.hiddenAt !== null) times.push(session.hiddenAt + this.options.backgroundMs + 1);
        if (session.eligibleAt > now) times.push(session.eligibleAt);
      }
    }
    for (const until of this.pairCooldown.values()) if (until >= now) times.push(until + 1);
    for (const connection of this.connections.values()) {
      if (!connection.session) times.push(connection.openedAt + 10001);
      times.push(connection.pingAt + (connection.awaitingPong ? this.options.heartbeatTimeoutMs + 1 : this.options.heartbeatMs));
    }
    return times.length ? Math.max(now, Math.min(...times)) : null;
  }

  get counts() {
    return { sessions: this.sessions.size, rooms: this.rooms.size, matches: this.matches.size };
  }

  private send(socket: OnlineSocket | null, message: ServerMessage): void {
    if (!socket || socket.readyState !== WebSocket.OPEN) return;
    if (socket.bufferedAmount > 1024 * 1024) {
      socket.terminate();
      return;
    }
    socket.send(JSON.stringify(message));
  }

  private error(socket: OnlineSocket, code: string, message: string): void {
    this.send(socket, { type: "error", code, message });
  }

  private connect(socket: OnlineSocket): void {
    if (this.connections.size >= this.options.maxSessions + 32) {
      socket.close(1013, "server busy");
      return;
    }
    const now = this.now();
    const connection: Connection = {
      session: null, openedAt: now, pingAt: now, awaitingPong: false,
      windowAt: now, messages: 0
    };
    this.connections.set(socket, connection);
    socket.on("message", (data) => this.receive(socket, connection, data));
    socket.on("pong", () => { connection.awaitingPong = false; });
    socket.on("error", () => { /* close owns recovery; malformed packets never escape */ });
    socket.on("close", () => this.disconnect(socket, connection));
  }

  private receive(socket: OnlineSocket, connection: Connection, data: RawData): void {
    if (this.disposed) return;
    const now = this.now();
    if (now - connection.windowAt >= 1000) {
      connection.windowAt = now;
      connection.messages = 0;
    }
    if (++connection.messages > 80) {
      this.error(socket, "rate_limit", "잠시 후 다시 연결해 주세요.");
      socket.close(1008, "rate limit");
      return;
    }
    let message: Record<string, unknown>;
    try {
      const value: unknown = JSON.parse(data.toString());
      if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error();
      message = value as Record<string, unknown>;
    } catch {
      this.error(socket, "invalid_message", "요청 형식이 올바르지 않습니다.");
      return;
    }
    if (message.type === "hello") {
      this.hello(socket, connection, message, now);
      return;
    }
    const session = connection.session;
    if (!session || session.socket !== socket) {
      this.error(socket, "session_required", "다시 연결해 주세요.");
      return;
    }
    session.lastSeen = now;
    this.expireRooms(now);
    const match = session.matchId ? this.matches.get(session.matchId) : undefined;
    if (match) this.advanceMatch(match, now);

    switch (message.type) {
      case "ping":
        if (typeof message.sentAt === "number" && Number.isFinite(message.sentAt)) {
          this.send(socket, { type: "pong", sentAt: message.sentAt, serverTime: now });
        } else this.error(socket, "invalid_message", "요청 형식이 올바르지 않습니다.");
        return;
      case "create_room": this.createRoom(session, now); return;
      case "join_room":
        if (typeof message.code !== "string" || !/^\d{6}$/.test(message.code)) {
          this.error(socket, "invalid_code", "방 번호 6자리를 입력해 주세요.");
        } else this.joinRoom(session, message.code, now);
        return;
      case "queue_join": this.joinQueue(session, now); return;
      case "ready": this.ready(session, now); return;
      case "leave": this.leave(session, now); return;
      case "action": this.action(session, message, now); return;
      case "ack": this.ack(session, message); return;
      case "rematch":
        if (typeof message.accept !== "boolean") this.error(socket, "invalid_message", "요청 형식이 올바르지 않습니다.");
        else this.rematch(session, message.accept, now);
        return;
      case "visibility":
        if (typeof message.hidden !== "boolean") {
          this.error(socket, "invalid_message", "요청 형식이 올바르지 않습니다.");
          return;
        }
        // Expire a hidden queue entry before a late visibility-return can revive it.
        if (session.status === "queue" && session.hiddenAt !== null && now - session.hiddenAt > this.options.backgroundMs) {
          this.toLobby(session, "queue_background");
          this.push(session);
        }
        if (message.hidden) session.hiddenAt ??= now;
        else session.hiddenAt = null;
        return;
      default: this.error(socket, "invalid_message", "알 수 없는 요청입니다.");
    }
  }

  private hello(socket: OnlineSocket, connection: Connection, message: Record<string, unknown>, now: number): void {
    if (connection.session) {
      this.error(socket, "already_connected", "이미 연결되어 있습니다.");
      return;
    }
    if (message.ruleVersion !== RULE_VERSION) {
      this.error(socket, "rule_version_mismatch", "새 버전이 있어요. 새로고침해 주세요.");
      socket.close(1008, "rule version");
      return;
    }
    if (message.token !== undefined && (typeof message.token !== "string" || !/^[a-f0-9]{64}$/.test(message.token))) {
      this.error(socket, "invalid_session", "세션을 확인할 수 없습니다. 새로고침해 주세요.");
      socket.close(1008, "invalid session");
      return;
    }
    // Expire grace periods before a late reconnect can claim its old match.
    this.tick();
    let session = typeof message.token === "string" ? this.sessions.get(message.token) : undefined;
    if (!session) {
      if (this.sessions.size >= this.options.maxSessions) {
        this.error(socket, "server_busy", "접속이 많아요. 잠시 후 다시 시도해 주세요.");
        socket.close(1013, "server busy");
        return;
      }
      const token = randomBytes(32).toString("hex");
      const playerId = id();
      session = {
        token, id: playerId, name: `도전자 ${playerId.slice(0, 4).toUpperCase()}`,
        socket: null, status: "lobby", mode: null, roomCode: null, matchId: null,
        hiddenAt: null, eligibleAt: now, lastSeen: now, reason: null,
        ackSeq: 0, pendingResults: new Map(), lastResultSent: now
      };
      this.sessions.set(token, session);
    }
    const oldSocket = session.socket;
    session.socket = socket;
    session.lastSeen = now;
    session.hiddenAt = null;
    connection.session = session;
    if (oldSocket && oldSocket !== socket) {
      this.send(oldSocket, { type: "replaced" });
      oldSocket.close(4001, "session replaced");
    }
    const match = session.matchId ? this.matches.get(session.matchId) : undefined;
    if (match && message.matchId === match.id && validInt(message.lastResultSeq) && message.lastResultSeq <= match.resultSeq) {
      this.ackThrough(session, message.lastResultSeq);
    }
    this.send(socket, { type: "welcome", token: session.token, playerId: session.id, ruleVersion: RULE_VERSION, serverTime: now });
    if (match?.stage === "battle" && match.disconnected.delete(session.token)) {
      if (!match.disconnected.size && match.pausedAt !== null) {
        const pausedFor = now - match.pausedAt;
        match.phaseStartedAt += pausedFor;
        if (match.deadline !== null) match.deadline += pausedFor;
        if (match.inputDeadline !== null) match.inputDeadline += pausedFor;
        match.pausedAt = null;
        match.reason = "session_resumed";
      }
      this.broadcast(match);
    } else this.push(session);
    if (match && session.ackSeq < match.resultSeq) this.push(session, "result");
  }

  private disconnect(socket: OnlineSocket, connection: Connection): void {
    this.connections.delete(socket);
    const session = connection.session;
    if (!session || session.socket !== socket) return;
    session.socket = null;
    session.lastSeen = this.now();
    if (this.disposed) return;
    const now = this.now();
    const match = session.matchId ? this.matches.get(session.matchId) : undefined;
    if (match?.stage === "battle") {
      this.advanceMatch(match, now);
      if (match.stage === "battle") {
        match.pausedAt ??= now;
        match.disconnected.set(session.token, now + this.options.reconnectMs);
        match.reason = "reconnecting";
        this.broadcast(match);
        return;
      }
    }
    this.leave(session, now, true);
  }

  private idle(session: Session): boolean {
    if (session.status === "lobby") return true;
    if (session.socket) this.error(session.socket, "busy", "현재 대기를 먼저 나가 주세요.");
    return false;
  }

  private createRoom(session: Session, now: number): void {
    if (!this.idle(session)) return;
    let code: string | null = null;
    for (let attempt = 0; attempt < 10; attempt++) {
      const next = this.options.roomCode();
      if (/^\d{6}$/.test(next) && !this.rooms.has(next)) { code = next; break; }
    }
    if (!code) {
      this.error(session.socket!, "room_unavailable", "방을 만들지 못했어요. 다시 시도해 주세요.");
      return;
    }
    this.rooms.set(code, { code, host: session.token, guest: null, expiresAt: now + this.options.roomTtlMs, matchId: null });
    session.status = "room";
    session.mode = "room";
    session.roomCode = code;
    session.reason = null;
    this.push(session);
  }

  private joinRoom(session: Session, code: string, now: number): void {
    if (!this.idle(session)) return;
    const room = this.rooms.get(code);
    const host = room ? this.sessions.get(room.host) : undefined;
    if (!room || !host?.socket || now > room.expiresAt) {
      this.error(session.socket!, "room_not_found", "방이 없거나 만료되었어요.");
      return;
    }
    if (room.guest || room.matchId) {
      this.error(session.socket!, "room_full", "이미 두 명이 있는 방이에요.");
      return;
    }
    room.guest = session.token;
    session.roomCode = code;
    this.newMatch([host, session], "room", code, now);
  }

  private joinQueue(session: Session, now: number): void {
    if (session.status === "queue") { this.push(session); return; }
    if (!this.idle(session)) return;
    if (session.hiddenAt !== null && now - session.hiddenAt > this.options.backgroundMs) {
      this.error(session.socket!, "queue_background", "화면으로 돌아와 다시 시작해 주세요.");
      return;
    }
    session.status = "queue";
    session.mode = "quick";
    session.reason = null;
    session.eligibleAt = now;
    this.push(session);
    this.pairQueue(now);
  }

  private pairKey(a: string, b: string): string { return [a, b].sort().join(":"); }

  private queueValid(session: Session, now: number): boolean {
    return session.status === "queue" && session.socket?.readyState === WebSocket.OPEN &&
      (session.hiddenAt === null || now - session.hiddenAt <= this.options.backgroundMs);
  }

  private pairQueue(now: number): void {
    const queue = [...this.sessions.values()].filter(s => this.queueValid(s, now) && s.eligibleAt <= now);
    for (let i = 0; i < queue.length; i++) {
      const first = queue[i];
      if (!this.queueValid(first, now)) continue;
      const other = queue.slice(i + 1).find(s => this.queueValid(s, now) &&
        (this.pairCooldown.get(this.pairKey(first.token, s.token)) ?? 0) <= now);
      if (other && this.queueValid(first, now) && this.queueValid(other, now)) {
        this.newMatch([first, other], "quick", null, now);
      }
    }
  }

  private newMatch(players: [Session, Session], mode: OnlineMode, roomCode: string | null, now: number, rematch = false): Match {
    const match: Match = {
      id: id(), players: players.map(s => s.token) as [string, string], mode, roomCode,
      stage: "ready", battle: createInitialBattleState(), ready: [false, false], rematch: [null, null],
      phaseStartedAt: now, deadline: now + this.options.readyMs, inputDeadline: null,
      pausedAt: null, disconnected: new Map(), inputs: new Map(), resultSeq: 0, reason: null
    };
    this.matches.set(match.id, match);
    if (roomCode) { const room = this.rooms.get(roomCode); if (room) room.matchId = match.id; }
    for (const session of players) {
      session.status = "ready";
      session.mode = mode;
      session.matchId = match.id;
      session.roomCode = roomCode;
      session.reason = null;
      session.ackSeq = 0;
      session.pendingResults.clear();
    }
    if (rematch) { match.ready = [true, true]; this.startBattle(match, now); }
    else this.broadcast(match);
    return match;
  }

  private ready(session: Session, now: number): void {
    const match = session.matchId ? this.matches.get(session.matchId) : undefined;
    if (match?.stage === "battle") { this.push(session); return; }
    if (!match || !["room", "ready"].includes(match.stage)) {
      this.error(session.socket!, "not_ready", "상대가 들어오면 준비할 수 있어요.");
      return;
    }
    const seat = match.players.indexOf(session.token);
    if (seat < 0) return;
    if (match.stage === "room") {
      match.stage = "ready";
      match.phaseStartedAt = now;
      match.deadline = now + this.options.readyMs;
      match.ready = [false, false];
      for (const player of this.matchSessions(match)) player.status = "ready";
    }
    match.reason = null;
    match.ready[seat] = true;
    if (match.ready.every(Boolean)) this.startBattle(match, now);
    else this.broadcast(match);
  }

  private startBattle(match: Match, now: number): void {
    match.stage = "battle";
    match.battle = createInitialBattleState();
    match.phaseStartedAt = now;
    match.deadline = now + ROUND_INTRO_DURATION_MS;
    match.inputDeadline = null;
    match.reason = null;
    for (const session of this.matchSessions(match)) session.status = "battle";
    this.broadcast(match);
  }

  private turnId(match: Match): string { return `${match.battle.roundNumber}:${match.battle.turnNumber}`; }

  private action(session: Session, message: Record<string, unknown>, now: number): void {
    const match = session.matchId ? this.matches.get(session.matchId) : undefined;
    if (typeof message.action !== "string" || !actionSet.has(message.action) ||
        typeof message.matchId !== "string" || typeof message.turnId !== "string") {
      this.error(session.socket!, "invalid_action", "선택할 수 없는 행동입니다.");
      return;
    }
    if (!match || message.matchId !== match.id) {
      this.error(session.socket!, "stale_match", "이미 끝난 대전이에요.");
      return;
    }
    const seat = match.players.indexOf(session.token);
    const recorded = match.inputs.get(message.turnId)?.[seat];
    if (recorded) {
      this.send(session.socket, { type: "action_ack", matchId: match.id, turnId: message.turnId, action: recorded });
      this.push(session);
      return;
    }
    if (match.stage !== "battle" || match.pausedAt !== null || match.battle.isRoundIntro ||
      match.battle.beatIndex > 2 || message.turnId !== this.turnId(match) ||
      match.inputDeadline === null || now > match.inputDeadline) {
      this.error(session.socket!, "input_closed", "이번 선택 시간은 끝났어요.");
      this.push(session);
      return;
    }
    const energy = seat === 0 ? match.battle.playerEnergy : match.battle.cpuEnergy;
    const action = confirmActionByEnergy(message.action as Action, energy);
    const inputs = match.inputs.get(message.turnId) ?? [null, null];
    inputs[seat] = action;
    match.inputs.set(message.turnId, inputs);
    if (seat === 0) match.battle.lockedPlayerAction = action;
    else match.battle.lockedCpuAction = action;
    this.send(session.socket, { type: "action_ack", matchId: match.id, turnId: message.turnId, action });
    // An input does not change phaseStartedAt/deadline or reveal a rival's action.
    this.push(session);
  }

  private ack(session: Session, message: Record<string, unknown>): void {
    const match = session.matchId ? this.matches.get(session.matchId) : undefined;
    if (!match || message.matchId !== match.id || !validInt(message.resultSeq) || message.resultSeq > match.resultSeq) return;
    this.ackThrough(session, message.resultSeq);
  }

  private ackThrough(session: Session, seq: number): void {
    session.ackSeq = Math.max(session.ackSeq, seq);
    for (const key of session.pendingResults.keys()) if (key <= session.ackSeq) session.pendingResults.delete(key);
  }

  private rematch(session: Session, accept: boolean, now: number): void {
    const match = session.matchId ? this.matches.get(session.matchId) : undefined;
    if (!match || match.stage !== "result") return;
    const players = this.matchSessions(match);
    if (!accept || players.length !== 2 || players.some(s => s.matchId !== match.id || !s.socket)) {
      this.releaseMatch(match, "rematch_declined");
      return;
    }
    match.rematch[match.players.indexOf(session.token)] = true;
    if (match.rematch.every(Boolean)) {
      this.matches.delete(match.id);
      this.newMatch(players as [Session, Session], match.mode, null, now, true);
    } else this.broadcast(match);
  }

  private leave(session: Session, now: number, disconnected = false): void {
    const match = session.matchId ? this.matches.get(session.matchId) : undefined;
    const room = session.roomCode ? this.rooms.get(session.roomCode) : undefined;
    if (match?.stage === "battle") {
      this.finishMatch(match, match.players[0] === session.token ? 1 : 0, now, "opponent_left");
      this.toLobby(session, disconnected ? "disconnected" : null);
      this.push(session);
      return;
    }
    if (match?.stage === "result") {
      this.releaseMatch(match, "rematch_declined");
      return;
    }
    if (match) {
      this.matches.delete(match.id);
      if (match.mode === "quick") {
        for (const other of this.matchSessions(match)) {
          if (other.token === session.token) continue;
          this.toLobby(other, "opponent_left");
          if (other.socket) { other.status = "queue"; other.mode = "quick"; other.eligibleAt = now; }
          this.push(other);
        }
      } else if (room && room.host !== session.token) {
        room.guest = null;
        room.matchId = null;
        const host = this.sessions.get(room.host);
        if (host) { host.matchId = null; host.status = "room"; host.reason = "opponent_left"; this.push(host); }
      }
    }
    if (room?.host === session.token) {
      this.rooms.delete(room.code);
      if (room.guest) {
        const guest = this.sessions.get(room.guest);
        if (guest) { this.toLobby(guest, "room_closed"); this.push(guest); }
      }
    }
    this.toLobby(session, disconnected ? "disconnected" : null);
    this.push(session);
    this.pairQueue(now);
  }

  private toLobby(session: Session, reason: string | null): void {
    session.status = "lobby";
    session.mode = null;
    session.roomCode = null;
    session.matchId = null;
    session.reason = reason;
    session.ackSeq = 0;
    session.pendingResults.clear();
  }

  private releaseMatch(match: Match, reason: string): void {
    this.matches.delete(match.id);
    if (match.roomCode) this.rooms.delete(match.roomCode);
    for (const session of this.matchSessions(match)) {
      if (session.matchId !== match.id) continue;
      this.toLobby(session, reason);
      this.push(session);
    }
  }

  private matchSessions(match: Match): Session[] {
    return match.players.map(token => this.sessions.get(token)).filter((s): s is Session => Boolean(s));
  }

  private expireRooms(now: number): void {
    for (const room of this.rooms.values()) {
      if (now <= room.expiresAt) continue;
      this.rooms.delete(room.code);
      const match = room.matchId ? this.matches.get(room.matchId) : undefined;
      if (match && (match.stage === "battle" || match.stage === "result")) {
        match.roomCode = null;
        for (const session of this.matchSessions(match)) session.roomCode = null;
        this.broadcast(match);
      } else if (match) this.releaseMatch(match, "room_expired");
      else {
        const host = this.sessions.get(room.host);
        if (host?.roomCode === room.code) { this.toLobby(host, "room_expired"); this.push(host); }
      }
    }
  }

  private readyTimeout(match: Match, now: number): void {
    if (match.mode === "room") {
      match.stage = "room";
      match.ready = [false, false];
      match.deadline = null;
      match.reason = "ready_timeout";
      for (const session of this.matchSessions(match)) session.status = "room";
      this.broadcast(match);
    } else {
      this.matches.delete(match.id);
      this.pairCooldown.set(this.pairKey(...match.players), now + this.options.readyMs);
      for (const session of this.matchSessions(match)) {
        const seat = match.players.indexOf(session.token);
        this.toLobby(session, "ready_timeout");
        if (session.socket) {
          session.status = "queue";
          session.mode = "quick";
          session.eligibleAt = now + (match.ready[seat] ? 0 : 1000);
        }
        this.push(session);
      }
    }
  }

  private advanceMatch(match: Match, now: number): void {
    if (!this.matches.has(match.id)) return;
    if (match.stage === "ready" && match.deadline !== null && now > match.deadline) {
      this.readyTimeout(match, now);
      return;
    }
    if (match.stage === "result" && match.deadline !== null && now > match.deadline) {
      this.releaseMatch(match, "rematch_timeout");
      return;
    }
    if (match.stage !== "battle") return;
    if (match.pausedAt !== null) {
      const failed = [...match.disconnected].filter(([, deadline]) => now > deadline).sort((a, b) => a[1] - b[1])[0];
      if (failed) this.finishMatch(match, match.players[0] === failed[0] ? 1 : 0, now, "forfeit");
      return;
    }
    // Strict > preserves inputs received at the exact inclusive deadline.
    let steps = 0;
    while (match.stage === "battle" && match.deadline !== null && now > match.deadline && steps++ < 512) {
      const boundary = match.deadline;
      const before = match.battle;
      const result = !before.isRoundIntro && before.beatIndex === 3;
      if (!before.isRoundIntro && before.beatIndex === 2) {
        const key = this.turnId(match);
        const actions: [Action, Action] = [before.lockedPlayerAction ?? "ki", before.lockedCpuAction ?? "ki"];
        match.inputs.set(key, actions);
        while (match.inputs.size > 64) match.inputs.delete(match.inputs.keys().next().value!);
      }
      match.battle = advanceBattleState(before, before.lockedCpuAction ?? "ki");
      match.phaseStartedAt = boundary;
      match.reason = null;
      if (match.battle.matchWinner) {
        this.finishMatch(match, match.battle.matchWinner === "player" ? 0 : 1, boundary, null, false);
        break;
      }
      match.deadline = boundary + (match.battle.isRoundIntro ? ROUND_INTRO_DURATION_MS : match.battle.beatDurationMs);
      if (match.battle.isRoundIntro) match.inputDeadline = null;
      else if (match.battle.beatIndex === 1) match.inputDeadline = boundary + 2 * match.battle.beatDurationMs;
      if (result) match.resultSeq++;
      this.broadcast(match, result ? "result" : "state");
    }
  }

  private finishMatch(match: Match, winner: 0 | 1, now: number, reason: string | null, forfeit = true): void {
    if (match.stage === "result") return;
    if (forfeit) {
      const playerWins = winner === 0 ? 3 : match.battle.playerWins;
      const cpuWins = winner === 1 ? 3 : match.battle.cpuWins;
      match.battle = {
        ...match.battle, matchWinner: winner === 0 ? "player" : "cpu",
        playerWins, cpuWins, playerSlots: getRoundSlots(playerWins), cpuSlots: getRoundSlots(cpuWins)
      };
      match.resultSeq++;
    }
    match.stage = "result";
    match.phaseStartedAt = now;
    match.deadline = now + this.options.rematchMs;
    match.inputDeadline = null;
    match.pausedAt = null;
    match.disconnected.clear();
    match.reason = reason;
    if (match.roomCode) this.rooms.delete(match.roomCode);
    match.roomCode = null;
    for (const session of this.matchSessions(match)) {
      session.status = "result";
      session.roomCode = null;
    }
    this.broadcast(match, forfeit ? "result" : "state");
  }

  private orientedBattle(match: Match, seat: number): BattleState {
    const battle = match.battle;
    const oriented: BattleState = seat === 0 ? { ...battle } : {
      ...battle,
      playerEnergy: battle.cpuEnergy, cpuEnergy: battle.playerEnergy,
      playerWins: battle.cpuWins, cpuWins: battle.playerWins,
      playerSlots: [...battle.cpuSlots], cpuSlots: [...battle.playerSlots],
      lockedPlayerAction: battle.lockedCpuAction, lockedCpuAction: battle.lockedPlayerAction,
      playerDisplayAction: battle.cpuDisplayAction, cpuDisplayAction: battle.playerDisplayAction,
      turnOutcome: invertWinner(battle.turnOutcome), matchWinner: invertWinner(battle.matchWinner)
    };
    if (battle.isRoundIntro || battle.beatIndex <= 2) {
      oriented.lockedCpuAction = null;
      oriented.cpuDisplayAction = null;
      oriented.playerDisplayAction = null;
    }
    return oriented;
  }

  private snapshot(session: Session): OnlineSnapshot {
    const now = this.now();
    const match = session.matchId ? this.matches.get(session.matchId) : undefined;
    const room = session.roomCode ? this.rooms.get(session.roomCode) : undefined;
    const seat = match?.players.indexOf(session.token) ?? 0;
    const opponent = match ? this.sessions.get(match.players[1 - seat]) : undefined;
    return {
      status: session.status, mode: session.mode, roomCode: session.roomCode,
      matchId: match?.id ?? null, turnId: match ? this.turnId(match) : null,
      battle: match && ["battle", "result"].includes(match.stage) ? this.orientedBattle(match, seat) : null,
      selfName: session.name, opponentName: opponent?.name ?? "",
      ready: match ? [match.ready[seat], match.ready[1 - seat]] : [false, false],
      rematch: match ? [match.rematch[seat], match.rematch[1 - seat]] : [null, null],
      serverTime: now, phaseStartedAt: match?.phaseStartedAt ?? null,
      deadline: match?.deadline ?? room?.expiresAt ?? null,
      inputDeadline: match?.inputDeadline ?? null,
      paused: match?.pausedAt !== null && match?.pausedAt !== undefined,
      reconnectDeadline: match?.disconnected.size ? Math.min(...match.disconnected.values()) : null,
      resultSeq: match?.resultSeq ?? 0, stateSeq: ++this.stateSeq,
      reason: match?.reason ?? session.reason
    };
  }

  private push(session: Session, type: "state" | "result" = "state"): void {
    const snapshot = this.snapshot(session);
    if (type === "result" && snapshot.resultSeq > session.ackSeq) {
      session.pendingResults.set(snapshot.resultSeq, snapshot);
      while (session.pendingResults.size > 64) session.pendingResults.delete(session.pendingResults.keys().next().value!);
      session.lastResultSent = this.now();
    }
    this.send(session.socket, { type, snapshot });
  }

  private broadcast(match: Match, type: "state" | "result" = "state"): void {
    for (const session of this.matchSessions(match)) if (session.matchId === match.id) this.push(session, type);
  }

  /** Also exposed for deterministic server-clock integration tests. */
  tick(): void {
    if (this.disposed) return;
    const now = this.now();
    this.expireRooms(now);
    for (const match of [...this.matches.values()]) this.advanceMatch(match, now);
    for (const session of this.sessions.values()) {
      if (session.status === "queue" && !this.queueValid(session, now)) {
        this.toLobby(session, "queue_background");
        this.push(session);
      }
      if (session.socket && session.pendingResults.size && now - session.lastResultSent >= this.options.resultRetryMs) {
        for (const snapshot of session.pendingResults.values()) this.send(session.socket, { type: "result", snapshot });
        session.lastResultSent = now;
      }
      if (!session.socket && !session.matchId && now - session.lastSeen > this.options.sessionTtlMs) this.sessions.delete(session.token);
    }
    for (const [pair, until] of this.pairCooldown) if (now > until) this.pairCooldown.delete(pair);
    this.pairQueue(now);
    for (const [socket, connection] of this.connections) {
      if (!connection.session && now - connection.openedAt > 10000) { socket.close(1008, "handshake timeout"); continue; }
      if (connection.awaitingPong && now - connection.pingAt > this.options.heartbeatTimeoutMs) { socket.terminate(); continue; }
      if (!connection.awaitingPong && now - connection.pingAt >= this.options.heartbeatMs) {
        connection.pingAt = now;
        connection.awaitingPong = true;
        if (socket.readyState === WebSocket.OPEN) socket.ping();
      }
    }
  }
}
