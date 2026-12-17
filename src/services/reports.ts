import type { Db } from '../db.js';
import { csvCell } from '../lib/spreadsheet.js';

export interface DailyRow {
  day: string;
  messages: number;
  delivered: number;
  failed: number;
  pending: number;
  segments: number;
  costCop: number;
}

const CSV_LIMIT = 200_000;

export class ReportService {
  constructor(private readonly db: Db) {}

  /** Totales por día (hora de Colombia). El costo excluye lo devuelto por fallos y cancelaciones. */
  async daily(accountId: string, from: Date, to: Date): Promise<DailyRow[]> {
    const { rows } = await this.db.query(
      `SELECT to_char((created_at AT TIME ZONE 'America/Bogota')::date, 'YYYY-MM-DD') AS day,
              count(*)::int AS messages,
              count(*) FILTER (WHERE status = 'delivered')::int AS delivered,
              count(*) FILTER (WHERE status = 'failed')::int AS failed,
              count(*) FILTER (WHERE status IN ('scheduled', 'queued', 'sent'))::int AS pending,
              coalesce(sum(segments), 0)::int AS segments,
              coalesce(sum(price_cop) FILTER (WHERE status NOT IN ('failed', 'cancelled')), 0)::float AS cost
       FROM messages
       WHERE account_id = $1 AND created_at >= $2 AND created_at < $3
       GROUP BY 1 ORDER BY 1`,
      [accountId, from, to],
    );
    return rows.map((r) => ({
      day: r.day,
      messages: r.messages,
      delivered: r.delivered,
      failed: r.failed,
      pending: r.pending,
      segments: r.segments,
      costCop: r.cost,
    }));
  }

  /** CSV de mensajes (por rango de fechas o por campaña). */
  async messagesCsv(accountId: string, filter: { from?: Date; to?: Date; campaignId?: string }): Promise<string> {
    const where = ['account_id = $1'];
    const params: unknown[] = [accountId];
    if (filter.from) {
      params.push(filter.from);
      where.push(`created_at >= $${params.length}`);
    }
    if (filter.to) {
      params.push(filter.to);
      where.push(`created_at < $${params.length}`);
    }
    if (filter.campaignId) {
      params.push(filter.campaignId);
      where.push(`campaign_id = $${params.length}`);
    }
    params.push(CSV_LIMIT);
    const { rows } = await this.db.query(
      `SELECT id, created_at, to_phone, sender, category, status, segments, price_cop, error_code, client_ref,
              send_at, sent_at, done_at, body
       FROM messages WHERE ${where.join(' AND ')} ORDER BY created_at LIMIT $${params.length}`,
      params,
    );
    const header = ['id', 'creado', 'celular', 'remitente', 'categoria', 'estado', 'segmentos', 'precio_cop', 'error', 'referencia', 'programado', 'enviado', 'finalizado', 'texto'];
    const lines = rows.map((r) =>
      [r.id, r.created_at, r.to_phone, r.sender, r.category, r.status, r.segments, r.price_cop, r.error_code, r.client_ref, r.send_at, r.sent_at, r.done_at, r.body]
        .map(csvCell)
        .join(','),
    );
    // BOM para que Excel abra bien las tildes.
    return '\uFEFF' + [header.join(','), ...lines].join('\r\n') + '\r\n';
  }
}
