import type { Db } from '../db.js';
import { tryNormalizeColombianMobile } from '../lib/phone.js';
import type { MessageService } from '../services/messages.js';
import type { Queue, SendJob } from '../queue/index.js';
import { SmppSubmitError, type DeliveryReport, type MobileOriginated, type SmppClient } from './smpp-client.js';

const OPT_OUT_KEYWORDS = /^\s*(SALIR|STOP|BAJA|CANCELAR|NO MAS|NO MÁS)\b/i;

export interface SmsWorkerOptions {
  db: Db;
  queue: Queue;
  messages: MessageService;
  smpp: SmppClient;
  providerName: string;
  schedulerIntervalMs?: number;
  log?: (msg: string) => void;
}

/** Conecta la cola con el proveedor SMPP: envía, aplica DLR, procesa respuestas y libera programados. */
export class SmsWorker {
  private schedulerTimer: NodeJS.Timeout | null = null;
  private readonly log: (msg: string) => void;

  constructor(private readonly o: SmsWorkerOptions) {
    this.log = o.log ?? ((m) => console.log(m));
  }

  async start(concurrency = 20) {
    this.o.smpp.on('dlr', (dlr: DeliveryReport) => void this.onDlr(dlr, 0));
    this.o.smpp.on('mo', (mo: MobileOriginated) => void this.onMo(mo).catch((e) => console.error('Error en MO', e)));
    await this.o.queue.consume((job) => this.handle(job), concurrency);
    const interval = this.o.schedulerIntervalMs ?? 15_000;
    const tick = () =>
      this.o.messages
        .promoteScheduled()
        .then((n) => n && this.log(`Programados liberados: ${n}`))
        .catch((e) => console.error('Error liberando programados', e));
    this.schedulerTimer = setInterval(tick, interval);
    await tick();
  }

  stop() {
    if (this.schedulerTimer) clearInterval(this.schedulerTimer);
  }

  async handle(job: SendJob): Promise<void> {
    const msg = await this.o.messages.claimForSending(job.messageId, this.o.providerName);
    if (!msg) return; // ya procesado o cancelado
    try {
      await this.o.smpp.send(msg.sender, msg.to_phone, msg.body, (pid) => this.o.messages.appendProviderId(msg.id, pid));
    } catch (err) {
      const code = err instanceof SmppSubmitError ? `SMPP_${err.commandStatus}` : 'SUBMIT_ERROR';
      await this.o.messages.markFailed(msg.id, code, (err as Error).message);
    }
  }

  private async onDlr(dlr: DeliveryReport, attempt: number): Promise<void> {
    try {
      const res = await this.o.messages.applyDeliveryReport(dlr.providerMessageId, dlr.delivered, dlr.err);
      if (res === 'unknown' && attempt < 5) {
        setTimeout(() => void this.onDlr(dlr, attempt + 1), 500 * (attempt + 1));
      }
    } catch (err) {
      console.error('Error aplicando DLR', err);
    }
  }

  /** Respuestas al código corto: SALIR/STOP/BAJA agregan al número a la lista de exclusión. */
  private async onMo(mo: MobileOriginated): Promise<void> {
    const from = tryNormalizeColombianMobile(mo.from);
    if (!from) return;
    // Cuentas que usan ese remitente y le escribieron a este número en los últimos 90 días.
    const { rows } = await this.o.db.query<{ account_id: string }>(
      `SELECT DISTINCT m.account_id FROM messages m
       WHERE m.sender = $1 AND m.to_phone = $2 AND m.created_at > now() - interval '90 days'`,
      [mo.to, from],
    );
    const accountIds = rows.map((r) => r.account_id);
    await this.o.db.query(
      `INSERT INTO inbound_messages (account_id, from_phone, to_sender, body) VALUES ($1, $2, $3, $4)`,
      [accountIds.length === 1 ? accountIds[0] : null, from, mo.to, mo.text],
    );
    if (!OPT_OUT_KEYWORDS.test(mo.text)) return;
    for (const accountId of accountIds) {
      await this.o.db.query(
        `INSERT INTO opt_outs (account_id, phone, source) VALUES ($1, $2, 'sms') ON CONFLICT DO NOTHING`,
        [accountId, from],
      );
    }
    this.log(`Opt-out por SMS de ${from} para ${accountIds.length} cuenta(s)`);
  }
}
