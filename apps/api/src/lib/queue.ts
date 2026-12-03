/**
 * Message queue for bulk sending.
 *
 * - RABBITMQ_URL set  → RabbitMQ (amqplib): durable queues, persistent messages, publisher confirms,
 *   per-consumer prefetch, delayed retries through TTL'd retry queues, and a dead-letter queue for
 *   messages a handler crashes on. Reconnects automatically.
 * - otherwise         → an in-process queue with the same semantics (good for dev / single server).
 *
 * The database stays the source of truth (Delivery rows); the queue only carries delivery ids. If the
 * broker is down, publishing fails softly and the outbox sweeper re-publishes later.
 *
 * Topology for each logical queue `q`:
 *   q              main queue            (dead-letters to q.dead)
 *   q.retry.30s    \
 *   q.retry.2m      > delay queues: message TTL, then dead-lettered back to q
 *   q.retry.10m    /
 *   q.dead         parking lot for messages a consumer could not process at all
 */
import amqp, { type Channel, type ChannelModel, type ConfirmChannel, type ConsumeMessage } from 'amqplib';

export const RETRY_TIERS = [30_000, 120_000, 600_000] as const;
const tierName = (ms: number) => (ms >= 60_000 ? `${ms / 60_000}m` : `${ms / 1000}s`);

export type Handler<T> = (msg: T, info: { redelivered: boolean }) => Promise<void>;
interface Consumer { queue: string; prefetch: number; handler: Handler<any> }
export interface QueueStats { queue: string; ready: number; consumers: number; retrying: number; dead: number }

export interface QueueDriver {
  readonly kind: 'rabbitmq' | 'memory';
  connected(): boolean;
  /** Publishes and waits for the broker to confirm the messages are stored. */
  publish(queue: string, messages: unknown[], opts?: { delayMs?: number }): Promise<void>;
  consume<T>(queue: string, handler: Handler<T>, opts?: { prefetch?: number }): void;
  stats(queues: string[]): Promise<QueueStats[]>;
  close(): Promise<void>;
}

// ---------------------------------------------------------------------------
// RabbitMQ
// ---------------------------------------------------------------------------
class RabbitDriver implements QueueDriver {
  readonly kind = 'rabbitmq' as const;
  private conn: Awaited<ReturnType<typeof connectRecovering>> | null = null;
  private pub: ConfirmChannel | null = null;
  private admin: Channel | null = null;
  private consumers: Consumer[] = [];
  private asserted = new Set<string>();
  private model: ChannelModel | null = null;
  private isUp = false;

  constructor(private url: string, private log: (m: string) => void) {}

  async start() {
    this.conn = await connectRecovering(this.url, async (model) => {
      // Runs after every (re)connect: rebuild channels, topology and consumers
      this.model = model;
      this.asserted.clear();
      this.pub = await model.createConfirmChannel();
      this.admin = await model.createChannel();
      for (const ch of [this.pub, this.admin]) ch.on('error', (e: Error) => this.log(`channel error: ${e.message}`));
      for (const c of this.consumers) await this.startConsumer(c);
    });
    this.conn.on('connect', () => { this.isUp = true; this.log('connected to RabbitMQ'); });
    this.conn.on('disconnect', (e: Error) => { this.isUp = false; this.pub = null; this.admin = null; this.log(`disconnected: ${e?.message ?? 'closed'} — reconnecting`); });
    this.conn.on('reconnect-scheduled', ({ attempt, delay }: { attempt: number; delay: number }) => attempt % 5 === 1 && this.log(`broker unreachable, retry #${attempt} in ${Math.round(delay / 1000)}s`));
    this.conn.on('error', (e: Error) => this.log(`connection error: ${e.message}`));
    this.conn.on('handler-error', (e: Error) => this.log(`handler error: ${e.message}`));
  }

  connected() { return this.isUp && !!this.pub; }

  private async topology(ch: Channel, q: string) {
    if (this.asserted.has(q)) return;
    await ch.assertQueue(`${q}.dead`, { durable: true });
    await ch.assertQueue(q, { durable: true, arguments: { 'x-dead-letter-exchange': '', 'x-dead-letter-routing-key': `${q}.dead` } });
    for (const ms of RETRY_TIERS) {
      await ch.assertQueue(`${q}.retry.${tierName(ms)}`, { durable: true, arguments: { 'x-message-ttl': ms, 'x-dead-letter-exchange': '', 'x-dead-letter-routing-key': q } });
    }
    this.asserted.add(q);
  }

  async publish(queue: string, messages: unknown[], opts: { delayMs?: number } = {}) {
    const ch = this.pub;
    if (!ch || !this.isUp) throw new Error('RabbitMQ is not connected');
    await this.topology(ch, queue);
    const target = opts.delayMs ? `${queue}.retry.${tierName(RETRY_TIERS.find((t) => t >= opts.delayMs!) ?? RETRY_TIERS[RETRY_TIERS.length - 1])}` : queue;
    for (let i = 0; i < messages.length; i++) {
      const ok = ch.sendToQueue(target, Buffer.from(JSON.stringify(messages[i])), { persistent: true, contentType: 'application/json', timestamp: Math.floor(Date.now() / 1000) });
      if (!ok) await new Promise((r) => ch.once('drain', r)); // respect back-pressure
      if (i % 500 === 499) await ch.waitForConfirms();
    }
    await ch.waitForConfirms();
  }

  consume<T>(queue: string, handler: Handler<T>, opts: { prefetch?: number } = {}) {
    const c = { queue, handler, prefetch: opts.prefetch ?? 10 };
    this.consumers.push(c);
    if (this.model) void this.startConsumer(c).catch((e) => this.log(`consumer ${queue} failed to start: ${e.message}`));
  }

  private async startConsumer(c: Consumer) {
    const ch = await this.model!.createChannel();
    ch.on('error', (e: Error) => this.log(`consumer channel error: ${e.message}`));
    await this.topology(ch, c.queue);
    await ch.prefetch(c.prefetch);
    await ch.consume(c.queue, async (m: ConsumeMessage | null) => {
      if (!m) return; // consumer cancelled by the broker
      let body: unknown;
      try { body = JSON.parse(m.content.toString()); } catch { ch.nack(m, false, false); return; } // malformed → dead-letter
      try {
        await c.handler(body, { redelivered: m.fields.redelivered });
        ch.ack(m);
      } catch (e) {
        this.log(`handler for ${c.queue} crashed, dead-lettering: ${(e as Error).message}`);
        try { ch.nack(m, false, false); } catch { /* channel gone; broker redelivers */ }
      }
    }, { noAck: false });
  }

  async stats(queues: string[]) {
    const ch = this.admin;
    if (!ch) return queues.map((queue) => ({ queue, ready: 0, consumers: 0, retrying: 0, dead: 0 }));
    const out: QueueStats[] = [];
    for (const q of queues) {
      await this.topology(ch, q);
      const main = await ch.checkQueue(q);
      const dead = await ch.checkQueue(`${q}.dead`);
      let retrying = 0;
      for (const ms of RETRY_TIERS) retrying += (await ch.checkQueue(`${q}.retry.${tierName(ms)}`)).messageCount;
      out.push({ queue: q, ready: main.messageCount, consumers: main.consumerCount, retrying, dead: dead.messageCount });
    }
    return out;
  }

  async close() { await this.conn?.close().catch(() => {}); }
}

const connectRecovering = (url: string, setup: (m: ChannelModel) => Promise<void>) =>
  amqp.connect(url, { recovery: { initialDelay: 500, maxDelay: 30_000, maxRetries: Infinity, waitForConnect: false, setup } });

// ---------------------------------------------------------------------------
// In-process fallback (same contract, nothing survives a restart → the sweeper re-publishes)
// ---------------------------------------------------------------------------
class MemoryDriver implements QueueDriver {
  readonly kind = 'memory' as const;
  private queues = new Map<string, unknown[]>();
  private handlers = new Map<string, { handler: Handler<any>; prefetch: number; active: number }>();
  private delayed = new Map<string, number>();
  private dead = new Map<string, number>();

  connected() { return true; }

  async publish(queue: string, messages: unknown[], opts: { delayMs?: number } = {}) {
    if (opts.delayMs) {
      this.delayed.set(queue, (this.delayed.get(queue) ?? 0) + messages.length);
      setTimeout(() => { this.delayed.set(queue, (this.delayed.get(queue) ?? 0) - messages.length); void this.publish(queue, messages); }, opts.delayMs).unref();
      return;
    }
    const q = this.queues.get(queue) ?? [];
    q.push(...messages.map((m) => JSON.parse(JSON.stringify(m))));
    this.queues.set(queue, q);
    this.pump(queue);
  }

  consume<T>(queue: string, handler: Handler<T>, opts: { prefetch?: number } = {}) {
    this.handlers.set(queue, { handler, prefetch: opts.prefetch ?? 10, active: 0 });
    this.pump(queue);
  }

  private pump(queue: string) {
    const h = this.handlers.get(queue);
    const q = this.queues.get(queue);
    if (!h || !q) return;
    while (h.active < h.prefetch && q.length) {
      const msg = q.shift();
      h.active++;
      void h.handler(msg, { redelivered: false })
        .catch((e) => { console.error(`[queue] handler for ${queue} crashed:`, (e as Error).message); this.dead.set(queue, (this.dead.get(queue) ?? 0) + 1); })
        .finally(() => { h.active--; this.pump(queue); });
    }
  }

  async stats(queues: string[]) {
    return queues.map((q) => ({ queue: q, ready: this.queues.get(q)?.length ?? 0, consumers: this.handlers.has(q) ? 1 : 0, retrying: this.delayed.get(q) ?? 0, dead: this.dead.get(q) ?? 0 }));
  }

  async close() { this.handlers.clear(); }
}

// ---------------------------------------------------------------------------
let driver: QueueDriver | null = null;

export async function startQueue(log: (m: string) => void = (m) => console.log(`[queue] ${m}`)): Promise<QueueDriver> {
  if (driver) return driver;
  const url = process.env.RABBITMQ_URL;
  if (url) {
    const d = new RabbitDriver(url, log);
    await d.start();
    driver = d;
    log(`using RabbitMQ at ${url.replace(/\/\/[^@]*@/, '//***@')}`);
  } else {
    driver = new MemoryDriver();
    log('RABBITMQ_URL not set — using the in-process queue (fine for one server; set RABBITMQ_URL in production)');
  }
  return driver;
}

export function queue(): QueueDriver {
  if (!driver) throw new Error('Queue not started');
  return driver;
}
