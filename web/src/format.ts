const money = new Intl.NumberFormat('es-CO', { style: 'currency', currency: 'COP', maximumFractionDigits: 2 });
const int = new Intl.NumberFormat('es-CO');
const dateTime = new Intl.DateTimeFormat('es-CO', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'America/Bogota' });

export const fmtMoney = (n: number) => money.format(n);
export const fmtInt = (n: number) => int.format(n);
export const fmtDate = (iso: string | null | undefined) => (iso ? dateTime.format(new Date(iso)) : '—');
export const fmtPhone = (p: string) => (p.startsWith('57') && p.length === 12 ? `+57 ${p.slice(2, 5)} ${p.slice(5, 8)} ${p.slice(8)}` : p);

export const CATEGORY_LABEL: Record<string, string> = {
  transactional: 'Transaccional',
  marketing: 'Marketing',
  collection: 'Cobranza',
};

export const STATUS_LABEL: Record<string, string> = {
  scheduled: 'Programado',
  queued: 'En cola',
  sent: 'Enviado',
  delivered: 'Entregado',
  failed: 'Fallido',
  cancelled: 'Cancelado',
  processing: 'En proceso',
  done: 'Terminada',
  stopped: 'Detenida',
  pending: 'En revisión',
  approved: 'Aprobada',
  rejected: 'Rechazada',
  active: 'Activa',
  suspended: 'Suspendida',
};

/** Rango de fechas de los últimos N días, en ISO. */
export function lastDays(n: number) {
  const to = new Date(Date.now() + 60_000);
  const from = new Date(to.getTime() - n * 86_400_000);
  return { from: from.toISOString(), to: to.toISOString() };
}
