/**
 * Read-only MySQL source reader for Laravel legacy DB.
 * Enforces BOTH:
 * 1) SQL session read-only mode (`SET SESSION TRANSACTION READ ONLY` + `START TRANSACTION READ ONLY` + verified @@session var)
 * 2) Strongly recommends passing a SELECT-only DB user (rehearsal creates a GRANT SELECT-only user to prove privilege-level read-only).
 * Computes sorted PK SHA-256 fingerprints per table so we can prove the legacy source was never modified.
 */
import mysql from "mysql2/promise";
import { createHash } from "node:crypto";

export const LARAVEL_FRAMEWORK_TABLES = [
  "password_reset_tokens",
  "cache",
  "cache_locks",
  "jobs",
  "job_batches",
  "failed_jobs",
  "personal_access_tokens",
  "sessions",
  "migrations",
];

export async function readLegacySource(sourceCfg, { readRows = true } = {}) {
  const conn = await mysql.createConnection(sourceCfg.options);
  try {
    await conn.query("SET SESSION TRANSACTION READ ONLY");
    await conn.query("START TRANSACTION READ ONLY, WITH CONSISTENT SNAPSHOT");
    const [roRows] = await conn.query("SELECT @@session.transaction_read_only AS ro");
    const txReadOnly = Number(Object.values(roRows[0])[0]) === 1;
    if (!txReadOnly) throw new Error("Failed to enforce read-only transaction on legacy MySQL source!");

    const [tablesRes] = await conn.query(
      "SELECT table_name AS t FROM information_schema.tables WHERE table_schema = ? AND table_type = 'BASE TABLE' ORDER BY table_name",
      [sourceCfg.database],
    );
    const tableNames = tablesRes.map((r) => r.t || r.T || Object.values(r)[0]);

    const [colsRes] = await conn.query(
      "SELECT table_name AS t, column_name AS c FROM information_schema.columns WHERE table_schema = ? ORDER BY table_name, ordinal_position",
      [sourceCfg.database],
    );
    const columnsByTable = {};
    for (const r of colsRes) {
      const t = r.t || r.T || Object.values(r)[0];
      const c = r.c || r.C || Object.values(r)[1];
      (columnsByTable[t] ||= []).push(c);
    }

    const [pkRes] = await conn.query(
      `SELECT k.table_name AS t, k.column_name AS c, k.ordinal_position AS pos
       FROM information_schema.key_column_usage k
       JOIN information_schema.table_constraints tc ON tc.table_schema = k.table_schema AND tc.table_name = k.table_name AND tc.constraint_name = k.constraint_name
       WHERE k.table_schema = ? AND tc.constraint_type = 'PRIMARY'
       ORDER BY k.table_name, k.ordinal_position`,
      [sourceCfg.database],
    );
    const pkColsByTable = {};
    for (const r of pkRes) {
      const t = r.t || Object.values(r)[0];
      const c = r.c || Object.values(r)[1];
      (pkColsByTable[t] ||= []).push(c);
    }

    const rowCounts = {};
    const rowsByTable = {};
    const pkFingerprints = {};
    for (const t of tableNames) {
      // Table names come from information_schema of this schema — validate identifier strictly anyway.
      if (!/^[a-zA-Z0-9_]+$/.test(t)) continue;
      const [countRows] = await conn.query(`SELECT COUNT(*) AS c FROM \`${t}\``);
      const cnt = Number(Object.values(countRows[0])[0]);
      rowCounts[t] = cnt;

      if (readRows && cnt > 0) {
        const [rows] = await conn.query(`SELECT * FROM \`${t}\``);
        rowsByTable[t] = rows;
        const pkCols = pkColsByTable[t] || [];
        if (pkCols.length) {
          const hash = createHash("sha256");
          const tuples = rows.map((row) => pkCols.map((c) => String(row[c] ?? "")).join("|")).sort();
          for (const s of tuples) hash.update(s + "\n");
          pkFingerprints[t] = hash.digest("hex");
        } else {
          pkFingerprints[t] = createHash("sha256").update(String(cnt)).digest("hex");
        }
      } else {
        rowsByTable[t] = [];
        pkFingerprints[t] = createHash("sha256").update(String(cnt)).digest("hex");
      }
    }

    await conn.query("ROLLBACK"); // read-only transaction — never commits anything
    return {
      txReadOnly,
      tableNames,
      columnsByTable,
      rowCounts,
      rowsByTable,
      pkFingerprints,
      domainTableNames: tableNames.filter((t) => !LARAVEL_FRAMEWORK_TABLES.includes(t)),
      excludedFrameworkTables: tableNames.filter((t) => LARAVEL_FRAMEWORK_TABLES.includes(t)),
    };
  } finally {
    await conn.end();
  }
}
