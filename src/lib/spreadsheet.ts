import ExcelJS from 'exceljs';

export interface ParsedSheet {
  columns: string[];
  rows: Record<string, string>[];
}

export const MAX_ROWS = 100_000;

export class SpreadsheetError extends Error {}

function cellText(value: unknown): string {
  if (value === null || value === undefined) return '';
  if (value instanceof Date) return value.toISOString().slice(0, 10);
  if (typeof value === 'object') {
    const v = value as { text?: unknown; result?: unknown; richText?: { text: string }[]; hyperlink?: string };
    if (v.richText) return v.richText.map((r) => r.text).join('');
    if (v.text !== undefined) return String(v.text);
    if (v.result !== undefined) return cellText(v.result);
    return '';
  }
  // Los celulares en Excel suelen venir como número; evitamos notación científica.
  if (typeof value === 'number') return Number.isInteger(value) ? value.toFixed(0) : String(value);
  return String(value);
}

function uniqueHeaders(raw: string[]): string[] {
  const seen = new Map<string, number>();
  return raw.map((h, i) => {
    let name = h.trim() || `Columna ${i + 1}`;
    const n = seen.get(name) ?? 0;
    seen.set(name, n + 1);
    if (n > 0) name = `${name} (${n + 1})`;
    return name;
  });
}

function build(matrix: string[][]): ParsedSheet {
  const nonEmpty = matrix.filter((r) => r.some((c) => c.trim() !== ''));
  if (nonEmpty.length < 2) throw new SpreadsheetError('El archivo debe tener una fila de encabezados y al menos una fila de datos');
  const header = nonEmpty[0]!;
  const width = Math.max(...nonEmpty.map((r) => r.length));
  const columns = uniqueHeaders(Array.from({ length: width }, (_, i) => header[i] ?? ''));
  const dataRows = nonEmpty.slice(1);
  if (dataRows.length > MAX_ROWS) throw new SpreadsheetError(`El archivo supera ${MAX_ROWS.toLocaleString('es-CO')} filas`);
  const rows = dataRows.map((r) => Object.fromEntries(columns.map((c, i) => [c, (r[i] ?? '').trim()])));
  return { columns, rows };
}

/** CSV con detección de separador (coma o punto y coma, común en Excel en español). */
export function parseCsv(text: string): ParsedSheet {
  const clean = text.replace(/^\uFEFF/, '');
  const firstLine = clean.split(/\r?\n/, 1)[0] ?? '';
  const delimiter = (firstLine.match(/;/g)?.length ?? 0) > (firstLine.match(/,/g)?.length ?? 0) ? ';' : ',';

  const matrix: string[][] = [];
  let row: string[] = [];
  let field = '';
  let quoted = false;
  for (let i = 0; i < clean.length; i++) {
    const ch = clean[i]!;
    if (quoted) {
      if (ch === '"' && clean[i + 1] === '"') {
        field += '"';
        i++;
      } else if (ch === '"') quoted = false;
      else field += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === delimiter) {
      row.push(field);
      field = '';
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && clean[i + 1] === '\n') i++;
      row.push(field);
      matrix.push(row);
      row = [];
      field = '';
    } else field += ch;
  }
  if (field !== '' || row.length) {
    row.push(field);
    matrix.push(row);
  }
  return build(matrix);
}

export async function parseXlsx(buffer: Buffer): Promise<ParsedSheet> {
  const wb = new ExcelJS.Workbook();
  try {
    await wb.xlsx.load(buffer as unknown as ArrayBuffer);
  } catch {
    throw new SpreadsheetError('No se pudo leer el archivo de Excel');
  }
  const ws = wb.worksheets[0];
  if (!ws) throw new SpreadsheetError('El archivo de Excel no tiene hojas');
  const matrix: string[][] = [];
  ws.eachRow({ includeEmpty: false }, (r) => {
    const values = r.values as unknown[]; // índice 0 vacío en exceljs
    matrix.push(values.slice(1).map(cellText));
  });
  return build(matrix);
}

export async function parseSpreadsheet(fileName: string, buffer: Buffer): Promise<ParsedSheet> {
  const lower = fileName.toLowerCase();
  if (lower.endsWith('.xlsx')) return parseXlsx(buffer);
  if (lower.endsWith('.csv') || lower.endsWith('.txt')) return parseCsv(buffer.toString('utf8'));
  throw new SpreadsheetError('Formato no soportado. Usa .xlsx o .csv');
}

/** Escapa un valor para CSV (separador coma). */
export function csvCell(v: unknown): string {
  const s = v === null || v === undefined ? '' : v instanceof Date ? v.toISOString() : String(v);
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}
