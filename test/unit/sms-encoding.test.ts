import { describe, expect, it } from 'vitest';
import {
  analyzeSms,
  decodeGsm7,
  decodeUcs2,
  encodeGsm7,
  encodeUcs2,
  isGsm7,
  splitGsm,
  splitUcs2,
  transliterateToGsm,
} from '../../src/lib/sms-encoding.js';

describe('codificación SMS', () => {
  it('detecta GSM-7 con é y ñ, pero no con á', () => {
    expect(isGsm7('Café y señal')).toBe(true);
    expect(isGsm7('Está listo')).toBe(false);
  });

  it('160 caracteres GSM caben en 1 segmento; 161 son 2', () => {
    expect(analyzeSms('a'.repeat(160))).toEqual({ encoding: 'GSM7', units: 160, segments: 1 });
    expect(analyzeSms('a'.repeat(161)).segments).toBe(2);
    expect(analyzeSms('a'.repeat(306)).segments).toBe(2);
    expect(analyzeSms('a'.repeat(307)).segments).toBe(3);
  });

  it('los caracteres de extensión cuentan doble', () => {
    expect(analyzeSms('€'.repeat(80))).toEqual({ encoding: 'GSM7', units: 160, segments: 1 });
    expect(analyzeSms('€'.repeat(81)).segments).toBe(2);
  });

  it('no parte un carácter de extensión entre segmentos', () => {
    const parts = splitGsm('a'.repeat(152) + '€' + 'b'.repeat(20));
    expect(parts[0]).toBe('a'.repeat(152));
    expect(parts[1]!.startsWith('€')).toBe(true);
  });

  it('UCS-2: 70 en un segmento, 67 por parte', () => {
    expect(analyzeSms('á'.repeat(70)).segments).toBe(1);
    expect(analyzeSms('á'.repeat(71)).segments).toBe(2);
    expect(analyzeSms('á'.repeat(134)).segments).toBe(2);
    expect(analyzeSms('á'.repeat(135)).segments).toBe(3);
  });

  it('no parte emojis (pares sustitutos)', () => {
    const parts = splitUcs2('a'.repeat(66) + '😀' + 'b'.repeat(10));
    expect(parts[0]).toBe('a'.repeat(66));
    expect(parts[1]!.startsWith('😀')).toBe(true);
  });

  it('codifica y decodifica GSM-7 y UCS-2 sin pérdida', () => {
    const gsm = 'Hola Ñandú? no: Hola Ñandu {x} €10 @ ¿qué?';
    expect(isGsm7(gsm)).toBe(false);
    const ok = 'Hola Ñandu {x} €10 @ ¿qué? señor';
    expect(decodeGsm7(encodeGsm7(ok))).toBe(ok);
    expect(encodeGsm7('€').equals(Buffer.from([0x1b, 0x65]))).toBe(true);
    const u = 'Tu código es 1234 ✅';
    expect(decodeUcs2(encodeUcs2(u))).toBe(u);
  });

  it('translitera tildes para ahorrar segmentos', () => {
    expect(transliterateToGsm('Información pública “útil”')).toBe('Informacion publica "util"');
    expect(isGsm7(transliterateToGsm('áíóú ÁÍÓÚ'))).toBe(true);
  });
});
