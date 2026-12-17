import type { Db } from '../db.js';
import { withTransaction } from '../db.js';
import { ApiError } from '../errors.js';
import { generateApiKey, generateSecret, hashApiKey } from '../lib/crypto.js';
import { normalizeColombianMobile, InvalidPhoneError } from '../lib/phone.js';
import { templateVariables } from '../lib/templates.js';
import type { MessageCategory } from '../compliance/rules.js';

export interface Account {
  id: string;
  parent_id: string | null;
  name: string;
  nit: string | null;
  status: 'active' | 'suspended';
  balance_cop: string;
  sms_price_cop: string;
  webhook_url: string | null;
  webhook_secret: string;
  created_at: Date;
}

export interface Template {
  id: string;
  account_id: string;
  name: string;
  category: MessageCategory;
  body: string;
  status: 'pending' | 'approved' | 'rejected';
  rejection_reason: string | null;
  created_at: Date;
  reviewed_at: Date | null;
}

export function publicAccount(a: Account) {
  return {
    id: a.id,
    parentId: a.parent_id,
    name: a.name,
    nit: a.nit,
    status: a.status,
    balanceCop: Number(a.balance_cop),
    smsPriceCop: Number(a.sms_price_cop),
    webhookUrl: a.webhook_url,
    createdAt: a.created_at,
  };
}

export function publicTemplate(t: Template) {
  return {
    id: t.id,
    name: t.name,
    category: t.category,
    body: t.body,
    variables: templateVariables(t.body),
    status: t.status,
    rejectionReason: t.rejection_reason,
    createdAt: t.created_at,
    reviewedAt: t.reviewed_at,
  };
}

export class AccountService {
  constructor(
    private readonly db: Db,
    private readonly defaultSmsPriceCop: number,
  ) {}

  async create(input: { name: string; nit?: string; parentId?: string; smsPriceCop?: number }) {
    const apiKey = generateApiKey();
    return withTransaction(this.db, async (c) => {
      const { rows } = await c.query<Account>(
        `INSERT INTO accounts (name, nit, parent_id, sms_price_cop, webhook_secret)
         VALUES ($1, $2, $3, $4, $5) RETURNING *`,
        [input.name, input.nit ?? null, input.parentId ?? null, input.smsPriceCop ?? this.defaultSmsPriceCop, generateSecret()],
      );
      const account = rows[0]!;
      await c.query('INSERT INTO api_keys (account_id, key_hash, prefix) VALUES ($1, $2, $3)', [
        account.id,
        apiKey.hash,
        apiKey.prefix,
      ]);
      return { account, apiKey: apiKey.key };
    });
  }

  async list(limit = 500): Promise<Account[]> {
    const { rows } = await this.db.query<Account>('SELECT * FROM accounts ORDER BY created_at DESC LIMIT $1', [limit]);
    return rows;
  }

  async get(id: string): Promise<Account> {
    const { rows } = await this.db.query<Account>('SELECT * FROM accounts WHERE id = $1', [id]);
    if (!rows[0]) throw new ApiError(404, 'ACCOUNT_NOT_FOUND', 'Cuenta no encontrada');
    return rows[0];
  }

  async authenticate(key: string): Promise<Account | null> {
    const { rows } = await this.db.query<Account>(
      `SELECT a.* FROM api_keys k JOIN accounts a ON a.id = k.account_id
       WHERE k.key_hash = $1 AND k.revoked_at IS NULL`,
      [hashApiKey(key)],
    );
    return rows[0] ?? null;
  }

  async createApiKey(accountId: string) {
    await this.get(accountId);
    const apiKey = generateApiKey();
    await this.db.query('INSERT INTO api_keys (account_id, key_hash, prefix) VALUES ($1, $2, $3)', [
      accountId,
      apiKey.hash,
      apiKey.prefix,
    ]);
    return apiKey.key;
  }

  async setStatus(id: string, status: 'active' | 'suspended') {
    const { rows } = await this.db.query<Account>('UPDATE accounts SET status = $2 WHERE id = $1 RETURNING *', [id, status]);
    if (!rows[0]) throw new ApiError(404, 'ACCOUNT_NOT_FOUND', 'Cuenta no encontrada');
    return rows[0];
  }

  async topUp(id: string, amountCop: number, note?: string) {
    if (!(amountCop > 0)) throw new ApiError(400, 'INVALID_AMOUNT', 'El monto debe ser mayor que cero');
    return withTransaction(this.db, async (c) => {
      const { rows } = await c.query<Account>(
        'UPDATE accounts SET balance_cop = balance_cop + $2 WHERE id = $1 RETURNING *',
        [id, amountCop],
      );
      if (!rows[0]) throw new ApiError(404, 'ACCOUNT_NOT_FOUND', 'Cuenta no encontrada');
      await c.query(`INSERT INTO ledger (account_id, amount_cop, reason, note) VALUES ($1, $2, 'topup', $3)`, [
        id,
        amountCop,
        note ?? null,
      ]);
      return rows[0];
    });
  }

  async ledger(accountId: string, limit = 100) {
    const { rows } = await this.db.query(
      `SELECT id, amount_cop, reason, message_id, note, created_at FROM ledger
       WHERE account_id = $1 ORDER BY id DESC LIMIT $2`,
      [accountId, limit],
    );
    return rows.map((r) => ({
      id: Number(r.id),
      amountCop: Number(r.amount_cop),
      reason: r.reason,
      messageId: r.message_id,
      note: r.note,
      createdAt: r.created_at,
    }));
  }

  async setWebhook(accountId: string, url: string | null) {
    if (url !== null) {
      let parsed: URL;
      try {
        parsed = new URL(url);
      } catch {
        throw new ApiError(400, 'INVALID_WEBHOOK_URL', 'URL inválida');
      }
      if (parsed.protocol !== 'https:' && process.env.ALLOW_HTTP_WEBHOOKS !== 'true') {
        throw new ApiError(400, 'INVALID_WEBHOOK_URL', 'El webhook debe usar https');
      }
    }
    const { rows } = await this.db.query<Account>('UPDATE accounts SET webhook_url = $2 WHERE id = $1 RETURNING *', [
      accountId,
      url,
    ]);
    return rows[0]!;
  }

  // --- Remitentes ---

  async addSender(accountId: string, value: string, type: 'short_code' | 'alphanumeric') {
    if (type === 'short_code' && !/^\d{4,6}$/.test(value)) {
      throw new ApiError(400, 'INVALID_SENDER', 'El código corto debe tener de 4 a 6 dígitos');
    }
    if (type === 'alphanumeric' && !/^[A-Za-z0-9 ]{3,11}$/.test(value)) {
      throw new ApiError(400, 'INVALID_SENDER', 'El Sender ID alfanumérico debe tener de 3 a 11 caracteres');
    }
    await this.get(accountId);
    const { rows } = await this.db.query(
      `INSERT INTO senders (account_id, value, type) VALUES ($1, $2, $3)
       ON CONFLICT (account_id, value) DO UPDATE SET status = 'approved', type = EXCLUDED.type
       RETURNING id, value, type, status, created_at`,
      [accountId, value, type],
    );
    return rows[0];
  }

  async listSenders(accountId: string) {
    const { rows } = await this.db.query(
      'SELECT id, value, type, status, created_at FROM senders WHERE account_id = $1 ORDER BY created_at',
      [accountId],
    );
    return rows;
  }

  async isSenderAllowed(accountId: string, value: string): Promise<boolean> {
    const { rowCount } = await this.db.query(
      `SELECT 1 FROM senders WHERE account_id = $1 AND value = $2 AND status = 'approved'`,
      [accountId, value],
    );
    return (rowCount ?? 0) > 0;
  }

  // --- Plantillas ---

  async createTemplate(accountId: string, input: { name: string; category: MessageCategory; body: string }) {
    try {
      const { rows } = await this.db.query<Template>(
        'INSERT INTO templates (account_id, name, category, body) VALUES ($1, $2, $3, $4) RETURNING *',
        [accountId, input.name, input.category, input.body],
      );
      return rows[0]!;
    } catch (err: any) {
      if (err?.code === '23505') throw new ApiError(409, 'TEMPLATE_EXISTS', 'Ya existe una plantilla con ese nombre');
      throw err;
    }
  }

  async listTemplates(accountId: string) {
    const { rows } = await this.db.query<Template>(
      'SELECT * FROM templates WHERE account_id = $1 ORDER BY created_at DESC',
      [accountId],
    );
    return rows;
  }

  async listPendingTemplates() {
    const { rows } = await this.db.query<Template & { account_name: string }>(
      `SELECT t.*, a.name AS account_name FROM templates t JOIN accounts a ON a.id = t.account_id
       WHERE t.status = 'pending' ORDER BY t.created_at`,
    );
    return rows;
  }

  async reviewTemplate(templateId: string, decision: 'approved' | 'rejected', reason?: string) {
    const { rows } = await this.db.query<Template>(
      `UPDATE templates SET status = $2, rejection_reason = $3, reviewed_at = now()
       WHERE id = $1 RETURNING *`,
      [templateId, decision, decision === 'rejected' ? (reason ?? 'Sin motivo') : null],
    );
    if (!rows[0]) throw new ApiError(404, 'TEMPLATE_NOT_FOUND', 'Plantilla no encontrada');
    return rows[0];
  }

  // --- Lista de exclusión ---

  async addOptOut(accountId: string, phone: string, source = 'api') {
    const normalized = this.phoneOrThrow(phone);
    await this.db.query(
      `INSERT INTO opt_outs (account_id, phone, source) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING`,
      [accountId, normalized, source],
    );
    return normalized;
  }

  async removeOptOut(accountId: string, phone: string) {
    const normalized = this.phoneOrThrow(phone);
    await this.db.query('DELETE FROM opt_outs WHERE account_id = $1 AND phone = $2', [accountId, normalized]);
  }

  async listOptOuts(accountId: string, limit = 1000) {
    const { rows } = await this.db.query(
      'SELECT phone, source, created_at FROM opt_outs WHERE account_id = $1 ORDER BY created_at DESC LIMIT $2',
      [accountId, limit],
    );
    return rows;
  }

  private phoneOrThrow(phone: string): string {
    try {
      return normalizeColombianMobile(phone);
    } catch (err) {
      if (err instanceof InvalidPhoneError) throw new ApiError(400, 'INVALID_PHONE', err.message);
      throw err;
    }
  }
}
