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
    databaseUrl: required('DATABASE_URL'),
    rabbitUrl: process.env.RABBITMQ_URL || null,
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
