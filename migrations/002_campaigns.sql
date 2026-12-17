-- Campañas: carga de Excel/CSV, envío masivo y seguimiento.

CREATE TABLE campaign_uploads (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id  uuid NOT NULL REFERENCES accounts(id),
  file_name   text NOT NULL,
  columns     jsonb NOT NULL,
  rows        jsonb NOT NULL,
  row_count   integer NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE campaigns (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id      uuid NOT NULL REFERENCES accounts(id),
  upload_id       uuid NOT NULL REFERENCES campaign_uploads(id),
  name            text NOT NULL,
  template_id     uuid NOT NULL REFERENCES templates(id),
  sender          text NOT NULL,
  phone_column    text NOT NULL,
  variable_map    jsonb NOT NULL DEFAULT '{}',
  schedule_at     timestamptz,
  outside_hours   text NOT NULL DEFAULT 'defer' CHECK (outside_hours IN ('defer', 'reject')),
  transliterate   boolean NOT NULL DEFAULT false,
  status          text NOT NULL DEFAULT 'processing' CHECK (status IN ('processing', 'done', 'stopped')),
  total_rows      integer NOT NULL,
  processed_rows  integer NOT NULL DEFAULT 0,
  accepted        integer NOT NULL DEFAULT 0,
  rejected        integer NOT NULL DEFAULT 0,
  stop_reason     text,
  created_at      timestamptz NOT NULL DEFAULT now(),
  finished_at     timestamptz
);
CREATE INDEX campaigns_account ON campaigns (account_id, created_at DESC);

CREATE TABLE campaign_errors (
  campaign_id  uuid NOT NULL REFERENCES campaigns(id),
  row_number   integer NOT NULL,
  phone        text,
  code         text NOT NULL,
  message      text NOT NULL,
  PRIMARY KEY (campaign_id, row_number)
);

ALTER TABLE messages ADD COLUMN campaign_id uuid REFERENCES campaigns(id);
ALTER TABLE messages ADD COLUMN campaign_row integer;
CREATE UNIQUE INDEX messages_campaign_row ON messages (campaign_id, campaign_row) WHERE campaign_id IS NOT NULL;
CREATE INDEX messages_campaign ON messages (campaign_id) WHERE campaign_id IS NOT NULL;
