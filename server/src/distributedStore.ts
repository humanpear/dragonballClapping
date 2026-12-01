import { Redis } from "ioredis";
import type { OnlineServiceState } from "./online.js";

export type DistributedCommand =
  | { kind: "open" | "pong" | "close" | "resync"; connectionId: string }
  | { kind: "message"; connectionId: string; data: string }
  | { kind: "pulse" };
export interface AdmittedCommand { id: number; at: number; command: DistributedCommand }
export type Delivery = { connectionId: string } & (
  | { kind: "message"; data: string }
  | { kind: "close"; code?: number; reason?: string }
  | { kind: "terminate" | "ping" }
);
export type SequencedDelivery = Delivery & { id: number };
export interface DistributedHead {
  revision: number;
  state: OnlineServiceState | null;
  commands: AdmittedCommand[];
  now: number;
  nextWakeAt: number | null;
  eventSeq: number;
}
export interface DistributedCommit {
  revision: number;
  throughId: number;
  commandCount: number;
  state: OnlineServiceState;
  deliveries: Delivery[];
  nextWakeAt: number | null;
}
export interface DistributedEvents { events: SequencedDelivery[]; cursor: number; gap: boolean }
export interface DistributedStore {
  /** The same requestId must admit at most once, including after a lost network reply. */
  enqueue(command: DistributedCommand, requestId: string): Promise<number>;
  read(): Promise<DistributedHead>;
  /** Atomically commits the state, command-prefix removal, and durable output events. */
  commit(update: DistributedCommit): Promise<boolean>;
  readEvents(after: number): Promise<DistributedEvents>;
  subscribe(listener: () => void): () => void;
  ping(): Promise<void>;
  close(): Promise<void>;
}

export { MemoryDistributedStore } from "./memoryDistributedStore.js";

const TTL_SECONDS = 86400;
const BATCH_SIZE = 64;
const OUTBOX_LIMIT = 4096;
const ENQUEUE = `
local previous = redis.call('MGET', KEYS[5], KEYS[4])
if previous[1] then return tonumber(previous[1]) end
if redis.call('LLEN', KEYS[1]) >= 4096 then return redis.error_reply('command queue full') end
local clock = redis.call('TIME')
local at = math.max(tonumber(clock[1])*1000 + math.floor(tonumber(clock[2])/1000), tonumber(previous[2] or '0'))
redis.call('SET', KEYS[4], at, 'EX', ARGV[3])
local id = redis.call('INCR', KEYS[2])
redis.call('RPUSH', KEYS[1], cjson.encode({id=id, at=at, command=cjson.decode(ARGV[1])}))
redis.call('EXPIRE', KEYS[1], ARGV[3])
redis.call('EXPIRE', KEYS[2], ARGV[3])
redis.call('SET', KEYS[5], id, 'EX', 600)
redis.call('PUBLISH', KEYS[3], 'work')
return id`;
const READ = `
local values = redis.call('MGET', KEYS[1], KEYS[2], KEYS[4], KEYS[5], KEYS[6])
local clock = redis.call('TIME')
local now = math.max(tonumber(clock[1])*1000 + math.floor(tonumber(clock[2])/1000), tonumber(values[4] or '0'))
return {values[1] or '0', values[2] or '', redis.call('LRANGE', KEYS[3], 0, ARGV[1]-1), tostring(now), values[3] or '', values[5] or '0'}`;
const COMMIT = `
local count = tonumber(ARGV[3])
if not count or count < 1 or count % 1 ~= 0 then return 0 end
local previous = redis.call('MGET', KEYS[1], KEYS[6])
local revision = tonumber(previous[1] or '0')
if revision ~= tonumber(ARGV[1]) then return 0 end
local last = redis.call('LINDEX', KEYS[3], count-1)
if not last or cjson.decode(last).id ~= tonumber(ARGV[2]) then return 0 end
redis.call('SET', KEYS[2], ARGV[4], 'EX', ARGV[7])
redis.call('SET', KEYS[1], revision+1, 'EX', ARGV[7])
redis.call('LTRIM', KEYS[3], ARGV[3], -1)
redis.call('SET', KEYS[4], ARGV[6], 'EX', ARGV[7])
local events = cjson.decode(ARGV[5])
local id = tonumber(previous[2] or '0')
if #events > 0 and not previous[2] then
  local tail = redis.call('XREVRANGE', KEYS[5], '+', '-', 'COUNT', 1)
  if tail[1] then id = tonumber(string.match(tail[1][1], '^(%d+)')) end
end
for _, event in ipairs(events) do
  id = id + 1
  redis.call('XADD', KEYS[5], tostring(id)..'-0', 'data', cjson.encode(event))
end
if #events > 0 then
  redis.call('SET', KEYS[6], id, 'EX', ARGV[7])
  redis.call('XTRIM', KEYS[5], 'MAXLEN', ARGV[8])
  redis.call('EXPIRE', KEYS[5], ARGV[7])
end
redis.call('PUBLISH', KEYS[7], 'committed')
return 1`;
const EVENTS = `
local first = redis.call('XRANGE', KEYS[1], '-', '+', 'COUNT', 1)
local events = redis.call('XRANGE', KEYS[1], '('..ARGV[1]..'-0', '+', 'COUNT', 512)
return {first, events}`;

/** Shared Redis state, admission order and clock. Pub/sub is only a wakeup hint. */
export class RedisStore implements DistributedStore {
  private readonly listeners = new Set<() => void>();
  private readonly keys: Record<string, string>;
  private closed = false;
  private constructor(private readonly client: Redis, private readonly subscriber: Redis, prefix: string) {
    // One Redis Cluster hash slot is required for the multi-key Lua transactions.
    const base = `{${prefix.replace(/[{}]/g, "_")}}`;
    this.keys = Object.fromEntries(["revision", "state", "commands", "commandSeq", "clock", "wake", "events", "eventSeq", "notify", "request"].map(key => [key, `${base}:${key}`]));
    subscriber.on("message", () => { for (const listener of this.listeners) listener(); });
    subscriber.on("ready", () => { for (const listener of this.listeners) listener(); });
    // Network failures are surfaced by operations; an EventEmitter error must not crash the Function.
    client.on("error", () => {});
    subscriber.on("error", () => {});
  }

  static async create(url: string, options: { prefix?: string } = {}): Promise<RedisStore> {
    const redisOptions = { lazyConnect: true, connectTimeout: 8000, maxRetriesPerRequest: 1, enableReadyCheck: true, retryStrategy: (attempt: number) => Math.min(attempt * 200, 2000) };
    const client = new Redis(url, redisOptions);
    const subscriber = new Redis(url, redisOptions);
    const store = new RedisStore(client, subscriber, options.prefix ?? "clapping:v3");
    try {
      await Promise.all([client.connect(), subscriber.connect()]);
      await subscriber.subscribe(store.keys.notify);
      return store;
    } catch (error) {
      client.disconnect(); subscriber.disconnect(); throw error;
    }
  }

  async ping(): Promise<void> { await this.client.ping(); }

  async enqueue(command: DistributedCommand, requestId: string): Promise<number> {
    return Number(await this.client.eval(ENQUEUE, 5, this.keys.commands, this.keys.commandSeq, this.keys.notify, this.keys.clock, `${this.keys.request}:${requestId}`, JSON.stringify(command), "", TTL_SECONDS));
  }

  async read(): Promise<DistributedHead> {
    const [revision, state, commands, now, wake, eventSeq] = await this.client.eval(READ, 6, this.keys.revision, this.keys.state, this.keys.commands, this.keys.wake, this.keys.clock, this.keys.eventSeq, BATCH_SIZE) as [string, string, string[], string, string, string];
    return { revision: Number(revision), state: state ? JSON.parse(state) : null, commands: commands.map(value => JSON.parse(value)), now: Number(now), nextWakeAt: wake ? Number(wake) : null, eventSeq: Number(eventSeq) };
  }

  async commit(update: DistributedCommit): Promise<boolean> {
    return Number(await this.client.eval(COMMIT, 7, this.keys.revision, this.keys.state, this.keys.commands, this.keys.wake, this.keys.events, this.keys.eventSeq, this.keys.notify,
      update.revision, update.throughId, update.commandCount, JSON.stringify(update.state), JSON.stringify(update.deliveries), update.nextWakeAt ?? "", TTL_SECONDS, OUTBOX_LIMIT)) === 1;
  }

  async readEvents(after: number): Promise<DistributedEvents> {
    type Entry = [string, [string, string]];
    const [first, rows] = await this.client.eval(EVENTS, 1, this.keys.events, after) as [Entry[], Entry[]];
    const events: SequencedDelivery[] = rows.map(([id, fields]) => ({ ...JSON.parse(fields[1]), id: Number(id.split("-")[0]) }));
    return { events, cursor: events.at(-1)?.id ?? after, gap: first.length > 0 && Number(first[0][0].split("-")[0]) > after + 1 };
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    this.listeners.clear();
    this.subscriber.disconnect(); this.client.disconnect();
  }
}
