import type {
  AdmittedCommand,
  DistributedCommand,
  DistributedCommit,
  DistributedEvents,
  DistributedHead,
  DistributedStore,
  SequencedDelivery
} from "./distributedStore.js";
import type { OnlineServiceState } from "./online.js";

/** Deterministic implementation of the Redis transaction contract for integration tests. */
export class MemoryDistributedStore implements DistributedStore {
  private revision = 0;
  private state: OnlineServiceState | null = null;
  private commands: AdmittedCommand[] = [];
  private events: SequencedDelivery[] = [];
  private commandSeq = 0;
  private eventSeq = 0;
  private clock = 0;
  private nextWakeAt: number | null = null;
  private requests = new Map<string, { id: number; expiresAt: number }>();
  private listeners = new Set<() => void>();
  private notificationPending = false;
  private closed = false;
  private readonly now: () => number;

  constructor(options: { now?: () => number } = {}) {
    this.now = options.now ?? Date.now;
  }

  private assertOpen(): void {
    if (this.closed) throw new Error("Store is closed");
  }

  private time(): number {
    this.clock = Math.max(this.clock, this.now());
    return this.clock;
  }

  private notify(): void {
    if (this.notificationPending || this.closed) return;
    this.notificationPending = true;
    queueMicrotask(() => {
      this.notificationPending = false;
      if (!this.closed) for (const listener of this.listeners) listener();
    });
  }

  async enqueue(command: DistributedCommand, requestId: string): Promise<number> {
    this.assertOpen();
    const at = this.time();
    for (const [key, value] of this.requests) if (value.expiresAt <= at) this.requests.delete(key);
    const duplicate = this.requests.get(requestId);
    if (duplicate) return duplicate.id;
    if (this.commands.length >= 4096) throw new Error("command queue full");
    const id = ++this.commandSeq;
    this.commands.push({ id, at, command: structuredClone(command) });
    this.requests.set(requestId, { id, expiresAt: at + 600_000 });
    this.notify();
    return id;
  }

  async read(): Promise<DistributedHead> {
    this.assertOpen();
    return structuredClone({
      revision: this.revision,
      state: this.state,
      commands: this.commands.slice(0, 64),
      now: Math.max(this.clock, this.now()),
      nextWakeAt: this.nextWakeAt,
      eventSeq: this.eventSeq
    });
  }

  async commit(update: DistributedCommit): Promise<boolean> {
    this.assertOpen();
    if (update.revision !== this.revision || update.commandCount < 1 ||
      this.commands[update.commandCount - 1]?.id !== update.throughId) return false;
    // Clone before changing any field so callers cannot mutate the committed world.
    const committed = structuredClone(update);
    this.state = committed.state;
    this.revision++;
    this.commands.splice(0, committed.commandCount);
    this.nextWakeAt = committed.nextWakeAt;
    for (const delivery of committed.deliveries) this.events.push({ ...delivery, id: ++this.eventSeq });
    if (this.events.length > 4096) this.events.splice(0, this.events.length - 4096);
    this.notify();
    return true;
  }

  async readEvents(after: number): Promise<DistributedEvents> {
    this.assertOpen();
    const events = this.events.filter(event => event.id > after).slice(0, 512);
    return structuredClone({
      events,
      cursor: events.at(-1)?.id ?? after,
      gap: this.events.length > 0 && this.events[0].id > after + 1
    });
  }

  subscribe(listener: () => void): () => void {
    this.assertOpen();
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  async ping(): Promise<void> { this.assertOpen(); }

  async close(): Promise<void> {
    this.closed = true;
    this.listeners.clear();
  }
}
