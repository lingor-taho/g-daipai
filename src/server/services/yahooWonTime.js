// Preserve the existing normal/shop order convention: Yahoo wall time is
// interpreted in the server's local timezone before being stored as ISO text.
function normalizeYahooWonTimeText(value, nowMs = Date.now()) {
  const match = String(value || '').trim().match(/^(\d{1,2})\/(\d{1,2})\s+(\d{1,2}):(\d{2})$/);
  if (!match) return null;
  // Infer the missing year on Yahoo's Japan clock, including the hour
  // when Japan has already crossed midnight but China has not.
  const japanNow = nowMs + 9 * 3600000;
  let year = new Date(japanNow).getUTCFullYear();
  const parts = [Number(match[1]) - 1, Number(match[2]), Number(match[3]), Number(match[4])];
  if (Date.UTC(year, ...parts) - japanNow > 24 * 3600000) year--;
  // Keep the existing local wall-time convention for storage and filtering.
  const date = new Date(year, ...parts);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

module.exports = { normalizeYahooWonTimeText };
