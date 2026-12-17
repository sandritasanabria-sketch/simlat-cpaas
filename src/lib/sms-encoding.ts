/**
 * Codificación y segmentación de SMS.
 * - GSM-7 (alfabeto GSM 03.38): 160 caracteres en un SMS, 153 por segmento si es largo.
 *   Los caracteres de la tabla de extensión ( ^ { } \ [ ~ ] | € ) ocupan 2.
 * - UCS-2 (cualquier otro carácter, por ejemplo á í ó ú o emojis): 70 en un SMS, 67 por segmento.
 *
 * Ojo: en español, "é" y "ñ" sí están en GSM-7, pero "á", "í", "ó", "ú" no.
 */

// Tabla básica GSM 03.38: la posición es el valor del septeto. 0x1B es el escape (no imprimible).
const GSM_BASIC =
  '@£$¥èéùìòÇ\nØø\rÅåΔ_ΦΓΛΩΠΨΣΘΞ\u001bÆæßÉ !"#¤%&\'()*+,-./0123456789:;<=>?' +
  '¡ABCDEFGHIJKLMNOPQRSTUVWXYZÄÖÑÜ§¿abcdefghijklmnopqrstuvwxyzäöñüà';

const GSM_EXTENSION: Record<string, number> = {
  '\f': 0x0a,
  '^': 0x14,
  '{': 0x28,
  '}': 0x29,
  '\\': 0x2f,
  '[': 0x3c,
  '~': 0x3d,
  ']': 0x3e,
  '|': 0x40,
  '€': 0x65,
};

const BASIC_INDEX = new Map<string, number>();
for (let i = 0; i < GSM_BASIC.length; i++) {
  if (i !== 0x1b) BASIC_INDEX.set(GSM_BASIC[i]!, i);
}

export type SmsEncoding = 'GSM7' | 'UCS2';

export interface SmsInfo {
  encoding: SmsEncoding;
  /** Unidades usadas: septetos en GSM-7, unidades UTF-16 en UCS-2. */
  units: number;
  segments: number;
}

export const MAX_SEGMENTS = 10;

function gsmUnits(ch: string): number | null {
  if (BASIC_INDEX.has(ch)) return 1;
  if (ch in GSM_EXTENSION) return 2;
  return null;
}

export function isGsm7(text: string): boolean {
  for (const ch of text) if (gsmUnits(ch) === null) return false;
  return true;
}

export function analyzeSms(text: string): SmsInfo {
  if (isGsm7(text)) {
    const parts = splitGsm(text);
    let units = 0;
    for (const ch of text) units += gsmUnits(ch)!;
    return { encoding: 'GSM7', units, segments: parts.length };
  }
  const parts = splitUcs2(text);
  return { encoding: 'UCS2', units: text.length, segments: parts.length };
}

/** Divide en segmentos sin partir un carácter de extensión GSM. */
export function splitGsm(text: string): string[] {
  let total = 0;
  for (const ch of text) total += gsmUnits(ch)!;
  if (total <= 160) return [text];

  const parts: string[] = [];
  let current = '';
  let used = 0;
  for (const ch of text) {
    const u = gsmUnits(ch)!;
    if (used + u > 153) {
      parts.push(current);
      current = '';
      used = 0;
    }
    current += ch;
    used += u;
  }
  if (current) parts.push(current);
  return parts;
}

/** Divide en segmentos UCS-2 sin partir pares sustitutos (emojis). */
export function splitUcs2(text: string): string[] {
  if (text.length <= 70) return [text];
  const parts: string[] = [];
  let current = '';
  for (const ch of text) {
    if (current.length + ch.length > 67) {
      parts.push(current);
      current = '';
    }
    current += ch;
  }
  if (current) parts.push(current);
  return parts;
}

/** Septetos GSM sin empaquetar (un septeto por octeto), como espera SMPP con data_coding 0. */
export function encodeGsm7(text: string): Buffer {
  const out: number[] = [];
  for (const ch of text) {
    const basic = BASIC_INDEX.get(ch);
    if (basic !== undefined) {
      out.push(basic);
      continue;
    }
    const ext = GSM_EXTENSION[ch];
    if (ext === undefined) throw new Error(`Carácter fuera de GSM-7: ${JSON.stringify(ch)}`);
    out.push(0x1b, ext);
  }
  return Buffer.from(out);
}

export function decodeGsm7(buf: Buffer): string {
  const reverseExt = new Map(Object.entries(GSM_EXTENSION).map(([k, v]) => [v, k]));
  let out = '';
  for (let i = 0; i < buf.length; i++) {
    const b = buf[i]!;
    if (b === 0x1b && i + 1 < buf.length) {
      out += reverseExt.get(buf[++i]!) ?? ' ';
    } else {
      out += GSM_BASIC[b] ?? '?';
    }
  }
  return out;
}

export function encodeUcs2(text: string): Buffer {
  const le = Buffer.from(text, 'utf16le');
  for (let i = 0; i < le.length; i += 2) {
    const a = le[i]!;
    le[i] = le[i + 1]!;
    le[i + 1] = a;
  }
  return le;
}

export function decodeUcs2(buf: Buffer): string {
  const copy = Buffer.from(buf);
  for (let i = 0; i + 1 < copy.length; i += 2) {
    const a = copy[i]!;
    copy[i] = copy[i + 1]!;
    copy[i + 1] = a;
  }
  return copy.toString('utf16le');
}

const ACCENTS: Record<string, string> = {
  á: 'a', í: 'i', ó: 'o', ú: 'u', Á: 'A', Í: 'I', Ó: 'O', Ú: 'U',
  â: 'a', ê: 'e', î: 'i', ô: 'o', û: 'u', ã: 'a', õ: 'o', ç: 'c',
  '“': '"', '”': '"', '‘': "'", '’': "'", '–': '-', '—': '-', '…': '...',
};

/** Reemplaza tildes y signos tipográficos que obligan a UCS-2 (opcional, reduce costo). */
export function transliterateToGsm(text: string): string {
  let out = '';
  for (const ch of text) out += gsmUnits(ch) !== null ? ch : (ACCENTS[ch] ?? ch);
  return out;
}
