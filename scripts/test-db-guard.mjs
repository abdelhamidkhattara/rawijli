/**
 * Hard safety guard for destructive test/seed scripts (TRUNCATE / fixture seeding).
 * Prevents accidentally running smoke tests against primary or pre-existing user databases.
 */
const PROTECTED_DB_NAMES = new Set([
  "postgres",
  "erp_db",
  "karivo",
  "logix",
  "rawijli",
  "rawijli_next",
]);

export function assertSafeTestDatabaseUrl(rawUrl) {
  if (!rawUrl || typeof rawUrl !== "string") {
    throw new Error("[test-db-guard] Refusing to run test/seed script: DATABASE_URL is missing or invalid.");
  }
  let parsed;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error("[test-db-guard] Refusing to run test/seed script: DATABASE_URL could not be parsed.");
  }
  const dbName = decodeURIComponent(parsed.pathname.replace(/^\/+/, "")).trim();
  const port = parsed.port || (parsed.protocol === "postgresql:" || parsed.protocol === "postgres:" ? "5432" : "");
  const lowerName = dbName.toLowerCase();

  if (PROTECTED_DB_NAMES.has(lowerName)) {
    throw new Error(
      `[test-db-guard] Refusing to truncate/seed protected database "${dbName}" on port ${port}. Tests may ONLY run on dedicated test databases (name containing "test").`
    );
  }
  if (!lowerName.includes("test")) {
    throw new Error(
      `[test-db-guard] Refusing to truncate/seed non-test database "${dbName}" on port ${port}. Use a dedicated test database whose name contains "test" (e.g. rawijli_next_test).`
    );
  }
  return { dbName, host: parsed.hostname, port };
}
