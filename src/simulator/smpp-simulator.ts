import { randomBytes } from 'node:crypto';
import smpp, { type PDU, type Server, type Session } from 'smpp';
import { decodeGsm7, decodeUcs2 } from '../lib/sms-encoding.js';

export interface SimulatorOptions {
  port: number;
  systemId: string;
  password: string;
  dlrDelayMs?: number;
  log?: (msg: string) => void;
}

export interface SubmittedPart {
  id: string;
  from: string;
  to: string;
  dataCoding: number;
  esmClass: number;
  /** Encabezado de concatenación (UDH) si el mensaje vino en partes. */
  udh: Buffer | null;
  text: string;
}

/** La librería ya separa el UDH y decodifica; aquí se corrige GSM-7 (data_coding 0). */
function partText(pdu: PDU): { text: string; udh: Buffer | null } {
  const raw = pdu.short_message;
  const message: unknown = typeof raw === 'string' || Buffer.isBuffer(raw) ? raw : raw?.message;
  const udh: Buffer | null = raw?.udh?.length ? Buffer.concat(raw.udh) : null;
  const bytes = Buffer.isBuffer(message) ? message : null;
  const str = typeof message === 'string' ? message : '';
  if ((pdu.data_coding & 0x0f) === 8) return { text: bytes ? decodeUcs2(bytes) : str, udh };
  return { text: decodeGsm7(bytes ?? Buffer.from(str, 'latin1')), udh };
}

function ts(d: Date): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${String(d.getUTCFullYear()).slice(2)}${p(d.getUTCMonth() + 1)}${p(d.getUTCDate())}${p(d.getUTCHours())}${p(d.getUTCMinutes())}`;
}

/**
 * Simulador de un centro de mensajes (SMSC) SMPP para desarrollo y pruebas.
 * - Acepta bind con las credenciales configuradas.
 * - Responde cada submit_sm y luego envía el DLR: DELIVRD, o UNDELIV si el destino termina en 0000.
 */
export class SmppSimulator {
  private server: Server | null = null;
  private sessions = new Set<Session>();
  readonly submitted: SubmittedPart[] = [];

  constructor(private readonly opts: SimulatorOptions) {}

  start(): Promise<void> {
    const log = this.opts.log ?? (() => {});
    this.server = smpp.createServer({}, (session: Session) => {
      let bound = false;
      session.on('error', () => {});
      session.on('bind_transceiver', (pdu: PDU) => {
        if (pdu.system_id !== this.opts.systemId || pdu.password !== this.opts.password) {
          session.send(pdu.response({ command_status: smpp.ESME_RBINDFAIL }));
          session.close();
          return;
        }
        bound = true;
        this.sessions.add(session);
        session.send(pdu.response({ system_id: 'SIMULADOR' }));
        log(`Cliente conectado: ${pdu.system_id}`);
      });
      session.on('enquire_link', (pdu: PDU) => session.send(pdu.response()));
      session.on('unbind', (pdu: PDU) => {
        session.send(pdu.response());
        session.close();
      });
      session.on('close', () => this.sessions.delete(session));
      session.on('submit_sm', (pdu: PDU) => {
        if (!bound) {
          session.send(pdu.response({ command_status: smpp.ESME_RBINDFAIL }));
          return;
        }
        const id = randomBytes(8).toString('hex');
        const part: SubmittedPart = {
          id,
          from: String(pdu.source_addr),
          to: String(pdu.destination_addr),
          dataCoding: pdu.data_coding,
          esmClass: pdu.esm_class,
          ...partText(pdu),
        };
        this.submitted.push(part);
        session.send(pdu.response({ message_id: id }));
        log(`submit_sm ${part.from} -> ${part.to} (${id})`);

        const fail = part.to.endsWith('0000');
        const submitDate = new Date();
        setTimeout(() => {
          if (session.closed) return;
          const stat = fail ? 'UNDELIV' : 'DELIVRD';
          const err = fail ? '001' : '000';
          const text = `id:${id} sub:001 dlvrd:${fail ? '000' : '001'} submit date:${ts(submitDate)} done date:${ts(new Date())} stat:${stat} err:${err} text:`;
          session.deliver_sm({
            source_addr: part.to,
            destination_addr: part.from,
            esm_class: 0x04,
            short_message: text,
            receipted_message_id: id,
          });
        }, this.opts.dlrDelayMs ?? 200);
      });
    });
    return new Promise((resolve) => this.server!.listen(this.opts.port, () => resolve()));
  }

  /** Simula que un usuario responde al código corto (por ejemplo "SALIR"). */
  sendMo(from: string, to: string, text: string) {
    for (const s of this.sessions) {
      s.deliver_sm({ source_addr: from, destination_addr: to, esm_class: 0, short_message: text });
    }
  }

  get port(): number {
    const addr = this.server?.address();
    return typeof addr === 'object' && addr ? addr.port : this.opts.port;
  }

  async stop(): Promise<void> {
    for (const s of this.sessions) s.close();
    await new Promise<void>((resolve) => (this.server ? this.server.close(() => resolve()) : resolve()));
  }
}
