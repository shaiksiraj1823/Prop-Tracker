// Dual-mode DataStore:
//  - When js/config.js has SUPABASE_URL + SUPABASE_ANON_KEY -> Cloud Supabase Auth + Postgres + Storage
//  - When empty -> LocalStorage preview mode so you can test the whole app immediately

import { SUPABASE_URL, SUPABASE_ANON_KEY, isSupabaseConfigured } from './config.js';
import { createSeedData } from './firms.js';

const LOCAL_KEY = 'proptrack_live_local_v1';
let supabase = null;

export async function initSupabaseClient() {
  if (!isSupabaseConfigured()) return null;
  if (supabase) return supabase;
  const mod = await import('https://esm.sh/@supabase/supabase-js@2');
  supabase = mod.createClient(SUPABASE_URL, SUPABASE_ANON_KEY);
  return supabase;
}

export const isCloudMode = () => Boolean(supabase);

export async function getSessionUser() {
  if (!supabase) return null;
  const { data } = await supabase.auth.getSession();
  return data?.session?.user || null;
}

export function onAuthChange(cb) {
  if (!supabase) return;
  supabase.auth.onAuthStateChange((event, session) => cb(event, session?.user || null));
}

export async function signInEmail(email, password) {
  const { data, error } = await supabase.auth.signInWithPassword({ email, password });
  if (error) throw error;
  return { user: data.user, session: data.session };
}

export async function signUpEmail(email, password) {
  const { data, error } = await supabase.auth.signUp({
    email,
    password,
    options: { emailRedirectTo: window.location.origin + window.location.pathname }
  });
  if (error) throw error;
  return { user: data.user, session: data.session };
}

export async function signOut() {
  if (supabase) await supabase.auth.signOut();
}

// -----------------------------------------------------------------------------
// Field mappers (camelCase UI <-> snake_case PostgreSQL)
// -----------------------------------------------------------------------------
function toAccountRow(acc, userId, includeExtended = true) {
  const base = {
    id: acc.id,
    user_id: userId,
    firm_id: acc.firmId,
    firm_name: acc.firmName,
    short_code: acc.short,
    color: acc.color,
    asset_type: acc.type,
    nickname: acc.nickname,
    account_number: acc.accountNumber || '',
    platform: acc.platform || '',
    size: Number(acc.size) || 50000,
    balance: Number(acc.balance) || 0,
    equity: Number(acc.equity ?? acc.balance) || 0,
    high_water_mark: Number(acc.highWaterMark ?? acc.balance) || 0,
    day_start_balance: Number(acc.dayStartBalance ?? acc.balance) || 0,
    phase: acc.phase || 'Phase 1',
    status: acc.status || 'Active',
    breach_reason: acc.breachReason || '',
    profit_target_usd: Number(acc.profitTargetUsd) || 0,
    dll_usd: Number(acc.dllUsd) || 0,
    dll_mode: acc.dllMode || 'None',
    max_dd_usd: Number(acc.maxDdUsd) || 0,
    dd_mode: acc.ddMode || 'Static',
    lock_at_starting: Boolean(acc.lockAtStarting),
    consistency_pct: Number(acc.consistencyPct) || 0,
    inactivity_days: Number(acc.inactivityDays) || 30,
    last_traded_date: acc.lastTradedDate || null,
    min_days: Number(acc.minDays) || 0,
    trading_days: Number(acc.tradingDays) || 0,
    qualifying_days: Number(acc.qualifyingDays) || 0,
    qualifying_min_usd: Number(acc.qualifyingMinUsd) || 0,
    max_contracts: acc.maxContracts || '',
    flat_by_time: acc.flatByTime || '',
    payout_buffer_usd: Number(acc.payoutBufferUsd) || 0,
    payout_cap_usd: Number(acc.payoutCapUsd) || 0,
    max_risk_pct: Number(acc.maxRiskPct) || 0,
    news_rule: acc.newsRule || 'Allowed',
    weekend_rule: acc.weekendRule || 'Yes',
    sl_required: Boolean(acc.slRequired),
    copy_trading: acc.copyTrading !== false,
    ea_allowed: acc.eaAllowed !== false,
    profit_split: Number(acc.profitSplit) || 80,
    payout_freq: acc.payoutFreq || '14 days',
    next_payout: acc.nextPayout || '—',
    resets: Number(acc.resets) || 0,
    started_at: acc.startedAt || new Date().toISOString().slice(0, 10),
    updated_at: new Date().toISOString()
  };
  if (includeExtended) {
    base.account_model = acc.accountModel || (acc.phase === 'Instant' ? 'instant' : '2-step');
    base.failed_at_phase = acc.failedAtPhase || '';
  }
  return base;
}

function fromAccountRow(r, ledgerByAcc) {
  return {
    id: r.id,
    firmId: r.firm_id,
    firmName: r.firm_name,
    short: r.short_code,
    color: r.color,
    type: r.asset_type,
    nickname: r.nickname,
    accountNumber: r.account_number || '',
    platform: r.platform || '',
    size: Number(r.size),
    balance: Number(r.balance),
    equity: Number(r.equity),
    highWaterMark: Number(r.high_water_mark),
    dayStartBalance: Number(r.day_start_balance),
    accountModel: r.account_model || (r.phase === 'Instant' ? 'instant' : '2-step'),
    phase: r.phase,
    status: r.status,
    breachReason: r.breach_reason || '',
    failedAtPhase: r.failed_at_phase || '',
    profitTargetUsd: Number(r.profit_target_usd),
    dllUsd: Number(r.dll_usd),
    dllMode: r.dll_mode,
    maxDdUsd: Number(r.max_dd_usd),
    ddMode: r.dd_mode,
    lockAtStarting: Boolean(r.lock_at_starting),
    consistencyPct: Number(r.consistency_pct),
    inactivityDays: Number(r.inactivity_days),
    lastTradedDate: r.last_traded_date || r.started_at,
    minDays: Number(r.min_days),
    tradingDays: Number(r.trading_days),
    qualifyingDays: Number(r.qualifying_days),
    qualifyingMinUsd: Number(r.qualifying_min_usd),
    maxContracts: r.max_contracts || '',
    flatByTime: r.flat_by_time || '',
    payoutBufferUsd: Number(r.payout_buffer_usd),
    payoutCapUsd: Number(r.payout_cap_usd),
    maxRiskPct: Number(r.max_risk_pct),
    newsRule: r.news_rule,
    weekendRule: r.weekend_rule,
    slRequired: Boolean(r.sl_required),
    copyTrading: Boolean(r.copy_trading),
    eaAllowed: Boolean(r.ea_allowed),
    profitSplit: Number(r.profit_split),
    payoutFreq: r.payout_freq,
    nextPayout: r.next_payout || '—',
    resets: Number(r.resets),
    startedAt: r.started_at,
    ledger: ledgerByAcc[r.id] || []
  };
}

function toTradeRow(t, userId) {
  return {
    id: t.id,
    user_id: userId,
    account_id: t.accountId || null,
    mode: t.mode || 'structured',
    trade_date: t.date,
    trade_time: t.time || '00:00',
    title: t.title || '',
    symbol: t.symbol || '',
    direction: t.direction || 'Long',
    outcome: t.outcome || 'Open',
    size: Number(t.size) || 1,
    unit: t.unit || 'lots',
    entry_price: String(t.entry || ''),
    stop_loss: String(t.sl || ''),
    take_profit: String(t.tp || ''),
    exit_price: String(t.exit || ''),
    risk_pct: Number(t.riskPct) || 0,
    pnl: Number(t.pnl) || 0,
    setup: t.setup || '',
    before_chart_path: t.beforeChartPath || '',
    after_chart_path: t.afterChartPath || '',
    why_note: t.whyNote || '',
    during_note: t.duringNote || '',
    after_note: t.afterNote || '',
    learned_note: t.learnedNote || '',
    updated_at: new Date().toISOString()
  };
}

async function resolveChartUrl(path) {
  if (!path) return '';
  if (path.startsWith('data:') || path.startsWith('http')) return path;
  if (!supabase) return '';
  const { data } = await supabase.storage.from('trade-charts').createSignedUrl(path, 3600);
  return data?.signedUrl || '';
}

// -----------------------------------------------------------------------------
// Unified CRUD Operations
// -----------------------------------------------------------------------------
export async function loadAllData(user, todayStr) {
  if (!supabase || !user) {
    try {
      const raw = localStorage.getItem(LOCAL_KEY);
      if (raw) return JSON.parse(raw);
    } catch {}
    return createSeedData(todayStr);
  }

  const [setRes, accRes, trdRes, ledRes] = await Promise.all([
    supabase.from('user_settings').select('*').eq('user_id', user.id).maybeSingle(),
    supabase.from('accounts').select('*').eq('user_id', user.id).order('created_at', { ascending: false }),
    supabase.from('trades').select('*').eq('user_id', user.id).order('trade_date', { ascending: false }),
    supabase.from('ledger_entries').select('*').eq('user_id', user.id).order('entry_date', { ascending: false })
  ]);

  const ledgerByAcc = {};
  (ledRes.data || []).forEach((l) => {
    if (!ledgerByAcc[l.account_id]) ledgerByAcc[l.account_id] = [];
    ledgerByAcc[l.account_id].push({
      id: l.id,
      date: l.entry_date,
      kind: l.kind,
      gross: Number(l.gross_amount),
      net: Number(l.net_amount),
      note: l.note || ''
    });
  });

  const s = setRes.data;
  const settings = s ? {
    theme: s.theme,
    timezone: s.timezone,
    dailyHighImpactNotif: Boolean(s.daily_high_impact_notif),
    dailyNotifTime: s.daily_notif_time,
    inactivityNotif: Boolean(s.inactivity_notif),
    defaultNewsWindow: s.default_news_window,
    traderName: s.trader_name || '',
    traderSubtitle: s.trader_subtitle || ''
  } : createSeedData(todayStr).settings;

  const accounts = (accRes.data || []).map((r) => fromAccountRow(r, ledgerByAcc));
  const trades = await Promise.all((trdRes.data || []).map(async (r) => ({
    id: r.id,
    mode: r.mode,
    date: r.trade_date,
    time: r.trade_time,
    accountId: r.account_id,
    title: r.title,
    symbol: r.symbol,
    direction: r.direction,
    outcome: r.outcome,
    size: Number(r.size),
    unit: r.unit,
    entry: r.entry_price,
    sl: r.stop_loss,
    tp: r.take_profit,
    exit: r.exit_price,
    riskPct: Number(r.risk_pct),
    pnl: Number(r.pnl),
    setup: r.setup,
    beforeChartPath: r.before_chart_path,
    afterChartPath: r.after_chart_path,
    beforeChart: await resolveChartUrl(r.before_chart_path),
    afterChart: await resolveChartUrl(r.after_chart_path),
    whyNote: r.why_note,
    duringNote: r.during_note,
    afterNote: r.after_note,
    learnedNote: r.learned_note
  })));

  return { settings, accounts, trades };
}

export function saveLocalSnapshot(state) {
  if (supabase) return;
  try { localStorage.setItem(LOCAL_KEY, JSON.stringify({ settings: state.settings, accounts: state.accounts, trades: state.trades })); } catch {}
}

export function clearLocalSnapshot() {
  try { localStorage.removeItem(LOCAL_KEY); } catch {}
}

export async function saveSettings(user, settings) {
  if (!supabase || !user) return;
  const base = {
    user_id: user.id,
    theme: settings.theme,
    timezone: settings.timezone,
    daily_high_impact_notif: settings.dailyHighImpactNotif,
    daily_notif_time: settings.dailyNotifTime,
    inactivity_notif: settings.inactivityNotif,
    default_news_window: settings.defaultNewsWindow,
    updated_at: new Date().toISOString()
  };
  const { error } = await supabase.from('user_settings').upsert({
    ...base,
    trader_name: settings.traderName || '',
    trader_subtitle: settings.traderSubtitle || ''
  });
  if (error && /column/i.test(error.message || '')) {
    const retry = await supabase.from('user_settings').upsert(base);
    if (retry.error) throw retry.error;
    return;
  }
  if (error) throw error;
}

export async function upsertAccount(user, acc) {
  if (!supabase || !user) return;
  const { error } = await supabase.from('accounts').upsert(toAccountRow(acc, user.id, true));
  if (error && /column/i.test(error.message || '')) {
    const retry = await supabase.from('accounts').upsert(toAccountRow(acc, user.id, false));
    if (retry.error) throw retry.error;
    return;
  }
  if (error) throw error;
}

export async function upsertTrade(user, trade) {
  if (!supabase || !user) return;
  const { error } = await supabase.from('trades').upsert(toTradeRow(trade, user.id));
  if (error) throw error;
}

export async function deleteTrade(user, trade) {
  if (!supabase || !user || !trade) return;
  const { error } = await supabase.from('trades').delete().eq('id', trade.id).eq('user_id', user.id);
  if (error) throw error;
  const paths = [trade.beforeChartPath, trade.afterChartPath].filter(Boolean);
  if (paths.length) {
    try { await supabase.storage.from('trade-charts').remove(paths); } catch {}
  }
}

export async function insertLedgerEntry(user, accountId, entry) {
  if (!supabase || !user) return;
  const { error } = await supabase.from('ledger_entries').insert({
    id: entry.id,
    user_id: user.id,
    account_id: accountId,
    entry_date: entry.date,
    kind: entry.kind,
    gross_amount: entry.gross,
    net_amount: entry.net,
    note: entry.note || ''
  });
  if (error) throw error;
}

export async function upsertLedgerEntry(user, accountId, entry) {
  if (!supabase || !user) return;
  const { error } = await supabase.from('ledger_entries').upsert({
    id: entry.id,
    user_id: user.id,
    account_id: accountId,
    entry_date: entry.date,
    kind: entry.kind,
    gross_amount: entry.gross,
    net_amount: entry.net,
    note: entry.note || ''
  });
  if (error) throw error;
}

export async function deleteLedgerEntry(user, entryId) {
  if (!supabase || !user || !entryId) return;
  const { error } = await supabase.from('ledger_entries').delete().eq('id', entryId).eq('user_id', user.id);
  if (error) throw error;
}

export async function uploadChartBlob(user, tradeId, slot, blob, ext = 'webp') {
  if (!supabase || !user || !blob) return '';
  const path = `${user.id}/${tradeId}_${slot}_${Date.now()}.${ext}`;
  const { error } = await supabase.storage.from('trade-charts').upload(path, blob, {
    contentType: blob.type || 'image/webp',
    upsert: true
  });
  if (error) throw error;
  return path;
}

export async function loadCalendarEvents() {
  // 1) Try Supabase shared calendar_events table if configured
  if (supabase) {
    const { data, error } = await supabase
      .from('calendar_events')
      .select('*')
      .order('event_utc', { ascending: true });
    if (!error && data && data.length) {
      return {
        updated_at: data[0].updated_at,
        source: data[0].source || 'Forex Factory (Supabase cache)',
        events: data
      };
    }
  }
  // 2) Fallback to static weekly snapshot updated by GitHub Actions
  try {
    const res = await fetch('./data/calendar.json', { cache: 'no-cache' });
    if (res.ok) return await res.json();
  } catch {}
  return { updated_at: null, source: 'Offline', events: [] };
}

// -----------------------------------------------------------------------------
// Bug Reports, Improvements & Feature Requests
// -----------------------------------------------------------------------------
const LOCAL_FEEDBACK_KEY = 'proptrack_feedback_local_v1';

export async function loadMyFeedback(user) {
  if (!supabase || !user) {
    try {
      const raw = localStorage.getItem(LOCAL_FEEDBACK_KEY);
      return raw ? JSON.parse(raw) : [];
    } catch { return []; }
  }
  const { data, error } = await supabase
    .from('feedback_reports')
    .select('*')
    .eq('user_id', user.id)
    .order('created_at', { ascending: false });
  if (error) return [];
  return (data || []).map((r) => ({
    id: r.id,
    category: r.category,
    pageSection: r.page_section,
    title: r.title,
    details: r.details,
    status: r.status || 'New',
    createdAt: r.created_at
  }));
}

export async function submitFeedbackReport(user, report) {
  const localItem = {
    id: report.id,
    category: report.category,
    pageSection: report.pageSection,
    title: report.title,
    details: report.details,
    status: 'New',
    createdAt: new Date().toISOString()
  };

  if (!supabase || !user) {
    try {
      const list = await loadMyFeedback(null);
      list.unshift(localItem);
      localStorage.setItem(LOCAL_FEEDBACK_KEY, JSON.stringify(list));
    } catch {}
    return localItem;
  }

  let screenshotPath = '';
  if (report.screenshotBlob) {
    try {
      screenshotPath = await uploadChartBlob(user, `feedback_${report.id}`, 'shot', report.screenshotBlob, report.screenshotExt || 'webp');
    } catch {
      screenshotPath = '';
    }
  }

  const { error } = await supabase.from('feedback_reports').insert({
    id: report.id,
    user_id: user.id,
    user_email: user.email || '',
    category: report.category,
    page_section: report.pageSection,
    title: report.title,
    details: report.details,
    device_info: report.deviceInfo || '',
    screenshot_path: screenshotPath,
    status: 'New'
  });
  if (error) {
    if (/relation.*feedback_reports|does not exist/i.test(error.message || '')) {
      throw new Error('Feedback table is not set up yet — run the feedback_reports SQL in Supabase SQL Editor.');
    }
    throw error;
  }
  return localItem;
}
