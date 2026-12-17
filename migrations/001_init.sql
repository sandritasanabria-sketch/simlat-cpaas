-- Esquema inicial del MVP de SMS.
CREATE EXTENSION IF NOT EXISTS pgcrypto;

CREATE TABLE accounts (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  parent_id        uuid REFERENCES accounts(id),
  name             text NOT NULL,
  nit              text,
  status           text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'suspended')),
  balance_cop      numeric(14, 2) NOT NULL DEFAULT 0 CHECK (balance_cop >= 0),
  sms_price_cop    numeric(10, 2) NOT NULL,
  webhook_url      text,
  webhook_secret   text NOT NULL,
  created_at       timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE api_keys (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id  uuid NOT NULL REFERENCES accounts(id),
  key_hash    text NOT NULL UNIQUE,
  prefix      text NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  revoked_at  timestamptz
);

-- Remitentes: código corto o Sender ID alfanumérico (Res. CRC 8308 de 2026).
CREATE TABLE senders (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id  uuid NOT NULL REFERENCES accounts(id),
  value       text NOT NULL,
  type        text NOT NULL CHECK (type IN ('short_code', 'alphanumeric')),
  status      text NOT NULL DEFAULT 'approved' CHECK (status IN ('pending', 'approved', 'revoked')),
  created_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (account_id, value)
);

CREATE TABLE templates (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id       uuid NOT NULL REFERENCES accounts(id),
  name             text NOT NULL,
  category         text NOT NULL CHECK (category IN ('transactional', 'marketing', 'collection')),
  body             text NOT NULL,
  status           text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected')),
  rejection_reason text,
  created_at       timestamptz NOT NULL DEFAULT now(),
  reviewed_at      timestamptz,
  UNIQUE (account_id, name)
);

CREATE TABLE opt_outs (
  account_id  uuid NOT NULL REFERENCES accounts(id),
  phone       text NOT NULL,
  source      text NOT NULL DEFAULT 'api',
  created_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (account_id, phone)
);

CREATE TABLE messages (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id           uuid NOT NULL REFERENCES accounts(id),
  template_id          uuid NOT NULL REFERENCES templates(id),
  sender               text NOT NULL,
  to_phone             text NOT NULL,
  body                 text NOT NULL,
  category             text NOT NULL,
  encoding             text NOT NULL,
  segments             integer NOT NULL,
  price_cop            numeric(12, 2) NOT NULL,
  status               text NOT NULL CHECK (status IN ('scheduled', 'queued', 'sent', 'delivered', 'failed', 'cancelled')),
  send_at              timestamptz NOT NULL,
  send_day_bogota      date NOT NULL,
  client_ref           text,
  provider             text,
  provider_message_ids text[] NOT NULL DEFAULT '{}',
  parts_delivered      integer NOT NULL DEFAULT 0,
  error_code           text,
  error_detail         text,
  created_at           timestamptz NOT NULL DEFAULT now(),
  sent_at              timestamptz,
  done_at              timestamptz
);

CREATE INDEX messages_account_created ON messages (account_id, created_at DESC);
CREATE INDEX messages_scheduled ON messages (send_at) WHERE status = 'scheduled';
CREATE INDEX messages_collection_day ON messages (account_id, to_phone, send_day_bogota) WHERE category = 'collection';
CREATE INDEX messages_provider_ids ON messages USING gin (provider_message_ids);

-- Libro de movimientos de saldo: toda variación queda trazada.
CREATE TABLE ledger (
  id          bigserial PRIMARY KEY,
  account_id  uuid NOT NULL REFERENCES accounts(id),
  amount_cop  numeric(14, 2) NOT NULL,
  reason      text NOT NULL CHECK (reason IN ('topup', 'sms_charge', 'sms_refund', 'adjustment')),
  message_id  uuid REFERENCES messages(id),
  note        text,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ledger_account ON ledger (account_id, created_at DESC);

-- Mensajes entrantes (respuestas al código corto).
CREATE TABLE inbound_messages (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id  uuid REFERENCES accounts(id),
  from_phone  text NOT NULL,
  to_sender   text NOT NULL,
  body        text NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now()
);
