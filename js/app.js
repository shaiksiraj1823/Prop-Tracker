import {
  initSupabaseClient,
  isCloudMode,
  getSessionUser,
  signInEmail,
  signUpEmail,
  signInGoogle,
  signOut,
  loadAllData,
  saveLocalSnapshot,
  clearLocalSnapshot,
  saveSettings,
  upsertAccount,
  upsertTrade,
  insertLedgerEntry,
  uploadChartBlob,
  loadCalendarEvents
} from './store.js';
import { isSupabaseConfigured } from './config.js';
import { FIRM_DIRECTORY, TIMEZONES, createSeedData } from './firms.js';
import { compressChartToWebP } from './imageUtils.js';

const TODAY_ISO = new Date().toISOString().slice(0, 10);

let currentUser = null;
let deferredInstallPrompt = null;
let calendarFeed = { updated_at: null, source: 'Loading...', events: [] };

const ui = {
  activeTab: 'calendar',
  calendarSelectedDate: TODAY_ISO,
  calendarCurrency: 'All',
  calendarImpact: 'All',
  journalSubTab: 'today',
  journalTradesSubTab: 'overview',
  journalAccountFilter: 'All',
  journalStatusFilter: 'All',
  accountsSubTab: 'portfolio',
  accountsAssetFilter: 'All',
  directoryFilter: 'All',
  directorySearch: '',
  authMode: 'signin' // signin | signup
};

let state = createSeedData(TODAY_ISO);
let addAccDraft = { step: 1, type: 'Futures', firmId: 'topstep', editingId: null };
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

// =============================================================================
// AUTH / LOGIN SCREEN
// =============================================================================
function renderAuthGate() {
  const gate = document.getElementById('authGate');
  const shell = document.getElementById('appShell');
  shell.classList.add('hidden');
  gate.classList.remove('hidden');

  const configured = isSupabaseConfigured();
  const isSignup = ui.authMode === 'signup';

  gate.innerHTML = `
    <div class="auth-card">
      <div class="auth-brand">
        <span class="brand-mark">P</span>
        <div>
          <div class="brand-name" style="font-size:18px;">PropTrack</div>
          <div class="muted" style="font-size:12px;">Calendar · Journal · Prop Accounts</div>
        </div>
      </div>
      <h1>${isSignup ? 'Create your account' : 'Welcome back'}</h1>
      <p>${configured ? 'Sign in to sync your trades, chart screenshots, and prop accounts across devices.' : 'Supabase keys are not added yet — test in Local Preview mode or paste your keys in js/config.js.'}</p>

      ${configured ? `
        <form id="authForm" class="stack" style="margin-top:18px;gap:12px;">
          <div class="field"><label>Email</label><input id="authEmail" type="email" required placeholder="trader@example.com" /></div>
          <div class="field"><label>Password</label><input id="authPassword" type="password" required minlength="6" placeholder="••••••••" /></div>
          <button type="submit" class="btn btn-primary btn-full">${isSignup ? 'Create Account' : 'Sign In'}</button>
        </form>
        <div class="divider"></div>
        <button id="googleSignInBtn" type="button" class="btn btn-full" style="font-size:13px;">Continue with Google</button>
        <div style="text-align:center;margin-top:14px;font-size:12px;" class="muted">
          ${isSignup ? 'Already have an account?' : "Don't have an account?"}
          <button id="toggleAuthModeBtn" type="button" style="border:0;background:none;color:var(--accent-text);font-weight:700;cursor:pointer;">${isSignup ? 'Sign in' : 'Sign up'}</button>
        </div>
      ` : `
        <div class="alert alert-info" style="margin-top:16px;">
          <span>Add <strong>SUPABASE_URL</strong> &amp; <strong>SUPABASE_ANON_KEY</strong> in <code>js/config.js</code> when ready to go live.</span>
        </div>
        <button id="enterLocalBtn" type="button" class="btn btn-primary btn-full" style="margin-top:14px;">Continue in Local Preview</button>
      `}
    </div>
  `;

  if (configured) {
    document.getElementById('toggleAuthModeBtn').onclick = () => { ui.authMode = isSignup ? 'signin' : 'signup'; renderAuthGate(); };
    document.getElementById('googleSignInBtn').onclick = async () => {
      try { await signInGoogle(); } catch (err) { toast(err.message); }
    };
    document.getElementById('authForm').onsubmit = async (e) => {
      e.preventDefault();
      const email = document.getElementById('authEmail').value.trim();
      const pass = document.getElementById('authPassword').value;
      try {
        currentUser = isSignup ? await signUpEmail(email, pass) : await signInEmail(email, pass);
        toast(isSignup ? 'Account created! Check email if confirmation is enabled.' : 'Signed in');
        await enterApp();
      } catch (err) {
        toast(err.message || 'Authentication failed');
      }
    };
  } else {
    document.getElementById('enterLocalBtn').onclick = async () => { await enterApp(); };
  }
}

async function enterApp() {
  document.getElementById('authGate').classList.add('hidden');
  document.getElementById('appShell').classList.remove('hidden');
  const badge = document.getElementById('modeBadge');
  if (isCloudMode() && currentUser) { badge.textContent = 'Cloud Sync'; badge.classList.add('cloud'); }
  else { badge.textContent = 'Local'; badge.classList.remove('cloud'); }

  const [loaded, cal] = await Promise.all([loadAllData(currentUser, TODAY_ISO), loadCalendarEvents()]);
  state = loaded;
  calendarFeed = cal;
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
    <div class="narrow stack">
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
  const todayTrades = trades.filter((t) => t.date === TODAY_ISO);
  const w = todayTrades.filter((t) => t.outcome === 'Win').length;
  const l = todayTrades.filter((t) => t.outcome === 'Loss').length;
  const o = todayTrades.filter((t) => t.outcome === 'Open').length;
  const firmsToday = [...new Set(todayTrades.map((t) => getAccount(t.accountId)?.firmName).filter(Boolean))];

  const [yr, mo] = TODAY_ISO.split('-').map(Number);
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

  const blanks = Array.from({ length: firstDow }, () => `<div class="cal-cell blank"></div>`);
  const cells = Array.from({ length: daysInMonth }, (_, i) => {
    const num = i + 1;
    const dStr = `${yr}-${String(mo).padStart(2, '0')}-${String(num).padStart(2, '0')}`;
    const info = byDay[dStr];
    const cls = !info ? '' : info.pnl > 0 ? 'win' : info.pnl < 0 ? 'loss' : 'open';
    const tags = info ? Object.entries(info.firms).slice(0, 3).map(([sh, c]) => `<span class="firm-tag" style="background:${c}">${esc(sh)}</span>`).join('') : '';
    return `<button type="button" class="cal-cell ${cls}" data-day-open="${dStr}">
      <div class="between" style="width:100%;"><span class="num" style="font-size:11px;font-weight:700;">${num}</span>${info ? `<span class="muted num" style="font-size:10px;font-weight:700;">${info.count}</span>` : ''}</div>
      ${info ? `<div><div class="num ${info.pnl > 0 ? 'pos' : info.pnl < 0 ? 'neg' : ''}" style="font-size:10px;font-weight:700;">${info.pnl !== 0 ? fmtUsd(info.pnl, true) : `${info.o} open`}</div><div class="muted num" style="font-size:9px;">${info.w}W·${info.l}L${info.o ? `·${info.o}O` : ''}</div><div class="row" style="gap:2px;margin-top:2px;">${tags}</div></div>` : ''}
    </button>`;
  });

  return `
    <div class="card between">
      <div>
        <div class="kpi-label">Today (${TODAY_ISO})</div>
        <div style="font-size:16px;font-weight:700;margin-top:2px;">${todayTrades.length ? `${w}W · ${l}L${o ? ` · ${o} In Trade` : ''}` : 'No activity'}</div>
        ${firmsToday.length ? `<div class="muted" style="font-size:12px;">Firms: ${esc(firmsToday.join(', '))}</div>` : ''}
      </div>
      <div style="text-align:right;"><div class="kpi-label">Trades</div><div class="kpi-val num">${todayTrades.length}</div></div>
    </div>

    <div class="card stack">
      <div>
        <div style="font-weight:700;font-size:14px;">Results Calendar — ${monthLabel}</div>
        <div class="muted" style="font-size:12px;">Tap any day to see trades, Win/Loss/In-Trade count, and which prop firm was traded.</div>
      </div>
      <div class="cal-grid">
        ${['Su', 'Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa'].map((d) => `<div class="cal-head">${d}</div>`).join('')}
        ${blanks.concat(cells).join('')}
      </div>
    </div>
  `;
}

function renderJournalTrades(trades) {
  const closed = trades.filter((t) => ['Win', 'Loss', 'Breakeven'].includes(t.outcome));
  const gp = closed.filter((t) => t.pnl > 0).reduce((s, t) => s + t.pnl, 0);
  const gl = Math.abs(closed.filter((t) => t.pnl < 0).reduce((s, t) => s + t.pnl, 0));
  const net = gp - gl;
  const openN = trades.filter((t) => t.outcome === 'Open').length;

  return `
    <div class="stack">
      <div class="pill-row">
        ${['All', 'Win', 'Loss', 'Breakeven', 'Open', 'Cancelled'].map((st) => `<button type="button" class="pill ${ui.journalStatusFilter === st ? 'active' : ''}" data-j-st="${st}">${st === 'Open' ? 'In Trade (Open)' : st}</button>`).join('')}
      </div>

      <div class="card stack">
        <div style="font-size:12px;font-weight:700;" class="muted">Account Overview · ${closed.length} closed · ${openN} open</div>
        <div class="grid-3">
          <div style="background:var(--bg);border:1px solid var(--border);border-radius:12px;padding:12px;"><div class="kpi-label">NET P&amp;L</div><div class="kpi-val num ${net < 0 ? 'neg' : ''}">${fmtUsd(net, true)}</div></div>
          <div style="background:var(--bg);border:1px solid var(--border);border-radius:12px;padding:12px;"><div class="kpi-label">GROSS PROFIT</div><div class="kpi-val num pos">${fmtUsd(gp)}</div></div>
          <div style="background:var(--bg);border:1px solid var(--border);border-radius:12px;padding:12px;"><div class="kpi-label">GROSS LOSS</div><div class="kpi-val num neg">${fmtUsd(gl)}</div></div>
        </div>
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
            <div class="num" style="text-align:right;"><strong class="${t.pnl > 0 ? 'pos' : t.pnl < 0 ? 'neg' : ''}">${t.outcome === 'Open' ? 'Open' : fmtUsd(t.pnl, true)}</strong><div class="muted" style="font-size:11px;">${t.date}</div></div>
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
        <strong class="num ${t.pnl > 0 ? 'pos' : t.pnl < 0 ? 'neg' : ''}">${t.outcome === 'Open' ? '—' : fmtUsd(t.pnl, true)}</strong>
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
        <div class="seg">
          ${[['portfolio', 'My Accounts'], ['directory', 'Firms Directory'], ['payouts', 'Payouts & Costs']].map(([id, lbl]) => `<button type="button" class="${sub === id ? 'active' : ''}" data-acc-sub="${id}">${lbl}</button>`).join('')}
        </div>
        ${sub === 'portfolio' ? `<div class="seg seg-soft">${['All', 'CFD', 'Futures'].map((t) => `<button type="button" class="${ui.accountsAssetFilter === t ? 'active' : ''}" data-acc-type="${t}">${t}</button>`).join('')}</div>` : ''}
      </div>

      ${sub === 'portfolio' ? renderAccountsPortfolio() : sub === 'directory' ? renderDirectory() : renderPayouts()}
    </div>
  `;
}

function renderAccountsPortfolio() {
  const list = ui.accountsAssetFilter === 'All' ? state.accounts : state.accounts.filter((a) => a.type === ui.accountsAssetFilter);
  const fundedCap = list.filter((a) => a.status === 'Active' && a.phase === 'Funded').reduce((s, a) => s + a.size, 0);
  const evalCap = list.filter((a) => a.status === 'Active' && a.phase !== 'Funded').reduce((s, a) => s + a.size, 0);
  const inactiveN = list.filter((a) => getAccountMetrics(a).isInactiveBreachRisk).length;
  const tot = list.reduce((s, a) => { const m = getAccountMetrics(a); s.p += m.totalPayouts; s.f += m.totalFees; return s; }, { p: 0, f: 0 });

  return `
    ${inactiveN > 0 && state.settings.inactivityNotif ? `<div class="alert"><strong class="neg">${inactiveN} account${inactiveN > 1 ? 's' : ''} hit the 30-day inactivity rule — place a trade to avoid breach.</strong><button type="button" class="btn btn-sm btn-danger" id="openAlertsInline">View alerts</button></div>` : ''}
    <div class="grid-4">
      <div class="card"><div class="kpi-label">Funded Capital</div><div class="kpi-val num">${fmtUsd(fundedCap)}</div></div>
      <div class="card"><div class="kpi-label">Eval / Challenge</div><div class="kpi-val num">${fmtUsd(evalCap)}</div></div>
      <div class="card"><div class="kpi-label">Net Cash (Real $)</div><div class="kpi-val num ${(tot.p - tot.f) >= 0 ? 'pos' : 'neg'}">${fmtUsd(tot.p - tot.f, true)}</div></div>
      <div class="card"><div class="kpi-label">Inactivity Alerts</div><div class="kpi-val num ${inactiveN ? 'neg' : 'pos'}">${inactiveN}</div></div>
    </div>

    ${list.length === 0 ? `<div class="empty">No accounts tracked yet. Tap <strong>+ Add Account</strong> or pick a firm from <strong>Firms Directory</strong>.</div>` : `
      <div class="grid-2 md-stack">
        ${list.map((acc) => {
          const m = getAccountMetrics(acc);
          return `<div class="card clickable stack ${m.isInactiveBreachRisk ? 'danger-outline' : ''}" style="gap:12px;" data-open-acc="${acc.id}">
            <div class="between" style="align-items:flex-start;">
              <div class="row" style="flex-wrap:nowrap;">
                <div class="avatar" style="background:${acc.color}">${esc(acc.short)}</div>
                <div>
                  <div class="row" style="gap:6px;"><strong>${esc(acc.firmName)}</strong><span class="badge ${acc.type === 'Futures' ? 'badge-fut' : 'badge-cfd'}">${acc.type}</span></div>
                  <div class="muted" style="font-size:12px;">${esc(acc.nickname)} · ${esc(acc.platform)}</div>
                </div>
              </div>
              <div style="text-align:right;display:flex;flex-direction:column;gap:4px;align-items:flex-end;">
                <span class="badge">${esc(acc.phase)}</span>
                <span class="badge ${m.healthCls}">${m.health}</span>
              </div>
            </div>
            <div class="between" style="border-top:1px solid var(--border);border-bottom:1px solid var(--border);padding:10px 0;">
              <div><div class="kpi-label">Balance</div><strong class="num" style="font-size:17px;">${fmtUsd(acc.balance)}</strong></div>
              <div style="text-align:right;"><div class="kpi-label">P&amp;L</div><strong class="num ${m.profit >= 0 ? 'pos' : 'neg'}">${fmtUsd(m.profit, true)} (${m.profitPct >= 0 ? '+' : ''}${m.profitPct.toFixed(1)}%)</strong></div>
            </div>
            <div>
              <div class="between" style="font-size:12px;margin-bottom:5px;"><span class="muted">${esc(acc.ddMode)} DD ${m.ddLocked ? '(Locked)' : ''}</span><strong class="num">${fmtUsd(m.ddRemaining)} left</strong></div>
              <div class="bar"><div class="${m.ddUsedPct > 75 ? 'danger' : m.ddUsedPct > 45 ? 'warn' : ''}" style="width:${m.ddUsedPct}%;"></div></div>
            </div>
            <div class="row" style="font-size:11px;">
              ${acc.consistencyPct > 0 ? `<span class="badge ${m.consistencyViolated ? 'badge-caution' : ''}">Cons ${m.currentConsistency.toFixed(0)}% / ${acc.consistencyPct}%</span>` : ''}
              <span class="badge ${m.isInactiveBreachRisk ? 'badge-risk' : ''}">Last trade: ${m.daysInactive}d / ${acc.inactivityDays || 30}d</span>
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
  if (!rows.length) return `<tr><td colspan="7" style="text-align:center;padding:24px;" class="muted">No firms match.</td></tr>`;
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
        <input id="dirSearchInput" value="${esc(ui.directorySearch)}" placeholder="Search firm or platform..." style="max-width:300px;border-radius:999px;" />
        <div class="seg seg-soft">${['All', 'CFD', 'Futures'].map((t) => `<button type="button" class="${ui.directoryFilter === t ? 'active' : ''}" data-dir-type="${t}">${t}</button>`).join('')}</div>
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

// =============================================================================
// 4. SETTINGS (Theme, Timezone, Notifications, PWA Install, Backup, Logout)
// =============================================================================
function renderSettings() {
  const curTheme = state.settings.theme || 'system';
  return `
    <div class="narrow stack">
      <div class="page-head">
        <div class="page-title-row">
          <div class="page-icon"><svg width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09a1.65 1.65 0 0 0-1-1.51 1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09a1.65 1.65 0 0 0 1.51-1 1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33h.01a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51h.01a1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82v.01a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1Z"/></svg></div>
          <div><h1>Settings</h1><p>Theme, timezone, alerts &amp; app install</p></div>
        </div>
      </div>

      <div class="card between">
        <div><strong>Theme</strong><div class="muted" style="font-size:12px;">Light, Dark, or follow system automatically</div></div>
        <div class="seg">
          ${[['light', 'Light'], ['dark', 'Dark'], ['system', 'System']].map(([id, lbl]) => `<button type="button" class="${curTheme === id ? 'active' : ''}" data-set-theme="${id}">${lbl}</button>`).join('')}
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
          <strong>Account &amp; Storage</strong>
          <div class="muted" style="font-size:12px;">${currentUser ? `Signed in as ${esc(currentUser.email)}` : 'Running in Local Preview mode (add keys in js/config.js for cloud sync).'}</div>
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
    document.querySelectorAll('[data-day-open]').forEach((b) => { b.onclick = () => openDayModal(b.dataset.dayOpen); });
    document.querySelectorAll('[data-edit-trade]').forEach((b) => { b.onclick = () => openEditTrade(b.dataset.editTrade); });
  } else if (ui.activeTab === 'accounts') {
    document.getElementById('accAddBtn').onclick = () => openAddAccountModal();
    document.querySelectorAll('[data-acc-sub]').forEach((b) => { b.onclick = () => { ui.accountsSubTab = b.dataset.accSub; render(); }; });
    document.querySelectorAll('[data-acc-type]').forEach((b) => { b.onclick = () => { ui.accountsAssetFilter = b.dataset.accType; render(); }; });
    document.querySelectorAll('[data-open-acc]').forEach((b) => { b.onclick = () => openAccountDetailModal(b.dataset.openAcc); });
    const ia = document.getElementById('openAlertsInline'); if (ia) ia.onclick = () => openNotificationsModal();
    const di = document.getElementById('dirSearchInput');
    if (di) di.oninput = (e) => { ui.directorySearch = e.target.value; document.getElementById('dirTbody').innerHTML = buildDirectoryRows(); bindDirectoryButtons(); };
    document.querySelectorAll('[data-dir-type]').forEach((b) => { b.onclick = () => { ui.directoryFilter = b.dataset.dirType; render(); }; });
    bindDirectoryButtons();
    const al = document.getElementById('addLedgerBtn'); if (al) al.onclick = () => openLedgerModal();
  } else {
    document.querySelectorAll('[data-set-theme]').forEach((b) => {
      b.onclick = async () => { state.settings.theme = b.dataset.setTheme; applyTheme(); await persistSettings(); render(); toast(`Theme: ${b.dataset.setTheme}`); };
    });
    document.getElementById('tzSelect').onchange = async (e) => { state.settings.timezone = e.target.value; await persistSettings(); render(); toast('Timezone saved'); };
    document.getElementById('setHighToggle').onclick = async () => { state.settings.dailyHighImpactNotif = !state.settings.dailyHighImpactNotif; await persistSettings(); render(); toast('News alert updated'); };
    document.getElementById('setNotifTime').onchange = async (e) => { state.settings.dailyNotifTime = e.target.value; await persistSettings(); toast('Alert time saved'); };
    document.getElementById('setInactToggle').onclick = async () => { state.settings.inactivityNotif = !state.settings.inactivityNotif; await persistSettings(); render(); toast('Inactivity alert updated'); };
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
    document.getElementById('exportJsonBtn').onclick = () => {
      const blob = new Blob([JSON.stringify(state, null, 2)], { type: 'application/json' });
      const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = 'proptrack-backup.json'; a.click();
      toast('Backup exported');
    };
    const so = document.getElementById('signOutBtn');
    if (so) so.onclick = async () => { await signOut(); currentUser = null; renderAuthGate(); };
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
        return `<div class="card clickable between" style="padding:12px;" data-day-edit="${t.id}"><div><div class="row"><span class="badge ${outcomeBadge(t.outcome)}">${t.outcome === 'Open' ? 'In Trade' : t.outcome}</span><strong>${esc(t.symbol || t.title)}</strong></div><div class="muted" style="font-size:12px;">${acc ? `${esc(acc.firmName)} — ${esc(acc.nickname)}` : 'Unassigned'}</div></div><strong class="num ${t.pnl > 0 ? 'pos' : t.pnl < 0 ? 'neg' : ''}">${t.outcome === 'Open' ? 'Open' : fmtUsd(t.pnl, true)}</strong></div>`;
      }).join('')}
      <button type="button" class="btn btn-primary btn-full" id="dayAddBtn">+ Add Journal for ${p.mon} ${p.day}</button>
    </div>
  `);
  document.getElementById('dayAddBtn').onclick = () => openLogTradeChoice('', dateStr);
  document.querySelectorAll('[data-day-edit]').forEach((el) => { el.onclick = () => openEditTrade(el.dataset.dayEdit); });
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
        <button type="button" class="btn" data-close-modal>Cancel</button>
        <button type="submit" class="btn btn-primary">${existing ? 'Update Journal' : 'Add Journal'}</button>
      </div>
    </form>
  `, true);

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
          <button type="button" class="btn" data-close-modal>Cancel</button>
          <button type="submit" class="btn btn-primary">${existing ? 'Update Trade' : 'Add Journal'}</button>
        </div>
      </form>
    </div>
  `);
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

function openAccountDetailModal(id) {
  const acc = getAccount(id); if (!acc) return;
  const m = getAccountMetrics(acc);
  const isF = acc.type === 'Futures';
  openModal(`
    <div class="modal-sheet modal-wide stack">
      <div class="between">
        <div class="row"><div class="avatar" style="background:${acc.color}">${esc(acc.short)}</div><div><strong style="font-size:16px;">${esc(acc.firmName)} — ${esc(acc.nickname)}</strong><div class="muted" style="font-size:12px;">${acc.type} · ${esc(acc.platform)} · ${fmtUsd(acc.size)}</div></div></div>
        <button type="button" class="icon-btn" data-close-modal>×</button>
      </div>
      ${m.isInactiveBreachRisk ? `<div class="alert"><span><strong>30-Day Inactivity Alert:</strong> Not traded for ${m.daysInactive} days (limit ${acc.inactivityDays || 30}d). Please place a trade.</span></div>` : ''}
      <div class="grid-3">
        <div class="card" style="padding:12px;"><div class="kpi-label">Balance</div><strong class="num">${fmtUsd(acc.balance)}</strong></div>
        <div class="card" style="padding:12px;"><div class="kpi-label">${esc(acc.ddMode)} DD</div><strong class="num">${fmtUsd(m.ddRemaining)} left</strong></div>
        <div class="card" style="padding:12px;"><div class="kpi-label">Consistency Rule</div><strong class="num">${acc.consistencyPct > 0 ? `${m.currentConsistency.toFixed(0)}% / ${acc.consistencyPct}%` : 'None'}</strong></div>
        <div class="card" style="padding:12px;"><div class="kpi-label">Inactivity</div><strong class="num ${m.isInactiveBreachRisk ? 'neg' : ''}">${m.daysInactive} / ${acc.inactivityDays || 30}d</strong></div>
        <div class="card" style="padding:12px;"><div class="kpi-label">Daily Loss Limit</div><strong class="num">${acc.dllUsd > 0 ? fmtUsd(m.dllRemaining) : 'None'}</strong></div>
        <div class="card" style="padding:12px;"><div class="kpi-label">${isF ? 'Max Contracts' : 'News Rule'}</div><strong>${esc(isF ? (acc.maxContracts || '—') : acc.newsRule)}</strong></div>
      </div>
      <div class="row">
        <button type="button" id="detAddTrade" class="btn btn-primary">+ Add Journal Trade</button>
        <button type="button" id="detEditAcc" class="btn">Edit Account &amp; Rules</button>
        <button type="button" id="detLedger" class="btn btn-soft">Record Payout / Fee</button>
      </div>
    </div>
  `);
  document.getElementById('detAddTrade').onclick = () => openLogTradeChoice(acc.id);
  document.getElementById('detEditAcc').onclick = () => openEditAccountModal(acc.id);
  document.getElementById('detLedger').onclick = () => openLedgerModal(acc.id);
}

function openAddAccountModal(preFirmId = null) {
  const f = preFirmId ? FIRM_DIRECTORY.find((x) => x.id === preFirmId) : null;
  addAccDraft = { step: preFirmId ? 2 : 1, type: f ? f.type : 'Futures', firmId: preFirmId || 'topstep', editingId: null };
  renderAddEditModal();
}

function openEditAccountModal(accId) {
  const acc = getAccount(accId); if (!acc) return;
  addAccDraft = { step: 2, type: acc.type, firmId: acc.firmId, editingId: accId };
  renderAddEditModal();
}

function renderAddEditModal() {
  const d = addAccDraft;
  const existing = d.editingId ? getAccount(d.editingId) : null;
  const firm = FIRM_DIRECTORY.find((f) => f.id === d.firmId) || FIRM_DIRECTORY[0];
  const isF = (existing ? existing.type : firm.type) === 'Futures';

  if (d.step === 1 && !existing) {
    const list = FIRM_DIRECTORY.filter((f) => f.type === d.type);
    openModal(`
      <div class="modal-sheet stack">
        <div class="between"><strong>Add Prop Firm Account (Step 1/2)</strong><button type="button" class="icon-btn" data-close-modal>×</button></div>
        <div class="grid-2">${['CFD', 'Futures'].map((t) => `<button type="button" class="btn ${d.type === t ? 'btn-primary' : ''}" data-pick-type="${t}">${t}</button>`).join('')}</div>
        <div class="grid-2" style="max-height:260px;overflow-y:auto;">
          ${list.map((f) => `<button type="button" class="card clickable row ${d.firmId === f.id ? 'danger-outline' : ''}" style="padding:10px;text-align:left;${d.firmId === f.id ? 'border-color:var(--accent-text);' : ''}" data-pick-firm="${f.id}"><div class="avatar" style="width:30px;height:30px;font-size:11px;background:${f.color}">${f.short}</div><div><div style="font-weight:700;font-size:12px;">${esc(f.name)}</div><div class="muted" style="font-size:11px;">${f.ddMode}</div></div></button>`).join('')}
        </div>
        <div class="row" style="justify-content:flex-end;"><button type="button" class="btn" data-close-modal>Cancel</button><button type="button" id="nextAccStep" class="btn btn-primary">Next: Rules →</button></div>
      </div>
    `);
    document.querySelectorAll('[data-pick-type]').forEach((b) => { b.onclick = () => { addAccDraft.type = b.dataset.pickType; addAccDraft.firmId = b.dataset.pickType === 'CFD' ? 'ftmo' : 'topstep'; renderAddEditModal(); }; });
    document.querySelectorAll('[data-pick-firm]').forEach((b) => { b.onclick = () => { addAccDraft.firmId = b.dataset.pickFirm; renderAddEditModal(); }; });
    document.getElementById('nextAccStep').onclick = () => { addAccDraft.step = 2; renderAddEditModal(); };
    return;
  }

  const v = existing || {
    nickname: `${firm.name} ${isF ? '50K Eval' : '100K'}`, size: firm.defaultSize, balance: firm.defaultSize,
    phase: isF ? 'Eval' : 'Phase 1', profitTargetUsd: isF ? firm.defaultTargetUsd : Math.round(firm.defaultSize * firm.defaultTarget / 100),
    maxDdUsd: isF ? firm.defaultMaxDdUsd : Math.round(firm.defaultSize * firm.defaultMaxDd / 100),
    dllUsd: isF ? firm.defaultDllUsd : Math.round(firm.defaultSize * firm.defaultDll / 100),
    ddMode: firm.ddMode, consistencyPct: firm.consistencyPct || 0, inactivityDays: firm.inactivityDays || 30,
    maxContracts: firm.maxContracts || '', flatByTime: firm.flatByTime || '', newsRule: firm.newsRule, weekendRule: firm.weekendRule, minDays: firm.minDays || 0
  };

  openModal(`
    <div class="modal-sheet modal-wide stack">
      <div class="between"><strong>${existing ? 'Edit' : 'Add'} ${esc(firm.name)} (${isF ? 'Futures' : 'CFD'})</strong><button type="button" class="icon-btn" data-close-modal>×</button></div>
      <form id="accRuleForm" class="stack" style="gap:12px;">
        <div class="grid-2">
          <div class="field"><label>Account Nickname</label><input name="nickname" required value="${esc(v.nickname)}" /></div>
          <div class="field"><label>Phase</label><select name="phase">${(isF ? ['Eval', 'Funded', 'Live'] : ['Phase 1', 'Phase 2', 'Funded']).map((p) => `<option ${v.phase === p ? 'selected' : ''}>${p}</option>`).join('')}</select></div>
          <div class="field"><label>Account Size ($)</label><input name="size" type="number" value="${v.size}" class="num" /></div>
          <div class="field"><label>Current Balance ($)</label><input name="balance" type="number" value="${v.balance}" class="num" /></div>
          <div class="field"><label>Profit Target ($)</label><input name="profitTargetUsd" type="number" value="${v.profitTargetUsd}" class="num" /></div>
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
          <button type="button" class="btn" data-close-modal>Cancel</button>
          <button type="submit" class="btn btn-primary">${existing ? 'Save Changes' : 'Add Account'}</button>
        </div>
      </form>
    </div>
  `);

  document.getElementById('accRuleForm').onsubmit = async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    const fields = {
      nickname: fd.get('nickname'), phase: fd.get('phase'), size: Number(fd.get('size')) || 50000, balance: Number(fd.get('balance')) || 50000,
      profitTargetUsd: Number(fd.get('profitTargetUsd')) || 0, maxDdUsd: Number(fd.get('maxDdUsd')) || 2000, dllUsd: Number(fd.get('dllUsd')) || 0,
      ddMode: fd.get('ddMode'), consistencyPct: Number(fd.get('consistencyPct')) || 0, inactivityDays: Number(fd.get('inactivityDays')) || 30,
      maxContracts: fd.get('maxContracts') || '', flatByTime: fd.get('flatByTime') || '', newsRule: fd.get('newsRule') || firm.newsRule, weekendRule: fd.get('weekendRule') || firm.weekendRule
    };
    const target = existing || {
      id: `acc_${Date.now()}`, firmId: firm.id, firmName: firm.name, short: firm.short, color: firm.color, type: firm.type,
      accountNumber: '', platform: firm.platforms[0], equity: fields.balance, highWaterMark: fields.balance, dayStartBalance: fields.balance,
      status: 'Active', dllMode: firm.dllMode, lockAtStarting: firm.type === 'Futures', tradingDays: 0, lastTradedDate: TODAY_ISO,
      profitSplit: firm.defaultSplit, payoutFreq: firm.payoutFreq, startedAt: TODAY_ISO, resets: 0, ledger: []
    };
    Object.assign(target, fields); target.equity = target.balance;
    if (!existing) { state.accounts.unshift(target); ui.activeTab = 'accounts'; ui.accountsSubTab = 'portfolio'; }
    try {
      saveLocalSnapshot(state);
      await upsertAccount(currentUser, target);
      closeModal(); render();
      toast(existing ? 'Account updated' : 'Account added');
    } catch (err) { toast(err.message); }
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

// =============================================================================
// BOOT (Global nav + PWA service worker + Auth check)
// =============================================================================
document.querySelectorAll('.nav-btn').forEach((b) => { b.onclick = () => { ui.activeTab = b.dataset.tab; render(); window.scrollTo({ top: 0, behavior: 'smooth' }); }; });
document.getElementById('notifBellBtn').onclick = () => openNotificationsModal();
document.getElementById('topAddAccountBtn').onclick = () => openAddAccountModal();

window.addEventListener('beforeinstallprompt', (e) => {
  e.preventDefault();
  deferredInstallPrompt = e;
  if (ui.activeTab === 'settings') render();
});

if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('./sw.js').catch(() => {});
}

(async function boot() {
  applyTheme();
  try {
    await initSupabaseClient();
    if (isCloudMode()) {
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
