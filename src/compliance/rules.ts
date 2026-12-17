import { isColombianHoliday } from '../lib/holidays-co.js';

/**
 * Reglas de contacto en Colombia.
 *
 * Ley 2300 de 2023, art. 3 y 5: la cobranza y la publicidad solo pueden contactar
 *   lunes a viernes de 7:00 a 19:00 y sábados de 8:00 a 15:00 (hora de Colombia),
 *   nunca domingos ni festivos. En cobranza, máximo un contacto al día por persona.
 * Art. 8: transacciones, alertas de fraude y la información solicitada (OTP) quedan exceptuadas.
 */
export type MessageCategory = 'transactional' | 'marketing' | 'collection';

export const CATEGORIES: readonly MessageCategory[] = ['transactional', 'marketing', 'collection'];

const BOGOTA_OFFSET_MS = -5 * 60 * 60 * 1000; // Colombia no usa horario de verano.

interface LocalParts {
  ymd: string;
  dow: number; // 0 domingo
  minutes: number; // minutos desde medianoche local
}

export function bogotaParts(instant: Date): LocalParts {
  const local = new Date(instant.getTime() + BOGOTA_OFFSET_MS);
  return {
    ymd: local.toISOString().slice(0, 10),
    dow: local.getUTCDay(),
    minutes: local.getUTCHours() * 60 + local.getUTCMinutes(),
  };
}

export function bogotaDate(instant: Date): string {
  return bogotaParts(instant).ymd;
}

/** Convierte una fecha local de Bogotá + minutos al instante UTC. */
function bogotaInstant(ymd: string, minutes: number): Date {
  const [y, m, d] = ymd.split('-').map(Number) as [number, number, number];
  return new Date(Date.UTC(y, m - 1, d, 0, minutes) - BOGOTA_OFFSET_MS);
}

/** Ventana permitida del día en minutos [inicio, fin), o null si no se puede contactar. */
export function contactWindow(ymd: string, dow: number): [number, number] | null {
  if (dow === 0 || isColombianHoliday(ymd)) return null;
  if (dow === 6) return [8 * 60, 15 * 60];
  return [7 * 60, 19 * 60];
}

export function requiresContactHours(category: MessageCategory): boolean {
  return category !== 'transactional';
}

export function isWithinContactHours(instant: Date): boolean {
  const p = bogotaParts(instant);
  const w = contactWindow(p.ymd, p.dow);
  return !!w && p.minutes >= w[0] && p.minutes < w[1];
}

/** Siguiente instante permitido (el mismo si ya está dentro de la ventana). */
export function nextAllowedInstant(instant: Date): Date {
  if (isWithinContactHours(instant)) return instant;
  for (let i = 0; i < 15; i++) {
    const day = new Date(instant.getTime() + i * 86_400_000);
    const p = bogotaParts(day);
    const w = contactWindow(p.ymd, p.dow);
    if (!w) continue;
    const start = bogotaInstant(p.ymd, w[0]);
    const end = bogotaInstant(p.ymd, w[1]);
    if (instant < start) return start;
    if (instant < end) return instant;
  }
  throw new Error('No se encontró una ventana de contacto en los próximos 15 días');
}

export type ComplianceDecision =
  | { action: 'send'; at: Date }
  | { action: 'defer'; at: Date; reason: string }
  | { action: 'reject'; code: string; reason: string };

export interface ComplianceInput {
  category: MessageCategory;
  requestedAt: Date; // cuándo se quiere enviar (ahora o la fecha programada)
  now: Date;
  optedOut: boolean;
  /** Mensajes de cobranza ya aceptados a ese número en la fecha local indicada (YYYY-MM-DD). */
  collectionContactsOn: (ymd: string) => number | Promise<number>;
  outsideHours: 'defer' | 'reject';
}

export async function evaluateCompliance(input: ComplianceInput): Promise<ComplianceDecision> {
  const { category } = input;
  if (input.optedOut && category !== 'transactional') {
    return { action: 'reject', code: 'OPTED_OUT', reason: 'El destinatario pidió no recibir más mensajes (opt-out)' };
  }

  const requested = input.requestedAt > input.now ? input.requestedAt : input.now;
  let decision: ComplianceDecision;
  if (!requiresContactHours(category) || isWithinContactHours(requested)) {
    decision = { action: 'send', at: requested };
  } else if (input.outsideHours === 'reject') {
    return {
      action: 'reject',
      code: 'OUTSIDE_CONTACT_HOURS',
      reason: 'Ley 2300 de 2023: fuera del horario permitido (L-V 7:00-19:00, sáb 8:00-15:00, sin domingos ni festivos)',
    };
  } else {
    decision = {
      action: 'defer',
      at: nextAllowedInstant(requested),
      reason: 'Fuera del horario permitido; se programa para la siguiente ventana',
    };
  }

  if (category === 'collection' && (await input.collectionContactsOn(bogotaDate(decision.at))) >= 1) {
    return {
      action: 'reject',
      code: 'COLLECTION_DAILY_LIMIT',
      reason: 'Ley 2300 de 2023: máximo un contacto de cobranza al día por persona',
    };
  }
  return decision;
}
