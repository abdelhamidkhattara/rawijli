/**
 * Pure cron schedule definitions and next-occurrence calculator (plain ESM JavaScript with JSDoc types).
 * Shared by scripts/scheduler.mjs and Vitest unit tests without any build/type-stripping warnings.
 * Default timezone is UTC (matches legacy Laravel config/app.php default 'UTC'; override with CRON_TIMEZONE).
 */

/**
 * @typedef {Object} ScheduledJobDef
 * @property {string} key
 * @property {string} cron
 * @property {string} path
 * @property {string} description
 */

/** @type {readonly ScheduledJobDef[]} */
export const SCHEDULED_JOBS = [
  { key: "publish-due", cron: "* * * * *", path: "/api/admin/calendar/publish-due", description: "Publish due calendar items (every minute)" },
  { key: "sync-accounts", cron: "*/30 * * * *", path: "/api/admin/integrations/sync", description: "Sync connected live accounts (every 30 minutes)" },
  { key: "refresh-tokens", cron: "0 2 * * *", path: "/api/admin/integrations/tokens/refresh", description: "Refresh expiring connection tokens (daily 02:00)" },
  { key: "expire-trials", cron: "0 3 * * *", path: "/api/admin/subscriptions/expire-trials", description: "Expire due trialing subscriptions (daily 03:00)" },
  { key: "reset-monthly-credits", cron: "10 0 1 * *", path: "/api/admin/ai/credits/reset-monthly", description: "Reset monthly AI credits (day 1 at 00:10)" },
];

/**
 * @param {string} raw
 * @param {number} min
 * @param {number} max
 * @param {boolean} [isDow]
 */
function parseField(raw, min, max, isDow = false) {
  const trimmed = raw.trim();
  if (!trimmed) throw new Error("Empty cron field");
  const values = new Set();
  const wildcard = trimmed === "*";
  for (const part of trimmed.split(",")) {
    const p = part.trim();
    const stepMatch = /^(.+)\/(\d+)$/.exec(p);
    const step = stepMatch ? Number(stepMatch[2]) : 1;
    if (step <= 0 || !Number.isInteger(step)) throw new Error(`Invalid cron step: ${p}`);
    const base = stepMatch ? stepMatch[1] : p;
    let start;
    let end;
    if (base === "*") {
      start = min;
      end = max;
    } else if (base.includes("-")) {
      const [a, b] = base.split("-");
      start = Number(a);
      end = Number(b);
    } else {
      start = Number(p);
      end = stepMatch ? max : Number(p);
    }
    if (!Number.isInteger(start) || !Number.isInteger(end) || start < min || end > max || start > end) {
      throw new Error(`Cron field out of range: ${part} (expected ${min}..${max})`);
    }
    for (let v = start; v <= end; v += step) {
      values.add(isDow && v === 7 ? 0 : v);
    }
  }
  return { values, wildcard };
}

/**
 * @param {string} cron
 * @param {Date} date
 * @param {string} [timeZone]
 */
export function matchesCronExpression(cron, date, timeZone = "UTC") {
  const parts = cron.trim().split(/\s+/);
  if (parts.length !== 5) throw new Error(`Expected 5-field cron expression, got "${cron}"`);
  const [minF, hourF, domF, monF, dowF] = parts;
  const minute = parseField(minF, 0, 59);
  const hour = parseField(hourF, 0, 23);
  const dom = parseField(domF, 1, 31);
  const month = parseField(monF, 1, 12);
  const dow = parseField(dowF, 0, 7, true);

  const fmt = new Intl.DateTimeFormat("en-US", {
    timeZone,
    minute: "2-digit",
    hour: "2-digit",
    hourCycle: "h23",
    day: "2-digit",
    month: "numeric",
    weekday: "short",
  });
  const map = {};
  for (const p of fmt.formatToParts(date)) {
    if (p.type !== "literal") map[p.type] = p.value;
  }
  const m = Number(map.minute) % 60;
  const h = Number(map.hour) % 24;
  const d = Number(map.day);
  const mo = Number(map.month);
  const w = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].indexOf(map.weekday);

  if (!minute.values.has(m) || !hour.values.has(h) || !month.values.has(mo)) return false;
  const domOk = dom.values.has(d);
  const dowOk = dow.values.has(w);
  if (!dom.wildcard && !dow.wildcard) return domOk || dowOk;
  if (!dom.wildcard) return domOk;
  if (!dow.wildcard) return dowOk;
  return true;
}

/**
 * @param {string} cron
 * @param {Date} after
 * @param {string} [timeZone]
 * @returns {Date}
 */
export function nextCronOccurrence(cron, after, timeZone = "UTC") {
  const parts = cron.trim().split(/\s+/);
  if (parts.length !== 5) throw new Error(`Expected 5-field cron expression: ${cron}`);
  parseField(parts[0], 0, 59);
  parseField(parts[1], 0, 23);
  parseField(parts[2], 1, 31);
  parseField(parts[3], 1, 12);
  parseField(parts[4], 0, 7, true);
  const startMs = Math.floor(after.getTime() / 60_000) * 60_000 + 60_000;
  const maxSteps = 366 * 24 * 60;
  for (let i = 0; i < maxSteps; i++) {
    const candidate = new Date(startMs + i * 60_000);
    if (matchesCronExpression(cron, candidate, timeZone)) return candidate;
  }
  throw new Error(`Could not find next occurrence for cron "${cron}" within a year`);
}
