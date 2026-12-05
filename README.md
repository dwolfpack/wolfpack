# Wolfpack

Stocks and ETFs in one place: a watchlist, your portfolio, analyst buy/sell ratings, and an AI assistant you can ask what to buy next. Same data in Chrome, on your desktop and on Android. True-black theme by default (Light and Auto in settings).

**What's inside**
- **Watchlist:** price, today's change, intraday sparkline, analyst rating tag, and a filter for All / Stocks / ETFs.
- **Portfolio:** enter shares and average cost per holding to see total value, today's P/L, all-time return, allocation, and your stocks vs ETFs split. Non-USD holdings (e.g. `.TA` in agorot) are converted to USD.
- **Detail sheet** (click any row): interactive chart (1D, 1W, 1M, 1Y, 5Y).
  - **Stocks:** analyst consensus (Strong buy to Sell), the buy/hold/sell split, price target range and upside, and key stats.
  - **ETFs:** expense ratio, category, assets, yield, YTD return and top holdings.
  - **Links:** a button to open the stock on Yahoo Finance. Ctrl/Cmd-click or middle-click a row to go straight there.
- **Import from screenshot:** on the Portfolio tab, choose, drop or paste (Ctrl+V) up to 4 screenshots of your broker's holdings page. Claude reads tickers, shares and average cost. You review and edit every row (unknown tickers and guesses are flagged) before anything is saved. Existing holdings are updated to the screenshot's numbers. In the extension, the button opens a full tab, because file pickers close popups. Pasting works in the popup too.
- **Ask:** chat with Claude about your actual holdings ("What should I buy next to diversify?", "Is NVDA too big a share of my portfolio?").

**How it works:** this one folder is both the Chrome extension (popup) and an installable web app (PWA) for desktop and Android. The list lives in your own free Supabase project, and every device reads and writes the same table with live updates.

```
Chrome extension ─┐
Desktop app (PWA) ├──> Supabase (watchlist table + login)   <- your list
Android app (PWA) ┘
Prices + ratings: extension -> Yahoo directly | web app -> Supabase "quotes" function -> Yahoo
Ask:              app -> Supabase "ask" function -> Claude API (your key stays on the server)
```

Without Supabase keys it still works, but only on the device you're using (local mode).

---

## 1. Create the Supabase project (about 5 minutes, free)

1. Go to https://supabase.com, sign up and click **New project**.
2. Open **SQL Editor > New query**, paste all of `supabase/schema.sql` and click **Run**.
   This creates the `watchlist` table (with portfolio columns), locks it so each user only sees their own rows, and turns on live updates.
   **Updating from v1?** Run it again. It only adds the new columns.
3. Open **Project Settings > API**. Copy the **Project URL** and the **anon public** key into `config.js`:
   ```js
   supabaseUrl: "https://xxxx.supabase.co",
   supabaseAnonKey: "eyJ...",
   ```
   (The anon key is meant to be public. Row Level Security keeps your data private.)
4. Optional: **Authentication > Sign In / Providers > Email**. Turn off "Confirm email" to sign up without clicking an email link.

## 2. Deploy the functions

Browsers can't call Yahoo directly, so the web app gets prices and ratings through a small Supabase function. The Ask tab uses a second function that calls Claude.

```bash
npm i -g supabase            # or: brew install supabase/tap/supabase
supabase login
supabase link --project-ref <your-project-ref>   # the "xxxx" in your URL
supabase functions deploy quotes

# Ask tab (optional): needs an Anthropic API key from https://console.anthropic.com
supabase secrets set ANTHROPIC_API_KEY=sk-ant-...
supabase functions deploy ask
supabase functions deploy import   # screenshot import, uses the same key
```

Run these from this folder (the one that contains `supabase/`). Only signed-in users can call `ask`, so nobody else can spend your API credits. Each question costs roughly a cent or two with the default model (`claude-sonnet-5-5`). To change it: `supabase secrets set ANTHROPIC_MODEL=...`.

Without the `ask` function, or when not signed in, the Ask tab offers **Open this question in Claude** instead. It copies your question plus your portfolio data and opens claude.ai.

## 3. Install the Chrome extension

1. Open `chrome://extensions` and turn on **Developer mode** (top right).
2. Click **Load unpacked** and select this folder.
3. Pin Wolfpack from the puzzle-piece menu, then click it and sign in.

To publish it later: zip the folder and upload it to the Chrome Web Store developer dashboard (one-time $5 fee).

## 4. Host the web app and install it on desktop and Android

The app needs an HTTPS address. Any static host works. These two are the quickest:

- **Netlify Drop:** go to https://app.netlify.com/drop and drag this folder onto the page. You get an `https://….netlify.app` link.
- **GitHub Pages:** push the folder to a repo, then **Settings > Pages > Deploy from branch**.

Then:
- **Desktop (Windows/Mac):** open the link in Chrome or Edge, then click the install icon in the address bar (or menu > *Cast, save and share > Install page as app*). It opens in its own window and appears in Start/Launchpad.
- **Android:** open the link in Chrome, then tap menu > **Add to home screen > Install**. It runs full-screen like a normal app.

Sign in with the same email on each device. Add a stock on one and it appears on the others within a second.

Want a real Play Store app later? Wrap the same hosted URL as a Trusted Web Activity with https://www.pwabuilder.com. No code changes needed.

---

## Updating (GitHub)

The code lives at **github.com/dwolfpack/wolfpack**, and the web app is published from it at **https://dwolfpack.github.io/wolfpack/**.

- **Extension:** clone the repo once with GitHub Desktop and load that folder in `chrome://extensions` (Load unpacked). When a new version is out, the popup shows a banner. In GitHub Desktop, click **Fetch origin**, then **Pull**, then click the reload icon on Wolfpack in `chrome://extensions` (the banner's button opens that page). Always load the same folder, or Chrome treats it as a new extension.
- **Desktop and Android app:** updates itself. After a release it downloads the new files in the background and shows **Reload**.
- **Releasing a new version** (for whoever edits the code): `node scripts/release.mjs 1.3.0 "What changed"`. It bumps the version everywhere, commits, tags and pushes.

## Using it

- **Add:** type a ticker (`AAPL`, `VOO`) or a name (`nvidia`, `vanguard`) and press Enter or pick a suggestion. Israeli stocks use `.TA` (`NICE.TA`), crypto `BTC-USD`, indices `^GSPC`.
- **Portfolio:** on the Portfolio tab, add a ticker and enter shares and average cost, or open any watchlist item and fill in "Your position".
- **Details:** click a row (or press Enter on it). **Yahoo Finance:** the button in the details, or Ctrl/Cmd-click a row.
- **Remove:** the Remove button in the details, or Delete/Backspace on a focused row. You can undo for 5 seconds.
- **Filter and sort:** All / Stocks / ETFs. Sort by my order, A to Z, top movers, or value.
- **Theme:** the account menu (top right) has Black, Light or Auto.
- Prices refresh every 60 seconds while the app is open (`refreshSeconds` in `config.js`).

## Files

| File | What it is |
|---|---|
| `index.html`, `styles.css`, `app.js` | The app, shared by the extension and the web app |
| `theme.js` | Applies Black/Light/Auto before the first paint (no flash) |
| `config.js` | Your Supabase URL and key |
| `manifest.json` | Chrome extension manifest (MV3) |
| `manifest.webmanifest`, `sw.js` | Installable app manifest and offline cache |
| `vendor/supabase.js` | Supabase client, bundled because MV3 forbids remote code |
| `fonts/`, `icons/` | Manrope font and app icons |
| `supabase/schema.sql` | Database table, security rules and realtime |
| `supabase/functions/quotes/` | Prices, search, charts, analyst ratings and ETF data for the web app |
| `supabase/functions/ask/` | The Ask assistant (Claude API, signed-in users only) |

## Best practices this follows

- **Manifest V3** with all code bundled locally and a strict CSP (no remote scripts).
- **One codebase** for all three surfaces, so there's nothing to keep in sync by hand.
- **Not `chrome.storage.sync`:** it only syncs between Chrome browsers, and Chrome on Android has no extensions. A small backend is the only way to reach the phone.
- **Row Level Security** on the table, so the public anon key can't read anyone else's list.
- **Offline-friendly:** the last list is cached on each device and shown instantly, then refreshed from the cloud.
- **Optimistic updates with undo**, realtime sync, and a dark mode that follows the system.

## Notes

- Prices come from Yahoo Finance's public endpoints. They're unofficial and free, and Yahoo can change or rate-limit them. If prices stop loading, the list and links keep working.
- Yahoo quotes can be delayed (often 15 minutes for non-US exchanges).
- Analyst ratings and price targets are Wall Street opinions collected by Yahoo, and they're often wrong. The Ask assistant is a research aid, not a licensed advisor. Treat both as a starting point.
- Ratings are cached for 12 hours per device to keep requests low.
