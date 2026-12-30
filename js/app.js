import {
  initSupabaseClient,
  isCloudMode,
  getSessionUser,
  onAuthChange,
  signInEmail,
  signUpEmail,
  signOut,
  loadAllData,
  saveLocalSnapshot,
  clearLocalSnapshot,
  saveSettings,
  upsertAccount,
  upsertTrade,
  deleteTrade,
  insertLedgerEntry,
  upsertLedgerEntry,
  deleteLedgerEntry,
  uploadChartBlob,
  loadCalendarEvents,
  loadMyFeedback,
  submitFeedbackReport
} from './store.js';
import { isSupabaseConfigured } from './config.js';
import { FIRM_DIRECTORY, TIMEZONES, createSeedData } from './firms.js';
import { compressChartToWebP } from './imageUtils.js';

const TODAY_ISO = new Date().toISOString().slice(0, 10);
const CUSTOM_COLORS = ['#0d7a6e', '#0f172a', '#2563eb', '#dc2626', '#b45309', '#059669', '#0284c7', '#4f46e5'];
const ACCOUNT_SIZES = [5000, 10000, 25000, 50000, 100000, 150000, 200000, 300000];

let currentUser = null;
let deferredInstallPrompt = null;
let calendarFeed = { updated_at: null, source: 'Loading...', events: [] };
let myFeedback = [];
const APP_VERSION = 'v7';
let swRegistration = null;
let waitingWorker = null;
let swRefreshing = false;

const ui = {
  activeTab: 'calendar',
  calendarSelectedDate: TODAY_ISO,
  calendarCurrency: 'All',
  calendarImpact: 'All',
  journalSubTab: 'today',
  journalTradesSubTab: 'overview',
  journalAccountFilter: 'All',
  journalStatusFilter: 'All',
  journalMonth: TODAY_ISO.slice(0, 7), // YYYY-MM
  accountsSubTab: 'portfolio',
  accountsAssetFilter: 'All',
  directoryFilter: 'All',
  directorySearch: '',
  authMode: 'signin', // signin | signup | confirm
  authNotice: '',
  authNoticeKind: '' // '' | 'error' | 'success'
};

let state = createSeedData(TODAY_ISO);
let addAccDraft = { step: 1, type: 'Futures', firmId: 'topstep', isCustom: false, customColor: '#0d7a6e', editingId: null, data: null, balanceTouched: false };
let chartDraft = { beforeDataUrl: '', beforeBlob: null, beforeExt: 'webp', afterDataUrl: '', afterBlob: null, afterExt: 'webp' };

// =============================================================================
// UTILITIES & TIMEZONE FORMATTING
// =============================================================================
function getTz() {
  return state.settings?.timezone || 'Asia/Kolkata';
}

function utcToLocalDateKey(utcStr, tz = getTz()) {
  try {
    return new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(utcStr));
  } catch {
    return String(utcStr).slice(0, 10);
  }
}

function utcToLocalTime(utcStr, tz = getTz()) {
  try {
    return new Intl.DateTimeFormat('en-US', { timeZone: tz, hour: '2-digit', minute: '2-digit', hour12: true }).format(new Date(utcStr));
  } catch {
    return String(utcStr).slice(11, 16);
  }
}

function formatDayParts(dateStr) {
  const d = new Date(dateStr + 'T12:00:00Z');
  return {
    dow: d.toLocaleDateString('en-US', { weekday: 'short', timeZone: 'UTC' }).toUpperCase(),
    day: d.getUTCDate(),
    mon: d.toLocaleDateString('en-US', { month: 'short', timeZone: 'UTC' })
  };
}

function shiftDate(dateStr, delta) {
  const d = new Date(dateStr + 'T12:00:00Z');
  d.setUTCDate(d.getUTCDate() + delta);
  return d.toISOString().slice(0, 10);
}

function daysBetween(aStr, bStr) {
  const a = new Date(aStr + 'T00:00:00Z');
  const b = new Date(bStr + 'T00:00:00Z');
  return Math.floor((b - a) / 86400000);
}

function fmtUsd(val, showSign = false) {
  const n = Number(val) || 0;
  const abs = Math.abs(n).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }).replace(/\.00$/, '');
  if (n < 0) return `-$${abs}`;
  if (showSign && n > 0) return `+$${abs}`;
  return `$${abs}`;
}

function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;' }[c]));
}

function getAccount(id) {
  return state.accounts.find((a) => a.id === id);
}

function toast(msg) {
  const el = document.getElementById('toast');
  document.getElementById('toastMsg').textContent = msg;
  el.classList.remove('hidden');
  clearTimeout(window._ptToast);
  window._ptToast = setTimeout(() => el.classList.add('hidden'), 2800);
}

function applyTheme() {
  const t = state.settings?.theme || 'system';
  if (t === 'light' || t === 'dark') document.documentElement.setAttribute('data-theme', t);
  else document.documentElement.removeAttribute('data-theme');
}

function toggleMarkup(on, idAttr) {
  return `<button type="button" class="toggle ${on ? 'on' : ''}" role="switch" aria-checked="${on}" ${idAttr}><span class="toggle-knob"></span></button>`;
}

function getAccountMetrics(acc) {
  const profit = acc.balance - acc.size;
  const profitPct = (profit / Math.max(1, acc.size)) * 100;
  let ddFloor = acc.size - acc.maxDdUsd;
  let ddLocked = false;
  if (['EOD Trailing', 'Intraday Trailing', 'Trailing'].includes(acc.ddMode)) {
    const tf = acc.highWaterMark - acc.maxDdUsd;
    if (acc.lockAtStarting && tf >= acc.size + 100) { ddFloor = acc.size + 100; ddLocked = true; }
    else ddFloor = Math.max(ddFloor, tf);
  }
  const ddRemaining = Math.max(0, acc.balance - ddFloor);
  const ddUsedPct = Math.min(100, Math.max(0, ((acc.maxDdUsd - ddRemaining) / Math.max(1, acc.maxDdUsd)) * 100));
  const dllRemaining = acc.dllUsd > 0 ? Math.max(0, acc.dllUsd + Math.min(0, acc.balance - acc.dayStartBalance)) : null;

  const closedTrades = state.trades.filter((t) => t.accountId === acc.id && ['Win', 'Loss', 'Breakeven'].includes(t.outcome));
  const byDay = {};
  closedTrades.forEach((t) => { byDay[t.date] = (byDay[t.date] || 0) + (Number(t.pnl) || 0); });
  const vals = Object.values(byDay);
  const bestDay = vals.length ? Math.max(0, ...vals) : 0;
  const totalPos = vals.filter((v) => v > 0).reduce((s, v) => s + v, 0);
  const currentConsistency = totalPos > 0 ? (bestDay / totalPos) * 100 : 0;
  const consistencyViolated = acc.consistencyPct > 0 && totalPos > 0 && currentConsistency > acc.consistencyPct;
  const extraNeeded = consistencyViolated ? Math.ceil((bestDay / (acc.consistencyPct / 100)) - totalPos) : 0;

  const latestTrade = state.trades.filter((t) => t.accountId === acc.id).map((t) => t.date).sort().pop();
  const lastDate = latestTrade && latestTrade > (acc.lastTradedDate || '') ? latestTrade : (acc.lastTradedDate || acc.startedAt || TODAY_ISO);
  const daysInactive = Math.max(0, daysBetween(lastDate, TODAY_ISO));
  const limit = Number(acc.inactivityDays) || 30;
  const isInactiveBreachRisk = acc.status === 'Active' && limit > 0 && daysInactive >= limit;
  const isInactiveSoon = acc.status === 'Active' && limit > 0 && daysInactive >= limit - 5 && daysInactive < limit;

  const totalFees = (acc.ledger || []).filter((l) => l.kind !== 'Payout').reduce((s, l) => s + Math.abs(l.net), 0);
  const totalPayouts = (acc.ledger || []).filter((l) => l.kind === 'Payout').reduce((s, l) => s + Math.max(0, l.net), 0);
  const netCash = totalPayouts - totalFees;

  let health = 'Healthy';
  let healthCls = 'badge-healthy';
  if (acc.status === 'Breached') { health = 'Breached'; healthCls = 'badge-risk'; }
  else if (isInactiveBreachRisk || ddRemaining <= acc.maxDdUsd * 0.25) { health = isInactiveBreachRisk ? `Inactive ${daysInactive}d` : 'At Risk'; healthCls = 'badge-risk'; }
  else if (isInactiveSoon || ddRemaining <= acc.maxDdUsd * 0.5 || consistencyViolated) { health = 'Caution'; healthCls = 'badge-caution'; }

  return { profit, profitPct, ddFloor, ddLocked, ddRemaining, ddUsedPct, dllRemaining, bestDay, currentConsistency, consistencyViolated, extraNeeded, daysInactive, lastDate, isInactiveBreachRisk, isInactiveSoon, totalFees, totalPayouts, netCash, health, healthCls };
}

function getNotifications() {
  const list = [];
  if (state.settings.dailyHighImpactNotif) {
    const high = calendarFeed.events
      .filter((e) => e.impact === 'High' && utcToLocalDateKey(e.event_utc) >= TODAY_ISO)
      .sort((a, b) => a.event_utc.localeCompare(b.event_utc));
    const todayHigh = high.filter((e) => utcToLocalDateKey(e.event_utc) === TODAY_ISO);
    const items = todayHigh.length ? todayHigh : high.slice(0, 3);
    if (items.length) {
      list.push({
        kind: 'news',
        title: todayHigh.length ? `High-Impact News Today` : `Upcoming High-Impact News`,
        body: items.map((e) => `${utcToLocalDateKey(e.event_utc).slice(5)} ${utcToLocalTime(e.event_utc)} — ${e.currency}: ${e.title}`).join(' · '),
        btn: 'Open Calendar',
        onClick: () => { closeModal(); ui.activeTab = 'calendar'; ui.calendarSelectedDate = utcToLocalDateKey(items[0].event_utc); render(); }
      });
    }
  }
  if (state.settings.inactivityNotif) {
    state.accounts.forEach((acc) => {
      const m = getAccountMetrics(acc);
      if (m.isInactiveBreachRisk || m.isInactiveSoon) {
        list.push({
          kind: 'inactivity',
          title: `${acc.firmName} — ${acc.nickname} (${m.daysInactive}d inactive)`,
          body: `You have not traded this account for ${m.daysInactive} days (${acc.inactivityDays || 30}-day inactivity rule). Please place a trade.`,
          btn: 'Add Journal Trade',
          onClick: () => { closeModal(); openLogTradeChoice(acc.id); }
        });
      }
    });
  }
  return list;
}

function updateNotifBadge() {
  const n = getNotifications().length;
  const el = document.getElementById('notifBadge');
  if (!el) return;
  if (n > 0) { el.textContent = String(n); el.classList.remove('hidden'); }
  else el.classList.add('hidden');
}

function outcomeBadge(o) {
  if (o === 'Win') return 'badge-win';
  if (o === 'Loss') return 'badge-loss';
  if (o === 'Open') return 'badge-open';
  if (o === 'Breakeven') return 'badge-be';
  return '';
}

function fmtCompactUsd(val, showSign = false) {
  const n = Number(val) || 0;
  const abs = Math.abs(n);
  const sign = n < 0 ? '-' : (showSign && n > 0 ? '+' : '');
  if (abs >= 1000) return `${sign}$${(abs / 1000).toFixed(2).replace(/\.00$/, '')}K`;
  return `${sign}$${Math.round(abs).toLocaleString('en-US')}`;
}

function shiftMonthStr(ym, delta) {
  const [y, m] = ym.split('-').map(Number);
  const d = new Date(Date.UTC(y, m - 1 + delta, 1));
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
}

// =============================================================================
// AUTH / LOGIN SCREEN (Email + Password with required Email Confirmation)
// =============================================================================
function renderAuthGate() {
  const gate = document.getElementById('authGate');
  const shell = document.getElementById('appShell');
  shell.classList.add('hidden');
  gate.classList.remove('hidden');

  const configured = isSupabaseConfigured();
  const isSignup = ui.authMode === 'signup';
  const isConfirm = ui.authMode === 'confirm';

  gate.innerHTML = `
    <div class="auth-card">
      <div class="auth-brand">
        <span class="brand-mark">P</span>
        <div>
          <div class="brand-name" style="font-size:18px;">PropTrack</div>
          <div class="muted" style="font-size:12px;">Calendar · Journal · Prop Accounts</div>
        </div>
      </div>

      ${!configured ? `
        <h1>Local Preview</h1>
        <p>Supabase keys are not added yet — test in Local Preview mode or paste your keys in js/config.js.</p>
        <button id="enterLocalBtn" type="button" class="btn btn-primary btn-full" style="margin-top:16px;">Continue in Local Preview</button>
      ` : isConfirm ? `
        <h1>Confirm your email</h1>
        <p>We sent a confirmation link to your email. Click that link first to activate your account, then come back here and sign in.</p>
        ${ui.authNotice ? `<div class="auth-banner ${ui.authNoticeKind}">${esc(ui.authNotice)}</div>` : ''}
        <button id="backToSignInBtn" type="button" class="btn btn-primary btn-full" style="margin-top:16px;">I confirmed — Go to Sign In</button>
      ` : `
        <h1>${isSignup ? 'Create your account' : 'Welcome back'}</h1>
        <p>${isSignup ? 'Sign up with email. You will confirm your email once, then sign in with the same email &amp; password.' : 'Sign in to sync your trades, charts, and prop firm accounts.'}</p>
        ${ui.authNotice ? `<div class="auth-banner ${ui.authNoticeKind}">${esc(ui.authNotice)}</div>` : ''}
        <form id="authForm" class="stack" style="margin-top:16px;gap:12px;">
          <div class="field"><label>Email</label><input id="authEmail" type="email" required autocomplete="email" placeholder="trader@example.com" /></div>
          <div class="field"><label>Password</label><input id="authPassword" type="password" required minlength="6" autocomplete="${isSignup ? 'new-password' : 'current-password'}" placeholder="••••••••" /></div>
          <button type="submit" id="authSubmitBtn" class="btn btn-primary btn-full">${isSignup ? 'Create Account' : 'Sign In'}</button>
        </form>
        <div style="text-align:center;margin-top:16px;font-size:12px;" class="muted">
          ${isSignup ? 'Already confirmed your account?' : "Don't have an account?"}
          <button id="toggleAuthModeBtn" type="button" style="border:0;background:none;color:var(--accent-text);font-weight:700;cursor:pointer;">${isSignup ? 'Sign in' : 'Sign up'}</button>
        </div>
      `}
    </div>
  `;

  if (!configured) {
    document.getElementById('enterLocalBtn').onclick = async () => { await enterApp(); };
    return;
  }

  if (isConfirm) {
    document.getElementById('backToSignInBtn').onclick = () => {
      ui.authMode = 'signin';
      ui.authNotice = 'Once you clicked the email link, sign in below with your email & password.';
      ui.authNoticeKind = 'success';
      renderAuthGate();
    };
    return;
  }

  document.getElementById('toggleAuthModeBtn').onclick = () => {
    ui.authMode = isSignup ? 'signin' : 'signup';
    ui.authNotice = '';
    ui.authNoticeKind = '';
    renderAuthGate();
  };

  document.getElementById('authForm').onsubmit = async (e) => {
    e.preventDefault();
    const btn = document.getElementById('authSubmitBtn');
    const email = document.getElementById('authEmail').value.trim();
    const pass = document.getElementById('authPassword').value;
    btn.disabled = true;
    btn.textContent = isSignup ? 'Creating...' : 'Signing in...';

    try {
      if (isSignup) {
        const res = await signUpEmail(email, pass);
        if (!res.session) {
          // Email confirmation required — do NOT enter app before confirmation!
          ui.authMode = 'confirm';
          ui.authNotice = `Confirmation email sent to ${email}. Open your inbox (check Spam/Promotions too), click the link, then sign in.`;
          ui.authNoticeKind = 'success';
          renderAuthGate();
          return;
        }
        currentUser = res.user;
        toast('Account created & signed in');
        await enterApp();
      } else {
        const res = await signInEmail(email, pass);
        currentUser = res.user;
        ui.authNotice = '';
        ui.authNoticeKind = '';
        toast('Signed in');
        await enterApp();
      }
    } catch (err) {
      const msg = String(err.message || 'Authentication failed');
      if (/email not confirmed/i.test(msg)) {
        ui.authNotice = 'Your email is not confirmed yet. Open the confirmation email sent during sign-up, click the link, then try signing in again.';
      } else if (/invalid login credentials/i.test(msg)) {
        ui.authNotice = 'Incorrect email or password. If you just signed up, make sure you confirmed your email first.';
      } else {
        ui.authNotice = msg;
      }
      ui.authNoticeKind = 'error';
      renderAuthGate();
    }
  };
}

async function enterApp() {
  document.getElementById('authGate').classList.add('hidden');
  document.getElementById('appShell').classList.remove('hidden');
  const badge = document.getElementById('modeBadge');
  if (isCloudMode() && currentUser) { badge.textContent = 'Cloud Sync'; badge.classList.add('cloud'); }
  else { badge.textContent = 'Local'; badge.classList.remove('cloud'); }

  const [loaded, cal, fb] = await Promise.all([loadAllData(currentUser, TODAY_ISO), loadCalendarEvents(), loadMyFeedback(currentUser)]);
  state = loaded;
  calendarFeed = cal;
  myFeedback = fb || [];
  applyTheme();
  render();
}

// =============================================================================
// RENDER DISPATCH
// =============================================================================
function render() {
  document.querySelectorAll('.nav-btn').forEach((b) => b.classList.toggle('active', b.dataset.tab === ui.activeTab));
  updateNotifBadge();
  const main = document.getElementById('appMain');
  if (ui.activeTab === 'calendar') main.innerHTML = renderCalendar();
  else if (ui.activeTab === 'journal') main.innerHTML = renderJournal();
  else if (ui.activeTab === 'accounts') main.innerHTML = renderAccounts();
  else main.innerHTML = renderSettings();
  bindPageEvents();
}

// =============================================================================
// 1. CALENDAR (Weekly UTC Cache -> User Timezone)
// =============================================================================
function renderCalendar() {
  const tz = getTz();
  const sel = ui.calendarSelectedDate;
  const prev = shiftDate(sel, -1);
  const next = shiftDate(sel, 1);
  const pP = formatDayParts(prev), sP = formatDayParts(sel), nP = formatDayParts(next);

  const dayAll = calendarFeed.events.filter((e) => utcToLocalDateKey(e.event_utc, tz) === sel && (ui.calendarCurrency === 'All' || e.currency === ui.calendarCurrency));
  const counts = { All: dayAll.length, High: dayAll.filter((e) => e.impact === 'High').length, Medium: dayAll.filter((e) => e.impact === 'Medium').length, Low: dayAll.filter((e) => e.impact === 'Low').length };
  const filtered = dayAll.filter((e) => ui.calendarImpact === 'All' || e.impact === ui.calendarImpact);
  const updatedStr = calendarFeed.updated_at ? new Date(calendarFeed.updated_at).toLocaleString('en-US', { timeZone: tz, month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }) : 'not yet synced';

  return `
    <div class="narrow stack">
      <div class="page-head">
        <div class="page-title-row">
          <div class="page-icon"><svg width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24"><rect x="3" y="4" width="18" height="18" rx="3"/><path d="M16 2v4M8 2v4M3 10h18M8 14h2M14 14h2"/></svg></div>
          <div><h1>Calendar</h1><p>Economic releases · ${esc(tz)}</p></div>
        </div>
        <div class="row">
          <span class="badge" style="padding:5px 10px;">
            <span class="dot" style="background:${state.settings.dailyHighImpactNotif ? 'var(--danger)' : 'var(--muted)'};"></span>
            High-Impact Alerts
            ${toggleMarkup(state.settings.dailyHighImpactNotif, 'id="calHighToggle"')}
          </span>
          <button type="button" id="calRefreshBtn" class="icon-btn" title="Refresh feed">
            <svg width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24"><path d="M21 12a9 9 0 1 1-2.64-6.36"/><path d="M21 3v6h-6"/></svg>
          </button>
        </div>
      </div>

      <div class="between muted" style="font-size:12px;">
        <span>${esc(calendarFeed.source)} · updated ${esc(updatedStr)}</span>
        <span class="${state.settings.dailyHighImpactNotif ? 'teal' : ''}">${state.settings.dailyHighImpactNotif ? `Daily alert ON (${state.settings.dailyNotifTime})` : 'Daily alert OFF'}</span>
      </div>

      <div class="between">
        <button type="button" id="calPrevBtn" class="icon-btn">‹</button>
        <div style="text-align:center;">
          <div style="font-weight:700;font-size:14px;">${sel === TODAY_ISO ? 'Today' : `${sP.dow}, ${sP.mon} ${sP.day}`}</div>
          <div class="muted" style="font-size:12px;">${pP.mon} ${pP.day} – ${nP.mon} ${nP.day}</div>
        </div>
        <button type="button" id="calNextBtn" class="icon-btn">›</button>
      </div>

      <div class="grid-3">
        ${[prev, sel, next].map((dStr) => {
          const p = formatDayParts(dStr);
          const evCount = calendarFeed.events.filter((e) => utcToLocalDateKey(e.event_utc, tz) === dStr).length;
          const hCount = calendarFeed.events.filter((e) => utcToLocalDateKey(e.event_utc, tz) === dStr && e.impact === 'High').length;
          return `<button type="button" class="day-card ${dStr === sel ? 'active' : ''}" data-cal-date="${dStr}">
            <div class="day-dow">${p.dow}</div>
            <div class="day-num num">${p.day}</div>
            <div style="font-size:11px;margin-top:4px;min-height:14px;" class="muted">${evCount ? `<span class="dot" style="background:${hCount ? 'var(--danger)' : '#f59e0b'};"></span> ${evCount}` : ''}</div>
          </button>`;
        }).join('')}
      </div>

      <div class="pill-row">
        ${['All', 'USD', 'EUR', 'GBP', 'JPY', 'CAD', 'AUD'].map((c) => `<button type="button" class="pill ${ui.calendarCurrency === c ? 'active' : ''}" data-cal-curr="${c}">${c === 'All' ? 'All currencies' : c}</button>`).join('')}
      </div>
      <div class="row">
        ${['All', 'High', 'Medium', 'Low'].map((imp) => `<button type="button" class="pill ${ui.calendarImpact === imp ? 'active' : ''}" data-cal-imp="${imp}">${imp === 'All' ? 'All impact' : imp} <span class="num">${counts[imp]}</span></button>`).join('')}
      </div>

      ${filtered.length === 0 ? `<div class="empty"><strong style="color:var(--text);">No releases</strong><div style="margin-top:4px;">Nothing is scheduled for this day.</div></div>` : filtered.map((ev) => `
        <div class="card">
          <div class="between" style="align-items:flex-start;">
            <div style="flex:1;min-width:200px;">
              <div class="row" style="margin-bottom:6px;">
                <strong class="num" style="font-size:12px;">${utcToLocalTime(ev.event_utc, tz)}</strong>
                <span class="badge">${esc(ev.currency)}</span>
                <span class="badge ${ev.impact === 'High' ? 'badge-high' : ev.impact === 'Medium' ? 'badge-med' : 'badge-low'}">${esc(ev.impact)}</span>
              </div>
              <div style="font-weight:700;font-size:14px;">${esc(ev.title)}</div>
            </div>
            <div class="row num" style="background:var(--bg);border:1px solid var(--border);border-radius:12px;padding:8px 12px;gap:14px;text-align:right;">
              <div><div class="muted" style="font-size:10px;">Actual</div><strong style="font-size:12px;">${esc(ev.actual || '—')}</strong></div>
              <div><div class="muted" style="font-size:10px;">Forecast</div><strong style="font-size:12px;">${esc(ev.forecast || '—')}</strong></div>
              <div><div class="muted" style="font-size:10px;">Prev</div><strong class="muted" style="font-size:12px;">${esc(ev.previous || '—')}</strong></div>
            </div>
          </div>
        </div>
      `).join('')}
    </div>
  `;
}

// =============================================================================
// 2. JOURNAL (Today | Trades | Notebook, Manual + Structured, NO autosave)
// =============================================================================
function getFilteredTrades() {
  return [...state.trades]
    .filter((t) => {
      if (ui.journalAccountFilter === 'CFD' || ui.journalAccountFilter === 'Futures') {
        if (getAccount(t.accountId)?.type !== ui.journalAccountFilter) return false;
      } else if (ui.journalAccountFilter !== 'All' && t.accountId !== ui.journalAccountFilter) return false;
      if (ui.journalStatusFilter !== 'All' && t.outcome !== ui.journalStatusFilter) return false;
      return true;
    })
    .sort((a, b) => (b.date + (b.time || '')).localeCompare(a.date + (a.time || '')));
}

function renderJournal() {
  const trades = getFilteredTrades();
  const selAcc = ui.journalAccountFilter !== 'All' && !['CFD', 'Futures'].includes(ui.journalAccountFilter) ? getAccount(ui.journalAccountFilter) : null;

  return `
    <div class="${ui.journalSubTab === 'today' ? '' : 'narrow '}stack">
      <div class="page-head">
        <div class="page-title-row">
          <div class="page-icon"><svg width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24"><path d="M2 3h6a4 4 0 0 1 4 4v14a3 3 0 0 0-3-3H2z"/><path d="M22 3h-6a4 4 0 0 0-4 4v14a3 3 0 0 1 3-3h7z"/></svg></div>
          <div><h1>Journal</h1><p>${ui.journalSubTab === 'today' ? 'Log, review, and learn' : `${trades.length} trade${trades.length === 1 ? '' : 's'}`}</p></div>
        </div>
      </div>

      <div class="card between">
        <div>
          <div style="font-weight:700;font-size:13px;">${selAcc ? `${esc(selAcc.firmName)} — ${esc(selAcc.nickname)}` : ui.journalAccountFilter === 'All' ? 'All Prop Accounts' : `${ui.journalAccountFilter} Accounts`}</div>
          <div class="muted" style="font-size:12px;">${state.accounts.filter((a) => a.status === 'Active').length} active accounts · ${state.trades.length} entries</div>
        </div>
        <select id="journalAccFilter" style="width:auto;min-width:160px;">
          <option value="All" ${ui.journalAccountFilter === 'All' ? 'selected' : ''}>All Accounts</option>
          <option value="CFD" ${ui.journalAccountFilter === 'CFD' ? 'selected' : ''}>CFD Only</option>
          <option value="Futures" ${ui.journalAccountFilter === 'Futures' ? 'selected' : ''}>Futures Only</option>
          ${state.accounts.map((a) => `<option value="${a.id}" ${ui.journalAccountFilter === a.id ? 'selected' : ''}>${esc(a.firmName)} (${esc(a.nickname)})</option>`).join('')}
        </select>
      </div>

      <div class="seg seg-3 seg-soft">
        ${[['today', 'Today'], ['trades', 'Trades'], ['notebook', 'Notebook']].map(([id, lbl]) => `<button type="button" class="${ui.journalSubTab === id ? 'active' : ''}" data-j-sub="${id}">${lbl}</button>`).join('')}
      </div>

      <button type="button" id="logTradeBtn" class="btn btn-primary btn-full">+ Log Trade</button>

      ${ui.journalSubTab === 'today' ? renderJournalToday(trades) : ui.journalSubTab === 'trades' ? renderJournalTrades(trades) : renderJournalNotebook(trades)}
    </div>
  `;
}

function renderJournalToday(trades) {
  const [yr, mo] = ui.journalMonth.split('-').map(Number);
  const firstDow = new Date(Date.UTC(yr, mo - 1, 1)).getUTCDay();
  const daysInMonth = new Date(Date.UTC(yr, mo, 0)).getUTCDate();
  const monthLabel = new Date(Date.UTC(yr, mo - 1, 1)).toLocaleDateString('en-US', { month: 'long', year: 'numeric', timeZone: 'UTC' });

  const byDay = {};
  trades.forEach((t) => {
    if (!byDay[t.date]) byDay[t.date] = { count: 0, w: 0, l: 0, o: 0, pnl: 0, firms: {} };
    const d = byDay[t.date];
    d.count++;
    if (t.outcome === 'Win') d.w++;
    else if (t.outcome === 'Loss') d.l++;
    else if (t.outcome === 'Open') d.o++;
    d.pnl += Number(t.pnl) || 0;
    const acc = getAccount(t.accountId);
    if (acc) d.firms[acc.short] = acc.color;
  });

  // Compute monthly totals & week-by-week summary matching reference dashboard
  let monthlyPnl = 0;
  let tradingDaysCount = 0;
  const totalPayoutsAll = state.accounts.reduce(
    (sum, a) => sum + (a.ledger || []).filter((l) => l.kind === 'Payout').reduce((s, l) => s + Math.max(0, Number(l.net) || 0), 0),
    0
  );

  const totalSlots = Math.ceil((firstDow + daysInMonth) / 7) * 7;
  const weekSummaries = [];
  for (let wIdx = 0; wIdx < totalSlots / 7; wIdx++) {
    let wPnl = 0;
    let wDays = 0;
    for (let col = 0; col < 7; col++) {
      const slot = wIdx * 7 + col;
      const dayNum = slot - firstDow + 1;
      if (dayNum < 1 || dayNum > daysInMonth) continue;
      const dStr = `${yr}-${String(mo).padStart(2, '0')}-${String(dayNum).padStart(2, '0')}`;
      const info = byDay[dStr];
      if (info) {
        wPnl += info.pnl;
        monthlyPnl += info.pnl;
        if (info.w + info.l > 0 || info.pnl !== 0) {
          wDays++;
          tradingDaysCount++;
        }
      }
    }
    weekSummaries.push({ label: `Week ${wIdx + 1}`, pnl: wPnl, days: wDays });
  }

  const blanks = Array.from({ length: firstDow }, () => `<div class="cal-cell blank"></div>`);
  const cells = Array.from({ length: daysInMonth }, (_, i) => {
    const num = i + 1;
    const dStr = `${yr}-${String(mo).padStart(2, '0')}-${String(num).padStart(2, '0')}`;
    const info = byDay[dStr];
    const cls = !info ? '' : info.pnl > 0 ? 'win' : info.pnl < 0 ? 'loss' : 'open';
    const tags = info ? Object.entries(info.firms).slice(0, 3).map(([sh, c]) => `<span class="firm-tag" style="background:${c}">${esc(sh)}</span>`).join('') : '';
    return `<button type="button" class="cal-cell ${cls}" data-day-open="${dStr}">
      <div class="between" style="width:100%;"><span class="num" style="font-size:11px;font-weight:700;">${num}</span>${info ? `<span class="muted num" style="font-size:10px;font-weight:700;">${info.count}</span>` : ''}</div>
      ${info ? `<div><div class="num ${info.pnl > 0 ? 'pos' : info.pnl < 0 ? 'neg' : ''}" style="font-size:11px;font-weight:800;">${info.pnl !== 0 ? fmtCompactUsd(info.pnl, true) : `${info.o} open`}</div><div class="muted num" style="font-size:9px;">${info.w}W·${info.l}L${info.o ? `·${info.o}O` : ''}</div><div class="row" style="gap:2px;margin-top:2px;">${tags}</div></div>` : ''}
    </button>`;
  });

  const nameRaw = (state.settings?.traderName || '').trim() || 'PROP TRACKER';
  const nameParts = nameRaw.split(' ');
  const firstWord = nameParts.shift();
  const restWords = nameParts.join(' ');
  const subtitle = (state.settings?.traderSubtitle || '').trim() || 'CFD & FUTURES TRADER';

  return `
    <div class="dash-board">
      <div class="dash-hero">
        <div class="dash-hero-title">${esc(firstWord)}${restWords ? ` <span>${esc(restWords)}</span>` : ''}</div>
        <div class="dash-hero-sub">${esc(subtitle)}</div>
      </div>

      <div class="dash-cal-layout">
        <div class="dash-cal-box">
          <div class="dash-month-nav">
            <button type="button" id="jPrevMonth" class="icon-btn" aria-label="Previous month">‹</button>
            <div class="dash-month-title">${monthLabel}</div>
            <button type="button" id="jNextMonth" class="icon-btn" aria-label="Next month">›</button>
          </div>
          <div class="cal-grid">
            ${['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].map((d) => `<div class="cal-head">${d}</div>`).join('')}
            ${blanks.concat(cells).join('')}
          </div>
        </div>

        <div class="week-list">
          ${weekSummaries.map((w) => `
            <div class="week-card">
              <span class="week-label">${w.label}</span>
              <span class="week-pnl num ${w.pnl > 0 ? 'pos' : w.pnl < 0 ? 'neg' : ''}">${w.pnl === 0 ? '$0' : fmtCompactUsd(w.pnl, true)}</span>
              <span class="week-days num">${w.days} day${w.days === 1 ? '' : 's'}</span>
            </div>
          `).join('')}
        </div>
      </div>

      <div class="dash-kpi-bar">
        <div class="dash-kpi-primary">
          <div class="dk-label">Monthly P&amp;L</div>
          <div class="dk-val num">${monthlyPnl === 0 ? '$0' : fmtCompactUsd(monthlyPnl, true)}</div>
        </div>
        <div class="dash-kpi-cell">
          <div class="dk-label">Trading Days</div>
          <div class="dk-val num">${tradingDaysCount}</div>
        </div>
        <div class="dash-kpi-cell">
          <div class="dk-label">Total Prop Firm Payouts</div>
          <div class="dk-val num">${fmtUsd(totalPayoutsAll)}</div>
        </div>
      </div>
    </div>
  `;
}

function buildEquityCurveSvg(closedChrono) {
  if (!closedChrono.length) {
    return `<div class="muted" style="font-size:12px;text-align:center;padding:22px 8px;">Log a closed trade (Win / Loss / Breakeven) to see your equity curve.</div>`;
  }
  const pts = [{ label: 'Start', val: 0 }];
  let cum = 0;
  closedChrono.forEach((t) => {
    cum += Number(t.pnl) || 0;
    pts.push({ label: `${t.date} · ${t.symbol || t.title || 'Trade'}`, val: cum });
  });

  const W = 620;
  const H = 150;
  const padL = 10;
  const padR = 10;
  const padT = 14;
  const padB = 22;
  const vals = pts.map((p) => p.val);
  let minV = Math.min(0, ...vals);
  let maxV = Math.max(0, ...vals);
  if (maxV === minV) { maxV += 100; minV -= 100; }
  const span = maxV - minV;
  const plotW = W - padL - padR;
  const plotH = H - padT - padB;
  const xOf = (i) => padL + (pts.length === 1 ? plotW : (i / (pts.length - 1)) * plotW);
  const yOf = (v) => padT + ((maxV - v) / span) * plotH;

  const zeroY = yOf(0);
  const stroke = cum >= 0 ? 'var(--accent)' : 'var(--danger)';
  const lineD = pts.map((p, i) => `${i === 0 ? 'M' : 'L'}${xOf(i).toFixed(1)},${yOf(p.val).toFixed(1)}`).join(' ');
  const areaD = `${lineD} L${xOf(pts.length - 1).toFixed(1)},${zeroY.toFixed(1)} L${xOf(0).toFixed(1)},${zeroY.toFixed(1)} Z`;
  const dots = pts.length <= 42
    ? pts.slice(1).map((p, idx) => `<circle cx="${xOf(idx + 1).toFixed(1)}" cy="${yOf(p.val).toFixed(1)}" r="3.2" fill="${p.val >= 0 ? 'var(--accent)' : 'var(--danger)'}" stroke="var(--card)" stroke-width="1.4"><title>${esc(p.label)}: ${fmtUsd(p.val, true)}</title></circle>`).join('')
    : '';
  const peak = Math.max(...vals);
  const trough = Math.min(...vals);

  return `
    <div class="between" style="margin-bottom:6px;font-size:11px;">
      <span class="muted" style="font-weight:700;text-transform:uppercase;letter-spacing:0.04em;">Equity Curve · ${closedChrono.length} closed trade${closedChrono.length === 1 ? '' : 's'}</span>
      <span class="num muted">Peak <strong class="${peak >= 0 ? 'pos' : 'neg'}">${fmtCompactUsd(peak, true)}</strong> · Low <strong class="${trough < 0 ? 'neg' : ''}">${fmtCompactUsd(trough, true)}</strong></span>
    </div>
    <svg class="eq-chart-svg" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" role="img" aria-label="Equity curve">
      <line x1="${padL}" y1="${zeroY.toFixed(1)}" x2="${W - padR}" y2="${zeroY.toFixed(1)}" stroke="var(--border)" stroke-width="1.2" stroke-dasharray="4 4" />
      <path d="${areaD}" fill="${stroke}" opacity="0.13" />
      <path d="${lineD}" fill="none" stroke="${stroke}" stroke-width="2.4" stroke-linejoin="round" stroke-linecap="round" />
      ${dots}
      <text x="${padL}" y="${H - 4}" fill="var(--muted)" font-size="10">${esc(closedChrono[0].date)}</text>
      <text x="${W - padR}" y="${H - 4}" fill="var(--muted)" font-size="10" text-anchor="end">${esc(closedChrono[closedChrono.length - 1].date)}</text>
    </svg>
  `;
}

function renderJournalTrades(trades) {
  const closed = trades.filter((t) => ['Win', 'Loss', 'Breakeven'].includes(t.outcome));
  const wins = closed.filter((t) => t.outcome === 'Win' || (t.outcome !== 'Loss' && Number(t.pnl) > 0));
  const losses = closed.filter((t) => t.outcome === 'Loss' || (t.outcome !== 'Win' && Number(t.pnl) < 0));
  const beCount = Math.max(0, closed.length - wins.length - losses.length);
  const gp = closed.filter((t) => (Number(t.pnl) || 0) > 0).reduce((s, t) => s + Number(t.pnl), 0);
  const gl = Math.abs(closed.filter((t) => (Number(t.pnl) || 0) < 0).reduce((s, t) => s + Number(t.pnl), 0));
  const net = gp - gl;
  const openN = trades.filter((t) => t.outcome === 'Open').length;

  const decidedN = wins.length + losses.length;
  const winRate = decidedN > 0 ? (wins.length / decidedN) * 100 : null;
  const pf = gl > 0 ? gp / gl : (gp > 0 ? Infinity : null);
  const pfText = pf === null ? '—' : !Number.isFinite(pf) ? '∞' : pf.toFixed(2);
  const avgWin = wins.length ? gp / wins.length : 0;
  const avgLoss = losses.length ? gl / losses.length : 0;
  const rr = avgLoss > 0 ? avgWin / avgLoss : null;

  const byDay = {};
  closed.forEach((t) => { byDay[t.date] = (byDay[t.date] || 0) + (Number(t.pnl) || 0); });
  const dayEntries = Object.entries(byDay);
  const bestDayEntry = dayEntries.length ? dayEntries.reduce((best, cur) => (cur[1] > best[1] ? cur : best)) : null;

  const closedChrono = [...closed].sort((a, b) => {
    const c = (a.date || '').localeCompare(b.date || '');
    if (c !== 0) return c;
    const ct = (a.time || '').localeCompare(b.time || '');
    return ct !== 0 ? ct : (a.id || '').localeCompare(b.id || '');
  });

  return `
    <div class="stack">
      <div class="pill-row">
        ${['All', 'Win', 'Loss', 'Breakeven', 'Open', 'Cancelled'].map((st) => `<button type="button" class="pill ${ui.journalStatusFilter === st ? 'active' : ''}" data-j-st="${st}">${st === 'Open' ? 'In Trade (Open)' : st}</button>`).join('')}
      </div>

      <div class="card stack" style="gap:12px;">
        <div class="between">
          <div style="font-size:12px;font-weight:700;" class="muted">Performance Analytics · ${closed.length} closed · ${openN} open</div>
          ${net !== 0 ? `<span class="badge ${net > 0 ? 'badge-win' : 'badge-loss'} num">${fmtUsd(net, true)}</span>` : ''}
        </div>
        <div class="kpi-grid-6">
          <div class="kpi-tile">
            <div class="kpi-label">NET P&amp;L</div>
            <div class="kpi-val num ${net < 0 ? 'neg' : net > 0 ? 'pos' : ''}">${fmtUsd(net, true)}</div>
            <div class="kpi-sub num">+${fmtCompactUsd(gp)} / -${fmtCompactUsd(gl)}</div>
          </div>
          <div class="kpi-tile">
            <div class="kpi-label">WIN RATE</div>
            <div class="kpi-val num ${winRate === null ? '' : winRate >= 50 ? 'pos' : 'neg'}">${winRate === null ? '—' : `${winRate.toFixed(1)}%`}</div>
            <div class="kpi-sub num">${wins.length}W · ${losses.length}L${beCount ? ` · ${beCount}BE` : ''}</div>
          </div>
          <div class="kpi-tile">
            <div class="kpi-label">PROFIT FACTOR</div>
            <div class="kpi-val num ${pf === null ? '' : pf >= 1 ? 'pos' : 'neg'}">${pfText}</div>
            <div class="kpi-sub">${pf === null ? 'No losses yet' : pf >= 1.5 ? 'Strong edge' : pf >= 1 ? 'Profitable' : 'Below 1.0'}</div>
          </div>
          <div class="kpi-tile">
            <div class="kpi-label">AVG WIN</div>
            <div class="kpi-val num pos">${wins.length ? fmtUsd(avgWin) : '—'}</div>
            <div class="kpi-sub num">${rr !== null ? `R:R ${rr.toFixed(2)}` : '—'}</div>
          </div>
          <div class="kpi-tile">
            <div class="kpi-label">AVG LOSS</div>
            <div class="kpi-val num neg">${losses.length ? `-${fmtUsd(avgLoss)}` : '—'}</div>
            <div class="kpi-sub num">${losses.length} losing trade${losses.length === 1 ? '' : 's'}</div>
          </div>
          <div class="kpi-tile">
            <div class="kpi-label">BEST DAY</div>
            <div class="kpi-val num ${bestDayEntry && bestDayEntry[1] > 0 ? 'pos' : bestDayEntry && bestDayEntry[1] < 0 ? 'neg' : ''}">${bestDayEntry ? fmtUsd(bestDayEntry[1], true) : '—'}</div>
            <div class="kpi-sub num">${bestDayEntry ? esc(bestDayEntry[0]) : 'No closed days'}</div>
          </div>
        </div>
        <div class="eq-chart-wrap">${buildEquityCurveSvg(closedChrono)}</div>
      </div>

      ${trades.length === 0 ? `<div class="empty">No trades logged yet.</div>` : trades.map((t) => {
        const acc = getAccount(t.accountId);
        return `<div class="card clickable" data-edit-trade="${t.id}">
          <div class="between">
            <div class="row">
              <span class="badge ${outcomeBadge(t.outcome)}">${t.outcome === 'Open' ? 'In Trade' : t.outcome}</span>
              <strong>${esc(t.symbol || t.title)}</strong>
              <span class="muted">${t.direction} · ${t.size} ${t.unit}</span>
              ${acc ? `<span class="badge">${esc(acc.firmName)}</span>` : ''}
            </div>
            <div class="row" style="gap:10px;">
              <div class="num" style="text-align:right;"><strong class="${t.pnl > 0 ? 'pos' : t.pnl < 0 ? 'neg' : ''}">${t.outcome === 'Open' ? 'Open' : fmtUsd(t.pnl, true)}</strong><div class="muted" style="font-size:11px;">${t.date}</div></div>
              <button type="button" class="btn btn-sm btn-danger" data-del-trade="${t.id}" title="Delete journal entry" aria-label="Delete journal entry">Delete</button>
            </div>
          </div>
        </div>`;
      }).join('')}
    </div>
  `;
}

function renderJournalNotebook(trades) {
  if (!trades.length) return `<div class="empty">Your journal entries and charts will appear here.</div>`;
  return `<div class="stack">${trades.map((t) => {
    const acc = getAccount(t.accountId);
    return `<div class="card clickable stack" style="gap:8px;" data-edit-trade="${t.id}">
      <div class="between">
        <div class="row"><strong>${esc(t.title || t.symbol || 'Untitled')}</strong><span class="badge ${outcomeBadge(t.outcome)}">${t.outcome === 'Open' ? 'In Trade' : t.outcome}</span>${acc ? `<span class="badge">${esc(acc.firmName)}</span>` : ''}</div>
        <div class="row" style="gap:10px;">
          <strong class="num ${t.pnl > 0 ? 'pos' : t.pnl < 0 ? 'neg' : ''}">${t.outcome === 'Open' ? '—' : fmtUsd(t.pnl, true)}</strong>
          <button type="button" class="btn btn-sm btn-danger" data-del-trade="${t.id}" title="Delete journal entry" aria-label="Delete journal entry">Delete</button>
        </div>
      </div>
      ${t.whyNote ? `<div style="font-size:12px;"><strong>Before:</strong> <span class="muted">${esc(t.whyNote)}</span></div>` : ''}
      ${t.duringNote ? `<div style="font-size:12px;"><strong>During:</strong> <span class="muted">${esc(t.duringNote)}</span></div>` : ''}
      ${t.learnedNote ? `<div style="font-size:12px;"><strong>Learned:</strong> <span class="muted">${esc(t.learnedNote)}</span></div>` : ''}
      ${(t.beforeChart || t.afterChart) ? `<div class="row">${t.beforeChart ? `<img src="${esc(t.beforeChart)}" style="height:64px;border-radius:8px;border:1px solid var(--border);" alt="Before chart" />` : ''}${t.afterChart ? `<img src="${esc(t.afterChart)}" style="height:64px;border-radius:8px;border:1px solid var(--border);" alt="After chart" />` : ''}</div>` : ''}
    </div>`;
  }).join('')}</div>`;
}

// =============================================================================
// 3. PROP FIRM ACCOUNTS TRACKER
// =============================================================================
function renderAccounts() {
  const sub = ui.accountsSubTab;
  return `
    <div class="stack">
      <div class="page-head">
        <div class="page-title-row">
          <div class="page-icon"><svg width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24"><path d="M3 10l9-6 9 6"/><path d="M5 10v8M9 10v8M15 10v8M19 10v8M3 18h18M2 21h20"/></svg></div>
          <div><h1>Prop Firm Accounts</h1><p>CFD &amp; Futures rules, consistency &amp; 30-day inactivity alerts</p></div>
        </div>
        <button type="button" id="accAddBtn" class="btn btn-primary">+ Add Account</button>
      </div>

      <div class="between">
        <div class="seg-wrap">
          <div class="seg">
            ${[['portfolio', 'My Accounts'], ['directory', 'Firms Directory'], ['payouts', 'Payouts & Costs'], ['tools', 'Tools']].map(([id, lbl]) => `<button type="button" class="${sub === id ? 'active' : ''}" data-acc-sub="${id}">${lbl}</button>`).join('')}
          </div>
        </div>
        ${sub === 'portfolio' ? `<div class="seg seg-soft">${['All', 'CFD', 'Futures'].map((t) => `<button type="button" class="${ui.accountsAssetFilter === t ? 'active' : ''}" data-acc-type="${t}">${t}</button>`).join('')}</div>` : ''}
      </div>

      ${sub === 'portfolio' ? renderAccountsPortfolio() : sub === 'directory' ? renderDirectory() : sub === 'payouts' ? renderPayouts() : renderPropTools()}
    </div>
  `;
}

function buildAccountMetersMarkup(acc, m) {
  const ddCls = m.ddUsedPct > 75 ? 'danger' : m.ddUsedPct > 45 ? 'warn' : 'ok';
  const showTarget = acc.profitTargetUsd > 0 && acc.phase !== 'Funded' && acc.phase !== 'Instant' && acc.phase !== 'Live';
  const targetPct = showTarget ? Math.min(100, Math.max(0, (m.profit / Math.max(1, acc.profitTargetUsd)) * 100)) : 0;
  const targetHit = showTarget && m.profit >= acc.profitTargetUsd;
  const showCons = Number(acc.consistencyPct) > 0;
  const consWidth = showCons ? Math.min(100, Math.max(0, m.currentConsistency)) : 0;
  const consLimitPos = showCons ? Math.min(99, Math.max(1, Number(acc.consistencyPct))) : 0;

  return `
    <div class="meter-group">
      <div>
        <div class="meter-head">
          <span class="muted">${esc(acc.ddMode)} DD ${m.ddLocked ? '(Locked)' : ''}</span>
          <strong class="num">${fmtUsd(m.ddRemaining)} left <span class="muted" style="font-weight:600;">(${m.ddUsedPct.toFixed(0)}% used)</span></strong>
        </div>
        <div class="bar"><div class="${ddCls}" style="width:${m.ddUsedPct.toFixed(1)}%;"></div></div>
      </div>
      ${showTarget ? `
        <div>
          <div class="meter-head">
            <span class="muted">Profit Target</span>
            <strong class="num ${targetHit ? 'pos' : ''}">${fmtUsd(Math.max(0, m.profit))} / ${fmtUsd(acc.profitTargetUsd)} <span class="muted" style="font-weight:600;">(${targetPct.toFixed(0)}%)</span></strong>
          </div>
          <div class="bar"><div class="${targetHit ? 'ok' : ''}" style="width:${targetPct.toFixed(1)}%;"></div></div>
        </div>
      ` : ''}
      ${showCons ? `
        <div>
          <div class="meter-head">
            <span class="muted">Best Day Share (limit ${acc.consistencyPct}%)</span>
            <strong class="num ${m.consistencyViolated ? 'neg' : m.currentConsistency > 0 ? 'pos' : ''}">${m.currentConsistency.toFixed(0)}% / ${acc.consistencyPct}%</strong>
          </div>
          <div class="bar-wrap">
            <div class="bar"><div class="${m.consistencyViolated ? 'warn' : 'ok'}" style="width:${consWidth.toFixed(1)}%;"></div></div>
            <div class="bar-limit-tick" style="left:${consLimitPos}%;" title="Limit: ${acc.consistencyPct}%"></div>
          </div>
          ${m.consistencyViolated && m.extraNeeded > 0 ? `<div class="meter-hint num">Need +${fmtUsd(m.extraNeeded)} more profit to pass ${acc.consistencyPct}% rule</div>` : ''}
        </div>
      ` : ''}
    </div>
  `;
}

function renderAccountsPortfolio() {
  const list = ui.accountsAssetFilter === 'All' ? state.accounts : state.accounts.filter((a) => a.type === ui.accountsAssetFilter);
  const fundedCap = list.filter((a) => a.status === 'Active' && (a.phase === 'Funded' || a.phase === 'Instant' || a.phase === 'Live')).reduce((s, a) => s + a.size, 0);
  const evalCap = list.filter((a) => a.status === 'Active' && (a.phase === 'Phase 1' || a.phase === 'Phase 2' || a.phase === 'Eval')).reduce((s, a) => s + a.size, 0);
  const inactiveN = list.filter((a) => getAccountMetrics(a).isInactiveBreachRisk).length;
  const tot = list.reduce((s, a) => { const m = getAccountMetrics(a); s.p += m.totalPayouts; s.f += m.totalFees; return s; }, { p: 0, f: 0 });

  // Phase Funnel & Failed-at-Phase counts
  const normPhase = (p) => (p === 'Eval' ? 'Phase 1' : p === 'Live' ? 'Funded' : p);
  const phases = ['Phase 1', 'Phase 2', 'Funded', 'Instant'];
  const funnel = phases.map((ph) => {
    const active = list.filter((a) => a.status === 'Active' && normPhase(a.phase) === ph).length;
    const failed = list.filter((a) => a.status === 'Breached' && normPhase(a.failedAtPhase || a.phase) === ph).length;
    return { ph, active, failed };
  });

  return `
    ${inactiveN > 0 && state.settings.inactivityNotif ? `<div class="alert"><strong class="neg">${inactiveN} account${inactiveN > 1 ? 's' : ''} hit the 30-day inactivity rule — place a trade to avoid breach.</strong><button type="button" class="btn btn-sm btn-danger" id="openAlertsInline">View alerts</button></div>` : ''}

    <div class="grid-4">
      <div class="card"><div class="kpi-label">Funded / Instant Capital</div><div class="kpi-val num">${fmtUsd(fundedCap)}</div></div>
      <div class="card"><div class="kpi-label">Phase 1 / 2 Capital</div><div class="kpi-val num">${fmtUsd(evalCap)}</div></div>
      <div class="card"><div class="kpi-label">Net Cash (Real $)</div><div class="kpi-val num ${(tot.p - tot.f) >= 0 ? 'pos' : 'neg'}">${fmtUsd(tot.p - tot.f, true)}</div></div>
      <div class="card"><div class="kpi-label">Inactivity Alerts</div><div class="kpi-val num ${inactiveN ? 'neg' : 'pos'}">${inactiveN}</div></div>
    </div>

    <div class="card stack" style="gap:10px;">
      <div class="between">
        <strong style="font-size:13px;">Phase Tracker &amp; Failure Breakdown</strong>
        <span class="muted" style="font-size:11px;">Phase 1 → Phase 2 → Funded · Instant</span>
      </div>
      <div class="phase-funnel">
        ${funnel.map((f) => `
          <div class="phase-box">
            <div class="phase-box-title">${f.ph}</div>
            <div class="phase-box-active num">${f.active} <span class="muted" style="font-size:11px;font-weight:600;">active</span></div>
            <div class="${f.failed > 0 ? 'phase-box-fail' : 'phase-box-ok'} num">${f.failed} failed at ${f.ph}</div>
          </div>
        `).join('')}
      </div>
    </div>

    ${list.length === 0 ? `<div class="empty">No accounts tracked yet. Tap <strong>+ Add Account</strong> or pick a firm from <strong>Firms Directory</strong>.</div>` : `
      <div class="grid-2 md-stack">
        ${list.map((acc) => {
          const m = getAccountMetrics(acc);
          const modelLbl = acc.accountModel === 'instant' ? 'Instant' : acc.accountModel === '1-step' ? '1-Step' : '2-Step';
          return `<div class="card clickable stack ${m.isInactiveBreachRisk ? 'danger-outline' : ''}" style="gap:12px;" data-open-acc="${acc.id}">
            <div class="between" style="align-items:flex-start;">
              <div class="row" style="flex-wrap:nowrap;">
                <div class="avatar" style="background:${acc.color}">${esc(acc.short)}</div>
                <div>
                  <div class="row" style="gap:6px;"><strong>${esc(acc.firmName)}</strong><span class="badge ${acc.type === 'Futures' ? 'badge-fut' : 'badge-cfd'}">${acc.type}</span><span class="badge">${modelLbl}</span></div>
                  <div class="muted" style="font-size:12px;">${esc(acc.nickname)} · ${esc(acc.platform)}</div>
                </div>
              </div>
              <div style="text-align:right;display:flex;flex-direction:column;gap:4px;align-items:flex-end;">
                <span class="badge">${acc.status === 'Breached' && acc.failedAtPhase ? `Failed · ${esc(acc.failedAtPhase)}` : esc(acc.phase)}</span>
                <span class="badge ${m.healthCls}">${m.health}</span>
              </div>
            </div>
            <div class="between" style="border-top:1px solid var(--border);border-bottom:1px solid var(--border);padding:10px 0;">
              <div><div class="kpi-label">Balance</div><strong class="num" style="font-size:17px;">${fmtUsd(acc.balance)}</strong></div>
              <div style="text-align:right;"><div class="kpi-label">P&amp;L</div><strong class="num ${m.profit >= 0 ? 'pos' : 'neg'}">${fmtUsd(m.profit, true)} (${m.profitPct >= 0 ? '+' : ''}${m.profitPct.toFixed(1)}%)</strong></div>
            </div>
            ${buildAccountMetersMarkup(acc, m)}
            <div class="row" style="font-size:11px;">
              <span class="badge ${m.isInactiveBreachRisk ? 'badge-risk' : ''}">Last trade: ${m.daysInactive}d / ${acc.inactivityDays || 30}d</span>
              ${acc.maxDdUsd > 0 && m.totalFees > 0 ? `<span class="badge num" title="Initial fee per $1K of drawdown buffer">$${(m.totalFees / (acc.maxDdUsd / 1000)).toFixed(0)} / $1K DD</span>` : ''}
              <span style="margin-left:auto;font-weight:700;" class="num ${m.netCash >= 0 ? 'pos' : 'muted'}">ROI ${fmtUsd(m.netCash, true)}</span>
            </div>
          </div>`;
        }).join('')}
      </div>
    `}
  `;
}

function buildDirectoryRows() {
  const q = ui.directorySearch.toLowerCase();
  const rows = FIRM_DIRECTORY.filter((f) => (ui.directoryFilter === 'All' || f.type === ui.directoryFilter) && (!q || `${f.name} ${f.platforms.join(' ')}`.toLowerCase().includes(q)));
  if (!rows.length) return `<tr><td colspan="7" style="text-align:center;padding:24px;" class="muted">No preset firms match — click <strong>+ Custom Prop Firm</strong> above to add any firm.</td></tr>`;
  return rows.map((f) => `
    <tr>
      <td><div class="row" style="flex-wrap:nowrap;"><div class="avatar" style="width:30px;height:30px;font-size:11px;background:${f.color}">${f.short}</div><div><strong>${esc(f.name)}</strong><div class="muted" style="font-size:11px;">${f.country} · ${f.years}</div></div></div></td>
      <td><span class="badge ${f.type === 'Futures' ? 'badge-fut' : 'badge-cfd'}">${f.type}</span></td>
      <td class="num"><strong>★ ${f.rating.toFixed(1)}</strong></td>
      <td class="muted">${esc(f.platforms.slice(0, 2).join(', '))}</td>
      <td><div>${esc(f.ddMode)}</div><div class="muted" style="font-size:11px;">${f.consistencyPct > 0 ? `Cons ${f.consistencyPct}%` : 'No consistency'}</div></td>
      <td class="num"><strong>${f.maxAlloc}</strong></td>
      <td style="text-align:right;"><button type="button" class="btn btn-sm btn-soft" data-track-firm="${f.id}">+ Track</button></td>
    </tr>
  `).join('');
}

function renderDirectory() {
  return `
    <div class="stack">
      <div class="between">
        <input id="dirSearchInput" value="${esc(ui.directorySearch)}" placeholder="Search firm or platform..." style="max-width:280px;border-radius:999px;" />
        <div class="row">
          <div class="seg seg-soft">${['All', 'CFD', 'Futures'].map((t) => `<button type="button" class="${ui.directoryFilter === t ? 'active' : ''}" data-dir-type="${t}">${t}</button>`).join('')}</div>
          <button type="button" id="dirAddCustomBtn" class="btn btn-primary btn-sm">+ Custom Firm</button>
        </div>
      </div>
      <div class="card" style="padding:0;overflow:hidden;">
        <div class="table-wrap">
          <table>
            <thead><tr><th>Firm</th><th>Type</th><th>Rating</th><th>Platforms</th><th>Rules</th><th>Max Alloc</th><th style="text-align:right;">Action</th></tr></thead>
            <tbody id="dirTbody">${buildDirectoryRows()}</tbody>
          </table>
        </div>
      </div>
    </div>
  `;
}

function renderPayouts() {
  const tx = [];
  state.accounts.forEach((a) => (a.ledger || []).forEach((l) => tx.push({ ...l, firmName: a.firmName })));
  tx.sort((a, b) => b.date.localeCompare(a.date));
  const payouts = tx.filter((t) => t.kind === 'Payout').reduce((s, t) => s + Math.max(0, t.net), 0);
  const fees = tx.filter((t) => t.kind !== 'Payout').reduce((s, t) => s + Math.abs(t.net), 0);
  return `
    <div class="stack">
      <div class="grid-3">
        <div class="card"><div class="kpi-label">Total Payouts</div><div class="kpi-val num pos">${fmtUsd(payouts)}</div></div>
        <div class="card"><div class="kpi-label">Fees &amp; Resets</div><div class="kpi-val num neg">-${fmtUsd(fees)}</div></div>
        <div class="card"><div class="kpi-label">Net Cash</div><div class="kpi-val num ${(payouts - fees) >= 0 ? 'pos' : 'neg'}">${fmtUsd(payouts - fees, true)}</div></div>
      </div>
      <div class="card stack">
        <div class="between"><strong>Cash Ledger</strong><button type="button" id="addLedgerBtn" class="btn btn-sm btn-soft">+ Record Entry</button></div>
        ${tx.length === 0 ? `<div class="empty">No payout or fee entries yet.</div>` : tx.map((t) => `<div class="between" style="border-top:1px solid var(--border);padding-top:10px;font-size:13px;"><div><strong>${esc(t.firmName)}</strong> · ${esc(t.kind)} <span class="muted">(${t.date})</span></div><strong class="num ${t.net >= 0 ? 'pos' : 'neg'}">${fmtUsd(t.net, true)}</strong></div>`).join('')}
      </div>
    </div>
  `;
}

function renderPropTools() {
  const realTotalFees = state.accounts.reduce((sum, a) => sum + getAccountMetrics(a).totalFees, 0);
  const accOptions = state.accounts.map((a) => `<option value="${a.id}">${esc(a.firmName)} — ${esc(a.nickname)} (${fmtUsd(a.size)})</option>`).join('');

  return `
    <div class="stack">
      <div class="card stack" style="gap:12px;">
        <div class="between">
          <div>
            <strong>1. Consistency Rule Calculator</strong>
            <div class="muted" style="font-size:12px;">Check if your best day breaks a payout rule and how much more profit you need.</div>
          </div>
          ${state.accounts.length ? `<select id="toolConsAcc" style="width:auto;max-width:220px;"><option value="">Load from account...</option>${accOptions}</select>` : ''}
        </div>
        <div class="grid-3">
          <div class="field"><label>Total Profit ($)</label><input id="toolConsProfit" type="number" step="0.01" value="3000" class="num" /></div>
          <div class="field"><label>Best Single Day ($)</label><input id="toolConsBest" type="number" step="0.01" value="1500" class="num" /></div>
          <div class="field"><label>Rule Limit (%)</label><input id="toolConsLimit" type="number" step="1" min="1" max="100" value="40" class="num" /></div>
        </div>
        <div id="toolConsOut"></div>
      </div>

      <div class="card stack" style="gap:12px;">
        <div class="between">
          <div>
            <strong>2. Payout Estimator</strong>
            <div class="muted" style="font-size:12px;">Estimate your take-home payout after profit split and optional safety buffer.</div>
          </div>
          ${state.accounts.length ? `<select id="toolPayAcc" style="width:auto;max-width:220px;"><option value="">Load from account...</option>${accOptions}</select>` : ''}
        </div>
        <div class="grid-4">
          <div class="field"><label>Account Size ($)</label><input id="toolPaySize" type="number" value="50000" class="num" /></div>
          <div class="field"><label>Target Return (%)</label><input id="toolPayRet" type="number" step="0.1" value="6" class="num" /></div>
          <div class="field"><label>Profit Split (%)</label><input id="toolPaySplit" type="number" min="1" max="100" value="90" class="num" /></div>
          <div class="field"><label>Buffer Kept ($)</label><input id="toolPayBuf" type="number" min="0" value="0" class="num" /></div>
        </div>
        <div id="toolPayOut" class="tool-result"></div>
      </div>

      <div class="card stack" style="gap:12px;">
        <div class="between">
          <div>
            <strong>3. Funding Cost &amp; Pass Rate Calculator</strong>
            <div class="muted" style="font-size:12px;">See what it actually costs to get funded and your price per $1K drawdown.</div>
          </div>
          ${realTotalFees > 0 ? `<button type="button" id="toolUseRealFees" class="btn btn-sm btn-soft">My Real Spend: ${fmtUsd(realTotalFees)}</button>` : ''}
        </div>
        <div class="grid-4">
          <div class="field"><label>Challenge Fee ($)</label><input id="toolCostFee" type="number" min="0" value="99" class="num" /></div>
          <div class="field"><label>Activation Fee ($)</label><input id="toolCostAct" type="number" min="0" value="0" class="num" /></div>
          <div class="field"><label>Expected Pass Rate (%)</label><input id="toolCostPass" type="number" min="1" max="100" value="35" class="num" /></div>
          <div class="field"><label>Max Drawdown ($)</label><input id="toolCostDd" type="number" min="100" value="2000" class="num" /></div>
        </div>
        <div class="field" style="max-width:220px;">
          <label>Account Size ($) <span class="muted">(for break-even %)</span></label>
          <input id="toolCostSize" type="number" min="1000" value="50000" class="num" />
        </div>
        <div id="toolCostOut" class="tool-result"></div>
      </div>
    </div>
  `;
}

function bindPropToolsEvents() {
  const cProfit = document.getElementById('toolConsProfit');
  if (!cProfit) return;

  // 1) Consistency Calculator
  const calcCons = () => {
    const total = Math.max(0, Number(document.getElementById('toolConsProfit').value) || 0);
    const best = Math.max(0, Number(document.getElementById('toolConsBest').value) || 0);
    const limit = Math.min(100, Math.max(1, Number(document.getElementById('toolConsLimit').value) || 40));
    const share = total > 0 ? (best / total) * 100 : 0;
    const violated = total > 0 && share > limit;
    const minTotalNeeded = best > 0 ? Math.ceil(best / (limit / 100)) : 0;
    const extra = violated ? Math.max(0, minTotalNeeded - total) : 0;
    const barW = Math.min(100, Math.max(0, share));
    const tickPos = Math.min(99, Math.max(1, limit));

    document.getElementById('toolConsOut').innerHTML = `
      <div class="stack" style="gap:8px;background:var(--bg);border:1px solid var(--border);border-radius:14px;padding:12px;">
        <div class="between">
          <span class="muted" style="font-size:12px;">Best Day Share</span>
          <div class="row" style="gap:8px;">
            <strong class="num ${violated ? 'neg' : 'pos'}" style="font-size:15px;">${share.toFixed(1)}% / ${limit}%</strong>
            <span class="badge ${total === 0 ? '' : violated ? 'badge-caution' : 'badge-win'}">${total === 0 ? 'Enter profit' : violated ? 'Over Limit' : 'Passes'}</span>
          </div>
        </div>
        <div class="bar-wrap">
          <div class="bar"><div class="${violated ? 'warn' : 'ok'}" style="width:${barW.toFixed(1)}%;"></div></div>
          <div class="bar-limit-tick" style="left:${tickPos}%;" title="Limit ${limit}%"></div>
        </div>
        <div class="muted num" style="font-size:12px;">
          ${total === 0
            ? 'Enter your total profit and best day to check eligibility.'
            : violated
              ? `Need <strong class="neg">+${fmtUsd(extra)}</strong> more profit (total <strong class="num">${fmtUsd(minTotalNeeded)}</strong>) to satisfy the ${limit}% rule.`
              : `Eligible for payout! Your best day is <strong>${(limit - share).toFixed(1)}%</strong> below the ${limit}% cap.`}
        </div>
      </div>
    `;
  };

  ['toolConsProfit', 'toolConsBest', 'toolConsLimit'].forEach((id) => {
    document.getElementById(id).oninput = calcCons;
  });
  const cAcc = document.getElementById('toolConsAcc');
  if (cAcc) {
    cAcc.onchange = (e) => {
      const acc = getAccount(e.target.value);
      if (!acc) return;
      const m = getAccountMetrics(acc);
      document.getElementById('toolConsProfit').value = Math.max(0, Math.round(m.profit));
      document.getElementById('toolConsBest').value = Math.max(0, Math.round(m.bestDay));
      document.getElementById('toolConsLimit').value = acc.consistencyPct > 0 ? acc.consistencyPct : 40;
      calcCons();
    };
  }
  calcCons();

  // 2) Payout Estimator
  const calcPay = () => {
    const size = Math.max(0, Number(document.getElementById('toolPaySize').value) || 0);
    const retPct = Math.max(0, Number(document.getElementById('toolPayRet').value) || 0);
    const split = Math.min(100, Math.max(1, Number(document.getElementById('toolPaySplit').value) || 90));
    const buf = Math.max(0, Number(document.getElementById('toolPayBuf').value) || 0);
    const gross = size * (retPct / 100);
    const withdrawable = Math.max(0, gross - buf);
    const net = withdrawable * (split / 100);

    document.getElementById('toolPayOut').innerHTML = `
      <div class="tool-result-cell"><div class="kpi-label">Gross Profit</div><div class="tool-num num">${fmtUsd(gross)}</div></div>
      <div class="tool-result-cell"><div class="kpi-label">Withdrawable (after buffer)</div><div class="tool-num num">${fmtUsd(withdrawable)}</div></div>
      <div class="tool-result-cell"><div class="kpi-label">Your Net Payout (${split}%)</div><div class="tool-num num pos">${fmtUsd(net)}</div></div>
      <div class="tool-result-cell"><div class="kpi-label">Firm Keeps (${(100 - split).toFixed(0)}%)</div><div class="tool-num num muted">${fmtUsd(withdrawable - net)}</div></div>
    `;
  };

  ['toolPaySize', 'toolPayRet', 'toolPaySplit', 'toolPayBuf'].forEach((id) => {
    document.getElementById(id).oninput = calcPay;
  });
  const pAcc = document.getElementById('toolPayAcc');
  if (pAcc) {
    pAcc.onchange = (e) => {
      const acc = getAccount(e.target.value);
      if (!acc) return;
      document.getElementById('toolPaySize').value = acc.size || 50000;
      document.getElementById('toolPaySplit').value = acc.profitSplit || 80;
      document.getElementById('toolPayBuf').value = acc.payoutBufferUsd || 0;
      calcPay();
    };
  }
  calcPay();

  // 3) True Funding Cost & Pass Rate Calculator
  const calcCost = () => {
    const fee = Math.max(0, Number(document.getElementById('toolCostFee').value) || 0);
    const act = Math.max(0, Number(document.getElementById('toolCostAct').value) || 0);
    const passPct = Math.min(100, Math.max(1, Number(document.getElementById('toolCostPass').value) || 35));
    const dd = Math.max(100, Number(document.getElementById('toolCostDd').value) || 2000);
    const size = Math.max(1000, Number(document.getElementById('toolCostSize').value) || 50000);

    const attempts = 100 / passPct;
    const expectedTotal = (fee * attempts) + act;
    const pricePer1kDd = fee / (dd / 1000);
    const breakEvenPct = ((expectedTotal / 0.8) / size) * 100;

    document.getElementById('toolCostOut').innerHTML = `
      <div class="tool-result-cell"><div class="kpi-label">Expected Cost to Get Funded</div><div class="tool-num num ${expectedTotal > 0 ? 'neg' : ''}">${fmtUsd(expectedTotal)}</div></div>
      <div class="tool-result-cell"><div class="kpi-label">Avg Attempts to Pass</div><div class="tool-num num">${attempts.toFixed(1)}×</div></div>
      <div class="tool-result-cell"><div class="kpi-label">Price per $1K Drawdown</div><div class="tool-num num">${fmtUsd(pricePer1kDd)}</div></div>
      <div class="tool-result-cell"><div class="kpi-label">Break-Even Return (80% split)</div><div class="tool-num num">${breakEvenPct.toFixed(2)}%</div></div>
    `;
  };

  ['toolCostFee', 'toolCostAct', 'toolCostPass', 'toolCostDd', 'toolCostSize'].forEach((id) => {
    document.getElementById(id).oninput = calcCost;
  });
  const realBtn = document.getElementById('toolUseRealFees');
  if (realBtn) {
    realBtn.onclick = () => {
      const realTotalFees = state.accounts.reduce((sum, a) => sum + getAccountMetrics(a).totalFees, 0);
      document.getElementById('toolCostFee').value = Math.round(realTotalFees);
      document.getElementById('toolCostAct').value = 0;
      document.getElementById('toolCostPass').value = 100;
      calcCost();
      toast('Loaded your total real fees');
    };
  }
  calcCost();
}

// =============================================================================
// 4. SETTINGS (Theme, Timezone, Notifications, PWA Install, Backup, Logout)
// =============================================================================
function renderSettings() {
  const curTheme = state.settings.theme || 'system';
  const notifSupported = typeof Notification !== 'undefined';
  const notifPerm = notifSupported ? Notification.permission : 'unsupported';

  return `
    <div class="narrow stack">
      <div class="page-head">
        <div class="page-title-row">
          <div class="page-icon"><svg width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09a1.65 1.65 0 0 0-1-1.51 1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09a1.65 1.65 0 0 0 1.51-1 1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33h.01a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51h.01a1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82v.01a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1Z"/></svg></div>
          <div><h1>Settings</h1><p>Theme, dashboard title, timezone &amp; phone alerts</p></div>
        </div>
      </div>

      <div class="card between">
        <div><strong>Theme</strong><div class="muted" style="font-size:12px;">Light, Dark, or follow system automatically</div></div>
        <div class="seg">
          ${[['light', 'Light'], ['dark', 'Dark'], ['system', 'System']].map(([id, lbl]) => `<button type="button" class="${curTheme === id ? 'active' : ''}" data-set-theme="${id}">${lbl}</button>`).join('')}
        </div>
      </div>

      <div class="card stack">
        <div><strong>Dashboard Title</strong><div class="muted" style="font-size:12px;">Displayed at the top of your monthly P&amp;L calendar</div></div>
        <div class="grid-2">
          <div class="field"><label>Trader Name</label><input id="traderNameInput" value="${esc(state.settings.traderName || '')}" placeholder="e.g. TRADER SIRAJ" /></div>
          <div class="field"><label>Subtitle</label><input id="traderSubInput" value="${esc(state.settings.traderSubtitle || '')}" placeholder="e.g. FUTURES & CFD TRADER | $NQ" /></div>
        </div>
      </div>

      <div class="card stack">
        <div class="between">
          <div><strong>Calendar Timezone</strong><div class="muted" style="font-size:12px;">Converts all weekly UTC releases automatically</div></div>
          <select id="tzSelect" style="width:auto;min-width:210px;">
            ${TIMEZONES.map((z) => `<option value="${z.id}" ${getTz() === z.id ? 'selected' : ''}>${esc(z.label)}</option>`).join('')}
          </select>
        </div>
        <div class="divider" style="margin:0;"></div>
        <div class="between">
          <div><strong>Daily High-Impact News Alert</strong><div class="muted" style="font-size:12px;">Shows daily alert digest for high-impact events</div></div>
          ${toggleMarkup(state.settings.dailyHighImpactNotif, 'id="setHighToggle"')}
        </div>
        <div class="between">
          <span class="muted" style="font-size:12px;">Daily alert time</span>
          <input id="setNotifTime" type="time" value="${esc(state.settings.dailyNotifTime)}" style="width:auto;" />
        </div>
        <div class="divider" style="margin:0;"></div>
        <div class="between">
          <div><strong>30-Day Inactivity Rule Alerts</strong><div class="muted" style="font-size:12px;">Reminds you to trade before an account goes inactive</div></div>
          ${toggleMarkup(state.settings.inactivityNotif, 'id="setInactToggle"')}
        </div>
        <div class="divider" style="margin:0;"></div>
        <div class="between">
          <div>
            <strong>Phone / Browser Notifications (${esc(notifPerm)})</strong>
            <div class="muted" style="font-size:12px;">Android Chrome: tap Enable. iPhone: install to Home Screen first, then Enable.</div>
          </div>
          <div class="row">
            <button type="button" id="enablePushBtn" class="btn btn-sm btn-soft">${notifPerm === 'granted' ? 'Enabled ✓' : 'Enable Alerts'}</button>
            <button type="button" id="testPushBtn" class="btn btn-sm">Test</button>
          </div>
        </div>
      </div>

      <div class="card stack">
        <div class="between">
          <div>
            <strong>Bug Reports &amp; Feature Requests</strong>
            <div class="muted" style="font-size:12px;">Found a bug or want an improvement? Send it straight to the developer.</div>
          </div>
          <button type="button" id="openFeedbackBtn" class="btn btn-primary btn-sm">Report Bug / Idea</button>
        </div>
        ${myFeedback.length ? `
          <div class="divider" style="margin:0;"></div>
          <div class="stack" style="gap:8px;">
            <div class="muted" style="font-size:11px;font-weight:700;text-transform:uppercase;">Your Submitted Reports</div>
            ${myFeedback.slice(0, 5).map((fb) => `
              <div class="between" style="background:var(--bg);border:1px solid var(--border);border-radius:11px;padding:9px 11px;font-size:12px;">
                <div style="min-width:0;flex:1;">
                  <div class="row" style="gap:6px;">
                    <span class="badge ${fb.category === 'Bug / Issue' ? 'badge-loss' : fb.category === 'Feature Request' ? 'badge-open' : 'badge-be'}">${esc(fb.category)}</span>
                    <strong style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${esc(fb.title)}</strong>
                  </div>
                  <div class="muted" style="font-size:11px;margin-top:2px;">${esc(fb.pageSection)} · ${String(fb.createdAt || '').slice(0, 10)}</div>
                </div>
                <span class="badge ${fb.status === 'Fixed' ? 'badge-win' : fb.status === 'Planned' ? 'badge-open' : ''}">${esc(fb.status || 'New')}</span>
              </div>
            `).join('')}
          </div>
        ` : ''}
      </div>

      <div class="card between">
        <div>
          <strong>Install as Mobile / Desktop App (PWA)</strong>
          <div class="muted" style="font-size:12px;">${deferredInstallPrompt ? 'Ready to install on your device.' : 'On iPhone Safari: Share → Add to Home Screen. On Chrome/Android: use Install App.'}</div>
        </div>
        <button type="button" id="installPwaBtn" class="btn btn-soft">${deferredInstallPrompt ? 'Install App' : 'How to Install'}</button>
      </div>

      <div class="card between">
        <div>
          <strong>App Updates (${APP_VERSION})</strong>
          <div class="muted" style="font-size:12px;">${waitingWorker ? 'A new version is ready — tap Update Now!' : 'You are checked automatically when reopening the app.'}</div>
        </div>
        <button type="button" id="checkUpdateBtn" class="btn btn-sm ${waitingWorker ? 'btn-primary' : ''}">${waitingWorker ? 'Update Now' : 'Check for Updates'}</button>
      </div>

      <div class="card between">
        <div>
          <strong>Account &amp; Storage</strong>
          <div class="muted" style="font-size:12px;">${currentUser ? `Signed in as ${esc(currentUser.email)}` : 'Running in Local Preview mode.'}</div>
        </div>
        <div class="row">
          <button type="button" id="exportJsonBtn" class="btn btn-sm">Export JSON</button>
          ${currentUser ? `<button type="button" id="signOutBtn" class="btn btn-sm btn-danger">Sign Out</button>` : `<button type="button" id="resetLocalBtn" class="btn btn-sm btn-danger">Reset Demo</button>`}
        </div>
      </div>
    </div>
  `;
}

// =============================================================================
// EVENT BINDING
// =============================================================================
function bindPageEvents() {
  if (ui.activeTab === 'calendar') {
    document.getElementById('calHighToggle').onclick = async () => {
      state.settings.dailyHighImpactNotif = !state.settings.dailyHighImpactNotif;
      await persistSettings();
      render();
      toast(state.settings.dailyHighImpactNotif ? 'High-impact alerts ON' : 'High-impact alerts OFF');
    };
    document.getElementById('calRefreshBtn').onclick = async () => {
      calendarFeed = await loadCalendarEvents();
      render();
      toast('Calendar refreshed from cache');
    };
    document.getElementById('calPrevBtn').onclick = () => { ui.calendarSelectedDate = shiftDate(ui.calendarSelectedDate, -1); render(); };
    document.getElementById('calNextBtn').onclick = () => { ui.calendarSelectedDate = shiftDate(ui.calendarSelectedDate, 1); render(); };
    document.querySelectorAll('[data-cal-date]').forEach((b) => { b.onclick = () => { ui.calendarSelectedDate = b.dataset.calDate; render(); }; });
    document.querySelectorAll('[data-cal-curr]').forEach((b) => { b.onclick = () => { ui.calendarCurrency = b.dataset.calCurr; render(); }; });
    document.querySelectorAll('[data-cal-imp]').forEach((b) => { b.onclick = () => { ui.calendarImpact = b.dataset.calImp; render(); }; });
  } else if (ui.activeTab === 'journal') {
    document.getElementById('journalAccFilter').onchange = (e) => { ui.journalAccountFilter = e.target.value; render(); };
    document.querySelectorAll('[data-j-sub]').forEach((b) => { b.onclick = () => { ui.journalSubTab = b.dataset.jSub; render(); }; });
    document.querySelectorAll('[data-j-st]').forEach((b) => { b.onclick = () => { ui.journalStatusFilter = b.dataset.jSt; render(); }; });
    document.getElementById('logTradeBtn').onclick = () => openLogTradeChoice();
    const pm = document.getElementById('jPrevMonth'); if (pm) pm.onclick = () => { ui.journalMonth = shiftMonthStr(ui.journalMonth, -1); render(); };
    const nm = document.getElementById('jNextMonth'); if (nm) nm.onclick = () => { ui.journalMonth = shiftMonthStr(ui.journalMonth, 1); render(); };
    document.querySelectorAll('[data-day-open]').forEach((b) => { b.onclick = () => openDayModal(b.dataset.dayOpen); });
    document.querySelectorAll('[data-edit-trade]').forEach((b) => { b.onclick = () => openEditTrade(b.dataset.editTrade); });
    document.querySelectorAll('[data-del-trade]').forEach((b) => {
      b.onclick = (e) => { e.stopPropagation(); handleDeleteTrade(b.dataset.delTrade); };
    });
  } else if (ui.activeTab === 'accounts') {
    document.getElementById('accAddBtn').onclick = () => openAddAccountModal();
    document.querySelectorAll('[data-acc-sub]').forEach((b) => { b.onclick = () => { ui.accountsSubTab = b.dataset.accSub; render(); }; });
    document.querySelectorAll('[data-acc-type]').forEach((b) => { b.onclick = () => { ui.accountsAssetFilter = b.dataset.accType; render(); }; });
    document.querySelectorAll('[data-open-acc]').forEach((b) => { b.onclick = () => openAccountDetailModal(b.dataset.openAcc); });
    const ia = document.getElementById('openAlertsInline'); if (ia) ia.onclick = () => openNotificationsModal();
    const di = document.getElementById('dirSearchInput');
    if (di) di.oninput = (e) => { ui.directorySearch = e.target.value; document.getElementById('dirTbody').innerHTML = buildDirectoryRows(); bindDirectoryButtons(); };
    const dc = document.getElementById('dirAddCustomBtn');
    if (dc) dc.onclick = () => openAddAccountModal('__custom__');
    document.querySelectorAll('[data-dir-type]').forEach((b) => { b.onclick = () => { ui.directoryFilter = b.dataset.dirType; render(); }; });
    bindDirectoryButtons();
    const al = document.getElementById('addLedgerBtn'); if (al) al.onclick = () => openLedgerModal();
    if (ui.accountsSubTab === 'tools') bindPropToolsEvents();
  } else {
    document.querySelectorAll('[data-set-theme]').forEach((b) => {
      b.onclick = async () => { state.settings.theme = b.dataset.setTheme; applyTheme(); await persistSettings(); render(); toast(`Theme: ${b.dataset.setTheme}`); };
    });
    document.getElementById('traderNameInput').onchange = async (e) => { state.settings.traderName = e.target.value.trim(); await persistSettings(); toast('Dashboard title saved'); };
    document.getElementById('traderSubInput').onchange = async (e) => { state.settings.traderSubtitle = e.target.value.trim(); await persistSettings(); toast('Subtitle saved'); };
    document.getElementById('tzSelect').onchange = async (e) => { state.settings.timezone = e.target.value; await persistSettings(); render(); toast('Timezone saved'); };
    document.getElementById('setHighToggle').onclick = async () => { state.settings.dailyHighImpactNotif = !state.settings.dailyHighImpactNotif; await persistSettings(); render(); toast('News alert updated'); };
    document.getElementById('setNotifTime').onchange = async (e) => { state.settings.dailyNotifTime = e.target.value; await persistSettings(); toast('Alert time saved'); };
    document.getElementById('setInactToggle').onclick = async () => { state.settings.inactivityNotif = !state.settings.inactivityNotif; await persistSettings(); render(); toast('Inactivity alert updated'); };
    document.getElementById('enablePushBtn').onclick = async () => {
      if (typeof Notification === 'undefined') { toast('Browser notifications not supported on this view'); return; }
      const perm = await Notification.requestPermission();
      render();
      toast(perm === 'granted' ? 'Phone/Browser notifications enabled!' : `Notification permission: ${perm}`);
    };
    document.getElementById('testPushBtn').onclick = async () => {
      if (typeof Notification === 'undefined' || Notification.permission !== 'granted') {
        toast('Tap Enable Alerts first');
        return;
      }
      const list = getNotifications();
      const title = list[0]?.title || 'PropTrack Alert';
      const body = list[0]?.body || 'High-impact news & inactivity notifications are working!';
      const reg = await navigator.serviceWorker?.getRegistration();
      if (reg && reg.showNotification) await reg.showNotification(title, { body, icon: './icons/icon-192.png' });
      else new Notification(title, { body, icon: './icons/icon-192.png' });
      toast('Test notification sent');
    };
    const fbBtn = document.getElementById('openFeedbackBtn');
    if (fbBtn) fbBtn.onclick = () => openFeedbackModal();
    document.getElementById('installPwaBtn').onclick = async () => {
      if (deferredInstallPrompt) {
        deferredInstallPrompt.prompt();
        await deferredInstallPrompt.userChoice;
        deferredInstallPrompt = null;
        render();
      } else {
        toast('iPhone: Share → Add to Home Screen · Android/Chrome: Menu → Install App');
      }
    };
    const cuBtn = document.getElementById('checkUpdateBtn');
    if (cuBtn) {
      cuBtn.onclick = async () => {
        if (waitingWorker) { applyAppUpdate(); return; }
        if (!swRegistration) { toast('No updates available right now'); return; }
        cuBtn.disabled = true;
        cuBtn.textContent = 'Checking...';
        try {
          await swRegistration.update();
          setTimeout(() => {
            if (waitingWorker || swRegistration.installing) {
              if (waitingWorker) showUpdateBanner(waitingWorker);
              else toast('Downloading update...');
            } else {
              toast(`You are on the latest version (${APP_VERSION})`);
            }
            if (ui.activeTab === 'settings') render();
          }, 900);
        } catch {
          toast('Could not check right now — try again when online');
          if (ui.activeTab === 'settings') render();
        }
      };
    }
    document.getElementById('exportJsonBtn').onclick = () => {
      const blob = new Blob([JSON.stringify(state, null, 2)], { type: 'application/json' });
      const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = 'proptrack-backup.json'; a.click();
      toast('Backup exported');
    };
    const so = document.getElementById('signOutBtn');
    if (so) so.onclick = async () => { await signOut(); currentUser = null; ui.authMode = 'signin'; ui.authNotice = ''; renderAuthGate(); };
    const rl = document.getElementById('resetLocalBtn');
    if (rl) rl.onclick = () => { clearLocalSnapshot(); state = createSeedData(TODAY_ISO); applyTheme(); render(); toast('Demo reset'); };
  }
}

function bindDirectoryButtons() {
  document.querySelectorAll('[data-track-firm]').forEach((b) => { b.onclick = () => openAddAccountModal(b.dataset.trackFirm); });
}

async function persistSettings() {
  saveLocalSnapshot(state);
  try { await saveSettings(currentUser, state.settings); } catch (err) { toast(err.message); }
}

// =============================================================================
// MODALS
// =============================================================================
function closeModal() { const r = document.getElementById('modalRoot'); r.classList.add('hidden'); r.innerHTML = ''; }
function openModal(html, fullscreen = false) {
  const r = document.getElementById('modalRoot');
  r.classList.remove('hidden');
  r.innerHTML = fullscreen ? `<div class="fullscreen-sheet">${html}</div>` : `<div class="modal-backdrop" id="modalBackdrop">${html}</div>`;
  const bd = document.getElementById('modalBackdrop');
  if (bd) bd.onclick = (e) => { if (e.target === bd) closeModal(); };
  r.querySelectorAll('[data-close-modal]').forEach((b) => { b.onclick = closeModal; });
}

function openNotificationsModal() {
  const list = getNotifications();
  openModal(`
    <div class="modal-sheet stack">
      <div class="between"><strong style="font-size:16px;">Notifications</strong><button type="button" class="icon-btn" data-close-modal>×</button></div>
      <div class="card between" style="padding:10px 14px;"><span>Daily High-Impact News</span>${toggleMarkup(state.settings.dailyHighImpactNotif, 'id="notifHighTgl"')}</div>
      ${list.length === 0 ? `<div class="empty">No active alerts right now.</div>` : list.map((n, i) => `
        <div class="alert ${n.kind === 'news' ? 'alert-info' : ''}" style="flex-direction:column;align-items:flex-start;">
          <strong>${esc(n.title)}</strong>
          <span class="muted">${esc(n.body)}</span>
          <button type="button" class="btn btn-sm btn-soft" data-notif-act="${i}">${esc(n.btn)}</button>
        </div>
      `).join('')}
    </div>
  `);
  document.getElementById('notifHighTgl').onclick = async () => { state.settings.dailyHighImpactNotif = !state.settings.dailyHighImpactNotif; await persistSettings(); updateNotifBadge(); openNotificationsModal(); };
  list.forEach((n, i) => { const b = document.querySelector(`[data-notif-act="${i}"]`); if (b) b.onclick = n.onClick; });
}

function openDayModal(dateStr) {
  const list = getFilteredTrades().filter((t) => t.date === dateStr);
  const p = formatDayParts(dateStr);
  openModal(`
    <div class="modal-sheet stack">
      <div class="between"><div><strong style="font-size:16px;">${p.dow}, ${p.mon} ${p.day} (${dateStr})</strong><div class="muted" style="font-size:12px;">${list.length} trade${list.length === 1 ? '' : 's'}</div></div><button type="button" class="icon-btn" data-close-modal>×</button></div>
      ${list.length === 0 ? `<div class="empty">No trades on this day.</div>` : list.map((t) => {
        const acc = getAccount(t.accountId);
        return `<div class="card clickable between" style="padding:12px;" data-day-edit="${t.id}"><div><div class="row"><span class="badge ${outcomeBadge(t.outcome)}">${t.outcome === 'Open' ? 'In Trade' : t.outcome}</span><strong>${esc(t.symbol || t.title)}</strong></div><div class="muted" style="font-size:12px;">${acc ? `${esc(acc.firmName)} — ${esc(acc.nickname)}` : 'Unassigned'}</div></div><div class="row" style="gap:8px;"><strong class="num ${t.pnl > 0 ? 'pos' : t.pnl < 0 ? 'neg' : ''}">${t.outcome === 'Open' ? 'Open' : fmtUsd(t.pnl, true)}</strong><button type="button" class="btn btn-sm btn-danger" data-day-del="${t.id}">Delete</button></div></div>`;
      }).join('')}
      <button type="button" class="btn btn-primary btn-full" id="dayAddBtn">+ Add Journal for ${p.mon} ${p.day}</button>
    </div>
  `);
  document.getElementById('dayAddBtn').onclick = () => openLogTradeChoice('', dateStr);
  document.querySelectorAll('[data-day-edit]').forEach((el) => { el.onclick = () => openEditTrade(el.dataset.dayEdit); });
  document.querySelectorAll('[data-day-del]').forEach((btn) => {
    btn.onclick = (e) => { e.stopPropagation(); handleDeleteTrade(btn.dataset.dayDel); };
  });
}

function openLogTradeChoice(preAccId = '', preDate = TODAY_ISO) {
  openModal(`
    <div class="modal-sheet stack" style="max-width:440px;">
      <div class="between"><div><strong style="font-size:17px;">Log a trade</strong><div class="muted" style="font-size:12px;">Choose Manual notebook or Structured details.</div></div><button type="button" class="icon-btn" data-close-modal>×</button></div>
      <button type="button" id="pickManual" class="card clickable between" style="text-align:left;width:100%;"><div><strong>Manual</strong><div class="muted" style="font-size:12px;margin-top:3px;">Before/after WebP charts, reasoning, during &amp; after notes. Explicit Add Journal button (no autosave).</div></div><span>→</span></button>
      <button type="button" id="pickStruct" class="card clickable between" style="text-align:left;width:100%;"><div><strong>Automatic (Structured)</strong><div class="muted" style="font-size:12px;margin-top:3px;">Prices, Risk %, Win/Loss/In Trade status, and prop account sync.</div></div><span>→</span></button>
    </div>
  `);
  document.getElementById('pickManual').onclick = () => openManualNotebook(null, preAccId, preDate);
  document.getElementById('pickStruct').onclick = () => openStructuredForm(null, preAccId, preDate);
}

function openEditTrade(id) {
  const t = state.trades.find((x) => x.id === id);
  if (!t) return;
  if (t.mode === 'manual') openManualNotebook(t);
  else openStructuredForm(t);
}

function openManualNotebook(existing = null, preAccId = '', preDate = TODAY_ISO) {
  const t = existing || { id: '', mode: 'manual', date: preDate, accountId: preAccId || state.accounts[0]?.id || '', title: '', symbol: '', direction: 'Long', outcome: 'Open', size: 1, pnl: 0, whyNote: '', duringNote: '', afterNote: '', learnedNote: '', beforeChart: '', afterChart: '' };
  chartDraft = { beforeDataUrl: t.beforeChart || '', beforeBlob: null, beforeExt: 'webp', afterDataUrl: t.afterChart || '', afterBlob: null, afterExt: 'webp' };

  openModal(`
    <form id="manualJournalForm" class="narrow stack" style="padding:20px 16px 80px;">
      <div class="between" style="border-bottom:1px solid var(--border);padding-bottom:12px;">
        <div class="row"><button type="button" class="icon-btn" data-close-modal>←</button><div><strong>${existing ? 'Edit Journal' : 'New Trade Journal'}</strong><div class="muted" style="font-size:12px;">Manual save — click Add Journal below</div></div></div>
        <span class="badge">No Autosave</span>
      </div>
      <div class="grid-2">
        <div class="field" style="grid-column:1 / -1;"><label>Trade Title</label><input name="title" value="${esc(t.title)}" placeholder="e.g. XAUUSD London Sweep" /></div>
        <div class="field"><label>Prop Account</label><select name="accountId">${state.accounts.map((a) => `<option value="${a.id}" ${t.accountId === a.id ? 'selected' : ''}>${esc(a.firmName)} — ${esc(a.nickname)} (${a.type})</option>`).join('')}</select></div>
        <div class="field"><label>Outcome</label><select name="outcome">${[['Open', 'In Trade (Open)'], ['Win', 'Win'], ['Loss', 'Loss'], ['Breakeven', 'Breakeven'], ['Cancelled', 'Cancelled']].map(([v, l]) => `<option value="${v}" ${t.outcome === v ? 'selected' : ''}>${l}</option>`).join('')}</select></div>
        <div class="field"><label>Symbol</label><input name="symbol" value="${esc(t.symbol)}" placeholder="NQ, XAUUSD..." /></div>
        <div class="field"><label>P&amp;L ($)</label><input name="pnl" type="number" step="0.01" value="${t.pnl || 0}" class="num" /></div>
        <div class="field"><label>Direction</label><select name="direction"><option ${t.direction === 'Long' ? 'selected' : ''}>Long</option><option ${t.direction === 'Short' ? 'selected' : ''}>Short</option></select></div>
        <div class="field"><label>Date</label><input name="date" type="date" value="${t.date}" class="num" /></div>
      </div>

      <div class="field">
        <label>Before the trade — Chart (auto-compressed to WebP)</label>
        <label class="upload-zone"><input id="beforeFile" type="file" accept="image/*" class="hidden" /><div id="beforePrev">${t.beforeChart ? `<img src="${esc(t.beforeChart)}" alt="Before" />` : '<strong>Add before-trade chart</strong><div class="muted" style="font-size:12px;">PNG, JPEG or WebP</div>'}</div></label>
      </div>
      <div class="field"><label>Why did you take this trade?</label><textarea name="whyNote" rows="3" placeholder="Setup, context, confirmation...">${esc(t.whyNote)}</textarea></div>
      <div class="field"><label>During the trade</label><textarea name="duringNote" rows="3" placeholder="Management decisions, emotions...">${esc(t.duringNote)}</textarea></div>
      <div class="field">
        <label>After the trade — Chart (auto-compressed to WebP)</label>
        <label class="upload-zone"><input id="afterFile" type="file" accept="image/*" class="hidden" /><div id="afterPrev">${t.afterChart ? `<img src="${esc(t.afterChart)}" alt="After" />` : '<strong>Add after-trade chart</strong><div class="muted" style="font-size:12px;">PNG, JPEG or WebP</div>'}</div></label>
      </div>
      <div class="field"><label>How did it play out?</label><textarea name="afterNote" rows="3" placeholder="Was the thesis right?">${esc(t.afterNote)}</textarea></div>
      <div class="field"><label>What I learned</label><textarea name="learnedNote" rows="3" placeholder="What to repeat, avoid, or change...">${esc(t.learnedNote)}</textarea></div>

      <div class="row" style="justify-content:flex-end;border-top:1px solid var(--border);padding-top:14px;">
        ${existing
          ? `<button type="button" id="delManualBtn" class="btn btn-danger" style="margin-right:auto;">Delete</button>`
          : `<button type="button" id="discardManualBtn" class="btn btn-danger" style="margin-right:auto;">Delete Draft</button>`}
        <button type="button" class="btn" data-close-modal>Cancel</button>
        <button type="submit" class="btn btn-primary">${existing ? 'Update Journal' : 'Add Journal'}</button>
      </div>
    </form>
  `, true);

  if (existing) {
    document.getElementById('delManualBtn').onclick = () => handleDeleteTrade(existing.id);
  } else {
    document.getElementById('discardManualBtn').onclick = () => {
      chartDraft = { beforeDataUrl: '', beforeBlob: null, beforeExt: 'webp', afterDataUrl: '', afterBlob: null, afterExt: 'webp' };
      closeModal();
      toast('Draft discarded');
    };
  }
  document.getElementById('beforeFile').onchange = async (e) => {
    const f = e.target.files?.[0]; if (!f) return;
    try {
      const c = await compressChartToWebP(f);
      chartDraft.beforeDataUrl = c.dataUrl; chartDraft.beforeBlob = c.blob; chartDraft.beforeExt = c.ext;
      document.getElementById('beforePrev').innerHTML = `<img src="${c.dataUrl}" alt="Before" /><div class="muted" style="font-size:11px;margin-top:4px;">Compressed to ${c.sizeKb} KB WebP</div>`;
    } catch (err) { toast(err.message); }
  };
  document.getElementById('afterFile').onchange = async (e) => {
    const f = e.target.files?.[0]; if (!f) return;
    try {
      const c = await compressChartToWebP(f);
      chartDraft.afterDataUrl = c.dataUrl; chartDraft.afterBlob = c.blob; chartDraft.afterExt = c.ext;
      document.getElementById('afterPrev').innerHTML = `<img src="${c.dataUrl}" alt="After" /><div class="muted" style="font-size:11px;margin-top:4px;">Compressed to ${c.sizeKb} KB WebP</div>`;
    } catch (err) { toast(err.message); }
  };
  document.getElementById('manualJournalForm').onsubmit = (e) => handleSaveTrade(e, 'manual', t.id);
}

function openStructuredForm(existing = null, preAccId = '', preDate = TODAY_ISO) {
  const t = existing || { id: '', mode: 'structured', date: preDate, accountId: preAccId || state.accounts[0]?.id || '', symbol: '', direction: 'Long', outcome: 'Open', entry: '', sl: '', tp: '', size: '0.10', riskPct: '1', pnl: '', setup: '', whyNote: '' };
  openModal(`
    <div class="modal-sheet stack">
      <div class="between"><div><strong style="font-size:16px;">${existing ? 'Edit Trade Details' : 'Add Trade Details'}</strong><div class="muted" style="font-size:12px;">Saves when you click ${existing ? 'Update Trade' : 'Add Journal'}.</div></div><button type="button" class="icon-btn" data-close-modal>×</button></div>
      <form id="structForm" class="stack" style="gap:12px;">
        <div class="field"><label>Prop Firm Account</label><select name="accountId">${state.accounts.map((a) => `<option value="${a.id}" ${t.accountId === a.id ? 'selected' : ''}>${esc(a.firmName)} — ${esc(a.nickname)} (${a.type})</option>`).join('')}</select></div>
        <div class="field"><label>Instrument / trade</label><input name="symbol" required value="${esc(t.symbol)}" placeholder="XAUUSD, NAS100, NQ, ES..." /></div>
        <div class="grid-2">
          <div class="field"><label>Direction</label><select name="direction"><option ${t.direction === 'Long' ? 'selected' : ''}>Long</option><option ${t.direction === 'Short' ? 'selected' : ''}>Short</option></select></div>
          <div class="field"><label>Status</label><select name="outcome">${[['Open', 'In Trade (Open)'], ['Win', 'Win'], ['Loss', 'Loss'], ['Breakeven', 'Breakeven'], ['Cancelled', 'Cancelled']].map(([v, l]) => `<option value="${v}" ${t.outcome === v ? 'selected' : ''}>${l}</option>`).join('')}</select></div>
          <div class="field"><label>Entry</label><input name="entry" value="${esc(t.entry)}" placeholder="1.0850" class="num" /></div>
          <div class="field"><label>Stop Loss</label><input name="sl" value="${esc(t.sl)}" placeholder="1.0820" class="num" /></div>
          <div class="field"><label>Take Profit</label><input name="tp" value="${esc(t.tp)}" placeholder="1.0920" class="num" /></div>
          <div class="field"><label>Lots / Contracts</label><input name="size" value="${esc(t.size)}" class="num" /></div>
        </div>
        <div class="grid-3">
          <div class="field"><label>Risk %</label><input name="riskPct" value="${esc(t.riskPct || '1')}" class="num" /></div>
          <div class="field"><label>P&amp;L ($)</label><input name="pnl" type="number" step="0.01" value="${t.pnl ?? ''}" class="num" /></div>
          <div class="field"><label>Date</label><input name="date" type="date" value="${t.date}" class="num" /></div>
        </div>
        <div class="field"><label>Tags / Setup</label><input name="setup" value="${esc(t.setup)}" placeholder="Breakout, London..." /></div>
        <div class="field"><label>Notes</label><textarea name="whyNote" rows="2" placeholder="What went well?">${esc(t.whyNote)}</textarea></div>
        <div class="row" style="justify-content:flex-end;">
          ${existing
            ? `<button type="button" id="delStructBtn" class="btn btn-danger" style="margin-right:auto;">Delete</button>`
            : `<button type="button" id="discardStructBtn" class="btn btn-danger" style="margin-right:auto;">Delete Draft</button>`}
          <button type="button" class="btn" data-close-modal>Cancel</button>
          <button type="submit" class="btn btn-primary">${existing ? 'Update Trade' : 'Add Journal'}</button>
        </div>
      </form>
    </div>
  `);
  if (existing) {
    document.getElementById('delStructBtn').onclick = () => handleDeleteTrade(existing.id);
  } else {
    document.getElementById('discardStructBtn').onclick = () => {
      closeModal();
      toast('Draft discarded');
    };
  }
  document.getElementById('structForm').onsubmit = (e) => handleSaveTrade(e, 'structured', t.id);
}

async function handleSaveTrade(e, mode, existingId) {
  e.preventDefault();
  const fd = new FormData(e.target);
  const old = existingId ? state.trades.find((x) => x.id === existingId) : null;
  const accountId = fd.get('accountId');
  const acc = getAccount(accountId);
  const id = old ? old.id : `t_${Date.now()}`;
  const pnl = Number(fd.get('pnl')) || 0;

  let beforeChartPath = old?.beforeChartPath || '';
  let afterChartPath = old?.afterChartPath || '';
  let beforeChart = mode === 'manual' ? chartDraft.beforeDataUrl : (old?.beforeChart || '');
  let afterChart = mode === 'manual' ? chartDraft.afterDataUrl : (old?.afterChart || '');

  try {
    if (isCloudMode() && currentUser && mode === 'manual') {
      if (chartDraft.beforeBlob) beforeChartPath = await uploadChartBlob(currentUser, id, 'before', chartDraft.beforeBlob, chartDraft.beforeExt);
      if (chartDraft.afterBlob) afterChartPath = await uploadChartBlob(currentUser, id, 'after', chartDraft.afterBlob, chartDraft.afterExt);
    }

    const trade = {
      id,
      mode,
      date: fd.get('date') || TODAY_ISO,
      time: old?.time || new Date().toTimeString().slice(0, 5),
      accountId,
      title: fd.get('title') || fd.get('symbol') || 'Untitled trade',
      symbol: String(fd.get('symbol') || '').toUpperCase(),
      direction: fd.get('direction') || 'Long',
      outcome: fd.get('outcome') || 'Open',
      size: Number(fd.get('size')) || 1,
      unit: acc?.type === 'Futures' ? 'contracts' : 'lots',
      entry: fd.get('entry') ?? (old?.entry || ''),
      sl: fd.get('sl') ?? (old?.sl || ''),
      tp: fd.get('tp') ?? (old?.tp || ''),
      exit: old?.exit || '',
      riskPct: Number(fd.get('riskPct')) || 1,
      pnl,
      setup: fd.get('setup') ?? (old?.setup || ''),
      beforeChartPath, afterChartPath, beforeChart, afterChart,
      whyNote: fd.get('whyNote') || '',
      duringNote: fd.get('duringNote') ?? (old?.duringNote || ''),
      afterNote: fd.get('afterNote') ?? (old?.afterNote || ''),
      learnedNote: fd.get('learnedNote') ?? (old?.learnedNote || '')
    };

    if (old) {
      const diff = pnl - (Number(old.pnl) || 0);
      Object.assign(old, trade);
      if (acc && diff !== 0) { acc.balance += diff; acc.equity = acc.balance; if (acc.balance > acc.highWaterMark) acc.highWaterMark = acc.balance; }
    } else {
      state.trades.unshift(trade);
      if (acc) {
        acc.balance += pnl; acc.equity = acc.balance;
        if (acc.balance > acc.highWaterMark) acc.highWaterMark = acc.balance;
        acc.lastTradedDate = trade.date;
        acc.tradingDays += 1;
      }
    }

    saveLocalSnapshot(state);
    if (isCloudMode() && currentUser) {
      await upsertTrade(currentUser, trade);
      if (acc) await upsertAccount(currentUser, acc);
    }
    closeModal(); render();
    toast(old ? 'Journal updated' : 'Journal saved');
  } catch (err) {
    toast(err.message || 'Could not save trade');
  }
}

async function handleDeleteTrade(tradeId) {
  const trade = state.trades.find((x) => x.id === tradeId);
  if (!trade) return;
  if (!confirm('Delete this journal entry? This will also adjust the linked prop account balance.')) return;

  try {
    if (isCloudMode() && currentUser) {
      await deleteTrade(currentUser, trade);
    }

    const acc = getAccount(trade.accountId);
    if (acc) {
      acc.balance -= Number(trade.pnl) || 0;
      acc.equity = acc.balance;
      acc.tradingDays = Math.max(0, (Number(acc.tradingDays) || 0) - 1);
      if (isCloudMode() && currentUser) {
        await upsertAccount(currentUser, acc);
      }
    }

    state.trades = state.trades.filter((x) => x.id !== tradeId);
    saveLocalSnapshot(state);
    closeModal();
    render();
    toast('Journal deleted');
  } catch (err) {
    toast(err.message || 'Could not delete journal');
  }
}

function openAccountDetailModal(id) {
  const acc = getAccount(id); if (!acc) return;
  const m = getAccountMetrics(acc);
  const isF = acc.type === 'Futures';
  const model = acc.accountModel || (acc.phase === 'Instant' ? 'instant' : '2-step');
  const nextPhase = acc.status !== 'Active' ? null
    : model === 'instant' ? null
    : (acc.phase === 'Phase 1' || acc.phase === 'Eval') ? (model === '1-step' ? 'Funded' : 'Phase 2')
    : acc.phase === 'Phase 2' ? 'Funded'
    : null;

  const initialFee = (acc.ledger || []).filter((l) => l.kind === 'Challenge Fee').reduce((s, l) => s + Math.abs(Number(l.net) || 0), 0);

  openModal(`
    <div class="modal-sheet modal-wide stack">
      <div class="between">
        <div class="row"><div class="avatar" style="background:${acc.color}">${esc(acc.short)}</div><div><strong style="font-size:16px;">${esc(acc.firmName)} — ${esc(acc.nickname)}</strong><div class="muted" style="font-size:12px;">${acc.type} · ${model === 'instant' ? 'Instant' : model === '1-step' ? '1-Step' : '2-Step'} · ${esc(acc.platform)} · ${fmtUsd(acc.size)}${acc.startedAt ? ` · Started ${esc(acc.startedAt)}` : ''}${initialFee > 0 ? ` · Paid ${fmtUsd(initialFee)}` : ''}</div></div></div>
        <button type="button" class="icon-btn" data-close-modal>×</button>
      </div>
      ${acc.status === 'Breached' ? `<div class="alert"><span><strong>Failed at ${esc(acc.failedAtPhase || acc.phase)}</strong>${acc.breachReason ? ` — ${esc(acc.breachReason)}` : ''}</span><button type="button" id="detReactivate" class="btn btn-sm">Reactivate</button></div>` : ''}
      ${m.isInactiveBreachRisk ? `<div class="alert"><span><strong>30-Day Inactivity Alert:</strong> Not traded for ${m.daysInactive} days (limit ${acc.inactivityDays || 30}d). Please place a trade.</span></div>` : ''}
      <div class="grid-3">
        <div class="card" style="padding:12px;"><div class="kpi-label">Phase / Status</div><strong>${esc(acc.status === 'Breached' ? `Failed (${acc.failedAtPhase || acc.phase})` : acc.phase)}</strong></div>
        <div class="card" style="padding:12px;"><div class="kpi-label">Balance</div><strong class="num">${fmtUsd(acc.balance)}</strong></div>
        <div class="card" style="padding:12px;"><div class="kpi-label">${esc(acc.ddMode)} DD</div><strong class="num">${fmtUsd(m.ddRemaining)} left</strong></div>
        <div class="card" style="padding:12px;"><div class="kpi-label">Consistency Rule</div><strong class="num">${acc.consistencyPct > 0 ? `${m.currentConsistency.toFixed(0)}% / ${acc.consistencyPct}%` : 'None'}</strong></div>
        <div class="card" style="padding:12px;"><div class="kpi-label">Inactivity</div><strong class="num ${m.isInactiveBreachRisk ? 'neg' : ''}">${m.daysInactive} / ${acc.inactivityDays || 30}d</strong></div>
        <div class="card" style="padding:12px;"><div class="kpi-label">${isF ? 'Max Contracts' : 'News Rule'}</div><strong>${esc(isF ? (acc.maxContracts || '—') : acc.newsRule)}</strong></div>
      </div>
      <div class="card" style="padding:12px 14px;background:var(--bg);">${buildAccountMetersMarkup(acc, m)}</div>
      <div class="row">
        <button type="button" id="detAddTrade" class="btn btn-primary">+ Add Journal Trade</button>
        ${nextPhase ? `<button type="button" id="detPassPhase" class="btn btn-soft">Pass ${esc(acc.phase)} → ${nextPhase}</button>` : ''}
        <button type="button" id="detEditAcc" class="btn">Edit Account &amp; Rules</button>
        <button type="button" id="detLedger" class="btn">Payout / Fee</button>
        ${acc.status === 'Active' ? `<button type="button" id="detFailAcc" class="btn btn-danger" style="margin-left:auto;">Mark Failed</button>` : ''}
      </div>
    </div>
  `);
  document.getElementById('detAddTrade').onclick = () => openLogTradeChoice(acc.id);
  document.getElementById('detEditAcc').onclick = () => openEditAccountModal(acc.id);
  document.getElementById('detLedger').onclick = () => openLedgerModal(acc.id);

  const passBtn = document.getElementById('detPassPhase');
  if (passBtn && nextPhase) {
    passBtn.onclick = async () => {
      acc.phase = nextPhase;
      acc.balance = acc.size; acc.equity = acc.size; acc.highWaterMark = acc.size; acc.dayStartBalance = acc.size;
      if (nextPhase === 'Funded') acc.profitTargetUsd = 0;
      try {
        saveLocalSnapshot(state);
        await upsertAccount(currentUser, acc);
        closeModal(); render();
        toast(`${acc.nickname} moved to ${nextPhase}`);
      } catch (err) { toast(err.message); }
    };
  }

  const failBtn = document.getElementById('detFailAcc');
  if (failBtn) {
    failBtn.onclick = () => openMarkFailedModal(acc.id);
  }

  const reBtn = document.getElementById('detReactivate');
  if (reBtn) {
    reBtn.onclick = async () => {
      acc.status = 'Active';
      acc.failedAtPhase = '';
      acc.breachReason = '';
      acc.balance = acc.size; acc.equity = acc.size; acc.highWaterMark = acc.size; acc.dayStartBalance = acc.size;
      try {
        saveLocalSnapshot(state);
        await upsertAccount(currentUser, acc);
        closeModal(); render();
        toast(`${acc.nickname} reactivated`);
      } catch (err) { toast(err.message); }
    };
  }
}

function openMarkFailedModal(accId) {
  const acc = getAccount(accId); if (!acc) return;
  openModal(`
    <div class="modal-sheet stack" style="max-width:420px;">
      <div class="between"><strong>Mark Failed — ${esc(acc.nickname)}</strong><button type="button" class="icon-btn" data-close-modal>×</button></div>
      <form id="failForm" class="stack" style="gap:12px;">
        <div class="field"><label>Failed at Phase</label>
          <select name="failedAtPhase">
            ${['Phase 1', 'Phase 2', 'Funded', 'Instant'].map((p) => `<option ${((acc.phase === 'Eval' ? 'Phase 1' : acc.phase) === p) ? 'selected' : ''}>${p}</option>`).join('')}
          </select>
        </div>
        <div class="field"><label>Reason</label>
          <select name="reason">
            <option>Daily Loss Limit</option>
            <option>Max / Trailing Drawdown</option>
            <option>Consistency Rule</option>
            <option>News Trading Violation</option>
            <option>30-Day Inactivity</option>
            <option>Other</option>
          </select>
        </div>
        <div class="row" style="justify-content:flex-end;">
          <button type="button" class="btn" data-close-modal>Cancel</button>
          <button type="submit" class="btn btn-danger">Confirm Failed</button>
        </div>
      </form>
    </div>
  `);
  document.getElementById('failForm').onsubmit = async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    acc.status = 'Breached';
    acc.failedAtPhase = fd.get('failedAtPhase');
    acc.breachReason = fd.get('reason');
    try {
      saveLocalSnapshot(state);
      await upsertAccount(currentUser, acc);
      closeModal(); render();
      toast(`Marked failed at ${acc.failedAtPhase}`);
    } catch (err) { toast(err.message); }
  };
}

function buildDefaultAccDraftData(firm, isCustom, type) {
  const isF = type === 'Futures';
  const sz = firm.defaultSize || 50000;
  return {
    firmName: isCustom ? '' : firm.name,
    short: isCustom ? '' : firm.short,
    platform: firm.platforms?.[0] || (isF ? 'Tradovate' : 'MT5'),
    accountModel: '2-step',
    phase: 'Phase 1',
    size: sz,
    profitTargetUsd: isF ? (firm.defaultTargetUsd || 3000) : Math.round(sz * (firm.defaultTarget || 8) / 100),
    maxDdUsd: isF ? (firm.defaultMaxDdUsd || 2000) : Math.round(sz * (firm.defaultMaxDd || 10) / 100),
    dllUsd: isF ? (firm.defaultDllUsd || 1000) : Math.round(sz * (firm.defaultDll || 5) / 100),
    ddMode: firm.ddMode || (isF ? 'EOD Trailing' : 'Static'),
    consistencyPct: firm.consistencyPct || 0,
    inactivityDays: firm.inactivityDays || 30,
    maxContracts: firm.maxContracts || '',
    flatByTime: firm.flatByTime || '',
    newsRule: firm.newsRule || 'Allowed',
    weekendRule: firm.weekendRule || (isF ? 'No (Intraday)' : 'Yes'),
    nickname: isCustom ? '' : `${firm.name} ${sz >= 1000 ? `${sz / 1000}K` : sz}`,
    balance: sz,
    startedAt: TODAY_ISO,
    purchaseFee: ''
  };
}

function getInitialFeeEntry(acc) {
  const entries = (acc?.ledger || []).filter((l) => l.kind === 'Challenge Fee');
  return entries.find((l) => String(l.id || '').startsWith('l_fee_')) || entries[0] || null;
}

function openAddAccountModal(preFirmId = null) {
  if (preFirmId === '__custom__') {
    addAccDraft = { step: 2, type: ui.accountsAssetFilter === 'CFD' ? 'CFD' : 'Futures', firmId: '__custom__', isCustom: true, customColor: '#0d7a6e', editingId: null, data: null, balanceTouched: false };
    renderAddEditModal();
    return;
  }
  const f = preFirmId ? FIRM_DIRECTORY.find((x) => x.id === preFirmId) : null;
  addAccDraft = { step: preFirmId ? 2 : 1, type: f ? f.type : 'Futures', firmId: preFirmId || 'topstep', isCustom: false, customColor: '#0d7a6e', editingId: null, data: null, balanceTouched: false };
  renderAddEditModal();
}

function openEditAccountModal(accId) {
  const acc = getAccount(accId); if (!acc) return;
  const isCustom = !FIRM_DIRECTORY.some((f) => f.id === acc.firmId);
  const feeEntry = getInitialFeeEntry(acc);
  addAccDraft = {
    step: 2,
    type: acc.type,
    firmId: acc.firmId,
    isCustom,
    customColor: acc.color || '#0d7a6e',
    editingId: accId,
    balanceTouched: true,
    data: {
      firmName: acc.firmName || '',
      short: acc.short || '',
      platform: acc.platform || '',
      accountModel: acc.accountModel || (acc.phase === 'Instant' ? 'instant' : '2-step'),
      phase: acc.phase === 'Eval' ? 'Phase 1' : (acc.phase || 'Phase 1'),
      size: acc.size,
      profitTargetUsd: acc.profitTargetUsd ?? 0,
      maxDdUsd: acc.maxDdUsd ?? 0,
      dllUsd: acc.dllUsd ?? 0,
      ddMode: acc.ddMode || (acc.type === 'Futures' ? 'EOD Trailing' : 'Static'),
      consistencyPct: acc.consistencyPct || 0,
      inactivityDays: acc.inactivityDays || 30,
      maxContracts: acc.maxContracts || '',
      flatByTime: acc.flatByTime || '',
      newsRule: acc.newsRule || 'Allowed',
      weekendRule: acc.weekendRule || 'Yes',
      nickname: acc.nickname || '',
      balance: acc.balance,
      startedAt: acc.startedAt || TODAY_ISO,
      purchaseFee: feeEntry ? Math.abs(Number(feeEntry.net) || 0) : ''
    }
  };
  renderAddEditModal();
}

async function saveAccountDraft(existing, firm, isCustom) {
  const d = addAccDraft;
  const v = d.data;
  const chosenFirmName = isCustom ? String(v.firmName || 'Custom Firm').trim() : firm.name;
  const chosenShort = isCustom
    ? (String(v.short || '').trim() || chosenFirmName.slice(0, 2)).toUpperCase()
    : firm.short;
  const chosenType = isCustom ? (v.customType || d.type) : firm.type;
  const chosenModel = v.accountModel || '2-step';
  const chosenPhase = chosenModel === 'instant' && !existing ? 'Instant' : (v.phase || 'Phase 1');
  const size = Number(v.size) || 50000;
  const rawBal = v.balance === '' || v.balance === null || v.balance === undefined ? size : Number(v.balance);
  const balance = Number.isFinite(rawBal) ? rawBal : size;
  const sizeLabel = size >= 1000 ? `${size / 1000}K` : size;
  const nickname = String(v.nickname || '').trim() || `${chosenFirmName} ${sizeLabel}`;
  const startedAt = v.startedAt || TODAY_ISO;
  const purchaseFee = Math.max(0, Number(v.purchaseFee) || 0);

  const fields = {
    firmName: chosenFirmName,
    short: chosenShort,
    color: isCustom ? d.customColor : firm.color,
    type: chosenType,
    platform: v.platform || firm.platforms[0],
    accountModel: chosenModel,
    nickname,
    phase: chosenPhase,
    size,
    balance,
    profitTargetUsd: Number(v.profitTargetUsd) || 0,
    maxDdUsd: Number(v.maxDdUsd) || 0,
    dllUsd: Number(v.dllUsd) || 0,
    ddMode: v.ddMode,
    consistencyPct: Number(v.consistencyPct) || 0,
    inactivityDays: Number(v.inactivityDays) || 30,
    maxContracts: v.maxContracts || '',
    flatByTime: v.flatByTime || '',
    newsRule: v.newsRule || firm.newsRule,
    weekendRule: v.weekendRule || firm.weekendRule,
    startedAt
  };

  const target = existing || {
    id: `acc_${Date.now()}`,
    firmId: isCustom ? `custom_${chosenFirmName.toLowerCase().replace(/[^a-z0-9]+/g, '_')}` : firm.id,
    accountNumber: '', equity: fields.balance, highWaterMark: fields.balance, dayStartBalance: fields.balance,
    status: 'Active', failedAtPhase: '', breachReason: '', dllMode: firm.dllMode, lockAtStarting: chosenType === 'Futures',
    tradingDays: 0, lastTradedDate: startedAt, profitSplit: firm.defaultSplit, payoutFreq: firm.payoutFreq,
    startedAt, resets: 0, ledger: []
  };

  Object.assign(target, fields);
  target.equity = target.balance;
  if (!target.ledger) target.ledger = [];

  if (!existing) {
    state.accounts.unshift(target);
    ui.activeTab = 'accounts';
    ui.accountsSubTab = 'portfolio';
  }

  // Sync initial Challenge Fee ledger entry cleanly with Payouts & Costs
  let ledgerOp = null;
  if (!existing) {
    if (purchaseFee > 0) {
      const feeEntry = {
        id: `l_fee_${Date.now()}`,
        date: startedAt,
        kind: 'Challenge Fee',
        gross: purchaseFee,
        net: -purchaseFee,
        note: `Initial cost for ${nickname}`
      };
      target.ledger.unshift(feeEntry);
      ledgerOp = { type: 'insert', entry: feeEntry };
    }
  } else {
    const prevFee = getInitialFeeEntry(target);
    if (purchaseFee > 0) {
      if (prevFee) {
        const prevAmt = Math.abs(Number(prevFee.net) || 0);
        if (prevAmt !== purchaseFee || prevFee.date !== startedAt) {
          prevFee.gross = purchaseFee;
          prevFee.net = -purchaseFee;
          prevFee.date = startedAt;
          ledgerOp = { type: 'upsert', entry: prevFee };
        }
      } else {
        const feeEntry = {
          id: `l_fee_${Date.now()}`,
          date: startedAt,
          kind: 'Challenge Fee',
          gross: purchaseFee,
          net: -purchaseFee,
          note: `Initial cost for ${nickname}`
        };
        target.ledger.unshift(feeEntry);
        ledgerOp = { type: 'insert', entry: feeEntry };
      }
    } else if (prevFee) {
      target.ledger = target.ledger.filter((l) => l.id !== prevFee.id);
      ledgerOp = { type: 'delete', entry: prevFee };
    }
  }

  try {
    saveLocalSnapshot(state);
    await upsertAccount(currentUser, target);
    if (ledgerOp?.type === 'insert') await insertLedgerEntry(currentUser, target.id, ledgerOp.entry);
    else if (ledgerOp?.type === 'upsert') await upsertLedgerEntry(currentUser, target.id, ledgerOp.entry);
    else if (ledgerOp?.type === 'delete') await deleteLedgerEntry(currentUser, ledgerOp.entry.id);
    closeModal();
    render();
    toast(existing ? 'Account updated' : `${chosenFirmName} account added`);
  } catch (err) {
    toast(err.message);
  }
}

function renderAddEditModal() {
  const d = addAccDraft;
  const existing = d.editingId ? getAccount(d.editingId) : null;
  const isCustom = Boolean(d.isCustom || (existing && !FIRM_DIRECTORY.some((f) => f.id === existing.firmId)));
  const preset = FIRM_DIRECTORY.find((f) => f.id === d.firmId) || FIRM_DIRECTORY[0];
  const firm = isCustom
    ? {
        id: existing?.firmId || `custom_${Date.now()}`,
        name: existing?.firmName || '',
        short: existing?.short || 'CF',
        color: d.customColor || existing?.color || '#0d7a6e',
        type: existing?.type || d.type,
        platforms: ['MT5', 'cTrader', 'Match-Trader', 'TradeLocker', 'Tradovate', 'ProjectX', 'NinjaTrader', 'TradingView'],
        defaultSize: existing?.size || 50000,
        defaultTarget: 8, defaultDll: 5, defaultMaxDd: 10,
        defaultTargetUsd: 3000, defaultDllUsd: 1000, defaultMaxDdUsd: 2000,
        ddMode: d.type === 'Futures' ? 'EOD Trailing' : 'Static',
        dllMode: d.type === 'Futures' ? 'Soft Lock' : 'Balance',
        consistencyPct: 0, inactivityDays: 30, minDays: 0,
        newsRule: 'Allowed', weekendRule: d.type === 'Futures' ? 'No (Intraday)' : 'Yes',
        defaultSplit: 80, payoutFreq: '14 days'
      }
    : preset;

  const isF = (d.data?.customType || (existing ? existing.type : d.type)) === 'Futures';

  // ---------------------------------------------------------------------------
  // STEP 1/3 — Select Prop Firm (same as before)
  // ---------------------------------------------------------------------------
  if (d.step === 1 && !existing) {
    const list = FIRM_DIRECTORY.filter((f) => f.type === d.type);
    openModal(`
      <div class="modal-sheet stack">
        <div class="between"><strong>Add Prop Firm Account (Step 1/3)</strong><button type="button" class="icon-btn" data-close-modal>×</button></div>
        <div class="grid-2">${['CFD', 'Futures'].map((t) => `<button type="button" class="btn ${d.type === t ? 'btn-primary' : ''}" data-pick-type="${t}">${t}</button>`).join('')}</div>
        <button type="button" id="pickCustomFirm" class="card clickable between" style="width:100%;padding:11px 14px;border-style:dashed;${d.isCustom ? 'border-color:var(--accent-text);background:var(--accent-soft);' : ''}">
          <div class="row"><div class="avatar" style="width:30px;height:30px;font-size:16px;background:var(--accent);">+</div><div style="text-align:left;"><div style="font-weight:700;font-size:13px;">Custom Prop Firm</div><div class="muted" style="font-size:11px;">Add any firm not listed below (same options &amp; rules)</div></div></div>
          <span>→</span>
        </button>
        <div class="grid-2" style="max-height:240px;overflow-y:auto;">
          ${list.map((f) => `<button type="button" class="card clickable row" style="padding:10px;text-align:left;${!d.isCustom && d.firmId === f.id ? 'border-color:var(--accent-text);' : ''}" data-pick-firm="${f.id}"><div class="avatar" style="width:30px;height:30px;font-size:11px;background:${f.color}">${f.short}</div><div><div style="font-weight:700;font-size:12px;">${esc(f.name)}</div><div class="muted" style="font-size:11px;">${f.ddMode}</div></div></button>`).join('')}
        </div>
        <div class="row" style="justify-content:flex-end;"><button type="button" class="btn" data-close-modal>Cancel</button><button type="button" id="nextAccStep" class="btn btn-primary">Next: Rules →</button></div>
      </div>
    `);
    document.querySelectorAll('[data-pick-type]').forEach((b) => { b.onclick = () => { addAccDraft.type = b.dataset.pickType; addAccDraft.isCustom = false; addAccDraft.firmId = b.dataset.pickType === 'CFD' ? 'ftmo' : 'topstep'; addAccDraft.data = null; addAccDraft.balanceTouched = false; renderAddEditModal(); }; });
    document.getElementById('pickCustomFirm').onclick = () => { addAccDraft.isCustom = true; addAccDraft.data = null; addAccDraft.balanceTouched = false; addAccDraft.step = 2; renderAddEditModal(); };
    document.querySelectorAll('[data-pick-firm]').forEach((b) => { b.onclick = () => { addAccDraft.isCustom = false; addAccDraft.firmId = b.dataset.pickFirm; addAccDraft.data = null; addAccDraft.balanceTouched = false; renderAddEditModal(); }; });
    document.getElementById('nextAccStep').onclick = () => { addAccDraft.step = 2; renderAddEditModal(); };
    return;
  }

  if (!d.data) {
    d.data = buildDefaultAccDraftData(firm, isCustom, isF ? 'Futures' : 'CFD');
    if (isCustom) d.data.customType = isF ? 'Futures' : 'CFD';
  }
  const v = d.data;

  // ---------------------------------------------------------------------------
  // STEP 2/3 — Prop Firm Rules
  // ---------------------------------------------------------------------------
  if (d.step === 2) {
    openModal(`
      <div class="modal-sheet modal-wide stack">
        <div class="between">
          <div>
            <strong>${existing ? 'Edit' : 'Add'} ${isCustom ? (v.firmName ? esc(v.firmName) : 'Custom Prop Firm') : esc(firm.name)} — Rules${existing ? '' : ' (Step 2/3)'}</strong>
            <div class="muted" style="font-size:12px;">Set account model, size, and prop firm rules.</div>
          </div>
          <button type="button" class="icon-btn" data-close-modal>×</button>
        </div>
        ${existing ? `
          <div class="seg seg-soft">
            <button type="button" class="active" data-edit-step="2">Rules</button>
            <button type="button" data-edit-step="3">Details</button>
          </div>
        ` : ''}
        <form id="accRuleForm" class="stack" style="gap:12px;">
          ${isCustom ? `
            <div class="card stack" style="background:var(--bg);padding:12px;gap:10px;">
              <strong style="font-size:12px;">Custom Prop Firm Details</strong>
              <div class="grid-3">
                <div class="field" style="grid-column:span 2;"><label>Firm Name</label><input name="customFirmName" required value="${esc(v.firmName || '')}" placeholder="e.g. Lucid Trading, Goat Funded..." /></div>
                <div class="field"><label>Short Code</label><input name="customShort" maxlength="3" value="${esc(v.short || '')}" placeholder="LT" /></div>
              </div>
              <div class="grid-2">
                <div class="field"><label>Market Type</label><select name="customType" id="customTypeSelect"><option value="CFD" ${!isF ? 'selected' : ''}>CFD</option><option value="Futures" ${isF ? 'selected' : ''}>Futures</option></select></div>
                <div class="field"><label>Platform</label><input name="platform" value="${esc(v.platform || 'MT5')}" placeholder="MT5, Tradovate, ProjectX..." /></div>
              </div>
              <div class="row" style="gap:6px;">
                <span class="field-label">Badge Color:</span>
                ${CUSTOM_COLORS.map((c) => `<button type="button" class="color-swatch ${d.customColor === c ? 'active' : ''}" style="background:${c}" data-swatch="${c}"></button>`).join('')}
              </div>
            </div>
          ` : `<input type="hidden" name="platform" value="${esc(v.platform || firm.platforms[0])}" />`}

          <div class="grid-2">
            <div class="field"><label>Account Model</label>
              <select name="accountModel" id="accModelSelect">
                <option value="2-step" ${(v.accountModel || '2-step') === '2-step' ? 'selected' : ''}>2-Step (Phase 1 → Phase 2 → Funded)</option>
                <option value="1-step" ${v.accountModel === '1-step' ? 'selected' : ''}>1-Step (Phase 1 → Funded)</option>
                <option value="instant" ${v.accountModel === 'instant' ? 'selected' : ''}>Instant Account</option>
              </select>
            </div>
            <div class="field"><label>Current Phase</label>
              <select name="phase" id="accPhaseSelect">
                ${['Phase 1', 'Phase 2', 'Funded', 'Instant'].map((p) => `<option ${(v.phase === 'Eval' ? 'Phase 1' : v.phase) === p ? 'selected' : ''}>${p}</option>`).join('')}
              </select>
            </div>
          </div>

          <div class="field">
            <label>Account Size ($) — Quick Pick or Custom</label>
            <div class="size-pills">
              ${ACCOUNT_SIZES.map((sz) => `<button type="button" class="size-pill ${Number(v.size) === sz ? 'active' : ''}" data-pick-size="${sz}">$${sz >= 1000 ? `${sz / 1000}K` : sz}</button>`).join('')}
            </div>
            <input name="size" id="accSizeInput" type="number" value="${v.size}" class="num" />
          </div>

          <div class="grid-2">
            <div class="field"><label>Profit Target ($ · 0=none)</label><input name="profitTargetUsd" type="number" value="${v.profitTargetUsd}" class="num" /></div>
            <div class="field"><label>Max Drawdown ($)</label><input name="maxDdUsd" type="number" value="${v.maxDdUsd}" class="num" /></div>
            <div class="field"><label>Daily Loss Limit ($ · 0=none)</label><input name="dllUsd" type="number" value="${v.dllUsd}" class="num" /></div>
            <div class="field"><label>Drawdown Mode</label><select name="ddMode">${(isF ? ['EOD Trailing', 'Intraday Trailing', 'Static'] : ['Static', 'Trailing']).map((m) => `<option ${v.ddMode === m ? 'selected' : ''}>${m}</option>`).join('')}</select></div>
            <div class="field"><label class="teal">Consistency Rule (% · 0=none)</label><input name="consistencyPct" type="number" value="${v.consistencyPct || 0}" class="num" /></div>
            <div class="field"><label class="teal">Inactivity Alert (days)</label><input name="inactivityDays" type="number" value="${v.inactivityDays || 30}" class="num" /></div>
            ${isF ? `
              <div class="field"><label>Max Contracts</label><input name="maxContracts" value="${esc(v.maxContracts || '')}" placeholder="5 Minis / 50 Micros" /></div>
              <div class="field"><label>Flat By Time</label><input name="flatByTime" value="${esc(v.flatByTime || '')}" placeholder="4:10 PM ET" /></div>
            ` : `
              <div class="field"><label>News Rule</label><input name="newsRule" value="${esc(v.newsRule || '')}" placeholder="Restricted ±2m" /></div>
              <div class="field"><label>Weekend Holding</label><input name="weekendRule" value="${esc(v.weekendRule || '')}" placeholder="Yes / No" /></div>
            `}
          </div>
          <div class="row" style="justify-content:flex-end;">
            ${!existing ? `<button type="button" id="backToStep1" class="btn" style="margin-right:auto;">← Back</button>` : ''}
            <button type="button" class="btn" data-close-modal>Cancel</button>
            ${existing ? `<button type="button" id="saveRulesNowBtn" class="btn btn-soft">Save Changes</button>` : ''}
            <button type="submit" class="btn btn-primary">Next: Details →</button>
          </div>
        </form>
      </div>
    `);

    const captureStep2 = () => {
      const form = document.getElementById('accRuleForm');
      if (!form) return;
      const fd = new FormData(form);
      if (isCustom) {
        v.firmName = String(fd.get('customFirmName') || '').trim();
        v.short = String(fd.get('customShort') || '').trim();
        v.customType = fd.get('customType') || d.type;
        d.type = v.customType;
      }
      v.platform = fd.get('platform') || v.platform;
      v.accountModel = fd.get('accountModel') || '2-step';
      v.phase = v.accountModel === 'instant' && !existing ? 'Instant' : (fd.get('phase') || 'Phase 1');
      v.size = Number(fd.get('size')) || 50000;
      if (!existing && !d.balanceTouched) v.balance = v.size;
      v.profitTargetUsd = Number(fd.get('profitTargetUsd')) || 0;
      v.maxDdUsd = Number(fd.get('maxDdUsd')) || 0;
      v.dllUsd = Number(fd.get('dllUsd')) || 0;
      v.ddMode = fd.get('ddMode') || v.ddMode;
      v.consistencyPct = Number(fd.get('consistencyPct')) || 0;
      v.inactivityDays = Number(fd.get('inactivityDays')) || 30;
      if (fd.has('maxContracts')) v.maxContracts = fd.get('maxContracts') || '';
      if (fd.has('flatByTime')) v.flatByTime = fd.get('flatByTime') || '';
      if (fd.has('newsRule')) v.newsRule = fd.get('newsRule') || '';
      if (fd.has('weekendRule')) v.weekendRule = fd.get('weekendRule') || '';
    };

    const backBtn = document.getElementById('backToStep1');
    if (backBtn) backBtn.onclick = () => { captureStep2(); addAccDraft.step = 1; renderAddEditModal(); };

    document.querySelectorAll('[data-edit-step]').forEach((b) => {
      b.onclick = () => { captureStep2(); addAccDraft.step = Number(b.dataset.editStep); renderAddEditModal(); };
    });

    document.querySelectorAll('[data-swatch]').forEach((s) => {
      s.onclick = () => {
        addAccDraft.customColor = s.dataset.swatch;
        document.querySelectorAll('[data-swatch]').forEach((el) => el.classList.toggle('active', el === s));
      };
    });

    const ctSel = document.getElementById('customTypeSelect');
    if (ctSel) {
      ctSel.onchange = () => {
        captureStep2();
        v.ddMode = ctSel.value === 'Futures' ? 'EOD Trailing' : 'Static';
        renderAddEditModal();
      };
    }

    document.querySelectorAll('[data-pick-size]').forEach((p) => {
      p.onclick = () => {
        const sz = Number(p.dataset.pickSize);
        document.getElementById('accSizeInput').value = sz;
        v.size = sz;
        if (!existing && !d.balanceTouched) v.balance = sz;
        document.querySelectorAll('[data-pick-size]').forEach((el) => el.classList.toggle('active', el === p));
      };
    });

    document.getElementById('accModelSelect').onchange = (e) => {
      const sel = document.getElementById('accPhaseSelect');
      if (e.target.value === 'instant') sel.value = 'Instant';
      else if (sel.value === 'Instant') sel.value = 'Phase 1';
    };

    const saveNowBtn = document.getElementById('saveRulesNowBtn');
    if (saveNowBtn) {
      saveNowBtn.onclick = async () => {
        const form = document.getElementById('accRuleForm');
        if (!form.reportValidity()) return;
        captureStep2();
        await saveAccountDraft(existing, firm, isCustom);
      };
    }

    document.getElementById('accRuleForm').onsubmit = (e) => {
      e.preventDefault();
      captureStep2();
      if (!existing && !String(v.nickname || '').trim()) {
        const fn = isCustom ? (v.firmName || 'Custom') : firm.name;
        const szLbl = v.size >= 1000 ? `${v.size / 1000}K` : v.size;
        v.nickname = `${fn} ${szLbl}`;
      }
      addAccDraft.step = 3;
      renderAddEditModal();
    };
    return;
  }

  // ---------------------------------------------------------------------------
  // STEP 3/3 — Account Details (Name, Current Balance, Started Date, Paid $)
  // ---------------------------------------------------------------------------
  const displayFirm = isCustom ? (v.firmName || 'Custom Prop Firm') : firm.name;
  const modelLabel = v.accountModel === 'instant' ? 'Instant' : v.accountModel === '1-step' ? '1-Step' : '2-Step';

  openModal(`
    <div class="modal-sheet stack" style="max-width:480px;">
      <div class="between">
        <div>
          <strong>${existing ? 'Edit' : 'Add'} ${esc(displayFirm)} — Details${existing ? '' : ' (Step 3/3)'}</strong>
          <div class="muted" style="font-size:12px;">Enter your account name, balance, start date, and cost.</div>
        </div>
        <button type="button" class="icon-btn" data-close-modal>×</button>
      </div>
      ${existing ? `
        <div class="seg seg-soft">
          <button type="button" data-edit-step="2">Rules</button>
          <button type="button" class="active" data-edit-step="3">Details</button>
        </div>
      ` : ''}
      <div class="card row" style="padding:10px 12px;background:var(--bg);gap:10px;">
        <div class="avatar" style="width:32px;height:32px;font-size:11px;background:${isCustom ? d.customColor : firm.color}">${esc((isCustom ? (v.short || displayFirm.slice(0, 2)) : firm.short).toUpperCase())}</div>
        <div style="font-size:12px;">
          <strong>${esc(displayFirm)}</strong>
          <div class="muted">${isF ? 'Futures' : 'CFD'} · ${modelLabel} · ${esc(v.phase)} · ${fmtUsd(v.size)}</div>
        </div>
      </div>
      <form id="accDetailForm" class="stack" style="gap:12px;">
        <div class="field">
          <label>Account Name</label>
          <input name="nickname" required value="${esc(v.nickname || '')}" placeholder="e.g. 50K Combine #1" />
        </div>
        <div class="field">
          <label>Current Balance ($)</label>
          <input name="balance" id="accBalInput" type="number" step="0.01" required value="${v.balance}" class="num" />
        </div>
        <div class="grid-2">
          <div class="field">
            <label>When Started</label>
            <input name="startedAt" type="date" required value="${esc(v.startedAt || TODAY_ISO)}" class="num" />
          </div>
          <div class="field">
            <label>What You Paid ($)</label>
            <input name="purchaseFee" type="number" step="0.01" min="0" value="${v.purchaseFee === '' ? '' : v.purchaseFee}" placeholder="e.g. 49" class="num" />
          </div>
        </div>
        <div class="muted" style="font-size:11px;margin-top:-4px;">Amount paid is saved as a Challenge Fee in Payouts &amp; Costs.</div>
        <div class="row" style="justify-content:flex-end;margin-top:4px;">
          <button type="button" id="backToStep2" class="btn" style="margin-right:auto;">← Back</button>
          <button type="button" class="btn" data-close-modal>Cancel</button>
          <button type="submit" class="btn btn-primary">${existing ? 'Save Changes' : 'Add Account'}</button>
        </div>
      </form>
    </div>
  `);

  const captureStep3 = () => {
    const form = document.getElementById('accDetailForm');
    if (!form) return;
    const fd = new FormData(form);
    v.nickname = String(fd.get('nickname') || '').trim();
    const rawBal = fd.get('balance');
    v.balance = rawBal === '' ? v.size : Number(rawBal);
    v.startedAt = fd.get('startedAt') || TODAY_ISO;
    v.purchaseFee = fd.get('purchaseFee') === '' ? '' : Number(fd.get('purchaseFee'));
  };

  document.getElementById('accBalInput').oninput = () => { d.balanceTouched = true; };
  document.getElementById('backToStep2').onclick = () => { captureStep3(); addAccDraft.step = 2; renderAddEditModal(); };
  document.querySelectorAll('[data-edit-step]').forEach((b) => {
    b.onclick = () => { captureStep3(); addAccDraft.step = Number(b.dataset.editStep); renderAddEditModal(); };
  });

  document.getElementById('accDetailForm').onsubmit = async (e) => {
    e.preventDefault();
    captureStep3();
    await saveAccountDraft(existing, firm, isCustom);
  };
}

function openLedgerModal(preAccId = '') {
  openModal(`
    <div class="modal-sheet stack" style="max-width:440px;">
      <div class="between"><strong>Record Payout / Fee</strong><button type="button" class="icon-btn" data-close-modal>×</button></div>
      <form id="ledgerForm" class="stack" style="gap:12px;">
        <div class="field"><label>Account</label><select name="accountId">${state.accounts.map((a) => `<option value="${a.id}" ${preAccId === a.id ? 'selected' : ''}>${esc(a.firmName)} — ${esc(a.nickname)}</option>`).join('')}</select></div>
        <div class="grid-2">
          <div class="field"><label>Type</label><select name="kind"><option>Payout</option><option>Challenge Fee</option><option>Reset Fee</option><option>Activation Fee</option></select></div>
          <div class="field"><label>Amount ($)</label><input name="amount" type="number" required value="1000" class="num" /></div>
        </div>
        <div class="field"><label>Note</label><input name="note" placeholder="e.g. Payout #1" /></div>
        <div class="row" style="justify-content:flex-end;"><button type="button" class="btn" data-close-modal>Cancel</button><button type="submit" class="btn btn-primary">Save Entry</button></div>
      </form>
    </div>
  `);
  document.getElementById('ledgerForm').onsubmit = async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    const acc = getAccount(fd.get('accountId')); if (!acc) return;
    const kind = fd.get('kind'); const amt = Math.abs(Number(fd.get('amount')) || 0);
    const entry = { id: `l_${Date.now()}`, date: TODAY_ISO, kind, gross: amt, net: kind === 'Payout' ? amt : -amt, note: fd.get('note') || '' };
    if (!acc.ledger) acc.ledger = [];
    acc.ledger.unshift(entry);
    try {
      saveLocalSnapshot(state);
      await insertLedgerEntry(currentUser, acc.id, entry);
      closeModal(); render();
      toast(`${kind} saved`);
    } catch (err) { toast(err.message); }
  };
}

function openFeedbackModal() {
  let shotBlob = null;
  let shotExt = 'webp';
  const curSection = ui.activeTab.charAt(0).toUpperCase() + ui.activeTab.slice(1);
  const deviceInfo = `${navigator.userAgent.slice(0, 120)} | ${window.innerWidth}x${window.innerHeight} | standalone:${window.matchMedia('(display-mode: standalone)').matches}`;

  openModal(`
    <div class="modal-sheet stack" style="max-width:500px;">
      <div class="between">
        <div>
          <strong style="font-size:16px;">Report a Bug or Idea</strong>
          <div class="muted" style="font-size:12px;">Share issues, improvements, or feature requests.</div>
        </div>
        <button type="button" class="icon-btn" data-close-modal>×</button>
      </div>
      <form id="feedbackForm" class="stack" style="gap:12px;">
        <div class="grid-2">
          <div class="field"><label>Type</label>
            <select name="category">
              <option>Bug / Issue</option>
              <option>Feature Request</option>
              <option>Improvement</option>
              <option>Other</option>
            </select>
          </div>
          <div class="field"><label>Section</label>
            <select name="pageSection">
              ${['Calendar', 'Journal', 'Accounts', 'Settings', 'Login', 'General'].map((s) => `<option ${s === curSection ? 'selected' : ''}>${s}</option>`).join('')}
            </select>
          </div>
        </div>
        <div class="field"><label>Short Title</label><input name="title" required placeholder="e.g. Calendar event time off / Add CSV import" /></div>
        <div class="field"><label>Details</label><textarea name="details" rows="4" required placeholder="What happened, or what would you like improved?"></textarea></div>
        <div class="field">
          <label>Optional Screenshot (auto-compressed WebP)</label>
          <label class="upload-zone" style="padding:14px;">
            <input id="fbShotInput" type="file" accept="image/*" class="hidden" />
            <div id="fbShotPrev"><span class="muted" style="font-size:12px;">Tap to attach screenshot (optional)</span></div>
          </label>
        </div>
        <div class="muted" style="font-size:11px;">Device info is attached automatically to help debug mobile issues.</div>
        <div class="row" style="justify-content:flex-end;">
          <button type="button" class="btn" data-close-modal>Cancel</button>
          <button type="submit" id="fbSubmitBtn" class="btn btn-primary">Submit Report</button>
        </div>
      </form>
    </div>
  `);

  document.getElementById('fbShotInput').onchange = async (e) => {
    const f = e.target.files?.[0]; if (!f) return;
    try {
      const c = await compressChartToWebP(f);
      shotBlob = c.blob; shotExt = c.ext;
      document.getElementById('fbShotPrev').innerHTML = `<img src="${c.dataUrl}" alt="Screenshot" style="max-height:120px;border-radius:8px;" /><div class="muted" style="font-size:11px;margin-top:4px;">${c.sizeKb} KB WebP ready</div>`;
    } catch (err) { toast(err.message); }
  };

  document.getElementById('feedbackForm').onsubmit = async (e) => {
    e.preventDefault();
    const btn = document.getElementById('fbSubmitBtn');
    btn.disabled = true; btn.textContent = 'Sending...';
    const fd = new FormData(e.target);
    try {
      const saved = await submitFeedbackReport(currentUser, {
        id: `fb_${Date.now()}`,
        category: fd.get('category'),
        pageSection: fd.get('pageSection'),
        title: String(fd.get('title') || '').trim(),
        details: String(fd.get('details') || '').trim(),
        deviceInfo,
        screenshotBlob: shotBlob,
        screenshotExt: shotExt
      });
      myFeedback.unshift(saved);
      closeModal();
      if (ui.activeTab === 'settings') render();
      toast('Thanks! Report submitted.');
    } catch (err) {
      btn.disabled = false; btn.textContent = 'Submit Report';
      toast(err.message || 'Could not submit report');
    }
  };
}

// =============================================================================
// BOOT (Global nav + PWA service worker + Auth check)
// =============================================================================
document.querySelectorAll('.nav-btn').forEach((b) => { b.onclick = () => { ui.activeTab = b.dataset.tab; render(); window.scrollTo({ top: 0, behavior: 'smooth' }); }; });
document.getElementById('topFeedbackBtn').onclick = () => openFeedbackModal();
document.getElementById('notifBellBtn').onclick = () => openNotificationsModal();
document.getElementById('topAddAccountBtn').onclick = () => openAddAccountModal();

window.addEventListener('beforeinstallprompt', (e) => {
  e.preventDefault();
  deferredInstallPrompt = e;
  if (ui.activeTab === 'settings') render();
});

function showUpdateBanner(worker) {
  waitingWorker = worker;
  const banner = document.getElementById('updateBanner');
  if (banner) banner.classList.remove('hidden');
  if (ui.activeTab === 'settings') render();
}

function applyAppUpdate() {
  if (!waitingWorker) { window.location.reload(); return; }
  const btn = document.getElementById('updateNowBtn');
  if (btn) { btn.disabled = true; btn.textContent = 'Updating...'; }
  waitingWorker.postMessage({ type: 'SKIP_WAITING' });
}

document.getElementById('updateNowBtn').onclick = () => applyAppUpdate();
document.getElementById('updateDismissBtn').onclick = () => {
  document.getElementById('updateBanner').classList.add('hidden');
};

if ('serviceWorker' in navigator) {
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (swRefreshing) return;
    swRefreshing = true;
    window.location.reload();
  });

  navigator.serviceWorker.register('./sw.js', { updateViaCache: 'none' }).then((reg) => {
    swRegistration = reg;

    if (reg.waiting && navigator.serviceWorker.controller) {
      showUpdateBanner(reg.waiting);
    }

    reg.addEventListener('updatefound', () => {
      const installing = reg.installing;
      if (!installing) return;
      installing.addEventListener('statechange', () => {
        if (installing.state === 'installed' && navigator.serviceWorker.controller) {
          showUpdateBanner(installing);
        }
      });
    });

    // Check for new versions whenever mobile user brings the app back to foreground
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') reg.update().catch(() => {});
    });

    // Periodic check every 30 minutes while kept open
    setInterval(() => { reg.update().catch(() => {}); }, 30 * 60 * 1000);
  }).catch(() => {});
}

(async function boot() {
  applyTheme();
  try {
    await initSupabaseClient();
    if (isCloudMode()) {
      onAuthChange(async (event, user) => {
        if (event === 'SIGNED_IN' && user && !currentUser) {
          currentUser = user;
          await enterApp();
        } else if (event === 'SIGNED_OUT') {
          currentUser = null;
          renderAuthGate();
        }
      });
      currentUser = await getSessionUser();
      if (!currentUser) { renderAuthGate(); return; }
      await enterApp();
    } else {
      renderAuthGate();
    }
  } catch (err) {
    toast(err.message || 'Initialization error');
    renderAuthGate();
  }
})();
