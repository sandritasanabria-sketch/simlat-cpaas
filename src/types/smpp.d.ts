declare module 'smpp' {
  import { EventEmitter } from 'node:events';
  import type { Server as NetServer } from 'node:net';

  export interface PDU {
    command: string;
    command_status: number;
    sequence_number: number;
    [field: string]: any;
    response(fields?: Record<string, unknown>): PDU;
    isResponse(): boolean;
  }

  export class Session extends EventEmitter {
    closed: boolean;
    send(pdu: PDU, cb?: (pdu: PDU) => void): boolean;
    close(cb?: () => void): void;
    destroy(cb?: () => void): void;
    pause(): void;
    resume(): void;
    bind_transceiver(fields: Record<string, unknown>, cb?: (pdu: PDU) => void): void;
    submit_sm(fields: Record<string, unknown>, cb?: (pdu: PDU) => void): void;
    deliver_sm(fields: Record<string, unknown>, cb?: (pdu: PDU) => void): void;
    enquire_link(fields?: Record<string, unknown>, cb?: (pdu: PDU) => void): void;
    unbind(fields?: Record<string, unknown>, cb?: (pdu: PDU) => void): void;
  }

  export interface Server extends NetServer {}

  export function connect(options: Record<string, unknown>, listener?: (session: Session) => void): Session;
  export function createServer(options: Record<string, unknown>, listener: (session: Session) => void): Server;

  export const ESME_ROK: number;
  export const ESME_RBINDFAIL: number;
  export const ESME_RSYSERR: number;
  export const ESME_RTHROTTLED: number;

  const smpp: {
    connect: typeof connect;
    createServer: typeof createServer;
    ESME_ROK: number;
    ESME_RBINDFAIL: number;
    ESME_RSYSERR: number;
    ESME_RTHROTTLED: number;
  };
  export default smpp;
}
