// Zero-dependency Node 22 weekly economic calendar sync script.
// Fetches Forex Factory weekly JSON ONCE per run, normalizes timestamps to UTC,
// writes data/calendar.json (static fallback), and optionally upserts into Supabase.
//
// Usage:
//   node scripts/fetch-calendar.mjs
// Optional env vars (for direct Supabase sync in GitHub Actions):
//   SUPABASE_URL
//   SUPABASE_SERVICE_ROLE_KEY

import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';

const __dirname = dirname(fileURLToPath(import.meta.url));
const OUT_FILE = join(__dirname, '..', 'data', 'calendar.json');

const FF_URL = 'https://nfs.faireconomy.media/ff_calendar_thisweek.json';
const FALLBACK_URL = 'https://fxtrusts.com/api/v1/economic-calendar';

function makeId(parts) {
  return createHash('sha1').update(parts.join('|')).digest('hex').slice(0, 16);
}

function normalizeImpact(raw) {
  const s = String(raw || '').toLowerCase();
  if (s.includes('high')) return 'High';
  if (s.includes('med')) return 'Medium';
  if (s.includes('holiday')) return 'Holiday';
  return 'Low';
}

function normalizeFF(rows) {
  return rows
    .map((r) => {
      const dt = new Date(r.date);
      if (Number.isNaN(dt.getTime())) return null;
      const utc = dt.toISOString();
      const currency = String(r.country || 'USD').toUpperCase();
      const title = String(r.title || '').trim();
      if (!title) return null;
      return {
        id: makeId([utc, currency, title]),
        event_utc: utc,
        currency,
        impact: normalizeImpact(r.impact),
        title,
        actual: r.actual ? String(r.actual) : '—',
        forecast: r.forecast ? String(r.forecast) : '—',
        previous: r.previous ? String(r.previous) : '—',
        source: 'Forex Factory'
      };
    })
    .filter(Boolean);
}

function normalizeFxTrusts(payload) {
  const rows = Array.isArray(payload) ? payload : (payload.events || payload.data || []);
  return rows
    .map((r) => {
      const rawDate = r.event_utc || r.date || r.timestamp;
      const dt = new Date(rawDate);
      if (Number.isNaN(dt.getTime())) return null;
      const utc = dt.toISOString();
      const currency = String(r.currency || r.country || 'USD').toUpperCase();
      const title = String(r.title || r.event || r.name || '').trim();
      if (!title) return null;
      return {
        id: makeId([utc, currency, title]),
        event_utc: utc,
        currency,
        impact: normalizeImpact(r.impact || 'High'),
        title,
        actual: r.actual ? String(r.actual) : '—',
        forecast: r.forecast ? String(r.forecast) : '—',
        previous: r.previous ? String(r.previous) : '—',
        source: 'FxTrusts (FRED fallback)'
      };
    })
    .filter(Boolean);
}

async function fetchWithTimeout(url, timeoutMs = 15000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, {
      signal: controller.signal,
      headers: {
        'Accept': 'application/json',
        'User-Agent': 'PropTrack-WeeklyCalendar/1.0 (+https://github.com/proptrack)'
      }
    });
  } finally {
    clearTimeout(timer);
  }
}

async function loadExisting() {
  try {
    const raw = await readFile(OUT_FILE, 'utf8');
    return JSON.parse(raw);
  } catch {
    return { updated_at: null, source: 'none', events: [] };
  }
}

async function upsertSupabase(events) {
  const url = process.env.SUPABASE_URL;
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !serviceKey) {
    console.log('ℹ️  SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY not set — skipping DB upsert (saved local data/calendar.json only).');
    return;
  }
  const endpoint = `${url.replace(/\/$/, '')}/rest/v1/calendar_events?on_conflict=id`;
  const now = new Date().toISOString();
  const payload = events.map((e) => ({ ...e, updated_at: now }));
  const headers = {
    'Content-Type': 'application/json',
    'apikey': serviceKey,
    'Prefer': 'resolution=merge-duplicates,return=minimal'
  };
  if (!serviceKey.startsWith('sb_')) {
    headers['Authorization'] = `Bearer ${serviceKey}`;
  }
  const res = await fetch(endpoint, {
    method: 'POST',
    headers,
    body: JSON.stringify(payload)
  });
  if (!res.ok) {
    const text = await res.text();
    throw new Error(`Supabase upsert failed (${res.status}): ${text}`);
  }
  console.log(`✅ Upserted ${payload.length} calendar events into Supabase.`);
}

async function main() {
  let events = [];
  let source = '';

  try {
    console.log('Fetching weekly Forex Factory JSON feed...');
    const res = await fetchWithTimeout(FF_URL);
    if (res.status === 429) {
      console.warn('⚠️  Forex Factory returned HTTP 429 (rate limited). Keeping existing cache untouched and trying fallback.');
    } else if (!res.ok) {
      throw new Error(`HTTP ${res.status}`);
    } else {
      const json = await res.json();
      if (Array.isArray(json)) {
        events = normalizeFF(json);
        source = 'Forex Factory';
      }
    }
  } catch (err) {
    console.warn(`⚠️  Forex Factory fetch failed: ${err.message}`);
  }

  if (!events.length) {
    try {
      console.log('Trying free USD fallback feed (FxTrusts)...');
      const res = await fetchWithTimeout(FALLBACK_URL);
      if (res.ok) {
        const json = await res.json();
        events = normalizeFxTrusts(json);
        source = 'FxTrusts (FRED fallback)';
      } else {
        console.warn(`⚠️  Fallback returned HTTP ${res.status}`);
      }
    } catch (err) {
      console.warn(`⚠️  Fallback fetch failed: ${err.message}`);
    }
  }

  if (!events.length) {
    const existing = await loadExisting();
    console.warn(`⚠️  No new events fetched. Preserving existing cache (${existing.events.length} events).`);
    return;
  }

  events.sort((a, b) => a.event_utc.localeCompare(b.event_utc));
  const snapshot = {
    updated_at: new Date().toISOString(),
    source,
    events
  };

  await mkdir(dirname(OUT_FILE), { recursive: true });
  await writeFile(OUT_FILE, JSON.stringify(snapshot, null, 2) + '\n', 'utf8');
  console.log(`✅ Wrote ${events.length} UTC events to data/calendar.json (source: ${source}).`);

  await upsertSupabase(events);
}

main().catch((err) => {
  console.error('❌ Calendar sync error:', err);
  process.exit(1);
});
