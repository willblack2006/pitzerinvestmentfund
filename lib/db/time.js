// The text timestamp the database columns use ("YYYY-MM-DD HH:MM:SS", UTC). Bind it as a parameter instead of
// calling datetime('now') in SQL, so both drivers see the same value. sqlNow(ms) gives the time at that epoch ms.
const sqlNow = (ms = Date.now()) => new Date(ms).toISOString().replace("T", " ").slice(0, 19);
module.exports = { sqlNow };
