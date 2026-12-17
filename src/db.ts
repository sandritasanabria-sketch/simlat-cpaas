import { readFileSync } from 'node:fs';
import pg from 'pg';

// numeric llega como string; lo dejamos así para no perder precisión en el dinero.
export type Db = pg.Pool;
export type DbClient = pg.PoolClient | pg.Pool;

/**
 * Con DB_SSL_CA_FILE (p. ej. el paquete de certificados de RDS) la conexión
 * exige TLS y verifica el certificado del servidor.
 */
export function sslFromEnv(env: Record<string, string | undefined> = process.env): pg.PoolConfig['ssl'] {
  const caFile = env.DB_SSL_CA_FILE;
  if (!caFile) return undefined;
  return { ca: readFileSync(caFile, 'utf8'), rejectUnauthorized: true };
}

export function createPool(connectionString: string, ssl: pg.PoolConfig['ssl'] = sslFromEnv()): Db {
  return new pg.Pool({ connectionString, ssl, max: 20 });
}

export async function withTransaction<T>(db: Db, fn: (client: pg.PoolClient) => Promise<T>): Promise<T> {
  const client = await db.connect();
  try {
    await client.query('BEGIN');
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}
