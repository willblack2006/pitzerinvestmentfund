// Pacific-time day for member-facing server strings (alerts, as-of dates). Market dates stay New York:
// lib/metrics marketDate. Browser twin: public/ui/dates.js.
const fmt = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Los_Angeles", year: "numeric", month: "2-digit", day: "2-digit" });
const ptDay = (d = new Date()) => fmt.format(d);
module.exports = { ptDay };
