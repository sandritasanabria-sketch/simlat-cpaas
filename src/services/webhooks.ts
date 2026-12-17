import { signPayload } from '../lib/crypto.js';

export interface WebhookTarget {
  url: string | null;
  secret: string;
}

export interface StatusEvent {
  event: 'message.status';
  messageId: string;
  clientRef: string | null;
  to: string;
  status: string;
  errorCode: string | null;
  segments: number;
  timestamp: string;
}

export type Notifier = (target: WebhookTarget, event: StatusEvent) => Promise<void>;

/**
 * Envía el evento firmado con HMAC-SHA256 en la cabecera X-Simlat-Signature.
 * Reintenta 3 veces con espera creciente; no bloquea el procesamiento del mensaje.
 */
export function createHttpNotifier(options: { retries?: number; baseDelayMs?: number; timeoutMs?: number } = {}): Notifier {
  const retries = options.retries ?? 3;
  const baseDelay = options.baseDelayMs ?? 1000;
  const timeout = options.timeoutMs ?? 5000;

  return async (target, event) => {
    if (!target.url) return;
    const body = JSON.stringify(event);
    const signature = signPayload(target.secret, body);
    for (let attempt = 0; attempt <= retries; attempt++) {
      try {
        const res = await fetch(target.url, {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'x-simlat-signature': signature },
          body,
          signal: AbortSignal.timeout(timeout),
        });
        if (res.ok) return;
      } catch {
        // se reintenta
      }
      if (attempt < retries) await new Promise((r) => setTimeout(r, baseDelay * 2 ** attempt));
    }
    console.warn(`Webhook no entregado tras ${retries + 1} intentos: ${target.url} (${event.messageId})`);
  };
}
