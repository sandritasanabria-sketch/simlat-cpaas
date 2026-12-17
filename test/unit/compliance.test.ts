import { describe, expect, it } from 'vitest';
import { evaluateCompliance, isWithinContactHours, nextAllowedInstant } from '../../src/compliance/rules.js';

// Hora de Bogotá = UTC-5
const bog = (iso: string) => new Date(`${iso}-05:00`);

describe('horario de contacto (Ley 2300 de 2023)', () => {
  it('lunes a viernes de 7:00 a 19:00', () => {
    expect(isWithinContactHours(bog('2026-12-16T06:59:00'))).toBe(false);
    expect(isWithinContactHours(bog('2026-12-16T07:00:00'))).toBe(true);
    expect(isWithinContactHours(bog('2026-12-16T18:59:00'))).toBe(true);
    expect(isWithinContactHours(bog('2026-12-16T19:00:00'))).toBe(false);
  });

  it('sábado de 8:00 a 15:00, nunca domingo', () => {
    expect(isWithinContactHours(bog('2026-12-19T07:30:00'))).toBe(false);
    expect(isWithinContactHours(bog('2026-12-19T08:00:00'))).toBe(true);
    expect(isWithinContactHours(bog('2026-12-19T15:00:00'))).toBe(false);
    expect(isWithinContactHours(bog('2026-12-20T10:00:00'))).toBe(false);
  });

  it('nunca en festivo', () => {
    expect(isWithinContactHours(bog('2026-12-08T10:00:00'))).toBe(false);
    expect(isWithinContactHours(bog('2026-12-25T10:00:00'))).toBe(false);
  });

  it('siguiente ventana: viernes 20:00 pasa a sábado 8:00', () => {
    expect(nextAllowedInstant(bog('2026-12-18T20:00:00')).toISOString()).toBe(bog('2026-12-19T08:00:00').toISOString());
  });

  it('siguiente ventana: sábado 16:00 salta domingo y llega al lunes 7:00', () => {
    expect(nextAllowedInstant(bog('2026-12-19T16:00:00')).toISOString()).toBe(bog('2026-12-21T07:00:00').toISOString());
  });

  it('siguiente ventana: 24 de diciembre 20:00 salta Navidad y llega al sábado 26 a las 8:00', () => {
    expect(nextAllowedInstant(bog('2026-12-24T20:00:00')).toISOString()).toBe(bog('2026-12-26T08:00:00').toISOString());
  });
});

describe('evaluateCompliance', () => {
  const base = {
    now: bog('2026-12-20T10:00:00'), // domingo
    optedOut: false,
    outsideHours: 'defer' as const,
    collectionContactsOn: () => 0,
  };

  it('los transaccionales (OTP) salen a cualquier hora', async () => {
    const d = await evaluateCompliance({ ...base, category: 'transactional', requestedAt: base.now });
    expect(d.action).toBe('send');
  });

  it('el marketing en domingo se reprograma al lunes 7:00', async () => {
    const d = await evaluateCompliance({ ...base, category: 'marketing', requestedAt: base.now });
    expect(d).toMatchObject({ action: 'defer' });
    expect(d.action === 'defer' && d.at.toISOString()).toBe(bog('2026-12-21T07:00:00').toISOString());
  });

  it('con outsideHours=reject se rechaza', async () => {
    const d = await evaluateCompliance({ ...base, category: 'marketing', requestedAt: base.now, outsideHours: 'reject' });
    expect(d).toMatchObject({ action: 'reject', code: 'OUTSIDE_CONTACT_HOURS' });
  });

  it('opt-out bloquea marketing y cobranza, no transaccionales', async () => {
    const now = bog('2026-12-16T10:00:00');
    for (const category of ['marketing', 'collection'] as const) {
      const d = await evaluateCompliance({ ...base, now, requestedAt: now, category, optedOut: true });
      expect(d).toMatchObject({ action: 'reject', code: 'OPTED_OUT' });
    }
    const t = await evaluateCompliance({ ...base, now, requestedAt: now, category: 'transactional', optedOut: true });
    expect(t.action).toBe('send');
  });

  it('cobranza: máximo un contacto por día, contado en el día real de envío', async () => {
    const now = bog('2026-12-16T20:00:00'); // miércoles de noche -> jueves 17
    const seen: string[] = [];
    const d = await evaluateCompliance({
      ...base,
      now,
      requestedAt: now,
      category: 'collection',
      collectionContactsOn: (ymd) => {
        seen.push(ymd);
        return ymd === '2026-12-17' ? 1 : 0;
      },
    });
    expect(seen).toEqual(['2026-12-17']);
    expect(d).toMatchObject({ action: 'reject', code: 'COLLECTION_DAILY_LIMIT' });
  });
});
