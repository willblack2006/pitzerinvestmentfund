// SQLite via libsql (a better-sqlite3-compatible driver), stored in a file: DB_PATH (on Render,
// the attached disk at /data/pif.db) or data/pif.db locally.
const Database = require("libsql");
const path = require("path");

const dbPath = process.env.DB_PATH || path.join(__dirname, "data", "pif.db");
require("fs").mkdirSync(path.dirname(dbPath), { recursive: true });

const db = new Database(dbPath);
db.pragma("journal_mode = WAL");
db.pragma("foreign_keys = ON");

// libsql adds a `_metadata` field to every row; strip it so rows serialize and spread
// exactly like plain objects (they're returned as API JSON and reused as named params).
const clean = (row) => {
  if (row && typeof row === "object" && "_metadata" in row) {
    const { _metadata, ...rest } = row;
    return rest;
  }
  return row;
};
// Named parameters (@name) are rewritten to numbered positional ones (?1, ?2 …) and the
// object argument converted to an array; repeated names reuse the same number. (Added for a
// past Turso setup; kept because every query in the app now goes through it.)
function toPositional(sql) {
  const names = [];
  const text = sql.replace(/@([A-Za-z_][A-Za-z0-9_]*)/g, (_, name) => {
    let i = names.indexOf(name);
    if (i < 0) { names.push(name); i = names.length - 1; }
    return `?${i + 1}`;
  });
  return { text, names };
}
const isPlainObject = (v) => v && typeof v === "object" && !Array.isArray(v) && !(v instanceof Buffer);

const rawPrepare = db.prepare.bind(db);
const SQL_LOG = process.env.DB_SQL_LOG;   // dialect corpus: scripts/sql-corpus.js reads what tests run
db.prepare = (sql) => {
  if (SQL_LOG) {
    const tagged = globalThis.__pifSqlCaller;
    const frame = tagged ? null : (new Error().stack.split("\n").slice(2).find((l) => !/\/(db\.js|lib\/db\/)/.test(l) && !/node:internal/.test(l)) || "").match(/\(?([^()\s]+):\d+:\d+\)?$/);
    try { require("fs").appendFileSync(SQL_LOG, JSON.stringify({ sql, file: tagged || (frame ? path.relative(__dirname, frame[1]) : "?") }) + "\n"); } catch { /* logging only */ }
  }
  const { text, names } = toPositional(sql);
  const stmt = rawPrepare(text);
  const bind = (args) => {
    if (!names.length || !(args.length === 1 && isPlainObject(args[0]))) return args;
    const obj = args[0];
    return names.map((n) => {
      if (!(n in obj)) throw new Error(`Missing named parameter "${n}"`);
      return obj[n] === undefined ? null : obj[n];
    });
  };
  const run = stmt.run.bind(stmt), get = stmt.get.bind(stmt), all = stmt.all.bind(stmt);
  stmt.run = (...args) => run(...bind(args));
  stmt.get = (...args) => clean(get(...bind(args)));
  stmt.all = (...args) => all(...bind(args)).map(clean);
  return stmt;
};

db.exec(`
  CREATE TABLE IF NOT EXISTS positions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    symbol TEXT NOT NULL UNIQUE,
    shares REAL NOT NULL,
    lastPrice REAL NOT NULL DEFAULT 0,
    avgCost REAL NOT NULL DEFAULT 0,
    totalCost REAL NOT NULL DEFAULT 0,
    marketValue REAL NOT NULL DEFAULT 0,
    divIncome REAL NOT NULL DEFAULT 0,
    notes TEXT NOT NULL DEFAULT '',
    updatedAt TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS api_cache (
    cache_key TEXT PRIMARY KEY,
    payload TEXT NOT NULL,
    fetched_at TEXT NOT NULL,
    expires_at TEXT NOT NULL,
    source TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS research_notes (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    symbol TEXT NOT NULL UNIQUE,
    author TEXT NOT NULL DEFAULT '',
    thesis TEXT NOT NULL DEFAULT '',
    createdAt TEXT NOT NULL DEFAULT (datetime('now')),
    updatedAt TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS watchlist (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    symbol TEXT NOT NULL UNIQUE,
    note TEXT NOT NULL DEFAULT '',
    sourcedFrom TEXT NOT NULL DEFAULT '',
    addedAt TEXT NOT NULL DEFAULT (datetime('now'))
  );
`);

// ---- Fund operations: ledger, performance history, settings, members, pitches, alerts ----
db.exec(`
  CREATE TABLE IF NOT EXISTS transactions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    date TEXT NOT NULL,
    type TEXT NOT NULL CHECK (type IN ('buy','sell','dividend','deposit','withdrawal','fee')),
    symbol TEXT NOT NULL DEFAULT '',
    shares REAL NOT NULL DEFAULT 0,
    price REAL NOT NULL DEFAULT 0,
    amount REAL NOT NULL DEFAULT 0,
    note TEXT NOT NULL DEFAULT '',
    pitchId INTEGER,
    costBasis REAL,        -- sells: average cost of the shares sold (lets a delete reverse it exactly)
    realizedGain REAL,     -- sells: proceeds minus costBasis
    createdBy TEXT NOT NULL DEFAULT '',
    createdAt TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS nav_history (
    date TEXT PRIMARY KEY,
    totalValue REAL NOT NULL,
    cash REAL NOT NULL DEFAULT 0,
    netFlow REAL NOT NULL DEFAULT 0,
    benchmarkClose REAL,
    positions TEXT NOT NULL DEFAULT '[]'
  );

  CREATE TABLE IF NOT EXISTS settings (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS members (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL UNIQUE,
    role TEXT NOT NULL DEFAULT 'analyst',
    pinHash TEXT NOT NULL,
    active INTEGER NOT NULL DEFAULT 1,
    createdAt TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS member_sessions (
    token TEXT PRIMARY KEY,
    memberId INTEGER NOT NULL REFERENCES members(id) ON DELETE CASCADE,
    createdAt TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS pitches (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    symbol TEXT NOT NULL,
    direction TEXT NOT NULL DEFAULT 'buy' CHECK (direction IN ('buy','add','trim','sell')),
    title TEXT NOT NULL DEFAULT '',
    author TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','voting','approved','rejected','executed','withdrawn')),
    thesis TEXT NOT NULL DEFAULT '',
    catalysts TEXT NOT NULL DEFAULT '',
    risks TEXT NOT NULL DEFAULT '',
    valuation TEXT NOT NULL DEFAULT '',
    bullCase TEXT NOT NULL DEFAULT '',
    baseCase TEXT NOT NULL DEFAULT '',
    bearCase TEXT NOT NULL DEFAULT '',
    bullPrice REAL,
    basePrice REAL,
    bearPrice REAL,
    sizePct REAL,
    priceAtPitch REAL,
    createdAt TEXT NOT NULL DEFAULT (datetime('now')),
    updatedAt TEXT NOT NULL DEFAULT (datetime('now')),
    votingOpenedAt TEXT,
    decidedAt TEXT
  );

  CREATE TABLE IF NOT EXISTS votes (
    pitchId INTEGER NOT NULL REFERENCES pitches(id) ON DELETE CASCADE,
    memberId INTEGER NOT NULL REFERENCES members(id) ON DELETE CASCADE,
    vote TEXT NOT NULL CHECK (vote IN ('yes','no','abstain')),
    comment TEXT NOT NULL DEFAULT '',
    createdAt TEXT NOT NULL DEFAULT (datetime('now')),
    PRIMARY KEY (pitchId, memberId)
  );

  CREATE TABLE IF NOT EXISTS price_alerts (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    symbol TEXT NOT NULL,
    direction TEXT NOT NULL CHECK (direction IN ('above','below')),
    price REAL NOT NULL,
    note TEXT NOT NULL DEFAULT '',
    createdAt TEXT NOT NULL DEFAULT (datetime('now'))
  );
`);

// Additive column migrations for tables that predate these features.
function addColumn(table, column, ddl) {
  const cols = db.prepare(`PRAGMA table_info(${table})`).all().map((c) => c.name);
  if (!cols.includes(column)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${ddl}`);
}
// Accounts (2026-10-09): each member signs in with email + password set through a one-time
// invite link. `role` is now a free-text title ("Analyst", "Risk officer"); what someone may
// do comes from isAdmin / canTrade. PINs are retired (pinHash kept for old rows, unused).
addColumn("members", "email", "TEXT");
addColumn("members", "passwordHash", "TEXT");
addColumn("members", "isAdmin", "INTEGER NOT NULL DEFAULT 0");
addColumn("members", "canTrade", "INTEGER NOT NULL DEFAULT 0");
addColumn("members", "lastSeenAt", "TEXT");
// AI access (2026-11-17): anything that calls a model or shows agent output needs canUseAi,
// which only an admin grants. Admins always have it.
addColumn("members", "canUseAi", "INTEGER NOT NULL DEFAULT 0");
db.exec(`CREATE UNIQUE INDEX IF NOT EXISTS members_email ON members (email) WHERE email IS NOT NULL`);
// Sessions are now cookies; the table stores a SHA-256 of the token, never the token itself.
addColumn("member_sessions", "expiresAt", "TEXT");
addColumn("member_sessions", "lastUsedAt", "TEXT");
db.exec(`
  CREATE TABLE IF NOT EXISTS invites (
    tokenHash TEXT PRIMARY KEY,
    memberId INTEGER NOT NULL REFERENCES members(id) ON DELETE CASCADE,
    createdBy INTEGER,
    expiresAt TEXT NOT NULL,
    usedAt TEXT,
    createdAt TEXT NOT NULL DEFAULT (datetime('now'))
  );
  -- Who changed what: every real-fund change and member administration.
  CREATE TABLE IF NOT EXISTS activity_log (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    memberId INTEGER,
    memberName TEXT NOT NULL DEFAULT '',
    action TEXT NOT NULL,
    detail TEXT NOT NULL DEFAULT '{}',
    at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX IF NOT EXISTS activity_log_at ON activity_log (at);
`);
addColumn("research_notes", "targetPrice", "REAL");
addColumn("research_notes", "priceAtThesis", "REAL");
// Thesis status, set only when a member approves an agent's thesis check (lib/agents).
addColumn("research_notes", "thesisStatus", "TEXT");
addColumn("research_notes", "thesisStatusNote", "TEXT");
addColumn("research_notes", "thesisStatusAt", "TEXT");
addColumn("research_notes", "thesisStatusBy", "TEXT");
addColumn("positions", "sector", "TEXT NOT NULL DEFAULT ''");
// Calibration & decision journal (feature 6): a confidence level and time horizon on each
// pitch, so outcomes can be graded later.
addColumn("pitches", "confidencePct", "REAL");
addColumn("pitches", "horizonMonths", "INTEGER");
// Pre-mortem prompt (feature 16): required before a pitch can go to a vote.
addColumn("pitches", "preMortem", "TEXT NOT NULL DEFAULT ''");
addColumn("pitches", "bearChecklist", "TEXT NOT NULL DEFAULT '[]'");

// 13F "best ideas" tracker (feature 11): managers the fund follows, by CIK.
db.exec(`
  CREATE TABLE IF NOT EXISTS thirteenf_managers (
    cik TEXT PRIMARY KEY,
    name TEXT NOT NULL DEFAULT '',
    addedAt TEXT NOT NULL DEFAULT (datetime('now'))
  );
`);

// Every 13F-HR filed on EDGAR, found by the background ingest (lib/thirteenFLive.js) from the
// live feed and daily indexes. status: pending | done | skipped (older period, notice-only) |
// error (retried up to 3 times). Only the fund's holdings and watchlist rows are kept
// (thirteenf_positions), one row per filer per quarter per CUSIP; thirteenf_filers holds every
// filer that reported a quarter, so "sold out" can be told apart from "hasn't filed yet".
db.exec(`
  CREATE TABLE IF NOT EXISTS thirteenf_filings (
    accession TEXT PRIMARY KEY,
    cik TEXT NOT NULL,
    name TEXT NOT NULL DEFAULT '',
    filedAt TEXT NOT NULL,
    period TEXT,
    totalValue REAL,
    status TEXT NOT NULL DEFAULT 'pending',
    attempts INTEGER NOT NULL DEFAULT 0,
    error TEXT,
    seenAt TEXT NOT NULL DEFAULT (datetime('now')),
    doneAt TEXT
  );
  CREATE INDEX IF NOT EXISTS idx_thirteenf_filings_status ON thirteenf_filings(status);
  CREATE TABLE IF NOT EXISTS thirteenf_filers (
    cik TEXT NOT NULL,
    period TEXT NOT NULL,
    accession TEXT NOT NULL,
    name TEXT NOT NULL DEFAULT '',
    totalValue REAL NOT NULL DEFAULT 0,
    filedAt TEXT,
    PRIMARY KEY (cik, period)
  );
  CREATE TABLE IF NOT EXISTS thirteenf_positions (
    cik TEXT NOT NULL,
    period TEXT NOT NULL,
    cusip TEXT NOT NULL,
    shares REAL NOT NULL,
    value REAL NOT NULL DEFAULT 0,
    PRIMARY KEY (cik, period, cusip)
  );
  CREATE INDEX IF NOT EXISTS idx_thirteenf_positions_period ON thirteenf_positions(period, cusip);
`);

// Ledger lookups by ticker (a company's trades, its dividends) and by type (realized gain,
// dividend totals) scanned the whole table.
db.exec(`
  CREATE INDEX IF NOT EXISTS transactions_symbol ON transactions (symbol, date);
  CREATE INDEX IF NOT EXISTS transactions_type ON transactions (type, date);
`);

// Dividends the fund is owed or has received, one row per holding per ex-dividend date,
// logged automatically from the date holdings were last reconciled with Schwab (lib/dividends.js).
// status: expected (ex-date passed, not yet confirmed) | received (recorded as a dividend
// transaction, which credits cash) | skipped (e.g. the shares were sold before the ex-date).
db.exec(`
  CREATE TABLE IF NOT EXISTS dividends (
    symbol TEXT NOT NULL,
    exDate TEXT NOT NULL,
    payDate TEXT,
    perShare REAL NOT NULL,
    shares REAL NOT NULL,
    amount REAL NOT NULL,
    status TEXT NOT NULL DEFAULT 'expected' CHECK (status IN ('expected','received','skipped')),
    transactionId INTEGER,
    createdAt TEXT NOT NULL DEFAULT (datetime('now')),
    PRIMARY KEY (symbol, exDate)
  );
`);

// Personal preferences (benchmark to compare against, theme, start page, followed tickers…),
// one JSON value per key per member; lib/prefs.js validates them.
db.exec(`
  CREATE TABLE IF NOT EXISTS member_prefs (
    memberId INTEGER NOT NULL REFERENCES members(id) ON DELETE CASCADE,
    key TEXT NOT NULL,
    value TEXT NOT NULL,
    updatedAt TEXT NOT NULL DEFAULT (datetime('now')),
    PRIMARY KEY (memberId, key)
  );
`);

// Personal notes: on a company (symbol) or any page (pageRef/pageTitle), optionally quoting text
// the member highlighted. Private by default; "club" notes are visible to every signed-in member.
db.exec(`
  CREATE TABLE IF NOT EXISTS notes (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    memberId INTEGER NOT NULL REFERENCES members(id) ON DELETE CASCADE,
    symbol TEXT,
    pageRef TEXT NOT NULL DEFAULT '',
    pageTitle TEXT NOT NULL DEFAULT '',
    quote TEXT NOT NULL DEFAULT '',
    body TEXT NOT NULL DEFAULT '',
    tags TEXT NOT NULL DEFAULT '[]',
    visibility TEXT NOT NULL DEFAULT 'private' CHECK (visibility IN ('private','club')),
    pinned INTEGER NOT NULL DEFAULT 0,
    createdAt TEXT NOT NULL DEFAULT (datetime('now')),
    updatedAt TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX IF NOT EXISTS notes_member ON notes (memberId, updatedAt);
  CREATE INDEX IF NOT EXISTS notes_symbol ON notes (symbol);
`);

// Club chat (members only). Messages can carry an attachment (a quoted highlight, a page link
// or a snapshot image) and @mentions; images live in chat_images (JPEG/PNG/WebP, size-capped).
db.exec(`
  CREATE TABLE IF NOT EXISTS chat_messages (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    memberId INTEGER NOT NULL REFERENCES members(id),
    body TEXT NOT NULL DEFAULT '',
    attachment TEXT,
    imageId INTEGER,
    replyTo INTEGER,
    mentions TEXT NOT NULL DEFAULT '[]',
    createdAt TEXT NOT NULL DEFAULT (datetime('now')),
    editedAt TEXT,
    deletedAt TEXT
  );
  CREATE TABLE IF NOT EXISTS chat_images (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    memberId INTEGER NOT NULL REFERENCES members(id),
    mime TEXT NOT NULL,
    data BLOB NOT NULL,
    bytes INTEGER NOT NULL,
    createdAt TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE TABLE IF NOT EXISTS chat_reads (
    memberId INTEGER PRIMARY KEY REFERENCES members(id) ON DELETE CASCADE,
    lastReadId INTEGER NOT NULL DEFAULT 0
  );
  CREATE TABLE IF NOT EXISTS chat_reactions (
    messageId INTEGER NOT NULL REFERENCES chat_messages(id) ON DELETE CASCADE,
    memberId INTEGER NOT NULL REFERENCES members(id) ON DELETE CASCADE,
    emoji TEXT NOT NULL,
    PRIMARY KEY (messageId, memberId, emoji)
  );
`);

// Today page news editions (lib/today.js): premarket / midday / postmarket snapshots of the
// headlines, holdings news and AI recap, keyed by New York date. Pruned after ~10 days.
db.exec(`
  CREATE TABLE IF NOT EXISTS news_editions (
    date TEXT NOT NULL,
    slot TEXT NOT NULL,
    payload TEXT NOT NULL,
    created_at TEXT NOT NULL,
    PRIMARY KEY (date, slot)
  );
`);

// Per-symbol alert signals computed in the background (lib/signals.js), so /api/alerts reads
// stored results instead of fanning out to hundreds of external calls per page load.
db.exec(`
  CREATE TABLE IF NOT EXISTS signals (
    symbol TEXT PRIMARY KEY,
    payload TEXT NOT NULL,
    computed_at TEXT NOT NULL
  );
`);

// Paper-trading sandbox (feature 21): one season per semester; each member's portfolio is the
// replay of their trades in that season (lib/paperTrading.js). Ended seasons are kept.
db.exec(`
  CREATE TABLE IF NOT EXISTS paper_seasons (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    startingCash REAL NOT NULL DEFAULT 100000,
    startedAt TEXT NOT NULL DEFAULT (datetime('now')),
    endedAt TEXT
  );

  CREATE TABLE IF NOT EXISTS paper_trades (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    seasonId INTEGER NOT NULL REFERENCES paper_seasons(id),
    memberId INTEGER NOT NULL REFERENCES members(id),
    type TEXT NOT NULL CHECK (type IN ('buy','sell')),
    symbol TEXT NOT NULL,
    shares REAL NOT NULL,
    price REAL NOT NULL,
    createdAt TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX IF NOT EXISTS paper_trades_member ON paper_trades (seasonId, memberId);
`);

// Paper trading rules (2026-10-09, from docs/paper-trading-research.md): a small fee per trade,
// diversification rules, a reason with every order, and orders placed while the market is shut
// wait for the next open ("pending" until filled or cancelled).
addColumn("paper_seasons", "feeBps", "REAL NOT NULL DEFAULT 10");
addColumn("paper_seasons", "minHoldings", "INTEGER NOT NULL DEFAULT 5");
addColumn("paper_seasons", "maxPositionPct", "REAL NOT NULL DEFAULT 25");
addColumn("paper_seasons", "minPrice", "REAL NOT NULL DEFAULT 5");
addColumn("paper_seasons", "minMarketCap", "REAL NOT NULL DEFAULT 300000000");
addColumn("paper_trades", "status", "TEXT NOT NULL DEFAULT 'filled'");
addColumn("paper_trades", "fee", "REAL NOT NULL DEFAULT 0");
addColumn("paper_trades", "reason", "TEXT NOT NULL DEFAULT ''");
addColumn("paper_trades", "targetPrice", "REAL");
addColumn("paper_trades", "stopPrice", "REAL");
addColumn("paper_trades", "horizon", "TEXT NOT NULL DEFAULT ''");
addColumn("paper_trades", "filledAt", "TEXT");
addColumn("paper_trades", "cancelReason", "TEXT NOT NULL DEFAULT ''");

// Watchlists beyond the fund's own (2026-10-09): any member can make a list, private to them or
// shared with the club (any member can add to a shared list; only its creator or an admin can
// rename or delete it). The fund's watchlist stays in the "watchlist" table, which the analysis
// pages use as their universe.
db.exec(`
  CREATE TABLE IF NOT EXISTS watchlists (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    ownerId INTEGER NOT NULL REFERENCES members(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    visibility TEXT NOT NULL DEFAULT 'private' CHECK (visibility IN ('private','club')),
    createdAt TEXT NOT NULL DEFAULT (datetime('now')),
    updatedAt TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE TABLE IF NOT EXISTS watchlist_items (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    listId INTEGER NOT NULL REFERENCES watchlists(id) ON DELETE CASCADE,
    symbol TEXT NOT NULL,
    note TEXT NOT NULL DEFAULT '',
    addedBy INTEGER,
    addedAt TEXT NOT NULL DEFAULT (datetime('now')),
    UNIQUE (listId, symbol)
  );
`);

// Club sign-up link (2026-10-10): an admin shares one link (e.g. in the group chat) and anyone
// with it creates their own account as an Analyst. One link is live at a time; making a new
// one or turning it off kills the old one. Stored as-is so the admin can copy it again.
db.exec(`
  CREATE TABLE IF NOT EXISTS join_links (
    token TEXT PRIMARY KEY,
    createdBy INTEGER,
    createdAt TEXT NOT NULL DEFAULT (datetime('now')),
    expiresAt TEXT NOT NULL,
    revokedAt TEXT,
    uses INTEGER NOT NULL DEFAULT 0
  );
`);
// Join-link hardening (2026-12-16): `token` now holds the sha256 of the link (like invite tokens), and links can
// have a use cap (null = unlimited). Old plaintext tokens are hashed once at boot (settings marker).
addColumn("join_links", "maxUses", "INTEGER");
if (!db.prepare("SELECT 1 FROM settings WHERE key = 'joinLinksHashed'").get()) {
  const hashLink = db.prepare("UPDATE join_links SET token = ? WHERE token = ?");
  for (const r of db.prepare("SELECT token FROM join_links WHERE length(token) <> 64").all()) hashLink.run(require("crypto").createHash("sha256").update(r.token).digest("hex"), r.token);
  db.prepare("INSERT OR IGNORE INTO settings (key, value) VALUES ('joinLinksHashed', '1')").run();
}

// Personal notifications (the inbox) and personal price alerts.
addColumn("pitches", "authorId", "INTEGER");
// Why the committee decided as it did (written by whoever closes the vote).
addColumn("pitches", "decisionNote", "TEXT NOT NULL DEFAULT ''");
// Variant view (what the market expects, why we differ) and kill criteria (what would make us sell, state + date).
addColumn("pitches", "variantView", "TEXT NOT NULL DEFAULT ''");
addColumn("pitches", "killCriteria", "TEXT NOT NULL DEFAULT ''");
db.exec(`
  CREATE TABLE IF NOT EXISTS notifications (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    memberId INTEGER NOT NULL REFERENCES members(id) ON DELETE CASCADE,
    type TEXT NOT NULL,
    title TEXT NOT NULL,
    body TEXT NOT NULL DEFAULT '',
    link TEXT NOT NULL DEFAULT '',
    createdAt TEXT NOT NULL DEFAULT (datetime('now')),
    readAt TEXT
  );
  CREATE INDEX IF NOT EXISTS notifications_member ON notifications (memberId, id);
  -- Alerts only their owner sees: price above/below (one-shot) or a daily move of N% (once a day).
  CREATE TABLE IF NOT EXISTS member_alerts (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    memberId INTEGER NOT NULL REFERENCES members(id) ON DELETE CASCADE,
    symbol TEXT NOT NULL,
    kind TEXT NOT NULL CHECK (kind IN ('above','below','move')),
    value REAL NOT NULL,
    note TEXT NOT NULL DEFAULT '',
    active INTEGER NOT NULL DEFAULT 1,
    lastTriggeredAt TEXT,
    lastTriggeredDay TEXT,
    createdAt TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX IF NOT EXISTS member_alerts_member ON member_alerts (memberId);
`);

// Research agents (2026-11-17). Every upstream change worth an agent's attention becomes one
// agent_events row (dedupeKey keeps it to one row per filing / ticker-day); the rules in
// lib/agents/router.js pick a workflow; each workflow or agent run is one agent_runs row with
// its steps, tool calls, tokens and cost, which is also the AI cost log the spending cap reads.
db.exec(`
  CREATE TABLE IF NOT EXISTS agent_events (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    dedupeKey TEXT NOT NULL UNIQUE,
    symbol TEXT,
    type TEXT NOT NULL,
    items TEXT NOT NULL DEFAULT '',
    title TEXT NOT NULL DEFAULT '',
    sourceUrl TEXT NOT NULL DEFAULT '',
    asOf TEXT,
    payload TEXT NOT NULL DEFAULT '{}',
    tier TEXT NOT NULL DEFAULT 'digest' CHECK (tier IN ('push','inbox','digest','ignore')),
    workflow TEXT,
    status TEXT NOT NULL DEFAULT 'new' CHECK (status IN ('new','routed','done','skipped','failed')),
    createdAt TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX IF NOT EXISTS agent_events_status ON agent_events (status, id);
  CREATE INDEX IF NOT EXISTS agent_events_symbol ON agent_events (symbol, id);
  CREATE TABLE IF NOT EXISTS agent_runs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    workflow TEXT NOT NULL,
    eventId INTEGER REFERENCES agent_events(id) ON DELETE SET NULL,
    memberId INTEGER REFERENCES members(id) ON DELETE SET NULL,
    symbol TEXT,
    status TEXT NOT NULL DEFAULT 'running' CHECK (status IN ('running','done','failed','refused')),
    provider TEXT,
    model TEXT,
    inputTokens INTEGER NOT NULL DEFAULT 0,
    outputTokens INTEGER NOT NULL DEFAULT 0,
    costUsd REAL NOT NULL DEFAULT 0,
    steps TEXT NOT NULL DEFAULT '[]',
    output TEXT,
    error TEXT,
    createdAt TEXT NOT NULL DEFAULT (datetime('now')),
    finishedAt TEXT
  );
  CREATE INDEX IF NOT EXISTS agent_runs_created ON agent_runs (createdAt);
  CREATE INDEX IF NOT EXISTS agent_runs_member ON agent_runs (memberId, createdAt);
  CREATE INDEX IF NOT EXISTS agent_runs_event ON agent_runs (eventId);
  -- Members' verdicts on agent output (the live eval: acceptance rate per workflow).
  CREATE TABLE IF NOT EXISTS agent_feedback (
    runId INTEGER NOT NULL REFERENCES agent_runs(id) ON DELETE CASCADE,
    memberId INTEGER NOT NULL REFERENCES members(id) ON DELETE CASCADE,
    verdict TEXT NOT NULL CHECK (verdict IN ('useful','wrong','not_useful')),
    note TEXT NOT NULL DEFAULT '',
    createdAt TEXT NOT NULL DEFAULT (datetime('now')),
    PRIMARY KEY (runId, memberId)
  );
  -- Approval queue: anything an agent wants to change in the app waits here for a member.
  CREATE TABLE IF NOT EXISTS agent_proposals (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    runId INTEGER REFERENCES agent_runs(id) ON DELETE SET NULL,
    kind TEXT NOT NULL,
    symbol TEXT,
    title TEXT NOT NULL,
    payload TEXT NOT NULL DEFAULT '{}',
    status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','rejected')),
    decidedBy INTEGER REFERENCES members(id) ON DELETE SET NULL,
    decidedAt TEXT,
    createdAt TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX IF NOT EXISTS agent_proposals_status ON agent_proposals (status, id);
  -- Exit tripwires: conditions written down in advance that mean "revisit or sell this holding".
  CREATE TABLE IF NOT EXISTS tripwires (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    symbol TEXT NOT NULL,
    kind TEXT NOT NULL CHECK (kind IN ('price_below','price_above','review_by','custom')),
    value REAL,
    dueDate TEXT,
    note TEXT NOT NULL DEFAULT '',
    authorId INTEGER REFERENCES members(id) ON DELETE SET NULL,
    author TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','tripped','resolved')),
    trippedAt TEXT,
    trippedDetail TEXT NOT NULL DEFAULT '',
    createdAt TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX IF NOT EXISTS tripwires_symbol ON tripwires (symbol, status);
`);
// Tripwires seeded from a pitch when it is executed point back at it.
addColumn("tripwires", "pitchId", "INTEGER");

const { DEFAULT_SETTINGS } = require("./lib/db/defaults");
const insertSetting = db.prepare("INSERT OR IGNORE INTO settings (key, value) VALUES (?, ?)");
for (const [k, v] of Object.entries(DEFAULT_SETTINGS)) insertSetting.run(k, v);

// Seed positions only once ever: an emptied portfolio must stay empty across restarts. Existing databases that
// already hold positions just get the marker.
const count = db.prepare("SELECT COUNT(*) AS c FROM positions").get().c;
const seededMarker = db.prepare("SELECT 1 FROM settings WHERE key = 'seededPositions'").get();
if (!seededMarker) db.prepare("INSERT OR IGNORE INTO settings (key, value) VALUES ('seededPositions', '1')").run();
if (count === 0 && !seededMarker) {
  const seed = require("./seed");
  const insert = db.prepare(`
    INSERT INTO positions (symbol, shares, lastPrice, avgCost, totalCost, marketValue, divIncome)
    VALUES (@symbol, @shares, @lastPrice, @avgCost, @totalCost, @marketValue, @divIncome)
  `);
  const insertMany = db.transaction((rows) => rows.forEach((r) => insert.run(r)));
  insertMany(seed);
  console.log(`Seeded ${seed.length} positions.`);
}

// Agent platform and later feature tables: one file per area in lib/schema/ (see its index.js).
require("./lib/schema")(db, { addColumn });

db.path = dbPath; // where the file lives (backups and the migration use it)
module.exports = db;
