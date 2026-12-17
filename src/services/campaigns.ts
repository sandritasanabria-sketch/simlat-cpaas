import type { Db } from '../db.js';
import { ApiError } from '../errors.js';
import { tryNormalizeColombianMobile } from '../lib/phone.js';
import { analyzeSms, transliterateToGsm } from '../lib/sms-encoding.js';
import { renderTemplate, templateVariables } from '../lib/templates.js';
import type { ParsedSheet } from '../lib/spreadsheet.js';
import type { Account, AccountService, Template } from './accounts.js';
import type { MessageService } from './messages.js';

export interface CampaignRow {
  id: string;
  account_id: string;
  upload_id: string;
  name: string;
  template_id: string;
  sender: string;
  phone_column: string;
  variable_map: Record<string, string>;
  schedule_at: Date | null;
  outside_hours: 'defer' | 'reject';
  transliterate: boolean;
  status: 'processing' | 'done' | 'stopped';
  total_rows: number;
  processed_rows: number;
  accepted: number;
  rejected: number;
  stop_reason: string | null;
  created_at: Date;
  finished_at: Date | null;
}

export function publicCampaign(c: CampaignRow) {
  return {
    id: c.id,
    name: c.name,
    templateId: c.template_id,
    sender: c.sender,
    phoneColumn: c.phone_column,
    variableMap: c.variable_map,
    scheduleAt: c.schedule_at,
    outsideHours: c.outside_hours,
    status: c.status,
    totalRows: c.total_rows,
    processedRows: c.processed_rows,
    accepted: c.accepted,
    rejected: c.rejected,
    stopReason: c.stop_reason,
    createdAt: c.created_at,
    finishedAt: c.finished_at,
  };
}

export interface CreateCampaignInput {
  name: string;
  uploadId: string;
  templateId: string;
  sender: string;
  phoneColumn: string;
  variableMap: Record<string, string>;
  scheduleAt?: Date;
  outsideHours?: 'defer' | 'reject';
  transliterate?: boolean;
}

const BATCH = 200;

/**
 * Campañas: guarda el archivo procesado, valida el mapeo y envía fila por fila en segundo plano
 * usando las mismas reglas que la API. Si el servidor se reinicia, la campaña se reanuda donde quedó.
 */
export class CampaignService {
  private running = new Set<string>();

  constructor(
    private readonly db: Db,
    private readonly accounts: AccountService,
    private readonly messages: MessageService,
  ) {}

  async saveUpload(accountId: string, fileName: string, sheet: ParsedSheet) {
    const { rows } = await this.db.query<{ id: string }>(
      `INSERT INTO campaign_uploads (account_id, file_name, columns, rows, row_count)
       VALUES ($1, $2, $3, $4, $5) RETURNING id`,
      [accountId, fileName, JSON.stringify(sheet.columns), JSON.stringify(sheet.rows), sheet.rows.length],
    );
    return {
      uploadId: rows[0]!.id,
      fileName,
      columns: sheet.columns,
      rowCount: sheet.rows.length,
      sample: sheet.rows.slice(0, 5),
      suggestedPhoneColumn: suggestPhoneColumn(sheet),
    };
  }

  private async loadUpload(accountId: string, uploadId: string) {
    const { rows } = await this.db.query<{ columns: string[]; rows: Record<string, string>[]; file_name: string }>(
      'SELECT columns, rows, file_name FROM campaign_uploads WHERE id = $1 AND account_id = $2',
      [uploadId, accountId],
    );
    if (!rows[0]) throw new ApiError(404, 'UPLOAD_NOT_FOUND', 'Archivo no encontrado');
    return rows[0];
  }

  private async template(accountId: string, templateId: string): Promise<Template> {
    const { rows } = await this.db.query<Template>('SELECT * FROM templates WHERE id = $1 AND account_id = $2', [
      templateId,
      accountId,
    ]);
    if (!rows[0]) throw new ApiError(404, 'TEMPLATE_NOT_FOUND', 'Plantilla no encontrada');
    if (rows[0].status !== 'approved') throw new ApiError(422, 'TEMPLATE_NOT_APPROVED', 'La plantilla no está aprobada');
    return rows[0];
  }

  private validateMapping(columns: string[], template: Template, input: Pick<CreateCampaignInput, 'phoneColumn' | 'variableMap'>) {
    if (!columns.includes(input.phoneColumn)) {
      throw new ApiError(400, 'INVALID_MAPPING', `La columna ${input.phoneColumn} no existe en el archivo`);
    }
    for (const v of templateVariables(template.body)) {
      const col = input.variableMap[v];
      if (!col) throw new ApiError(400, 'INVALID_MAPPING', `Falta indicar la columna para la variable {{${v}}}`);
      if (!columns.includes(col)) throw new ApiError(400, 'INVALID_MAPPING', `La columna ${col} no existe en el archivo`);
    }
  }

  private variablesFor(row: Record<string, string>, map: Record<string, string>) {
    return Object.fromEntries(Object.entries(map).map(([v, col]) => [v, row[col] ?? '']));
  }

  /** Vista previa: primeros mensajes, filas con número inválido y costo estimado. */
  async preview(account: Account, input: Omit<CreateCampaignInput, 'name'>) {
    const upload = await this.loadUpload(account.id, input.uploadId);
    const template = await this.template(account.id, input.templateId);
    this.validateMapping(upload.columns, template, input);
    if (!(await this.accounts.isSenderAllowed(account.id, input.sender))) {
      throw new ApiError(403, 'SENDER_NOT_ALLOWED', `El remitente ${input.sender} no está aprobado para esta cuenta`);
    }

    let segments = 0;
    let invalidPhones = 0;
    let renderErrors = 0;
    const samples: { row: number; to: string | null; text: string; segments: number; encoding: string }[] = [];
    upload.rows.forEach((row, i) => {
      const to = tryNormalizeColombianMobile(row[input.phoneColumn] ?? '');
      if (!to) invalidPhones++;
      try {
        let text = renderTemplate(template.body, this.variablesFor(row, input.variableMap));
        if (input.transliterate) text = transliterateToGsm(text);
        const info = analyzeSms(text);
        if (to) segments += info.segments;
        if (samples.length < 3) samples.push({ row: i + 2, to, text, segments: info.segments, encoding: info.encoding });
      } catch {
        renderErrors++;
      }
    });
    const price = Number(account.sms_price_cop);
    return {
      totalRows: upload.rows.length,
      invalidPhones,
      renderErrors,
      estimatedSegments: segments,
      estimatedCostCop: Number((segments * price).toFixed(2)),
      balanceCop: Number(account.balance_cop),
      category: template.category,
      samples,
    };
  }

  async create(account: Account, input: CreateCampaignInput) {
    if (account.status !== 'active') throw new ApiError(403, 'ACCOUNT_SUSPENDED', 'La cuenta está suspendida');
    const upload = await this.loadUpload(account.id, input.uploadId);
    const template = await this.template(account.id, input.templateId);
    this.validateMapping(upload.columns, template, input);
    if (!(await this.accounts.isSenderAllowed(account.id, input.sender))) {
      throw new ApiError(403, 'SENDER_NOT_ALLOWED', `El remitente ${input.sender} no está aprobado para esta cuenta`);
    }
    const { rows } = await this.db.query<CampaignRow>(
      `INSERT INTO campaigns (account_id, upload_id, name, template_id, sender, phone_column, variable_map,
                              schedule_at, outside_hours, transliterate, total_rows)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11) RETURNING *`,
      [
        account.id,
        input.uploadId,
        input.name,
        input.templateId,
        input.sender,
        input.phoneColumn,
        JSON.stringify(input.variableMap),
        input.scheduleAt ?? null,
        input.outsideHours ?? 'defer',
        input.transliterate ?? false,
        upload.rows.length,
      ],
    );
    const campaign = rows[0]!;
    this.launch(campaign.id);
    return campaign;
  }

  async list(accountId: string, limit = 50) {
    const { rows } = await this.db.query<CampaignRow>(
      'SELECT * FROM campaigns WHERE account_id = $1 ORDER BY created_at DESC LIMIT $2',
      [accountId, limit],
    );
    return rows;
  }

  async get(accountId: string, id: string) {
    const { rows } = await this.db.query<CampaignRow>('SELECT * FROM campaigns WHERE id = $1 AND account_id = $2', [
      id,
      accountId,
    ]);
    if (!rows[0]) throw new ApiError(404, 'CAMPAIGN_NOT_FOUND', 'Campaña no encontrada');
    return rows[0];
  }

  async statusBreakdown(campaignId: string) {
    const { rows } = await this.db.query<{ status: string; messages: number; segments: number; cost_cop: number }>(
      `SELECT status, count(*)::int AS messages, sum(segments)::int AS segments, sum(price_cop)::float AS cost_cop
       FROM messages WHERE campaign_id = $1 GROUP BY status ORDER BY status`,
      [campaignId],
    );
    return rows;
  }

  async errors(accountId: string, id: string, limit = 1000) {
    await this.get(accountId, id);
    const { rows } = await this.db.query(
      `SELECT row_number AS "rowNumber", phone, code, message FROM campaign_errors
       WHERE campaign_id = $1 ORDER BY row_number LIMIT $2`,
      [id, limit],
    );
    return rows;
  }

  async stop(accountId: string, id: string) {
    const { rows } = await this.db.query<CampaignRow>(
      `UPDATE campaigns SET status = 'stopped', stop_reason = 'Detenida por el cliente', finished_at = now()
       WHERE id = $1 AND account_id = $2 AND status = 'processing' RETURNING *`,
      [id, accountId],
    );
    if (!rows[0]) throw new ApiError(409, 'NOT_STOPPABLE', 'La campaña ya terminó');
    return rows[0];
  }

  /** Reanuda campañas que quedaron a medias (por ejemplo, tras reiniciar el servidor). */
  async resumePending() {
    const { rows } = await this.db.query<{ id: string }>(`SELECT id FROM campaigns WHERE status = 'processing'`);
    rows.forEach((r) => this.launch(r.id));
    return rows.length;
  }

  /** Para pruebas: espera a que terminen las campañas en curso. */
  async idle() {
    while (this.running.size) await new Promise((r) => setTimeout(r, 25));
  }

  private launch(id: string) {
    if (this.running.has(id)) return;
    this.running.add(id);
    this.process(id)
      .catch((err) => console.error(`Error procesando campaña ${id}`, err))
      .finally(() => this.running.delete(id));
  }

  private async process(id: string) {
    const { rows } = await this.db.query<CampaignRow>('SELECT * FROM campaigns WHERE id = $1', [id]);
    const campaign = rows[0];
    if (!campaign || campaign.status !== 'processing') return;
    const upload = await this.loadUpload(campaign.account_id, campaign.upload_id);
    const cache = new Map<string, Template>();

    let index = campaign.processed_rows;
    while (index < upload.rows.length) {
      const account = await this.accounts.get(campaign.account_id);
      const current = await this.db.query<{ status: string }>('SELECT status FROM campaigns WHERE id = $1', [id]);
      if (current.rows[0]?.status !== 'processing') return; // detenida

      const end = Math.min(index + BATCH, upload.rows.length);
      let accepted = 0;
      let rejected = 0;
      let stopReason: string | null = null;
      for (; index < end; index++) {
        const row = upload.rows[index]!;
        const rowNumber = index + 2; // fila en Excel (la 1 es el encabezado)
        try {
          await this.messages.submit(
            account,
            {
              to: row[campaign.phone_column] ?? '',
              templateId: campaign.template_id,
              variables: this.variablesFor(row, campaign.variable_map),
              sender: campaign.sender,
              scheduleAt: campaign.schedule_at ?? undefined,
              outsideHours: campaign.outside_hours,
              transliterate: campaign.transliterate,
              clientRef: `fila-${rowNumber}`,
              campaignId: id,
              campaignRow: rowNumber,
            },
            cache,
          );
          accepted++;
        } catch (err) {
          if (!(err instanceof ApiError)) throw err;
          if (err.code === 'DUPLICATE_CAMPAIGN_ROW') continue;
          rejected++;
          await this.db.query(
            `INSERT INTO campaign_errors (campaign_id, row_number, phone, code, message) VALUES ($1, $2, $3, $4, $5)
             ON CONFLICT DO NOTHING`,
            [id, rowNumber, row[campaign.phone_column] ?? null, err.code, err.message],
          );
          if (err.code === 'INSUFFICIENT_BALANCE' || err.code === 'ACCOUNT_SUSPENDED') {
            stopReason = err.code === 'INSUFFICIENT_BALANCE' ? 'Saldo insuficiente' : 'Cuenta suspendida';
            index++;
            break;
          }
        }
      }
      await this.db.query(
        `UPDATE campaigns SET processed_rows = $2, accepted = accepted + $3, rejected = rejected + $4,
           status = CASE WHEN $5::text IS NOT NULL THEN 'stopped' WHEN $2 >= total_rows THEN 'done' ELSE status END,
           stop_reason = coalesce($5::text, stop_reason),
           finished_at = CASE WHEN $5::text IS NOT NULL OR $2 >= total_rows THEN now() ELSE finished_at END
         WHERE id = $1`,
        [id, index, accepted, rejected, stopReason],
      );
      if (stopReason) return;
    }
    await this.db.query(
      `UPDATE campaigns SET status = 'done', finished_at = coalesce(finished_at, now()) WHERE id = $1 AND status = 'processing'`,
      [id],
    );
  }
}

/** Sugiere la columna del celular buscando nombres comunes o la que más números válidos tenga. */
export function suggestPhoneColumn(sheet: ParsedSheet): string | null {
  const byName = sheet.columns.find((c) => /celular|m[oó]vil|tel[eé]fono|n[uú]mero|phone|cel\b/i.test(c));
  if (byName) return byName;
  const sample = sheet.rows.slice(0, 50);
  let best: string | null = null;
  let bestScore = 0;
  for (const c of sheet.columns) {
    const score = sample.filter((r) => tryNormalizeColombianMobile(r[c] ?? '')).length;
    if (score > bestScore) {
      best = c;
      bestScore = score;
    }
  }
  return best;
}
