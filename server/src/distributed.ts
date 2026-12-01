import { randomUUID } from "node:crypto";
import { EventEmitter } from "node:events";
import { WebSocket, type RawData, type WebSocketServer } from "ws";
import { OnlineService, type OnlineOptions, type OnlineSocket } from "./online.js";
import type { Delivery, DistributedCommand, DistributedHead, DistributedStore } from "./distributedStore.js";

class PersistedSocket extends EventEmitter implements OnlineSocket {
  readyState: number = WebSocket.OPEN;
  bufferedAmount = 0;
  constructor(readonly id: string, private readonly output: Delivery[]) { super(); }
  send(data: string): void { if (this.readyState === WebSocket.OPEN) this.output.push({ connectionId: this.id, kind: "message", data }); }
  ping(): void { this.output.push({ connectionId: this.id, kind: "ping" }); }
  close(code?: number, reason?: string): void {
    if (this.readyState === WebSocket.CLOSED) return;
    this.output.push({ connectionId: this.id, kind: "close", code, reason });
    this.disconnected();
  }
  terminate(): void {
    if (this.readyState === WebSocket.CLOSED) return;
    this.output.push({ connectionId: this.id, kind: "terminate" });
    this.disconnected();
  }
  disconnected(): void { this.readyState = WebSocket.CLOSED; this.emit("close"); }
}

/**
 * Each Function only owns its transports. Commands, clocks, connection epochs,
 * result acknowledgements and output deliveries are committed in shared Redis.
 * A failed CAS discards all speculative output; only committed output reaches clients.
 */
export class DistributedOnlineService {
  private readonly sockets = new Map<string, WebSocket>();
  private readonly unsubscribe: () => void;
  private readonly onConnection: (socket: WebSocket) => void;
  private readonly onServerClose: () => void;
  private admission: Promise<void> = Promise.resolve();
  private running: Promise<void> | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private recoveryTimer: ReturnType<typeof setTimeout> | null = null;
  private disposed = false;
  private requested = false;
  private cursor = 0;
  private failures = 0;
  private readonly autoPump: boolean;
  private generation = 0;
  private admittedGeneration = 0;
  private settledGeneration = 0;
  private readonly localGeneration = new Map<string, number>();
  private readonly committedSessions = new Map<string, { matchId: string | null; ackSeq: number }>();
  private clockSample: { serverTime: number; midpoint: number; receivedAt: number; roundTrip: number } | null = null;
  private lastClockReply = 0;

  constructor(private readonly wsServer: WebSocketServer, private readonly store: DistributedStore,
    private readonly options: OnlineOptions & { autoPump?: boolean } = {}) {
    this.autoPump = options.autoPump ?? true;
    this.onConnection = socket => this.connect(socket);
    this.onServerClose = () => this.dispose();
    wsServer.on("connection", this.onConnection);
    wsServer.on("close", this.onServerClose);
    this.unsubscribe = store.subscribe(() => {
      if (this.sockets.size) this.requestPump();
    });
  }

  private connect(socket: WebSocket): void {
    if (this.disposed) { socket.close(1012, "server restarting"); return; }
    const connectionId = randomUUID();
    this.sockets.set(connectionId, socket);
    this.admit({ kind: "open", connectionId });
    let windowAt = performance.now();
    let messages = 0;
    socket.on("message", (data: RawData) => {
      if (this.disposed) return;
      if (performance.now() - windowAt >= 1000) { windowAt = performance.now(); messages = 0; }
      // Bound Redis admission work before the authoritative per-session validation.
      if (++messages > 100) { socket.close(1008, "rate limit"); return; }
      const bytes = Array.isArray(data) ? Buffer.concat(data) : Buffer.isBuffer(data) ? data : Buffer.from(data);
      if (bytes.byteLength > 4096) { socket.close(1009, "message too large"); return; }
      const raw = bytes.toString("utf8");
      if (!this.transportOnly(socket, connectionId, raw)) this.admit({ kind: "message", connectionId, data: raw });
    });
    socket.on("pong", () => { if (!this.disposed) this.admit({ kind: "pong", connectionId }); });
    socket.on("close", () => {
      this.sockets.delete(connectionId);
      this.committedSessions.delete(connectionId);
      this.localGeneration.delete(connectionId);
      if (!this.disposed) this.admit({ kind: "close", connectionId });
    });
    socket.on("error", () => {});
    this.scheduleRecovery();
  }

  private admit(command: DistributedCommand): void {
    // A fixed request ID makes a retried Redis request safe after its reply is lost.
    const requestId = randomUUID();
    const generation = ++this.generation;
    if ("connectionId" in command) this.localGeneration.set(command.connectionId, generation);
    this.requested = true;
    this.admission = this.admission.then(async () => {
      let error: unknown;
      for (let attempt = 0; attempt < 3; attempt++) {
        try { await this.store.enqueue(command, requestId); this.admittedGeneration = generation; this.requestPump(); return; }
        catch (caught) { error = caught; }
      }
      // A command whose admission could not be confirmed must never look accepted.
      if ("connectionId" in command) this.sockets.get(command.connectionId)?.close(1013, "connection interrupted");
      throw error;
    }).catch(() => { this.requestPump(); });
  }

  /** Clock probes and already-durable ACKs do not change the game or its liveness lease. */
  private transportOnly(socket: WebSocket, connectionId: string, raw: string): boolean {
    const session = this.committedSessions.get(connectionId);
    // A ping after an input/ACK remains a commit barrier. Never bypass an earlier
    // command on this transport, even if another gateway is currently reducing it.
    if (!session || (this.localGeneration.get(connectionId) ?? 0) > this.settledGeneration) return false;
    let message: Record<string, unknown>;
    try { message = JSON.parse(raw); } catch { return false; }
    if (!message || typeof message !== "object") return false;
    if (message.type === "ack" && message.matchId === session.matchId && typeof message.resultSeq === "number" &&
      Number.isSafeInteger(message.resultSeq) && message.resultSeq >= 0 && message.resultSeq <= session.ackSeq) return true;
    const sample = this.clockSample;
    const now = performance.now();
    if (message.type !== "ping" || typeof message.sentAt !== "number" || !Number.isFinite(message.sentAt) ||
      !sample || now - sample.receivedAt > 5000) return false;
    // Redis TIME remains the authority. Only the display clock is interpolated
    // between recent Redis samples with a monotonic process clock and half-RTT correction.
    const serverTime = Math.max(this.lastClockReply, sample.serverTime + now - sample.midpoint);
    this.lastClockReply = serverTime;
    if (socket.bufferedAmount > 1024 * 1024) socket.terminate();
    else if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify({ type: "pong", sentAt: message.sentAt, serverTime }));
    return true;
  }

  private async readHead(): Promise<DistributedHead> {
    const started = performance.now();
    const head = await this.store.read();
    const receivedAt = performance.now();
    const roundTrip = receivedAt - started;
    if (!this.clockSample || roundTrip <= this.clockSample.roundTrip + 2 || receivedAt - this.clockSample.receivedAt > 2500) {
      this.clockSample = { serverTime: head.now, midpoint: (started + receivedAt) / 2, receivedAt, roundTrip };
    }
    return head;
  }

  private requestPump(): void {
    if (this.disposed || !this.autoPump) return;
    this.requested = true;
    // Avoid a promise per Redis notification while one reduction is already running.
    if (!this.running) queueMicrotask(() => {
      if (this.disposed || this.running) return;
      void this.flush().catch(() => this.scheduleRecovery(250));
    });
  }

  private scheduleRecovery(delay = 5000): void {
    if (this.disposed || !this.autoPump || this.recoveryTimer || !this.sockets.size) return;
    this.recoveryTimer = setTimeout(() => {
      this.recoveryTimer = null;
      this.requestPump();
      this.scheduleRecovery();
    }, delay);
    this.recoveryTimer.unref();
  }

  private scheduleWake(head: DistributedHead): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    if (!this.autoPump || this.disposed || !this.sockets.size || head.nextWakeAt === null) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      if (!this.disposed) this.admit({ kind: "pulse" });
    }, Math.min(2147483647, Math.max(1, head.nextWakeAt - head.now)));
    this.timer.unref();
  }

  private reduce(head: DistributedHead) {
    const deliveries: Delivery[] = [];
    const hub = new EventEmitter();
    const virtual = new Map<string, PersistedSocket>();
    let now = head.commands[0]?.at ?? head.now;
    const socketForId = (id: string) => {
      let socket = virtual.get(id);
      if (!socket) { socket = new PersistedSocket(id, deliveries); virtual.set(id, socket); }
      return socket;
    };
    const engine = new OnlineService(hub, { ...this.options, autoTick: false, now: () => now });
    if (head.state) engine.restoreState(head.state, socketForId);
    for (const { command, at } of head.commands) {
      now = at;
      if (command.kind === "pulse") { engine.tick(); continue; }
      if (command.kind === "open") { hub.emit("connection", socketForId(command.connectionId)); continue; }
      // Old socket events cannot create a connection or act on a replacement session.
      const socket = virtual.get(command.connectionId);
      if (!socket || socket.readyState !== WebSocket.OPEN) continue;
      switch (command.kind) {
        case "message": socket.emit("message", Buffer.from(command.data, "utf8")); break;
        case "pong": socket.emit("pong"); break;
        case "close": socket.disconnected(); break;
        case "resync": engine.resyncConnection(socket); break;
      }
    }
    const state = engine.exportState(socket => (socket as PersistedSocket).id);
    const nextWakeAt = engine.nextWakeAt();
    engine.dispose();
    return { state, deliveries, nextWakeAt };
  }

  private async deliver(): Promise<void> {
    for (;;) {
      const batch = await this.store.readEvents(this.cursor);
      if (batch.gap) {
        // Pub/sub may be lost during suspension. A bounded outbox gap is repaired
        // from the durable current state; unacknowledged results remain in sessions.
        for (const connectionId of this.sockets.keys()) this.admit({ kind: "resync", connectionId });
      }
      for (const event of batch.events) {
        const socket = this.sockets.get(event.connectionId);
        if (!socket) continue;
        if (event.kind === "close") { socket.close(event.code, event.reason); continue; }
        if (event.kind === "terminate") { socket.terminate(); continue; }
        if (socket.readyState !== WebSocket.OPEN) continue;
        if (socket.bufferedAmount > 1024 * 1024) { socket.terminate(); continue; }
        if (event.kind === "message") socket.send(event.data);
        else socket.ping();
      }
      this.cursor = batch.cursor;
      if (batch.events.length < 512) break;
    }
  }

  /** Flush admissions and durable outputs; safe for simultaneous callers/instances. */
  async flush(): Promise<void> {
    if (this.disposed) return;
    this.requested = true;
    if (this.running) return this.running;
    const work = async () => {
      try {
        do {
          this.requested = false;
          await this.admission;
          const admittedGeneration = this.admittedGeneration;
          this.requested = false;
          let head = await this.readHead();
          let attempts = 0;
          while (head.commands.length) {
            if (++attempts > 256) throw new Error("Shared state is busy; retry reduction");
            const reduced = this.reduce(head);
            await this.store.commit({ ...reduced, revision: head.revision,
              throughId: head.commands.at(-1)!.id, commandCount: head.commands.length });
            // A CAS loser reloads. A successful reducer reads the next queued prefix.
            this.requested = false;
            head = await this.readHead();
          }
          this.settledGeneration = admittedGeneration;
          this.committedSessions.clear();
          for (const session of head.state?.sessions ?? []) {
            if (session.socketId && this.sockets.has(session.socketId)) this.committedSessions.set(session.socketId, { matchId: session.matchId, ackSeq: session.ackSeq });
          }
          this.scheduleWake(head);
          if (head.eventSeq < this.cursor) this.cursor = 0;
          if (head.eventSeq !== this.cursor) await this.deliver();
        } while (this.requested && !this.disposed);
        this.failures = 0;
      } catch (error) {
        if (++this.failures >= 3) for (const socket of this.sockets.values()) socket.close(1013, "connection interrupted");
        throw error;
      }
    };
    this.running = work();
    try { await this.running; }
    finally { this.running = null; if (this.requested && !this.disposed) this.requestPump(); }
  }

  async tick(): Promise<void> {
    if (this.disposed) return;
    this.admit({ kind: "pulse" });
    await this.flush();
  }

  /** Abrupt instance disposal never clears shared matches, sessions, or results. */
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.unsubscribe();
    if (this.timer) clearTimeout(this.timer);
    if (this.recoveryTimer) clearTimeout(this.recoveryTimer);
    this.wsServer.off("connection", this.onConnection);
    this.wsServer.off("close", this.onServerClose);
  }

  async close(): Promise<void> {
    if (this.disposed) return;
    for (const [connectionId, socket] of this.sockets) {
      this.admit({ kind: "close", connectionId });
      socket.close(1001, "server restarting");
    }
    try { await this.flush(); } finally { this.dispose(); }
  }
}
