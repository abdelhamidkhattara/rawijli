/**
 * Real PostgreSQL target backups (pg_dump custom format -Fc) with pg_restore --list verification,
 * SHA-256 checksums and row-count manifests, plus guarded restore (--clean --if-exists) for rehearsal/staging rollback.
 * Passwords passed ONLY via PGPASSWORD env — never command-line arguments.
 */
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import postgres from "postgres";
import { assertSafeCutoverTargetUrl } from "./safety.mjs";

function pgBin(name) {
  const envOverride = name === "pg_dump" ? process.env.PG_DUMP_PATH : process.env.PG_RESTORE_PATH;
  if (envOverride && fs.existsSync(envOverride)) return envOverride;
  const pg18 = `C:\\Program Files\\PostgreSQL\\18\\bin\\${name}.exe`;
  if (fs.existsSync(pg18)) return pg18;
  return `${name}.exe`;
}

function runProc(cmd, args, password) {
  return new Promise((resolve) => {
    const child = spawn(cmd, args, {
      env: { ...process.env, PGPASSWORD: password || "" },
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (d) => { stdout += String(d); });
    child.stderr.on("data", (d) => { stderr += String(d); });
    const timer = setTimeout(() => {
      try { child.kill("SIGKILL"); } catch { /* ignore */ }
    }, 180_000);
    child.on("exit", (code) => { clearTimeout(timer); resolve({ code, stdout, stderr }); });
    child.on("error", (err) => { clearTimeout(timer); resolve({ code: -1, stdout, stderr: String(err.message || err) }); });
  });
}

async function tableCounts(target) {
  const sql = postgres(target.passwordlessUrl, { password: target.password, max: 1, onnotice: () => {} });
  try {
    const tables = (await sql`select tablename from pg_tables where schemaname = 'public' order by tablename`).map((r) => r.tablename);
    const counts = {};
    for (const t of tables) {
      if (t === "__drizzle_migrations") continue;
      const r = await sql.unsafe(`SELECT count(*)::int AS c FROM public."${t}"`);
      counts[t] = r[0].c;
    }
    return counts;
  } finally {
    await sql.end({ timeout: 5 });
  }
}

export async function createTargetBackup(rawTargetUrl, outDir, logger) {
  const target = assertSafeCutoverTargetUrl(rawTargetUrl);
  fs.mkdirSync(outDir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const dumpPath = path.join(outDir, `target-${target.dbName}-${stamp}.dump`);

  logger("info", "backup_started", { dbName: target.dbName, dumpFile: path.basename(dumpPath) });
  const dumpRes = await runProc(pgBin("pg_dump"), [
    "-h", target.host,
    "-p", String(target.port),
    "-U", target.user,
    "-d", target.dbName,
    "-Fc",
    "--no-owner",
    "--no-privileges",
    "-f", dumpPath,
  ], target.password);
  if (dumpRes.code !== 0) {
    throw new Error("pg_dump failed — aborting before any target write: " + dumpRes.stderr.slice(-500));
  }

  // Verify archive is valid & non-empty by listing its TOC via pg_restore --list
  const listRes = await runProc(pgBin("pg_restore"), ["--list", dumpPath], target.password);
  if (listRes.code !== 0 || !listRes.stdout.trim()) {
    throw new Error("Backup archive failed pg_restore --list verification — aborting.");
  }
  const stat = fs.statSync(dumpPath);
  if (stat.size === 0) throw new Error("pg_dump produced a 0-byte archive — aborting.");

  const sha256 = crypto.createHash("sha256").update(fs.readFileSync(dumpPath)).digest("hex");
  const counts = await tableCounts(target);
  const manifest = {
    createdAt: new Date().toISOString(),
    dbName: target.dbName,
    host: target.host,
    port: target.port,
    dumpFile: path.basename(dumpPath),
    dumpSha256: sha256,
    dumpBytes: stat.size,
    tocEntries: listRes.stdout.split(/\r?\n/).filter((l) => l.trim() && !l.startsWith(";")).length,
    tableRowCounts: counts,
  };
  const manifestPath = path.join(outDir, path.basename(dumpPath) + ".manifest.json");
  fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2), "utf8");
  logger("info", "backup_verified", { dbName: target.dbName, dumpBytes: manifest.dumpBytes, tocEntries: manifest.tocEntries, sha256 });
  return { dumpPath, manifestPath, manifest };
}

export async function restoreTargetFromBackup(rawTargetUrl, dumpPath, logger) {
  const target = assertSafeCutoverTargetUrl(rawTargetUrl);
  const manifestPath = dumpPath + ".manifest.json";
  if (!fs.existsSync(manifestPath)) throw new Error("Backup manifest not found next to dump file: " + path.basename(manifestPath));
  const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
  if (manifest.dbName !== target.dbName) {
    throw new Error(`Backup was taken for database "${manifest.dbName}" and cannot be restored into "${target.dbName}" without operator creating a matching DB.`);
  }
  const sha = crypto.createHash("sha256").update(fs.readFileSync(dumpPath)).digest("hex");
  if (sha !== manifest.dumpSha256) throw new Error("Backup dump SHA-256 mismatch — archive may be corrupted.");

  logger("warn", "restore_started", { dbName: target.dbName, dumpFile: path.basename(dumpPath) });
  const res = await runProc(pgBin("pg_restore"), [
    "-h", target.host,
    "-p", String(target.port),
    "-U", target.user,
    "-d", target.dbName,
    "--clean",
    "--if-exists",
    "--no-owner",
    "--no-privileges",
    dumpPath,
  ], target.password);
  // pg_restore returns non-zero on non-critical warnings when using --clean; verify data matches manifest instead of trusting exit code alone.
  const counts = await tableCounts(target);
  const expected = manifest.tableRowCounts;
  const mismatches = [];
  for (const [t, c] of Object.entries(expected)) {
    if (counts[t] !== c) mismatches.push({ table: t, expected: c, got: counts[t] });
  }
  if (mismatches.length > 0) {
    throw new Error(`Restore verification FAILED — table counts differ from backup manifest: ${JSON.stringify(mismatches.slice(0, 5))} (pg_restore exit=${res.code})`);
  }
  logger("info", "restore_verified", { dbName: target.dbName, tablesChecked: Object.keys(expected).length });
  return { restored: true, tableRowCountsMatch: true, pgRestoreExitCode: res.code };
}
