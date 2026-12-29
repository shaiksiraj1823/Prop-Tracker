-- =============================================================================
-- PropTrack — Supabase Database Schema & Row-Level Security (RLS)
-- Paste this entire file into Supabase Dashboard -> SQL Editor -> Run
-- =============================================================================

create extension if not exists pgcrypto;

-- -----------------------------------------------------------------------------
-- 1. USER SETTINGS (per-user theme, timezone, notification preferences)
-- -----------------------------------------------------------------------------
create table if not exists public.user_settings (
  user_id uuid primary key references auth.users(id) on delete cascade,
  theme text not null default 'system' check (theme in ('light', 'dark', 'system')),
  timezone text not null default 'Asia/Kolkata',
  daily_high_impact_notif boolean not null default true,
  daily_notif_time text not null default '08:00',
  inactivity_notif boolean not null default true,
  default_news_window text not null default '±2 minutes',
  trader_name text not null default '',
  trader_subtitle text not null default '',
  updated_at timestamptz not null default now()
);

alter table public.user_settings enable row level security;

drop policy if exists "Users read own settings" on public.user_settings;
create policy "Users read own settings" on public.user_settings
  for select using (auth.uid() = user_id);

drop policy if exists "Users upsert own settings" on public.user_settings;
create policy "Users upsert own settings" on public.user_settings
  for insert with check (auth.uid() = user_id);

drop policy if exists "Users update own settings" on public.user_settings;
create policy "Users update own settings" on public.user_settings
  for update using (auth.uid() = user_id);

-- -----------------------------------------------------------------------------
-- 2. PROP FIRM ACCOUNTS (CFD & Futures with Consistency & Inactivity rules)
-- -----------------------------------------------------------------------------
create table if not exists public.accounts (
  id text primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  firm_id text not null,
  firm_name text not null,
  short_code text not null default 'PF',
  color text not null default '#0d7a6e',
  asset_type text not null check (asset_type in ('CFD', 'Futures')),
  nickname text not null,
  account_number text default '',
  platform text default '',
  size numeric not null default 50000,
  balance numeric not null default 50000,
  equity numeric not null default 50000,
  high_water_mark numeric not null default 50000,
  day_start_balance numeric not null default 50000,
  account_model text not null default '2-step',
  phase text not null default 'Phase 1',
  status text not null default 'Active' check (status in ('Active', 'Passed', 'Breached', 'Archived')),
  breach_reason text default '',
  failed_at_phase text default '',
  profit_target_usd numeric not null default 0,
  dll_usd numeric not null default 0,
  dll_mode text default 'None',
  max_dd_usd numeric not null default 0,
  dd_mode text not null default 'Static',
  lock_at_starting boolean not null default false,
  consistency_pct numeric not null default 0,
  inactivity_days integer not null default 30,
  last_traded_date date,
  min_days integer not null default 0,
  trading_days integer not null default 0,
  qualifying_days integer not null default 0,
  qualifying_min_usd numeric not null default 0,
  max_contracts text default '',
  flat_by_time text default '',
  payout_buffer_usd numeric not null default 0,
  payout_cap_usd numeric not null default 0,
  max_risk_pct numeric not null default 0,
  news_rule text default 'Allowed',
  weekend_rule text default 'Yes',
  sl_required boolean not null default false,
  copy_trading boolean not null default true,
  ea_allowed boolean not null default true,
  profit_split numeric not null default 80,
  payout_freq text default '14 days',
  next_payout text default '—',
  resets integer not null default 0,
  started_at date not null default current_date,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists accounts_user_idx on public.accounts(user_id);

alter table public.accounts enable row level security;

drop policy if exists "Users manage own accounts" on public.accounts;
create policy "Users manage own accounts" on public.accounts
  for all using (auth.uid() = user_id) with check (auth.uid() = user_id);

-- -----------------------------------------------------------------------------
-- 3. JOURNAL TRADES (Manual notebook + Structured details + chart paths)
-- -----------------------------------------------------------------------------
create table if not exists public.trades (
  id text primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  account_id text references public.accounts(id) on delete set null,
  mode text not null default 'structured' check (mode in ('manual', 'structured')),
  trade_date date not null default current_date,
  trade_time text not null default '00:00',
  title text default '',
  symbol text default '',
  direction text not null default 'Long' check (direction in ('Long', 'Short')),
  outcome text not null default 'Open' check (outcome in ('Open', 'Win', 'Loss', 'Breakeven', 'Cancelled')),
  size numeric not null default 1,
  unit text not null default 'lots',
  entry_price text default '',
  stop_loss text default '',
  take_profit text default '',
  exit_price text default '',
  risk_pct numeric default 1,
  pnl numeric not null default 0,
  setup text default '',
  before_chart_path text default '',
  after_chart_path text default '',
  why_note text default '',
  during_note text default '',
  after_note text default '',
  learned_note text default '',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists trades_user_date_idx on public.trades(user_id, trade_date desc);
create index if not exists trades_account_idx on public.trades(account_id);

alter table public.trades enable row level security;

drop policy if exists "Users manage own trades" on public.trades;
create policy "Users manage own trades" on public.trades
  for all using (auth.uid() = user_id) with check (auth.uid() = user_id);

-- -----------------------------------------------------------------------------
-- 4. PAYOUTS, CHALLENGE FEES, RESETS & ACTIVATION LEDGER
-- -----------------------------------------------------------------------------
create table if not exists public.ledger_entries (
  id text primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  account_id text not null references public.accounts(id) on delete cascade,
  entry_date date not null default current_date,
  kind text not null check (kind in ('Payout', 'Challenge Fee', 'Reset Fee', 'Activation Fee')),
  gross_amount numeric not null default 0,
  net_amount numeric not null default 0,
  note text default '',
  created_at timestamptz not null default now()
);

create index if not exists ledger_user_idx on public.ledger_entries(user_id, entry_date desc);

alter table public.ledger_entries enable row level security;

drop policy if exists "Users manage own ledger" on public.ledger_entries;
create policy "Users manage own ledger" on public.ledger_entries
  for all using (auth.uid() = user_id) with check (auth.uid() = user_id);

-- -----------------------------------------------------------------------------
-- 5. SHARED ECONOMIC CALENDAR (UTC timestamps — converted to user TZ on client)
-- Written once/week by GitHub Action using SUPABASE_SERVICE_ROLE_KEY
-- -----------------------------------------------------------------------------
create table if not exists public.calendar_events (
  id text primary key,
  event_utc timestamptz not null,
  currency text not null,
  impact text not null check (impact in ('High', 'Medium', 'Low', 'Holiday')),
  title text not null,
  actual text default '—',
  forecast text default '—',
  previous text default '—',
  source text default 'Forex Factory',
  updated_at timestamptz not null default now()
);

create index if not exists calendar_utc_idx on public.calendar_events(event_utc);

alter table public.calendar_events enable row level security;

drop policy if exists "Public read calendar events" on public.calendar_events;
create policy "Public read calendar events" on public.calendar_events
  for select using (true);

-- -----------------------------------------------------------------------------
-- 6. PRIVATE STORAGE BUCKET FOR COMPRESSED WEBP TRADE CHARTS
-- -----------------------------------------------------------------------------
insert into storage.buckets (id, name, public)
values ('trade-charts', 'trade-charts', false)
on conflict (id) do nothing;

drop policy if exists "Users upload own charts" on storage.objects;
create policy "Users upload own charts" on storage.objects
  for insert to authenticated
  with check (bucket_id = 'trade-charts' and (storage.foldername(name))[1] = auth.uid()::text);

drop policy if exists "Users read own charts" on storage.objects;
create policy "Users read own charts" on storage.objects
  for select to authenticated
  using (bucket_id = 'trade-charts' and (storage.foldername(name))[1] = auth.uid()::text);

drop policy if exists "Users delete own charts" on storage.objects;
create policy "Users delete own charts" on storage.objects
  for delete to authenticated
  using (bucket_id = 'trade-charts' and (storage.foldername(name))[1] = auth.uid()::text);

-- -----------------------------------------------------------------------------
-- 7. EXPLICIT ROLE GRANTS (Required on new 2026 Supabase projects)
-- Security is still enforced per-user by Row Level Security (RLS) above.
-- -----------------------------------------------------------------------------
grant usage on schema public to anon, authenticated, service_role;

grant select on public.calendar_events to anon, authenticated;
grant select, insert, update, delete on public.calendar_events to service_role;

grant select, insert, update, delete on public.user_settings to authenticated, service_role;
grant select, insert, update, delete on public.accounts to authenticated, service_role;
grant select, insert, update, delete on public.trades to authenticated, service_role;
grant select, insert, update, delete on public.ledger_entries to authenticated, service_role;

-- -----------------------------------------------------------------------------
-- 8. BUG REPORTS, IMPROVEMENTS & FEATURE REQUESTS
-- Users can submit reports and see only their own status.
-- You (owner) view ALL reports in Supabase -> Table Editor -> feedback_reports
-- (or attach a free Database Webhook to Telegram / Discord / Email!).
-- -----------------------------------------------------------------------------
create table if not exists public.feedback_reports (
  id text primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  user_email text default '',
  category text not null default 'Bug / Issue' check (category in ('Bug / Issue', 'Feature Request', 'Improvement', 'Other')),
  page_section text default 'General',
  title text not null,
  details text not null,
  device_info text default '',
  screenshot_path text default '',
  status text not null default 'New' check (status in ('New', 'Reviewing', 'Planned', 'Fixed')),
  created_at timestamptz not null default now()
);

create index if not exists feedback_user_idx on public.feedback_reports(user_id, created_at desc);

alter table public.feedback_reports enable row level security;

drop policy if exists "Users insert own feedback" on public.feedback_reports;
create policy "Users insert own feedback" on public.feedback_reports
  for insert to authenticated
  with check (auth.uid() = user_id);

drop policy if exists "Users read own feedback" on public.feedback_reports;
create policy "Users read own feedback" on public.feedback_reports
  for select to authenticated
  using (auth.uid() = user_id);

grant select, insert on public.feedback_reports to authenticated;
grant select, insert, update, delete on public.feedback_reports to service_role;


