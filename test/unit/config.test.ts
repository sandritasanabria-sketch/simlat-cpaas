import { describe, expect, it } from 'vitest';
import { databaseUrlFromEnv, rabbitUrlFromEnv } from '../../src/config.js';

describe('databaseUrlFromEnv', () => {
  it('usa DATABASE_URL cuando existe', () => {
    expect(databaseUrlFromEnv({ DATABASE_URL: 'postgres://a:b@h/db', DB_HOST: 'otro' })).toBe('postgres://a:b@h/db');
  });

  it('arma la URL desde las piezas y codifica la contraseña', () => {
    const url = databaseUrlFromEnv({ DB_HOST: 'db.aws', DB_USER: 'simlat', DB_PASSWORD: 'p@ss:w/rd#1', DB_NAME: 'prod' });
    const parsed = new URL(url);
    expect(parsed.hostname).toBe('db.aws');
    expect(parsed.port).toBe('5432');
    expect(decodeURIComponent(parsed.password)).toBe('p@ss:w/rd#1');
    expect(parsed.pathname).toBe('/prod');
  });

  it('falla si no hay datos', () => {
    expect(() => databaseUrlFromEnv({})).toThrow(/DATABASE_URL/);
  });
});

describe('rabbitUrlFromEnv', () => {
  it('usa amqps en el puerto 5671 con piezas separadas', () => {
    const url = new URL(rabbitUrlFromEnv({ RABBITMQ_HOST: 'b-1.mq.aws', RABBITMQ_USER: 'simlat', RABBITMQ_PASSWORD: 'x/y' })!);
    expect(url.protocol).toBe('amqps:');
    expect(url.port).toBe('5671');
    expect(decodeURIComponent(url.password)).toBe('x/y');
  });

  it('devuelve null sin configuración', () => {
    expect(rabbitUrlFromEnv({})).toBeNull();
  });
});
