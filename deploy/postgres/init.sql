-- Esquema REMAJU (reemplazo de Supabase/PostgREST por Postgres directo)
-- Se ejecuta solo cuando el volumen de datos está vacío (initdb).

create table if not exists remaju_users (
  id                    uuid primary key default gen_random_uuid(),
  email                 text not null unique,
  password_hash         text not null,
  first_name            text not null default 'Usuario',
  last_name             text,
  telegram_id           bigint unique,
  telegram_username     text,
  subscription_status   text not null default 'trial'
                        check (subscription_status in ('trial','active','cancelled','expired')),
  trial_ends_at         timestamptz not null default (now() + interval '3 days'),
  subscription_ends_at  timestamptz,
  active                boolean not null default true,
  created_at            timestamptz not null default now(),
  updated_at            timestamptz not null default now()
);

create index if not exists remaju_users_email_lower_idx on remaju_users (lower(email));

create table if not exists remaju_filters (
  id              uuid primary key default gen_random_uuid(),
  user_id         uuid not null unique references remaju_users(id) on delete cascade,
  min_price_usd   integer not null default 0,
  max_price_usd   integer not null default 90000,
  property_types  text[] not null default '{casa,departamento,terreno,local,otro}',
  tiers           text[] not null default '{super_ganga,muy_bueno,bueno,aceptable}',
  districts       text[] not null default '{}',
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now()
);

create table if not exists remaju_push_subscriptions (
  id            uuid primary key default gen_random_uuid(),
  user_id       uuid not null references remaju_users(id) on delete cascade,
  endpoint      text not null unique,
  p256dh        text not null,
  auth          text not null,
  user_agent    text,
  last_seen_at  timestamptz,
  created_at    timestamptz not null default now()
);

create index if not exists remaju_push_subscriptions_user_idx on remaju_push_subscriptions (user_id);

create table if not exists remaju_web_tokens (
  id          uuid primary key default gen_random_uuid(),
  user_id     uuid not null references remaju_users(id) on delete cascade,
  token_hash  text not null unique,
  purpose     text not null default 'connect_telegram',
  expires_at  timestamptz not null,
  used_at     timestamptz,
  created_at  timestamptz not null default now()
);

create index if not exists remaju_web_tokens_user_idx
  on remaju_web_tokens (user_id, purpose) where used_at is null;

create table if not exists remaju_alert_log (
  id                   uuid primary key default gen_random_uuid(),
  user_id              uuid not null references remaju_users(id) on delete cascade,
  auction_external_id  text not null,
  channel              text not null default 'telegram',
  trigger              text,
  message_text         text,
  sent_at              timestamptz not null default now(),
  unique (user_id, auction_external_id, channel)
);

create index if not exists remaju_alert_log_user_idx on remaju_alert_log (user_id);
