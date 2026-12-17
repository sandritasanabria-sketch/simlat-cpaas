import ExcelJS from 'exceljs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createHarness, setupAccount, waitFor, type Harness } from './harness.js';

const DB_URL = process.env.TEST_DATABASE_URL;

function multipart(fileName: string, content: Buffer, contentType: string) {
  const boundary = '----simlatprueba';
  const head = Buffer.from(
    `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${fileName}"\r\nContent-Type: ${contentType}\r\n\r\n`,
  );
  const tail = Buffer.from(`\r\n--${boundary}--\r\n`);
  return { payload: Buffer.concat([head, content, tail]), headers: { 'content-type': `multipart/form-data; boundary=${boundary}` } };
}

async function excel(rows: (string | number)[][]): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet('Base');
  rows.forEach((r) => ws.addRow(r));
  return Buffer.from(await wb.xlsx.writeBuffer());
}

describe.skipIf(!DB_URL)('campañas desde Excel/CSV y reportes', () => {
  let h: Harness;
  let auth: Record<string, string>;
  let templates: Record<string, string>;

  beforeAll(async () => {
    h = await createHarness(DB_URL!);
    ({ auth, templates } = await setupAccount(h.app, {
      balance: 300,
      templates: [
        ['saldo', 'transactional', 'Hola {{nombre}}, tu saldo es {{saldo}}.'],
        ['promo', 'marketing', 'Hola {{nombre}}, 2x1 hoy. Responde SALIR para no recibir mas.'],
      ],
    }));
  });

  afterAll(async () => {
    await h?.close();
  });

  const upload = async (name: string, content: Buffer, type: string) => {
    const mp = multipart(name, content, type);
    return h.app.inject({ method: 'POST', url: '/v1/campaigns/uploads', headers: { ...auth, ...mp.headers }, payload: mp.payload });
  };

  let campaignId: string;

  it('carga un Excel, sugiere la columna del celular y muestra una muestra', async () => {
    // Celulares como número (así suelen venir en Excel), uno inválido.
    const file = await excel([
      ['Nombre', 'Celular', 'Saldo'],
      ['Ana', 3001234567, '$10.000'],
      ['Luis', 3109876543, '$25.500'],
      ['Sin número', 12345, '$0'],
      ['Marta', '+57 315 222 3344', '$7.000'],
    ]);
    const res = await upload('base.xlsx', file, 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    expect(res.statusCode).toBe(201);
    const body = res.json();
    expect(body).toMatchObject({ columns: ['Nombre', 'Celular', 'Saldo'], rowCount: 4, suggestedPhoneColumn: 'Celular' });
    expect(body.sample[0]).toEqual({ Nombre: 'Ana', Celular: '3001234567', Saldo: '$10.000' });

    const preview = await h.app.inject({
      method: 'POST',
      url: '/v1/campaigns/preview',
      headers: auth,
      payload: { uploadId: body.uploadId, templateId: templates.saldo, sender: '89123', phoneColumn: 'Celular', variableMap: { nombre: 'Nombre', saldo: 'Saldo' } },
    });
    expect(preview.json()).toMatchObject({ totalRows: 4, invalidPhones: 1, estimatedSegments: 3, estimatedCostCop: 90 });
    expect(preview.json().samples[0].text).toBe('Hola Ana, tu saldo es $10.000.');

    const missing = await h.app.inject({
      method: 'POST',
      url: '/v1/campaigns/preview',
      headers: auth,
      payload: { uploadId: body.uploadId, templateId: templates.saldo, sender: '89123', phoneColumn: 'Celular', variableMap: { nombre: 'Nombre' } },
    });
    expect(missing.json().error.code).toBe('INVALID_MAPPING');

    const created = await h.app.inject({
      method: 'POST',
      url: '/v1/campaigns',
      headers: auth,
      payload: { name: 'Saldos diciembre', uploadId: body.uploadId, templateId: templates.saldo, sender: '89123', phoneColumn: 'Celular', variableMap: { nombre: 'Nombre', saldo: 'Saldo' } },
    });
    expect(created.statusCode).toBe(201);
    campaignId = created.json().id;
    await h.campaigns.idle();
  });

  it('procesa la campaña, registra los errores por fila y los mensajes se entregan', async () => {
    const c = await waitFor(async () => {
      const r = (await h.app.inject({ method: 'GET', url: `/v1/campaigns/${campaignId}`, headers: auth })).json();
      return r.byStatus.find((s: { status: string; messages: number }) => s.status === 'delivered')?.messages === 3 && r;
    });
    expect(c).toMatchObject({ status: 'done', totalRows: 4, processedRows: 4, accepted: 3, rejected: 1 });

    const errors = (await h.app.inject({ method: 'GET', url: `/v1/campaigns/${campaignId}/errors`, headers: auth })).json().items;
    expect(errors).toEqual([{ rowNumber: 4, phone: '12345', code: 'INVALID_PHONE', message: expect.any(String) }]);
  });

  it('exporta la campaña a CSV para Excel', async () => {
    const res = await h.app.inject({ method: 'GET', url: `/v1/campaigns/${campaignId}/export.csv`, headers: auth });
    expect(res.headers['content-type']).toContain('text/csv');
    const lines = res.body.replace(/^\uFEFF/, '').trim().split('\r\n');
    expect(lines).toHaveLength(4);
    expect(lines[0]).toContain('celular');
    expect(res.body).toContain('573152223344');
  });

  it('si el servidor se reinicia a mitad, reanuda sin duplicar ni cobrar dos veces', async () => {
    const before = (await h.app.inject({ method: 'GET', url: '/v1/account', headers: auth })).json().balanceCop;
    await h.db.query(`UPDATE campaigns SET status = 'processing', processed_rows = 0, accepted = 0, rejected = 0 WHERE id = $1`, [campaignId]);
    expect(await h.campaigns.resumePending()).toBe(1);
    await h.campaigns.idle();
    const { rows } = await h.db.query('SELECT count(*)::int AS n FROM messages WHERE campaign_id = $1', [campaignId]);
    expect(rows[0].n).toBe(3);
    const after = (await h.app.inject({ method: 'GET', url: '/v1/account', headers: auth })).json().balanceCop;
    expect(after).toBe(before);
  });

  it('CSV con punto y coma: se detiene por saldo insuficiente', async () => {
    const lines = ['nombre;telefono'];
    for (let i = 0; i < 10; i++) lines.push(`Cliente ${i};32055500${String(i).padStart(2, '0')}`);
    const res = await upload('base.csv', Buffer.from(lines.join('\r\n')), 'text/csv');
    expect(res.json()).toMatchObject({ rowCount: 10, suggestedPhoneColumn: 'telefono' });
    const created = await h.app.inject({
      method: 'POST',
      url: '/v1/campaigns',
      headers: auth,
      payload: { name: 'Promo', uploadId: res.json().uploadId, templateId: templates.promo, sender: '89123', phoneColumn: 'telefono', variableMap: { nombre: 'nombre' } },
    });
    await h.campaigns.idle();
    const c = (await h.app.inject({ method: 'GET', url: `/v1/campaigns/${created.json().id}`, headers: auth })).json();
    // saldo 300 - 90 de la primera campaña = 210 -> 7 mensajes
    expect(c).toMatchObject({ status: 'stopped', stopReason: 'Saldo insuficiente', accepted: 7, rejected: 1, processedRows: 8 });
  });

  it('reporte diario y CSV por rango de fechas', async () => {
    await h.queue.idle();
    const from = new Date(Date.now() - 86_400_000).toISOString();
    const to = new Date(Date.now() + 86_400_000).toISOString();
    const daily = (await h.app.inject({ method: 'GET', url: `/v1/reports/daily?from=${from}&to=${to}`, headers: auth })).json().items;
    expect(daily).toHaveLength(1);
    expect(daily[0]).toMatchObject({ messages: 10, segments: 10, costCop: 300 });

    const csv = await h.app.inject({ method: 'GET', url: `/v1/reports/messages.csv?from=${from}&to=${to}`, headers: auth });
    expect(csv.body.trim().split('\r\n')).toHaveLength(11);
  });

  it('rechaza archivos que no son Excel ni CSV', async () => {
    const res = await upload('foto.png', Buffer.from('xx'), 'image/png');
    expect(res.statusCode).toBe(400);
    expect(res.json().error.code).toBe('INVALID_FILE');
  });
});
