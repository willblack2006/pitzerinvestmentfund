// Pure rules for the fund's trade ledger: validation, cash effect, paste parsing. No I/O, so the
// route, the ledger (lib/portfolio.js) and the tests all share one definition of "a valid trade".
const { marketDate } = require("./metrics");

const TYPES = ["buy", "sell", "dividend", "deposit", "withdrawal", "fee"];
const SYMBOL_RE = /^[A-Z0-9.\-]{1,10}$/;
const fmtShares = (n) => Number(n).toLocaleString("en-US", { maximumFractionDigits: 4 });
const bad = (message) => Object.assign(new Error(message), { status: 400 });

// Real calendar date in YYYY-MM-DD form?
function isIsoDate(s) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s || "")) return false;
  const d = new Date(`${s}T12:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
}

// Throws a 400 with a plain-language message. `held` = shares currently held of t.symbol (sells).
// "Today" is the New York market date, so an evening trade in Asia/Europe is never "future".
function validate(t, { held = 0, today = marketDate() } = {}) {
  if (!TYPES.includes(t.type)) throw bad("Unknown transaction type.");
  if (!isIsoDate(t.date)) throw bad("Enter the trade date as YYYY-MM-DD.");
  if (t.date > today) throw bad(`The date ${t.date} is in the future (today is ${today}, New York time). Use today or earlier.`);
  const sym = t.symbol;
  if (t.type === "buy" || t.type === "sell") {
    if (!SYMBOL_RE.test(sym || "")) throw bad("Enter a ticker like AAPL or BRK.B.");
    if (!Number.isFinite(t.shares) || !(t.shares > 0)) throw bad("Shares must be greater than 0.");
    if (!Number.isFinite(t.price) || !(t.price > 0)) throw bad("Price must be greater than 0.");
    if (!Number.isFinite(t.amount) || t.amount < 0) throw bad("Commission / fees can't be negative.");
    if (t.type === "sell") {
      if (held <= 1e-9) throw bad(`You don't hold any ${sym}, so there is nothing to sell.`);
      if (t.shares > held + 1e-9) throw bad(`You only hold ${fmtShares(held)} ${sym}.`);
    }
  } else if (t.type === "dividend") {
    if (!SYMBOL_RE.test(sym || "")) throw bad("Dividends need a ticker.");
    if (!Number.isFinite(t.amount) || !(t.amount > 0)) throw bad("Dividend amount must be greater than 0.");
  } else if (!Number.isFinite(t.amount) || !(t.amount > 0)) {
    throw bad("Amount must be greater than 0.");
  }
}

// Effect of a transaction on cash (before rounding). A buy's fees are paid in cash AND added to
// the position's cost basis (see applyTransaction).
function cashEffect(t) {
  const gross = (t.shares || 0) * (t.price || 0), fee = t.amount || 0;
  if (t.type === "buy") return -(gross + fee);
  if (t.type === "sell") return gross - fee;
  if (t.type === "dividend" || t.type === "deposit") return fee;
  if (t.type === "withdrawal" || t.type === "fee") return -fee;
  return 0;
}

// ---- Paste import (TX4): date, type, symbol, shares, price, fees ----

const TYPE_WORDS = { buy: "buy", b: "buy", bought: "buy", sell: "sell", s: "sell", sold: "sell", dividend: "dividend", div: "dividend", deposit: "deposit", withdrawal: "withdrawal", withdraw: "withdrawal", fee: "fee" };
const toNum = (s) => {
  const x = String(s ?? "").replace(/[$,\s]/g, "");
  return x === "" ? null : Number(x);
};
function toIso(s) {
  s = String(s || "").trim();
  const us = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{2}|\d{4})$/);
  if (us) return `${us[3].length === 2 ? `20${us[3]}` : us[3]}-${us[1].padStart(2, "0")}-${us[2].padStart(2, "0")}`;
  return s;
}

// Rows from pasted CSV/TSV text. Each: { line, raw, tx, errors[] }. For dividend/deposit/
// withdrawal/fee rows put the dollar amount in the price column. A header row is skipped.
// Doesn't know the fund's holdings; the route checks overselling in order against them.
function parsePaste(text, { today = marketDate() } = {}) {
  const out = [];
  String(text || "").split(/\r?\n/).forEach((raw, i) => {
    if (!raw.trim()) return;
    const cells = (raw.includes("\t") ? raw.split("\t") : raw.split(",")).map((c) => c.trim().replace(/^"|"$/g, ""));
    if (out.length === 0 && /^date$/i.test(cells[0])) return;
    const errors = [];
    const type = TYPE_WORDS[String(cells[1] || "").toLowerCase()];
    if (!type) errors.push(`Type "${cells[1] || ""}" isn't buy, sell, dividend, deposit, withdrawal or fee.`);
    const trade = type === "buy" || type === "sell";
    const nums = { shares: toNum(cells[3]), price: toNum(cells[4]), fees: toNum(cells[5]) };
    for (const [k, v] of Object.entries(nums)) if (v !== null && !Number.isFinite(v)) errors.push(`${k} "${cells[{ shares: 3, price: 4, fees: 5 }[k]]}" isn't a number.`);
    const tx = {
      date: toIso(cells[0]), type: type || "", symbol: String(cells[2] || "").toUpperCase(),
      shares: trade ? nums.shares ?? 0 : 0, price: trade ? nums.price ?? 0 : 0,
      amount: trade ? nums.fees ?? 0 : nums.price ?? 0, note: "Pasted import",
    };
    if (type && !errors.length) { try { validate(tx, { held: Infinity, today }); } catch (e) { errors.push(e.message); } }
    out.push({ line: i + 1, raw, tx: errors.length ? null : tx, errors });
  });
  return out;
}

module.exports = { TYPES, SYMBOL_RE, isIsoDate, validate, cashEffect, parsePaste, fmtShares };
