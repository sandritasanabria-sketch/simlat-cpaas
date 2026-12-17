import { EventEmitter } from 'node:events';
import { randomInt } from 'node:crypto';
import smpp, { type PDU, type Session } from 'smpp';
import { decodeGsm7, decodeUcs2, encodeGsm7, encodeUcs2, isGsm7, splitGsm, splitUcs2 } from '../lib/sms-encoding.js';

export interface SmppClientOptions {
  host: string;
  port: number;
  systemId: string;
  password: string;
  throughputPerSecond: number;
  reconnectDelayMs?: number;
  enquireLinkMs?: number;
}

export interface DeliveryReport {
  providerMessageId: string;
  stat: string;
  err: string;
  delivered: boolean;
}

export interface MobileOriginated {
  from: string;
  to: string;
  text: string;
}

export class SmppSubmitError extends Error {
  constructor(public readonly commandStatus: number) {
    super(`submit_sm rechazado con estado ${commandStatus}`);
  }
}

const ESM_UDHI = 0x40;
const ESM_DELIVERY_RECEIPT = 0x04;

/** Interpreta el texto estándar de un recibo de entrega SMPP. */
export function parseReceipt(text: string): { id?: string; stat?: string; err?: string } {
  const get = (key: string) => new RegExp(`${key}:(\\S+)`, 'i').exec(text)?.[1];
  return { id: get('id'), stat: get('stat')?.toUpperCase(), err: get('err') };
}

function pduText(pdu: PDU): string {
  const raw = pdu.short_message ?? pdu.message_payload;
  if (!raw) return '';
  if (typeof raw === 'string') return raw;
  if (Buffer.isBuffer(raw)) return (pdu.data_coding & 0x0f) === 8 ? decodeUcs2(raw) : decodeGsm7(raw);
  if (typeof raw.message === 'string') return raw.message;
  if (Buffer.isBuffer(raw.message)) return raw.message.toString('latin1');
  return '';
}

/**
 * Cliente SMPP 3.4 en modo transceiver: envía (submit_sm) y recibe DLR y respuestas (deliver_sm)
 * por la misma conexión. Reconecta solo y limita la velocidad de envío (TPS del proveedor).
 */
export class SmppClient extends EventEmitter {
  private session: Session | null = null;
  private bound = false;
  private stopping = false;
  private enquireTimer: NodeJS.Timeout | null = null;
  private nextSlot = 0;
  private waiters: (() => void)[] = [];

  constructor(private readonly opts: SmppClientOptions) {
    super();
  }

  get isBound(): boolean {
    return this.bound;
  }

  start(): Promise<void> {
    this.stopping = false;
    return new Promise((resolve) => {
      this.waiters.push(resolve);
      this.connect();
    });
  }

  private connect() {
    if (this.stopping) return;
    const session = smpp.connect({ host: this.opts.host, port: this.opts.port, connectTimeout: 10_000 });
    this.session = session;

    session.on('connect', () => {
      session.bind_transceiver({ system_id: this.opts.systemId, password: this.opts.password }, (pdu: PDU) => {
        if (pdu.command_status !== 0) {
          this.emit('error', new Error(`bind_transceiver rechazado (estado ${pdu.command_status})`));
          session.close();
          return;
        }
        this.bound = true;
        this.emit('bound');
        const waiters = this.waiters;
        this.waiters = [];
        waiters.forEach((w) => w());
        this.enquireTimer = setInterval(() => session.enquire_link({}), this.opts.enquireLinkMs ?? 30_000);
      });
    });

    session.on('deliver_sm', (pdu: PDU) => {
      session.send(pdu.response());
      this.handleDeliver(pdu);
    });
    session.on('enquire_link', (pdu: PDU) => session.send(pdu.response()));
    session.on('unbind', (pdu: PDU) => {
      session.send(pdu.response());
      session.close();
    });
    session.on('error', (err: Error) => this.emit('connection_error', err));
    session.on('close', () => {
      this.bound = false;
      if (this.enquireTimer) clearInterval(this.enquireTimer);
      this.enquireTimer = null;
      if (!this.stopping) setTimeout(() => this.connect(), this.opts.reconnectDelayMs ?? 3000);
    });
  }

  private handleDeliver(pdu: PDU) {
    const text = pduText(pdu);
    if (pdu.esm_class & ESM_DELIVERY_RECEIPT) {
      const parsed = parseReceipt(text);
      const id = pdu.receipted_message_id ? String(pdu.receipted_message_id).replace(/\0/g, '') : parsed.id;
      if (!id) return;
      const stat = parsed.stat ?? 'UNKNOWN';
      const dlr: DeliveryReport = { providerMessageId: id, stat, err: parsed.err ?? '000', delivered: stat === 'DELIVRD' };
      this.emit('dlr', dlr);
    } else {
      const mo: MobileOriginated = { from: String(pdu.source_addr), to: String(pdu.destination_addr), text };
      this.emit('mo', mo);
    }
  }

  private async throttle() {
    const interval = 1000 / Math.max(1, this.opts.throughputPerSecond);
    const now = Date.now();
    const slot = Math.max(now, this.nextSlot);
    this.nextSlot = slot + interval;
    if (slot > now) await new Promise((r) => setTimeout(r, slot - now));
  }

  private submitPdu(fields: Record<string, unknown>): Promise<string> {
    return new Promise((resolve, reject) => {
      const session = this.session;
      if (!session || !this.bound) return reject(new Error('Sin conexión SMPP'));
      const timer = setTimeout(() => reject(new Error('Tiempo de espera agotado en submit_sm')), 30_000);
      session.submit_sm(fields, (pdu: PDU) => {
        clearTimeout(timer);
        if (pdu.command_status !== 0) reject(new SmppSubmitError(pdu.command_status));
        else resolve(String(pdu.message_id));
      });
    });
  }

  /**
   * Envía el texto (dividido en partes con UDH si es largo) y devuelve el id del proveedor de cada parte.
   * onPartAccepted se llama apenas el proveedor acepta cada parte, para registrar el id antes del DLR.
   */
  async send(
    from: string,
    to: string,
    text: string,
    onPartAccepted?: (providerId: string) => Promise<void>,
  ): Promise<string[]> {
    const gsm = isGsm7(text);
    const parts = gsm ? splitGsm(text) : splitUcs2(text);
    const ref = randomInt(0, 256);
    const ids: string[] = [];
    const sourceTon = /^\d+$/.test(from) ? 3 : 5; // 3 = abreviado (código corto), 5 = alfanumérico

    for (let i = 0; i < parts.length; i++) {
      await this.throttle();
      const payload = gsm ? encodeGsm7(parts[i]!) : encodeUcs2(parts[i]!);
      const udh = parts.length > 1 ? Buffer.from([0x05, 0x00, 0x03, ref, parts.length, i + 1]) : null;
      const id = await this.submitPdu({
        source_addr_ton: sourceTon,
        source_addr_npi: 0,
        source_addr: from,
        dest_addr_ton: 1,
        dest_addr_npi: 1,
        destination_addr: to,
        esm_class: udh ? ESM_UDHI : 0,
        data_coding: gsm ? 0 : 8,
        registered_delivery: 1,
        short_message: udh ? Buffer.concat([udh, payload]) : payload,
      });
      ids.push(id);
      if (onPartAccepted) await onPartAccepted(id);
    }
    return ids;
  }

  async stop(): Promise<void> {
    this.stopping = true;
    if (this.enquireTimer) clearInterval(this.enquireTimer);
    const session = this.session;
    if (!session) return;
    await new Promise<void>((resolve) => {
      if (!this.bound) {
        session.close(() => resolve());
        return;
      }
      const t = setTimeout(() => session.close(() => resolve()), 1000);
      session.unbind({}, () => {
        clearTimeout(t);
        session.close(() => resolve());
      });
    });
    this.bound = false;
  }
}
