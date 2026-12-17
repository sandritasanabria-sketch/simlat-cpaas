function required(name: string): string {
  const v = process.env[name];
  if (!v) throw new Error(`Falta la variable de entorno ${name}`);
  return v;
}

function num(name: string, fallback: number): number {
  const v = process.env[name];
  if (v === undefined || v === '') return fallback;
  const n = Number(v);
  if (!Number.isFinite(n)) throw new Error(`${name} debe ser numérico`);
  return n;
}

type Env = Record<string, string | undefined>;

/**
 * URL de PostgreSQL. Acepta DATABASE_URL o, en AWS, las piezas por separado
 * (DB_HOST, DB_USER, DB_PASSWORD...), porque ECS inyecta la contraseña de RDS
 * desde Secrets Manager como un valor suelto.
 */
export function databaseUrlFromEnv(env: Env = process.env): string {
  if (env.DATABASE_URL) return env.DATABASE_URL;
  if (env.DB_HOST && env.DB_USER && env.DB_PASSWORD) {
    const url = new URL('postgres://localhost');
    url.hostname = env.DB_HOST;
    url.port = env.DB_PORT || '5432';
    url.username = env.DB_USER;
    url.password = env.DB_PASSWORD;
    url.pathname = `/${env.DB_NAME || 'simlat'}`;
    return url.toString();
  }
  throw new Error('Falta DATABASE_URL (o DB_HOST, DB_USER y DB_PASSWORD)');
}

/** URL de RabbitMQ. Con piezas separadas usa amqps (TLS), como exige Amazon MQ. */
export function rabbitUrlFromEnv(env: Env = process.env): string | null {
  if (env.RABBITMQ_URL) return env.RABBITMQ_URL;
  if (env.RABBITMQ_HOST && env.RABBITMQ_USER && env.RABBITMQ_PASSWORD) {
    const url = new URL('amqps://localhost');
    url.hostname = env.RABBITMQ_HOST;
    url.port = env.RABBITMQ_PORT || '5671';
    url.username = env.RABBITMQ_USER;
    url.password = env.RABBITMQ_PASSWORD;
    return url.toString();
  }
  return null;
}

export interface Config {
  databaseUrl: string;
  rabbitUrl: string | null;
  adminToken: string;
  port: number;
  defaultSmsPriceCop: number;
  smpp: {
    host: string;
    port: number;
    systemId: string;
    password: string;
    providerName: string;
    throughputPerSecond: number;
  };
}

export function loadConfig(): Config {
  return {
    databaseUrl: databaseUrlFromEnv(),
    rabbitUrl: rabbitUrlFromEnv(),
    adminToken: required('ADMIN_TOKEN'),
    port: num('PORT', 3000),
    defaultSmsPriceCop: num('DEFAULT_SMS_PRICE_COP', 30),
    smpp: {
      host: process.env.SMPP_HOST ?? 'localhost',
      port: num('SMPP_PORT', 2775),
      systemId: process.env.SMPP_SYSTEM_ID ?? 'simlat',
      password: process.env.SMPP_PASSWORD ?? 'simlat',
      providerName: process.env.SMPP_PROVIDER_NAME ?? 'simulador',
      throughputPerSecond: num('SMPP_TPS', 50),
    },
  };
}
