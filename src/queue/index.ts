import amqp from 'amqplib';

export interface SendJob {
  messageId: string;
}

export type JobHandler = (job: SendJob) => Promise<void>;

/** Prioridad 9 para transaccionales (OTP, alertas); 1 para campañas. */
export const PRIORITY = { transactional: 9, marketing: 1, collection: 3 } as const;

export interface Queue {
  publish(job: SendJob, priority: number): Promise<void>;
  consume(handler: JobHandler, concurrency?: number): Promise<void>;
  close(): Promise<void>;
}

const QUEUE_NAME = 'sms.send';

export class RabbitQueue implements Queue {
  private constructor(
    private readonly conn: amqp.ChannelModel,
    private readonly channel: amqp.ConfirmChannel,
  ) {}

  static async connect(url: string): Promise<RabbitQueue> {
    const conn = await amqp.connect(url);
    const channel = await conn.createConfirmChannel();
    await channel.assertQueue(QUEUE_NAME, { durable: true, arguments: { 'x-max-priority': 10 } });
    return new RabbitQueue(conn, channel);
  }

  async publish(job: SendJob, priority: number): Promise<void> {
    this.channel.sendToQueue(QUEUE_NAME, Buffer.from(JSON.stringify(job)), {
      persistent: true,
      priority,
      contentType: 'application/json',
    });
    await this.channel.waitForConfirms();
  }

  async consume(handler: JobHandler, concurrency = 20): Promise<void> {
    await this.channel.prefetch(concurrency);
    await this.channel.consume(QUEUE_NAME, (msg) => {
      if (!msg) return;
      let job: SendJob;
      try {
        job = JSON.parse(msg.content.toString()) as SendJob;
      } catch {
        this.channel.nack(msg, false, false);
        return;
      }
      handler(job)
        .then(() => this.channel.ack(msg))
        .catch((err) => {
          console.error('Error procesando trabajo; se reintenta en 5 s', err);
          setTimeout(() => this.channel.nack(msg, false, true), 5000);
        });
    });
  }

  async close(): Promise<void> {
    await this.channel.close().catch(() => {});
    await this.conn.close().catch(() => {});
  }
}

/** Cola en memoria para desarrollo local y pruebas (no persiste). */
export class MemoryQueue implements Queue {
  private items: { job: SendJob; priority: number; seq: number }[] = [];
  private seq = 0;
  private handler: JobHandler | null = null;
  private running = 0;
  private concurrency = 20;
  private idleWaiters: (() => void)[] = [];

  async publish(job: SendJob, priority: number): Promise<void> {
    this.items.push({ job, priority, seq: this.seq++ });
    this.items.sort((a, b) => b.priority - a.priority || a.seq - b.seq);
    this.pump();
  }

  async consume(handler: JobHandler, concurrency = 20): Promise<void> {
    this.handler = handler;
    this.concurrency = concurrency;
    this.pump();
  }

  private pump(): void {
    if (!this.handler) return;
    while (this.running < this.concurrency && this.items.length) {
      const { job } = this.items.shift()!;
      this.running++;
      this.handler(job)
        .catch((err) => console.error('Error procesando trabajo', err))
        .finally(() => {
          this.running--;
          this.pump();
          this.notifyIdle();
        });
    }
    this.notifyIdle();
  }

  private notifyIdle(): void {
    if (this.running === 0 && this.items.length === 0) {
      const waiters = this.idleWaiters;
      this.idleWaiters = [];
      waiters.forEach((w) => w());
    }
  }

  /** Espera a que no queden trabajos (útil en pruebas). */
  idle(): Promise<void> {
    if (this.running === 0 && this.items.length === 0) return Promise.resolve();
    return new Promise((resolve) => this.idleWaiters.push(resolve));
  }

  get size(): number {
    return this.items.length;
  }

  async close(): Promise<void> {
    this.handler = null;
  }
}
