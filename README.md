# Pitzer Investment Fund — Holdings Tracker & Research Platform

A research platform for the fund, built on free/free-tier data: track positions, research any
ticker in depth, discover competitors and adjacent stocks, watch insider activity, and read the
macro backdrop — alongside a shared, password-gated editing model for the fund's holdings.

## Pages
Navigation is grouped into four areas. Press `/` anywhere to jump to the ticker search. The bell
icon in the header counts alerts that need action; the gear icon opens Settings.

### Portfolio
- **Holdings** (`/`): the holdings table, totals, the largest positions, and a "Needs attention"
  feed.
- **Performance** (`#/performance`):
  - current holdings vs the benchmark over the past year, with beta, volatility, Sharpe ratio,
    information ratio and max drawdown;
  - return contribution by holding;
  - a correlation heatmap of the 12 largest holdings;
  - a time-weighted fund return built from nightly valuation snapshots plus the transaction ledger.
- **Allocation & policy** (`#/allocation`): sector weights vs the S&P 500, plus investment policy
  (IPS) checks:
  - position size, sector size, number of holdings and minimum cash;
  - share classes of the same company counted together (e.g. GOOG + GOOGL).
- **Transactions** (`#/transactions`): the ledger of buys, sells, dividends, deposits, withdrawals
  and fees.
  - Recording an entry updates holdings, average-cost basis, realized gains and cash.
  - Deleting an entry reverses it exactly.
- **Alerts** (`#/alerts`): everything that needs attention, plus a 45-day earnings calendar for
  holdings and the watchlist. Alerts cover:
  - price alerts that have triggered;
  - team price targets reached;
  - policy breaches;
  - earnings within 7 days;
  - insider open-market buys;
  - open votes.

### Research (`#/research/:symbol/:tab`)
Works for any ticker. Every tab has its own link.

- **Overview:** key stats and an analyst snapshot (upside to target, F-score, ROIC, beta,
  next earnings). Also the fund's position, the price chart, news and peers.
- **Financials:** five fiscal years of SEC data:
  - growth, margins, free cash flow, ROE/ROIC, net debt, share-count change and shareholder
    yield;
  - quarterly revenue and net income;
  - Piotroski F-score, Altman Z-score and Beneish M-score, each with an explanation. Scores
    that don't apply to financial companies are marked n/a.
- **Valuation:**
  - a peer comparison table with medians and premium/discount, where you can add tickers;
  - a DCF workbench prefilled from SEC filings, with a sensitivity grid and reverse DCF
    (the growth rate the market is pricing in). "Use as pitch target" carries the value into a
    new pitch.
- **Street:**
  - the analyst price-target range and upside;
  - the four-month rating trend;
  - consensus EPS and revenue with revision counts and 90-day drift;
  - earnings beats and misses;
  - the next earnings date;
  - recent upgrades and downgrades.
- **Risk:**
  - two-year performance against the benchmark and the company's sector ETF;
  - beta, volatility, max drawdown, Sharpe ratio and correlation;
  - the 50- and 200-day moving-average trend;
  - short interest.
- **Ownership:** top institutional holders and their quarterly changes, plus insider Form 4
  transactions.
- **Filings:** recent 10-K, 10-Q and 8-K filings, with optional AI briefs (below).
- **Thesis:** the team thesis with a price target and the price when it was set (so calls can be
  graded later), price alerts, and pitches for this ticker.

### Ideas
- **Discovery** (`#/screener`): peers of holdings that the fund doesn't own yet.
- **Watchlist** (`#/watchlist`): names being tracked.
- **Pitches** (`#/pitches`): a structured pitch template:
  - thesis, catalysts, risks and valuation;
  - bear, base and bull cases with price targets;
  - proposed position size;
  - a variant view (what the market expects and why we differ), and kill criteria (what would make us
    sell, with a state and a date).

  A pitch can't open for a vote until it has a thesis, base target, confidence and horizon (so it can be
  graded later), a pre-mortem and kill criteria; the draft page lists what's missing. When a buy or add is
  marked executed, its kill criteria, bear-case price and horizon date become exit tripwires, and the pitch page
  shows how the call is going against its target and horizon.

  The price when the pitch was made is recorded automatically. Each pitch moves through
  draft → investment committee vote → approved or rejected → executed. Signed-in members vote,
  and the threshold and quorum are set in Settings. Voting is blind: until you vote yourself you
  see only how many votes are in, not the split or anyone's comment. A no vote needs a short
  reason, and whoever closes the vote can leave a decision note that stays with the result.

- **Track record** (`#/track-record`): grades decided pitches against stated confidence. Besides hit rate and
  Brier score it shows plausible ranges (so 3 of 4 isn't read as 75%), whether miscalibration or
  poor discrimination drives the score, wins versus losses against the benchmark, approved versus
  rejected calls, and early versus recent accuracy. Marked provisional below 30 calls.

### Market
- **Macro** (`#/macro`) and **Insiders** (`#/insiders`).

### Settings (`#/settings`)
- Investment policy limits, vote threshold and quorum, the benchmark, and the cash balance.
- **Members (admins):** add a member (name, email, title), tick "Can trade" for portfolio managers
  and "Admin" for admins, and copy the one-time invite link (valid 7 days) to send them. The same
  button makes a password-reset link. Marking a member as alumni signs them out everywhere and keeps
  their votes on record. Admins also see an activity log of every change to the real fund.

## Benchmarks
The fund benchmark is set in **Settings** and drives performance, beta/relative charts and the
sector comparison. The picker offers about 70 presets in these groups:
- US large cap, total market, and mid/small cap
- style and factor (growth, value, momentum, quality, minimum volatility, dividend)
- global and international
- the 11 SPDR sector ETFs
- themes
- bonds
- multi-asset blends
- price-only indices

You can also enter any Yahoo ticker, or a custom blend like `SPY:60,AGG:40` (up to 6
components, rebalanced daily; weights are normalized to 100%).

The **Performance** page and each ticker's **Risk** tab have a "Compare with" picker for ad-hoc
comparisons that don't change the fund setting.

For the sector comparison:
- Blends use the sector weights of their equity part, scaled to 100%.
- Benchmarks with no sector data (bonds, single stocks, price indices) fall back to the S&P 500.

The preset catalogue lives in `lib/benchmarks.js`; adding one is a single line.

## Access model
- **Viewing:** members only. Every `/api` route answers 401 (`code: "signin"`) without a signed-in member, except the sign-in flow (`/api/auth/session|setup|login|logout|invite/:token|join/:token`); signed-out visitors see a "Members only" landing page and no live stream.
- **Members** (signed in with email + password): personal notes, the club chat, preferences
  (benchmark to compare with, theme, start page, followed tickers), pitches and votes, theses,
  watchlist, price alerts and paper trading.
- **AI access** ("Can use AI", set by an admin; admins always have it): AI filing briefs, news
  scoring, Ask PIF, the research agents page, red team and AI pitch drafts.
- **Portfolio managers** ("Can trade", set by an admin): positions, transactions, cash and
  dividends. Their changes show up live on everyone's open pages.
- **Admins:** members and invites, fund settings (policy limits, voting rules, official benchmark),
  paper seasons and the activity log.
- First run: Sign in → "Create the first admin", gated by `EDIT_PASSWORD`. Once an admin exists,
  `EDIT_PASSWORD` grants nothing.

## AI features (optional)
Set `OPENAI_API_KEY` to turn on every AI feature: filing briefs and 10-K change briefs (Research →
Filings), news scoring (Research news and the Alerts page), and the Today page recap. All use
`gpt-6-luna` by default; set `OPENAI_MODEL` to change it (or `OPENAI_RECAP_MODEL` for the recap only).
- Filing briefs extract Risk Factors and MD&A (or the whole text of an 8-K) and ask for a
  structured brief: bottom line, what changed, key risks, outlook, red flags, and questions to
  ask.
- Each brief is generated once per filing and cached for 30 days.
- Generating one requires AI access, so the API credit spend stays with the club.
- Each brief shows its estimated cost (from the API's token counts) next to the model name.

## Research agents (`#/agents`, members with AI access)
Design and evidence: `docs/feature-research/reports/PIF pro tools and AI agents.md`, section 8.
Code: `lib/agents/` (events, router, runs, tools, verification, budget, approval queue) and
`lib/agents/workflows/`.
- **How it runs:** every 10 minutes new 8-K/10-Q/10-K filings on holdings become events; plain
  rules (8-K item codes) tier them push/inbox/digest and pick an agent. Scheduled reports are
  events too. Each run is logged with its steps, tool calls, tokens and cost (Agents → Activity).
- **Agents:** filing and earnings flash (cited brief per material filing), earnings preview (7 days
  before a holding reports), thesis check (after a flash, proposes intact/watch/weakened/broken),
  red team (when a pitch opens for a vote), pitch primer (drafts empty pitch sections), Ask PIF
  (questions answered from the app's data with the tools shown), and weekly reports: macro
  (Mon), ownership (Wed), policy (Thu, internal only), the editor memo (Fri, needs approval);
  plus a nightly SEC-vs-Yahoo data check (code only).
- **Data agents can read (about 58 tools):** `lib/agents/tools.js` (holdings, research overview,
  filings and filing text, red flags, risk, comps, insiders, short interest, 13F, Congress, estimates,
  base rate, pitches, performance, macro, earnings, alerts) and `lib/agents/dataTools.js` (financial
  history, price history, options, news, 10-K changes, 13D/13G, customers, federal contracts,
  liquidity, factors, attention, the fund's own thesis/pitches/trades/past agent output, transactions,
  watchlist, dividends, calendar, signals, meeting brief, policy limits, idea screen, track record,
  paper trading, Today's news, 13F season and managers, the DCF workbench, industry comparisons
  from SEC XBRL frames, earnings releases and call transcripts, lobbying, FDA, Federal Register,
  22 FRED series, the momentum backtest) plus OpenAI's built-in web search. Ask PIF gets all of
  them; each workflow gets the ones it needs. Ask PIF can read the asking member's own notes and
  club-shared notes (`get_my_notes`), never another member's private notes; chat and personal
  alerts are not exposed. Optional keys: `FMP_API_KEY` (call transcripts; otherwise the 8-K press
  release), `LDA_API_KEY` / `OPENFDA_API_KEY` (rate limits), `AGENT_WEB_SEARCH=off`.
- **Trust rules:** agents only read (tools wrap the app's own GET endpoints and SEC filing text);
  every quote is checked word for word against its source and numbers no source backs are
  flagged; anything that would change the app (thesis status, the weekly memo) waits in Agents →
  Approvals for a member.
- **Cost:** a fund-wide monthly cap (default $25) and a per-member daily cap (default $0.50),
  both in Settings, are checked before every model call, including the older AI features.
  Model tiers: cheap `gpt-6-luna`, mid `gpt-6.1-sol`, top `gpt-6-astra`
  (override with `AGENT_MODEL_CHEAP/MID/TOP`).
- Finviz Elite is not used yet.

Accessibility: the app targets WCAG 2.2 AA:
- keyboard-sortable tables and focus management on navigation;
- labelled controls and text alternatives for every chart;
- ▲/▼ shape cues alongside red/green;
- reduced-motion support and an OS-driven light/dark theme.

## Stack
- Node.js + Express (routers split per feature area under `routes/`)
- SQLite (`better-sqlite3`): `positions`, `research_notes`, `watchlist`, and a generic
  `api_cache` table that every external API call is cached through (own TTL per source)
- Plain HTML/CSS/JS frontend, ES modules + a tiny hash router (`public/router.js`), no build step
- Chart.js via CDN for price charts and macro sparklines

## Data sources
| Source | Key needed? | Used for |
|---|---|---|
| Yahoo Finance (`chart`, `quoteSummary`, `recommendationsBySymbol`) | No (uses a session crumb/cookie handshake) | Price history, profile, key stats, peers |
| SEC EDGAR (`company_tickers.json`, `companyfacts`) | No (needs a declared `User-Agent`) | Historical revenue/net income/EPS |
| [Finnhub](https://finnhub.io/register) free tier | Yes, free | News, insider transactions, valuation/growth metrics |
| [FRED](https://fredaccount.stlouisfed.org/apikeys) | Yes, free | Macro series |
| SEC EDGAR `submissions` + filing documents | No | Filing list and text for AI briefs |
| Yahoo `quoteSummary` (earningsTrend, calendarEvents, upgradeDowngradeHistory, institutionOwnership, SPY topHoldings) | No | Street view, ownership, S&P sector weights |
| Finnhub `stock/metric`, `calendar/earnings` | Free key | Peer comps, earnings calendar |
| [OpenAI API](https://platform.openai.com/) | Optional, paid | AI filing briefs, news scoring, Today recap |

Any page/feature that needs a missing key degrades gracefully with a clear "needs an API key"
message rather than erroring — the app is fully usable with just the keyless sources.

## Local development
```bash
npm install
cp .env.example .env   # fill in FINNHUB_API_KEY, FRED_API_KEY, SEC_USER_AGENT, EDIT_PASSWORD
npm start
```
Visit http://localhost:3000.

## The setup password
Set `EDIT_PASSWORD` in `.env` (local) or as an env var (deployed). It is used once, to create the
first admin account; after that, people sign in with their own email and password. Viewing the
fund requires signing in.

## Testing
```bash
npm test            # unit + API tests (offline; boots the server on a throwaway database)
npm run test:live   # also hits Yahoo/SEC/Finnhub/FRED through the server (needs .env keys)
```
The tests cover:
- the financial math: the quality scores, risk statistics, time-weighted return and benchmark
  blends;
- the full ledger (buys, sells, dividends and cash, with exact reversal);
- members, pitches and voting rules;
- validation and security: rate limits, headers and HTML escaping.

## Security notes
- Set a strong `EDIT_PASSWORD` before the first admin is created. The server logs a warning if it's
  still the default.
- Sign-in, setup, invite and password changes are rate limited: 10 failures per 15 minutes per IP,
  and per account for sign-in.
- Passwords are stored as salted scrypt hashes and are never returned by the API. Sessions are
  HttpOnly cookies (only a SHA-256 of the token is stored), and every write needs the
  `x-pif-app: 1` header, so other sites can't submit forms to the API.
- Chat images are checked by their bytes (JPEG/PNG/WebP only, ≤600 KB) and served only to members.
- All third-party and user text is HTML-escaped before rendering. AI briefs go through a
  restricted Markdown renderer.

## Deploying (Render.com)
The live app is https://pitzer-investment-fund.onrender.com, a Render Starter instance (about
$7/month) with a 1 GB disk ($0.25/month) holding the SQLite database. Pushes to `main` deploy
automatically; each deploy has ~30-40s of downtime while the instance restarts (disks prevent
zero-downtime deploys).

`render.yaml` defines the web service, its persistent disk (so the database survives restarts)
and the env vars this app needs:

1. Push this repo to GitHub.
2. In Render, choose **New > Blueprint**, point it at the repo — it reads `render.yaml`.
3. Set `EDIT_PASSWORD`, `FINNHUB_API_KEY`, `FRED_API_KEY`, and `SEC_USER_AGENT` (a real contact
   email, e.g. `"Pitzer Investment Fund you@pitzer.edu"`) when prompted.
4. Deploy. Render gives you a public URL to share with fund members.

Any other Node host with a persistent disk/volume (Railway, Fly.io, a VPS) works the same way —
point `DB_PATH` at that persistent volume, not ephemeral storage.

## Background refresh
A single in-process scheduler (`lib/scheduler.js`) pre-warms the FRED macro cache once a day and
refreshes a daily valuation snapshot, dated by the market's last close (feeds time-weighted
returns). Viewing the Performance page also records one, so hosts that sleep when idle (Render's
free plan) still build history whenever someone uses the app. On the free plan, consider a
paid instance or an uptime pinger if you want unbroken daily snapshots.
Per-ticker research/screener/insider data is fetched on demand and cached, not eagerly refreshed
for all 32 holdings, to stay well under Finnhub's free-tier rate limit (guarded further by
`lib/fetchWithLimit.js`). Setting `AUTO_REFRESH_PRICES=true` additionally refreshes holdings'
`lastPrice`/`marketValue` from Yahoo on the same schedule — off by default so it doesn't change
the existing manual-price workflow without opt-in.

## Data
`seed.js` has the initial 32 positions transcribed from the fund's Yahoo Finance portfolio
screenshots (as of 2026-10-04). It only seeds the database on first run — all later changes
happen through the UI and persist in the SQLite file at `DB_PATH` (default `data/pif.db`,
gitignored).
