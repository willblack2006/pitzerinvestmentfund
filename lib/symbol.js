// One ticker normalizer for every route that takes a :symbol: trim, uppercase, and turn a
// share-class suffix typed as BRK.B or BRK/B into the BRK-B that SEC and Yahoo use.
const TICKER_RE = /^[A-Z0-9][A-Z0-9.\-^=]{0,14}$/;

function normSymbol(raw) {
  const s = String(raw ?? "").trim().toUpperCase().replace(/[./](?=[A-Z]$)/, "-");
  return TICKER_RE.test(s) ? s : null; // null = not a ticker
}

// router.param("symbol", symbolParam): rewrites req.params.symbol to the normalized form, or 400s.
function symbolParam(req, res, next, value) {
  const s = normSymbol(value);
  if (!s) return res.status(400).json({ error: "That isn't a valid ticker.", code: "bad_ticker" });
  req.params.symbol = s;
  next();
}

module.exports = { normSymbol, symbolParam, TICKER_RE };
