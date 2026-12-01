import { RULE_VERSION, type ClientMessage, type OnlineSnapshot, type ServerMessage } from "../../../shared/protocol";
import type { Action } from "../game/core";

const STORAGE_KEY = "clapping.online.v2";
interface StoredSession { token?: string; matchId?: string | null; lastResultSeq?: number; active?: boolean; pendingLeave?: boolean }
export interface OnlineState {
  active: boolean;
  connection: "offline" | "connecting" | "connected" | "reconnecting" | "replaced" | "error";
  snapshot: OnlineSnapshot | null;
  error: string | null;
  pendingAction: Action | null;
  clockOffset: number;
}

function storedSession(): StoredSession {
  try {
    const value: unknown = JSON.parse(sessionStorage.getItem(STORAGE_KEY) ?? "{}");
    if (!value || typeof value !== "object") return {};
    const saved = value as StoredSession;
    return typeof saved.token === "string" ? saved : {};
  } catch { return {}; }
}

export function websocketUrl() {
  const configured = import.meta.env.VITE_WS_URL;
  if (configured) return configured;
  return `${location.protocol === "https:" ? "wss:" : "ws:"}//${location.host}/ws`;
}

export class OnlineClient {
  private session = storedSession();
  private socket: WebSocket | null = null;
  private listeners = new Set<() => void>();
  private retry: ReturnType<typeof setTimeout> | null = null;
  private maintenance: ReturnType<typeof setInterval> | null = null;
  private handshake: ReturnType<typeof setTimeout> | null = null;
  private pendingCommand: ClientMessage | null = null;
  private pendingInput: Extract<ClientMessage, { type: "action" }> | null = null;
  private retryCount = 0;
  private disposed = false;
  private seenStateSeq = -1;
  private lastPong = 0;
  private lastPing = 0;
  private minimumRtt = Infinity;
  private acknowledged = new Map<string, number>();
  private restoring = false;
  private retriedInvalidSession = false;
  private state: OnlineState = { active: false, connection: "offline", snapshot: null, error: null, pendingAction: null, clockOffset: 0 };

  getSnapshot = () => this.state;
  subscribe = (listener: () => void) => { this.listeners.add(listener); return () => this.listeners.delete(listener); };
  private publish(patch: Partial<OnlineState>) {
    this.state = { ...this.state, ...patch };
    this.listeners.forEach(listener => listener());
  }
  private persist() {
    try { sessionStorage.setItem(STORAGE_KEY, JSON.stringify(this.session)); } catch { /* The connection still works when storage is unavailable. */ }
  }
  private send(message: ClientMessage) {
    if (this.socket?.readyState === WebSocket.OPEN) this.socket.send(JSON.stringify(message));
  }

  resume = () => {
    this.disposed = false;
    if (this.session.active && this.session.token) {
      this.restoring = true;
      this.publish({ active: true });
      this.connect();
    }
  };

  begin = (command: Extract<ClientMessage, { type: "create_room" | "join_room" | "queue_join" }>) => {
    this.disposed = false;
    this.restoring = false;
    this.session.active = true;
    this.persist();
    this.publish({ active: true, error: null });
    if (this.state.connection === "connected" && !this.session.pendingLeave) this.send(command);
    else { this.pendingCommand = command; this.connect(); }
  };

  retryConnection = () => {
    this.retryCount = 0;
    this.publish({ error: null });
    this.connect();
  };

  private connect() {
    if (this.disposed || !this.state.active || this.socket?.readyState === WebSocket.OPEN || this.socket?.readyState === WebSocket.CONNECTING) return;
    if (this.retry) clearTimeout(this.retry);
    const socket = new WebSocket(websocketUrl());
    this.socket = socket;
    this.publish({ connection: this.state.snapshot ? "reconnecting" : "connecting" });
    this.handshake = setTimeout(() => socket.close(), 5000);
    socket.onopen = () => {
      if (socket !== this.socket) return;
      this.seenStateSeq = -1;
      this.minimumRtt = Infinity;
      this.acknowledged.clear();
      this.send({ type: "hello", ruleVersion: RULE_VERSION, token: this.session.token, matchId: this.session.matchId, lastResultSeq: this.session.lastResultSeq ?? 0 });
    };
    socket.onmessage = event => {
      if (socket !== this.socket) return;
      let message: ServerMessage;
      try { message = JSON.parse(String(event.data)); } catch { return; }
      this.receive(message);
    };
    socket.onerror = () => { /* close drives reconnection, including failed handshakes */ };
    socket.onclose = () => {
      if (socket !== this.socket) return;
      this.socket = null;
      if (this.handshake) clearTimeout(this.handshake);
      if (this.maintenance) clearInterval(this.maintenance);
      if (this.disposed || !this.state.active || this.state.connection === "replaced" || this.state.connection === "error") return;
      this.publish({ connection: "reconnecting" });
      this.retryCount++;
      if (this.retryCount > 20) {
        this.publish({ connection: "error", error: "연결할 수 없어요. 다시 시도해 주세요." });
        return;
      }
      this.retry = setTimeout(() => this.connect(), Math.min(1500, 250 * this.retryCount));
    };
  }

  private receive(message: ServerMessage) {
    switch (message.type) {
      case "welcome": {
        if (this.handshake) clearTimeout(this.handshake);
        this.retryCount = 0;
        this.session.token = message.token;
        this.persist();
        this.lastPong = Date.now();
        this.lastPing = Date.now();
        this.publish({ connection: "connected", error: null, clockOffset: message.serverTime - Date.now() });
        this.send({ type: "ping", sentAt: this.lastPing });
        // A close can overtake an unacknowledged leave on the previous transport.
        // Reset the old slot before sending a new room/queue command on this socket.
        if (this.session.pendingLeave) this.send({ type: "leave" });
        else if (this.pendingCommand) { this.send(this.pendingCommand); this.pendingCommand = null; }
        this.visibility();
        if (this.maintenance) clearInterval(this.maintenance);
        this.maintenance = setInterval(() => {
          if (Date.now() - this.lastPong > 6000) { this.socket?.close(); return; }
          if (Date.now() - this.lastPing >= 2400) {
            this.lastPing = Date.now();
            this.send({ type: "ping", sentAt: this.lastPing });
          }
          if (this.pendingInput) this.send(this.pendingInput);
        }, 600);
        break;
      }
      case "pong": {
        this.lastPong = Date.now();
        const rtt = Date.now() - message.sentAt;
        if (rtt <= this.minimumRtt + 10) {
          this.minimumRtt = Math.min(this.minimumRtt, rtt);
          this.publish({ clockOffset: message.serverTime - (message.sentAt + rtt / 2) });
        }
        break;
      }
      case "state":
      case "result": {
        const s = message.snapshot;
        if (this.session.pendingLeave) {
          // hello may first replay the abandoned battle; never restore it to the UI.
          if (s.status !== "lobby") return;
          this.session.pendingLeave = false;
          this.session.matchId = null;
          this.session.lastResultSeq = 0;
          this.persist();
          if (this.pendingCommand) {
            this.restoring = false;
            this.send(this.pendingCommand);
            this.pendingCommand = null;
          } else {
            // Reloading during cancellation must not silently resume that match.
            this.restoring = false;
            this.session.active = false;
            this.persist();
            this.publish({ active: false, connection: "offline", snapshot: s, pendingAction: null });
            this.closeSocket();
            return;
          }
        }
        if (s.matchId && s.resultSeq > 0) {
          const previous = this.acknowledged.get(s.matchId) ?? 0;
          const latest = Math.max(s.resultSeq, previous);
          this.acknowledged.set(s.matchId, latest);
          // Re-ack a retried result after a lost acknowledgement, but ordinary beat
          // snapshots with the same result need no further shared-store writes.
          if (latest > previous || message.type === "result") this.send({ type: "ack", matchId: s.matchId, resultSeq: latest });
        }
        if (s.stateSeq <= this.seenStateSeq || (s.matchId === this.state.snapshot?.matchId && s.resultSeq < this.state.snapshot.resultSeq)) return;
        this.seenStateSeq = s.stateSeq;
        const returnedToLobby = s.status === "lobby" && (this.restoring || (this.state.snapshot !== null && this.state.snapshot.status !== "lobby"));
        if (this.restoring && s.status === "lobby" && !s.reason) s.reason = "session_expired";
        this.restoring = false;
        if (this.pendingInput && (s.matchId !== this.pendingInput.matchId || s.turnId !== this.pendingInput.turnId || s.battle?.lockedPlayerAction || s.battle?.beatIndex && s.battle.beatIndex > 2)) this.pendingInput = null;
        this.session.matchId = s.matchId;
        this.session.lastResultSeq = s.resultSeq;
        if (returnedToLobby) this.session.active = false;
        this.persist();
        this.publish({ snapshot: s, pendingAction: this.pendingInput?.action ?? null, ...(returnedToLobby ? { active: false, connection: "offline" as const } : {}) });
        if (returnedToLobby) this.closeSocket();
        break;
      }
      case "action_ack": {
        if (this.pendingInput?.matchId === message.matchId && this.pendingInput.turnId === message.turnId) this.pendingInput = null;
        const snapshot = this.state.snapshot;
        if (snapshot?.matchId === message.matchId && snapshot.turnId === message.turnId && snapshot.battle) {
          this.publish({ pendingAction: null, snapshot: { ...snapshot, battle: { ...snapshot.battle, lockedPlayerAction: message.action } } });
        }
        break;
      }
      case "error": {
        if (message.code === "invalid_session" && !this.retriedInvalidSession) {
          this.retriedInvalidSession = true;
          this.session = { active: true };
          this.persist();
          this.closeSocket();
          this.publish({ connection: "connecting", pendingAction: null });
          this.connect();
          break;
        }
        const fatal = ["rule_version_mismatch", "version_mismatch", "invalid_version"].includes(message.code);
        this.pendingInput = null;
        this.publish({ error: message.message, pendingAction: null, ...(fatal ? { connection: "error" as const } : {}) });
        if (fatal) this.closeSocket();
        break;
      }
      case "replaced":
        this.session.active = false;
        this.persist();
        this.publish({ connection: "replaced", pendingAction: null, error: "다른 창에서 접속했어요." });
        this.pendingInput = null;
        this.closeSocket();
        break;
    }
  }

  action = (action: Action) => {
    const snapshot = this.state.snapshot;
    if (!snapshot?.matchId || !snapshot.turnId || this.state.connection !== "connected" || snapshot.paused || snapshot.battle?.lockedPlayerAction || this.pendingInput) return;
    this.pendingInput = { type: "action", matchId: snapshot.matchId, turnId: snapshot.turnId, action };
    this.publish({ pendingAction: action, error: null });
    this.send(this.pendingInput);
  };
  ready = () => this.send({ type: "ready" });
  rematch = (accept: boolean) => this.send({ type: "rematch", accept });
  visibility = () => this.send({ type: "visibility", hidden: document.hidden });
  clearError = () => this.publish({ error: null });
  leave = () => {
    this.send({ type: "leave" });
    this.pendingInput = null;
    this.pendingCommand = null;
    this.session = { token: this.session.token, active: false, pendingLeave: Boolean(this.session.token) };
    this.persist();
    this.publish({ active: false, connection: "offline", snapshot: null, pendingAction: null, error: null });
    this.closeSocket();
  };
  private closeSocket() {
    if (this.retry) clearTimeout(this.retry);
    if (this.maintenance) clearInterval(this.maintenance);
    if (this.handshake) clearTimeout(this.handshake);
    const socket = this.socket;
    this.socket = null;
    socket?.close();
  }
  dispose = () => { this.disposed = true; this.closeSocket(); };
}
