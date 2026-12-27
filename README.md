# PropTrack — Live Setup Guide ($0/month)

Zero-build web app (PWA) combining:
- **Economic Calendar** (weekly automatic sync in UTC → auto-converted to your timezone + Daily High-Impact Alert toggle)
- **Journal** (`Today` / `Trades` / `Notebook`, Manual notebook with WebP-compressed before/after charts, Structured trade details with `Win` / `Loss` / `Breakeven` / `In Trade (Open)` / `Cancelled`, explicit **Add Journal** button with no autosave)
- **Prop Firm Accounts Tracker** (**CFD** & **Futures**, Consistency Rule %, 30-day Inactivity Rule notifications, Edit Account & Rules, PropFirmMatch-inspired Firms Directory, Payouts & Costs ledger)
- **Theme** (**Light** / **Dark** / **System**) + **Login Screen** + **PWA Install**

---

## Project Structure

```text
proptrack/
├── index.html                        # App shell, Auth gate & PWA meta
├── styles.css                        # Light / Dark / System vanilla CSS
├── manifest.json                     # PWA install config
├── sw.js                             # Service worker (offline shell + fresh calendar)
├── icons/                            # 192px, 512px PNG & SVG app icons
├── data/calendar.json                # Auto-updated weekly UTC calendar snapshot
├── js/
│   ├── config.js                     # Paste your Supabase URL & Anon Key here
│   ├── firms.js                      # 20 CFD & Futures firm presets + timezones
│   ├── imageUtils.js                 # Browser-side WebP chart compression
│   ├── store.js                      # Supabase Auth/DB/Storage + local preview fallback
│   └── app.js                        # Main app UI & interactions
├── supabase/schema.sql               # Postgres tables, RLS policies & trade-charts bucket
├── scripts/fetch-calendar.mjs        # Weekly calendar sync script (Node 22, zero deps)
└── .github/workflows/weekly-calendar.yml  # Automatic Sunday cron job
```

---

## Step 1 — Free Supabase Setup (~5 minutes, no card)

1. Go to [supabase.com](https://supabase.com) and create a new free project.
2. Open **SQL Editor → New Query**, paste the full contents of [`supabase/schema.sql`](supabase/schema.sql), and click **Run**.
   - This creates: `user_settings`, `accounts`, `trades`, `ledger_entries`, `calendar_events` (all with Row-Level Security so each user only sees their own data) and a private `trade-charts` storage bucket.
3. Go to **Project Settings → API** and copy:
   - **Project URL**
   - **anon / publishable key**
4. Paste those two values into `js/config.js`:
   ```js
   export const SUPABASE_URL = 'https://YOUR-PROJECT.supabase.co';
   export const SUPABASE_ANON_KEY = 'YOUR-ANON-KEY';
   ```
   *(Never paste your `service_role` key into `js/config.js`!)*
5. Optional: In Supabase **Authentication → Providers**, enable **Google** sign-in if you want "Continue with Google".

---

## Step 2 — Push to GitHub (enables automatic weekly calendar sync)

1. Create a GitHub repository and push this `proptrack/` folder to it.
2. In your GitHub repo, go to **Settings → Secrets and variables → Actions** and add:
   - `SUPABASE_URL` — your Supabase Project URL
   - `SUPABASE_SERVICE_ROLE_KEY` — your Supabase `service_role` key *(kept private in GitHub Actions only)*
3. Open the **Actions** tab → **Weekly Economic Calendar Sync** → click **Run workflow** once to test.
   - After that, it automatically runs **every Sunday at 21:00 UTC** (Monday 02:30 IST), with a Wednesday backup check. If Forex Factory returns `HTTP 429`, it keeps the existing cache safely and tries the free FxTrusts USD fallback.

---

## Step 3 — Deploy Live on Cloudflare Pages (Free HTTPS URL)

1. Go to [dash.cloudflare.com](https://dash.cloudflare.com) → **Workers & Pages → Create → Pages → Connect to Git**.
2. Select your GitHub repository.
3. Build settings:
   - **Framework preset:** `None`
   - **Build command:** *(leave empty)*
   - **Output directory:** `/` *(root folder)*
4. Click **Deploy** — you immediately get a free HTTPS URL like `https://proptrack.pages.dev`.

---

## Step 4 — Install on Your Phone (PWA)

- **Android (Chrome):** Open your live URL → **Settings → Install App** (or Chrome menu → *Install app*).
- **iPhone (Safari):** Open your live URL → tap **Share** → **Add to Home Screen**.

---

## Local Testing (Before Adding Supabase Keys)

```bash
cd proptrack
python3 -m http.server 8080
```
Open `http://localhost:8080` and click **Continue in Local Preview** to test every screen immediately.
