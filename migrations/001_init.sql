-- Nafa Billing — schéma initial
-- Montants en XOF (franc CFA) : entiers, pas de décimales.

CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- Marchands (multi-tenant)
CREATE TABLE organizations (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name            text NOT NULL,
  email           text NOT NULL UNIQUE,
  password_hash   text NOT NULL,
  api_key         text NOT NULL UNIQUE,
  webhook_url     text,
  webhook_secret  text NOT NULL,
  invoice_prefix  text NOT NULL DEFAULT 'NAFA',
  invoice_seq     integer NOT NULL DEFAULT 0,
  net_payment_days integer NOT NULL DEFAULT 7,
  created_at      timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE customers (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id       uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  external_id  text NOT NULL,
  name         text NOT NULL,
  email        text,
  phone        text,           -- format international, ex. +22370000000
  created_at   timestamptz NOT NULL DEFAULT now(),
  UNIQUE (org_id, external_id)
);

-- Métriques facturables (inspiré de Lago)
CREATE TABLE billable_metrics (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id       uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  code         text NOT NULL,
  name         text NOT NULL,
  aggregation  text NOT NULL CHECK (aggregation IN ('count','sum','max','unique_count')),
  field_name   text,
  created_at   timestamptz NOT NULL DEFAULT now(),
  UNIQUE (org_id, code)
);

CREATE TABLE plans (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id          uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  code            text NOT NULL,
  name            text NOT NULL,
  interval        text NOT NULL CHECK (interval IN ('weekly','monthly','yearly')),
  amount          bigint NOT NULL DEFAULT 0 CHECK (amount >= 0),
  pay_in_advance  boolean NOT NULL DEFAULT true,
  trial_days      integer NOT NULL DEFAULT 0 CHECK (trial_days >= 0),
  created_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (org_id, code)
);

-- Frais à l'usage attachés à un plan
CREATE TABLE charges (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  plan_id            uuid NOT NULL REFERENCES plans(id) ON DELETE CASCADE,
  billable_metric_id uuid NOT NULL REFERENCES billable_metrics(id) ON DELETE RESTRICT,
  model              text NOT NULL CHECK (model IN ('standard','package','graduated')),
  properties         jsonb NOT NULL DEFAULT '{}'::jsonb
);

CREATE TABLE subscriptions (
  id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id                uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  customer_id           uuid NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
  plan_id               uuid NOT NULL REFERENCES plans(id),
  external_id           text NOT NULL,
  status                text NOT NULL CHECK (status IN ('active','past_due','canceled')),
  started_at            timestamptz NOT NULL,
  trial_ends_at         timestamptz,
  current_period_start  timestamptz NOT NULL,
  current_period_end    timestamptz NOT NULL,
  canceled_at           timestamptz,
  created_at            timestamptz NOT NULL DEFAULT now(),
  UNIQUE (org_id, external_id)
);
CREATE INDEX subscriptions_due_idx ON subscriptions (current_period_end) WHERE status <> 'canceled';

-- Événements d'usage
CREATE TABLE events (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id          uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  transaction_id  text NOT NULL,
  subscription_id uuid NOT NULL REFERENCES subscriptions(id) ON DELETE CASCADE,
  code            text NOT NULL,
  properties      jsonb NOT NULL DEFAULT '{}'::jsonb,
  timestamp       timestamptz NOT NULL DEFAULT now(),
  created_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (org_id, transaction_id)
);
CREATE INDEX events_lookup_idx ON events (subscription_id, code, timestamp);

CREATE TABLE invoices (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id           uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  customer_id      uuid NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
  subscription_id  uuid REFERENCES subscriptions(id) ON DELETE SET NULL,
  number           text NOT NULL,
  status           text NOT NULL CHECK (status IN ('finalized','paid','voided')),
  period_start     timestamptz,
  period_end       timestamptz,
  total            bigint NOT NULL CHECK (total >= 0),
  currency         text NOT NULL DEFAULT 'XOF',
  issued_at        timestamptz NOT NULL DEFAULT now(),
  due_date         timestamptz NOT NULL,
  paid_at          timestamptz,
  pay_token        text NOT NULL UNIQUE,
  reminder_count   integer NOT NULL DEFAULT 0,
  last_reminder_at timestamptz,
  UNIQUE (org_id, number)
);
CREATE INDEX invoices_unpaid_idx ON invoices (due_date) WHERE status = 'finalized';
-- Une seule facture par abonnement et par période (idempotence du cycle de facturation)
CREATE UNIQUE INDEX invoices_sub_period_uniq ON invoices (subscription_id, period_start, period_end) WHERE subscription_id IS NOT NULL;

CREATE TABLE invoice_lines (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  invoice_id   uuid NOT NULL REFERENCES invoices(id) ON DELETE CASCADE,
  kind         text NOT NULL CHECK (kind IN ('subscription','usage','one_off')),
  description  text NOT NULL,
  quantity     numeric NOT NULL DEFAULT 1,
  amount       bigint NOT NULL
);

CREATE TABLE payments (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id        uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  invoice_id    uuid NOT NULL REFERENCES invoices(id) ON DELETE CASCADE,
  provider      text NOT NULL CHECK (provider IN ('wave','orange_money','cash')),
  provider_ref  text,
  status        text NOT NULL CHECK (status IN ('pending','succeeded','failed')),
  amount        bigint NOT NULL,
  checkout_url  text,
  raw           jsonb,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX payments_provider_ref_uniq ON payments (provider, provider_ref) WHERE provider_ref IS NOT NULL;

-- Webhooks sortants vers le marchand (avec relances)
CREATE TABLE webhook_deliveries (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id          uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  event_type      text NOT NULL,
  payload         jsonb NOT NULL,
  status          text NOT NULL CHECK (status IN ('pending','delivered','failed')),
  attempts        integer NOT NULL DEFAULT 0,
  last_error      text,
  next_attempt_at timestamptz NOT NULL DEFAULT now(),
  created_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX webhook_pending_idx ON webhook_deliveries (next_attempt_at) WHERE status = 'pending';

-- Messages envoyés aux clients (WhatsApp / SMS / e-mail)
CREATE TABLE notifications (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id       uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  customer_id  uuid REFERENCES customers(id) ON DELETE SET NULL,
  invoice_id   uuid REFERENCES invoices(id) ON DELETE SET NULL,
  channel      text NOT NULL,
  recipient    text NOT NULL,
  message      text NOT NULL,
  status       text NOT NULL,
  created_at   timestamptz NOT NULL DEFAULT now()
);
