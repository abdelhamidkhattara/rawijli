/**
 * Hard safety guards for legacy cutover CLI (standalone scripts only — never imported by Next runtime).
 * - Protected target DBs are ALWAYS refused (production/primary and all pre-existing user databases).
 * - Target DB names must explicitly contain 'cutover' or 'rehearsal' (never default from app DATABASE_URL).
 * - Source MySQL never connects to native port 3306 by default and never targets MySQL system schemas.
 */

export const PROTECTED_TARGET_DBS = new Set(["postgres", "erp_db", "karivo", "logix", "rawijli", "rawijli_next"]);
const MYSQL_SYSTEM_SCHEMAS = new Set(["mysql", "sys", "information_schema", "performance_schema"]);

export function assertSafeCutoverTargetUrl(rawUrl) {
  if (!rawUrl || typeof rawUrl !== "string") {
    throw new Error("Target PostgreSQL URL is required (set CUTOVER_TARGET_DATABASE_URL or pass --target-url — script NEVER reads app DATABASE_URL automatically).");
  }
  let u;
  try {
    u = new URL(rawUrl);
  } catch {
    throw new Error("Target PostgreSQL URL could not be parsed.");
  }
  if (u.protocol !== "postgresql:" && u.protocol !== "postgres:") {
    throw new Error(`Target must be PostgreSQL (postgresql://), got ${u.protocol}`);
  }
  const dbName = decodeURIComponent(u.pathname.replace(/^\/+/, "")).trim();
  const lower = dbName.toLowerCase();
  if (!dbName) throw new Error("Target database name is empty.");
  if (PROTECTED_TARGET_DBS.has(lower)) {
    throw new Error(`[cutover safety] REFUSING protected database "${dbName}". Cutover never runs against production/primary or pre-existing user databases.`);
  }
  if (!lower.includes("cutover") && !lower.includes("rehearsal")) {
    throw new Error(`[cutover safety] Target database "${dbName}" must contain 'cutover' or 'rehearsal' in its name (prevents accidental execution on non-designated databases).`);
  }
  const port = u.port || "5432";
  const password = decodeURIComponent(u.password || "") || process.env.PGPASSWORD || process.env.CUTOVER_TARGET_PASSWORD || "";
  const passwordlessUrl = new URL(u.toString());
  passwordlessUrl.password = "";
  return { dbName, host: u.hostname, port, user: decodeURIComponent(u.username || "postgres"), password, passwordlessUrl: passwordlessUrl.toString() };
}

export function parseSourceMysqlConfig(env = process.env) {
  let host, port, user, password, database;
  const urlRaw = (env.LARAVEL_SOURCE_DATABASE_URL || "").trim();
  if (urlRaw) {
    const u = new URL(urlRaw);
    if (u.protocol !== "mysql:" && u.protocol !== "mysql2:") throw new Error("LARAVEL_SOURCE_DATABASE_URL must use mysql:// protocol");
    host = u.hostname;
    port = Number(u.port || 3306);
    user = decodeURIComponent(u.username || "");
    password = decodeURIComponent(u.password || "");
    database = decodeURIComponent(u.pathname.replace(/^\/+/, ""));
  } else {
    host = (env.LARAVEL_SOURCE_HOST || "").trim();
    port = Number(env.LARAVEL_SOURCE_PORT || 3306);
    user = (env.LARAVEL_SOURCE_USER || "").trim();
    password = env.LARAVEL_SOURCE_PASSWORD || "";
    database = (env.LARAVEL_SOURCE_DATABASE || "").trim();
  }
  if (!host || !database || !user) throw new Error("Source MySQL requires LARAVEL_SOURCE_DATABASE_URL or LARAVEL_SOURCE_HOST/USER/DATABASE.");
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error("Invalid LARAVEL_SOURCE_PORT.");
  if (MYSQL_SYSTEM_SCHEMAS.has(database.toLowerCase())) throw new Error(`Refusing to use MySQL system schema "${database}" as cutover source.`);
  if (port === 3306 && env.LARAVEL_SOURCE_ALLOW_PORT_3306 !== "yes") {
    throw new Error("[cutover safety] Source port 3306 (native MySQL) is blocked by default. Use an isolated MySQL copy (e.g. Docker 13306) or explicitly set LARAVEL_SOURCE_ALLOW_PORT_3306=yes.");
  }
  const isLoopback = host === "127.0.0.1" || host === "localhost" || host === "::1";
  return {
    host,
    port,
    user,
    password: password || process.env.LARAVEL_SOURCE_PASSWORD || "",
    database,
    options: {
      host,
      port,
      user,
      password: password || process.env.LARAVEL_SOURCE_PASSWORD || "",
      database,
      dateStrings: true,
      decimalNumbers: false,
      supportBigNumbers: true,
      bigNumberStrings: true,
      connectTimeout: 10_000,
      allowPublicKeyRetrieval: isLoopback || env.LARAVEL_SOURCE_ALLOW_PUBLIC_KEY_RETRIEVAL === "yes",
    },
  };
}

export function makeRedactor(secrets = []) {
  const clean = secrets.filter((s) => typeof s === "string" && s.length >= 6);
  return (text) => {
    let out = String(text ?? "");
    for (const s of clean) out = out.split(s).join("[REDACTED]");
    return out;
  };
}

export function redactDeep(value, redact) {
  if (typeof value === "string") return redact(value);
  if (Array.isArray(value)) return value.map((v) => redactDeep(v, redact));
  if (value && typeof value === "object") {
    const out = {};
    for (const [k, v] of Object.entries(value)) out[k] = redactDeep(v, redact);
    return out;
  }
  return value;
}
