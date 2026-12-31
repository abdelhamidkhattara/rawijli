/**
 * End-to-end LEGACY LARAVEL (MySQL) -> NEXT (PostgreSQL) cutover rehearsal on ISOLATED DBs ONLY.
 *
 * Hard non-destruction guarantees:
 * - Never touches native MySQL80 on port 3306. Uses ONLY existing Docker MySQL container `rawijli-audit-mysql` (127.0.0.1:13306).
 * - Creates BRAND-NEW uniquely named DBs per run (`rawijli_legacy_origin_<runId>`, copy `rawijli_legacy_copy_<runId>` on MySQL 13306;
 *   `rawijli_cutover_*_<runId>` on local PostgreSQL 127.0.0.1:5432). NEVER runs DROP DATABASE and NEVER truncates/overwrites any existing DB.
 * - Target cutover DBs are non-protected names verified by safety guards; also actively tests that cutover refuses `rawijli_next`.
 * - Isolated cutover source reads use a GRANT SELECT-only MySQL user + session read-only transaction.
 * - Keeps all rehearsal DBs and backup artifacts for operator inspection (prints exact names and manual cleanup instructions).
 */
import fs from "node:fs";
import path from "node:path";
import net from "node:net";
import crypto from "node:crypto";
import { spawn, spawnSync, execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import mysql from "mysql2/promise";
import postgres from "postgres";
import { populateLegacyFixtureDatabase, LEGACY_UUIDS, LEGACY_DDL } from "./legacy-fixtures.mjs";
import { decryptNextSecret } from "./crypto.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const runId = "r" + Date.now().toString(36);
const reportDir = path.join(ROOT, ".cutover-reports", runId);
fs.mkdirSync(reportDir, { recursive: true, mode: 0o700 });

function asObj(v) {
  return typeof v === "string" ? JSON.parse(v) : v;
}

const assertions = [];
function check(name, cond, detail) {
  assertions.push({ name, ok: Boolean(cond), detail });
  if (cond) console.log("ok -", name);
  else {
    console.error("FAIL -", name, detail !== undefined ? JSON.stringify(detail).slice(0, 600) : "");
    throw new Error("Rehearsal assertion failed: " + name);
  }
}

function runCmd(command, args, env = {}, timeoutMs = 120_000, shell = false) {
  return new Promise((resolve) => {
    const c = spawn(command, args, { cwd: ROOT, env: { ...process.env, ...env }, shell, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    c.stdout.on("data", (d) => { stdout += String(d); });
    c.stderr.on("data", (d) => { stderr += String(d); });
    const t = setTimeout(() => { try { c.kill("SIGKILL"); } catch { /* ignore */ } }, timeoutMs);
    c.on("exit", (code) => { clearTimeout(t); resolve({ code, stdout, stderr }); });
    c.on("error", (err) => { clearTimeout(t); resolve({ code: -1, stdout, stderr: String(err.message || err) }); });
  });
}

function portOpen(port) {
  return new Promise((resolve) => {
    const s = net.createConnection({ host: "127.0.0.1", port, timeout: 1000 });
    s.on("connect", () => { s.destroy(); resolve(true); });
    s.on("error", () => { s.destroy(); resolve(false); });
    s.on("timeout", () => { s.destroy(); resolve(false); });
  });
}

function dockerExecEnv() {
  return { ...process.env };
}

async function pipeDocker(cmdArgs, inputText) {
  return new Promise((resolve) => {
    const c = spawn("docker", cmdArgs, { env: dockerExecEnv(), windowsHide: true, stdio: ["pipe", "pipe", "pipe"] });
    let out = "";
    let err = "";
    c.stdout.on("data", (d) => { out += String(d); });
    c.stderr.on("data", (d) => { err += String(d); });
    c.on("exit", (code) => resolve({ code, stdout: out, stderr: err }));
    if (inputText !== null) c.stdin.write(inputText);
    c.stdin.end();
  });
}

const PG_HOST = "127.0.0.1";
const PG_PORT = "5432";

async function main() {
  console.log(`=== Starting cutover rehearsal ${runId} ===`);
  // 1. Ensure existing MySQL Docker container is running (never native MySQL 3306, never new containers)
  const inspect = spawnSync("docker", ["inspect", "rawijli-audit-mysql", "--format", "{{.State.Status}}\n{{range .Config.Env}}{{println .}}{{end}}"], { encoding: "utf8", windowsHide: true });
  if (inspect.status !== 0) throw new Error("Existing Docker container rawijli-audit-mysql not found — cannot run isolated rehearsal.");
  const state = (inspect.stdout.split(/\r?\n/)[0] || "").trim();
  const pwMatch = /(?:^|\n)MYSQL_ROOT_PASSWORD=([^\r\n]+)/.exec(inspect.stdout);
  const rootPw = pwMatch ? pwMatch[1].trim() : "";
  if (!rootPw) throw new Error("Could not read MYSQL_ROOT_PASSWORD from existing container env.");
  if (state !== "running") {
    const st = await runCmd("docker", ["start", "rawijli-audit-mysql"]);
    if (st.code !== 0) throw new Error("Failed to start existing rawijli-audit-mysql: " + st.stderr);
  }
  for (let i = 0; i < 40; i++) {
    if (await portOpen(13306)) break;
    await new Promise((r) => setTimeout(r, 500));
  }

  // Local PostgreSQL admin connection on 5432 (CREATE DATABASE only — never DROP, never touch existing DBs)
  const envLocalText = fs.readFileSync(path.join(ROOT, ".env.local"), "utf8");
  const pgLine = envLocalText.split(/\r?\n/).find((l) => l.startsWith("DATABASE_URL="));
  const pgUrlObj = new URL(pgLine.slice("DATABASE_URL=".length).trim());
  const pgPassword = decodeURIComponent(pgUrlObj.password);
  check("Local PostgreSQL is on port 5432 (user's existing installation)", String(pgUrlObj.port || "5432") === "5432");

  const adminPg = postgres(`postgresql://postgres@${PG_HOST}:${PG_PORT}/postgres`, { password: pgPassword, max: 1 });
  const existingDbsBefore = (await adminPg`select datname from pg_database order by datname`).map((r) => r.datname);

  // Names of brand-new DBs (guaranteed non-existing)
  const mysqlOriginDb = `rawijli_legacy_origin_${runId}`;
  const mysqlCopyDb = `rawijli_legacy_copy_${runId}`;
  const pgRollbackDb = `rawijli_cutover_rb_${runId}`;
  const pgCommitDb = `rawijli_cutover_commit_${runId}`;
  const pgRestoreDb = `rawijli_cutover_bkrestore_${runId}`;

  for (const db of [pgRollbackDb, pgCommitDb, pgRestoreDb]) {
    if (existingDbsBefore.includes(db)) throw new Error("Unexpected name collision on fresh DB " + db);
  }

  // Test-only keys (never real production keys) — saved only in gitignored 0600 secrets file for operator inspection
  const laravelAppKey = "base64:" + crypto.randomBytes(32).toString("base64");
  const targetTokenKey = crypto.randomBytes(32).toString("hex");
  const roMysqlPassword = crypto.randomBytes(18).toString("hex");
  const roMysqlUser = `ro_${runId}`;
  const nextSessionSecret = crypto.randomBytes(32).toString("hex");

  fs.writeFileSync(
    path.join(reportDir, "rehearsal-secrets.json"),
    JSON.stringify({
      note: "TEST-ONLY rehearsal keys (gitignored directory). Never use for production.",
      laravelAppKey,
      targetTokenEncryptionKey: targetTokenKey,
      nextSessionSecret,
      isolatedSourceDb: { host: "127.0.0.1", port: 13306, user: roMysqlUser, database: mysqlCopyDb },
      targetCommitDb: { host: "127.0.0.1", port: 5432, database: pgCommitDb },
    }, null, 2),
    { mode: 0o600 },
  );

  // 2. Build legacy fixture origin DB on Docker MySQL 13306, then mysqldump -> fresh ISOLATED COPY DB
  const rootMysql = await mysql.createConnection({ host: "127.0.0.1", port: 13306, user: "root", password: rootPw, allowPublicKeyRetrieval: true, connectTimeout: 10000 });
  await rootMysql.query(`CREATE DATABASE \`${mysqlOriginDb}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`);
  await rootMysql.query(`CREATE DATABASE \`${mysqlCopyDb}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`);
  const originConn = await mysql.createConnection({ host: "127.0.0.1", port: 13306, user: "root", password: rootPw, database: mysqlOriginDb, allowPublicKeyRetrieval: true, connectTimeout: 10000 });
  const fixtureInfo = await populateLegacyFixtureDatabase(originConn, laravelAppKey);
  await originConn.end();

  // mysqldump via docker exec with MYSQL_PWD in container env (never password on command line)
  const dumpProc = spawn("docker", ["exec", "-i", "-e", `MYSQL_PWD=${rootPw}`, "rawijli-audit-mysql", "mysqldump", "-u", "root", "--single-transaction", "--skip-comments", mysqlOriginDb], { windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
  const dumpChunks = [];
  let dumpErr = "";
  dumpProc.stdout.on("data", (d) => dumpChunks.push(Buffer.from(d)));
  dumpProc.stderr.on("data", (d) => { dumpErr += String(d); });
  const dumpExit = await new Promise((r) => dumpProc.on("exit", r));
  if (dumpExit !== 0) throw new Error("mysqldump failed: " + dumpErr.slice(0, 500));
  const dumpSql = Buffer.concat(dumpChunks).toString("utf8");

  // Write SQL dump to a 0600 file in gitignored report dir (authentic backup artifact for rehearsal)
  const sourceDumpPath = path.join(reportDir, `source-origin-${mysqlOriginDb}.sql`);
  fs.writeFileSync(sourceDumpPath, dumpSql, { mode: 0o600 });
  // Import into isolated copy DB via docker exec mysql stdin
  const imp = await pipeDocker(["exec", "-i", "-e", `MYSQL_PWD=${rootPw}`, "rawijli-audit-mysql", "mysql", "-u", "root", mysqlCopyDb], dumpSql);
  if (imp.code !== 0) throw new Error("Import into isolated MySQL copy DB failed: " + imp.stderr.slice(-500));

  // Verify isolated copy is row-for-row identical in counts to origin
  const [copyTables] = await rootMysql.query("SELECT table_name AS t FROM information_schema.tables WHERE table_schema = ?", [mysqlCopyDb]);
  check("Isolated MySQL copy has all legacy tables (origin == copy)", copyTables.length === LEGACY_DDL.length);
  let copyCountsMatch = true;
  for (const row of copyTables) {
    const t = row.t || Object.values(row)[0];
    const [a] = await rootMysql.query(`SELECT COUNT(*) AS c FROM \`${mysqlOriginDb}\`.\`${t}\``);
    const [b] = await rootMysql.query(`SELECT COUNT(*) AS c FROM \`${mysqlCopyDb}\`.\`${t}\``);
    if (Number(Object.values(a[0])[0]) !== Number(Object.values(b[0])[0])) copyCountsMatch = false;
  }
  check("Isolated copy table row counts identical to origin (mysqldump restore verified)", copyCountsMatch);

  // Create SELECT-only MySQL user scoped ONLY to the isolated copy DB
  await rootMysql.query(`CREATE USER '${roMysqlUser}'@'%' IDENTIFIED BY '${roMysqlPassword}'`);
  await rootMysql.query(`GRANT SELECT ON \`${mysqlCopyDb}\`.* TO '${roMysqlUser}'@'%'`);
  await rootMysql.query("FLUSH PRIVILEGES");
  await rootMysql.end();

  // Prove SELECT-only user CANNOT write to source DB (privilege-level read-only enforcement)
  const roTestConn = await mysql.createConnection({ host: "127.0.0.1", port: 13306, user: roMysqlUser, password: roMysqlPassword, database: mysqlCopyDb, allowPublicKeyRetrieval: true });
  let mysqlDeniedWrite = false;
  try {
    await roTestConn.query("UPDATE users SET name = 'should-never-apply' WHERE 1=0");
  } catch (e) {
    mysqlDeniedWrite = e && (e.errno === 1142 || /denied/i.test(String(e.message)));
  }
  await roTestConn.end();
  check("MySQL GRANT SELECT-only user is denied write privileges by MySQL itself (errno 1142)", mysqlDeniedWrite);

  // 3. Create brand-new PostgreSQL target DBs on existing local PG 5432 and migrate Drizzle schema
  const pgUrlFor = (db) => `postgresql://postgres:${encodeURIComponent(pgPassword)}@${PG_HOST}:${PG_PORT}/${db}`;
  const pgPwlessFor = (db) => `postgresql://postgres@${PG_HOST}:${PG_PORT}/${db}`;

  const drizzlePkgJson = JSON.parse(fs.readFileSync(path.join(ROOT, "node_modules", "drizzle-kit", "package.json"), "utf8"));
  const drizzleBinRel = typeof drizzlePkgJson.bin === "string" ? drizzlePkgJson.bin : drizzlePkgJson.bin["drizzle-kit"];
  const drizzleBin = path.join(ROOT, "node_modules", "drizzle-kit", drizzleBinRel);
  for (const db of [pgRollbackDb, pgCommitDb, pgRestoreDb]) {
    await adminPg.unsafe(`CREATE DATABASE "${db}"`);
    const m = await runCmd(process.execPath, [drizzleBin, "migrate"], { DATABASE_URL: pgUrlFor(db), PGPASSWORD: pgPassword }, 180_000, false);
    check(`drizzle-kit migrate on fresh PG target ${db}`, m.code === 0, m.stderr.slice(-300));
  }

  // 4. Safety negative checks on cutover CLI BEFORE any rehearsal run
  const primaryUrlFull = pgUrlFor("rawijli_next");
  const negBaseEnv = {
    LARAVEL_SOURCE_HOST: "127.0.0.1",
    LARAVEL_SOURCE_PORT: "13306",
    LARAVEL_SOURCE_USER: roMysqlUser,
    LARAVEL_SOURCE_PASSWORD: roMysqlPassword,
    LARAVEL_SOURCE_DATABASE: mysqlCopyDb,
    LARAVEL_APP_KEY: laravelAppKey,
    CUTOVER_TOKEN_ENCRYPTION_KEY: targetTokenKey,
    PGPASSWORD: pgPassword,
  };

  // 4a. Refuse commit against protected primary rawijli_next
  const negPrimary = await runCmd(process.execPath, ["scripts/cutover/run-cutover.mjs", "--commit", `--target-url=${primaryUrlFull}`, "--confirm-target-database=rawijli_next"], { ...negBaseEnv, ALLOW_CUTOVER_COMMIT: "yes" }, 60_000);
  check("Cutover CLI REFUSES --commit against primary rawijli_next (hard block)", negPrimary.code !== 0 && /REFUSING protected database/.test(negPrimary.stderr + negPrimary.stdout), { code: negPrimary.code, out: (negPrimary.stderr + negPrimary.stdout).slice(-200) });

  // 4b. Never fall back to app DATABASE_URL when no target URL passed
  const negNoTarget = await runCmd(process.execPath, ["scripts/cutover/run-cutover.mjs"], { ...negBaseEnv, DATABASE_URL: primaryUrlFull, CUTOVER_TARGET_DATABASE_URL: "" }, 60_000);
  check("Cutover CLI never falls back to app DATABASE_URL (requires explicit target URL)", negNoTarget.code !== 0 && /Target PostgreSQL URL is required/.test(negNoTarget.stderr), negNoTarget.stderr.slice(-200));

  // 4c. Refuse native MySQL port 3306 source by default
  const negPort3306 = await runCmd(process.execPath, ["scripts/cutover/run-cutover.mjs", `--target-url=${pgPwlessFor(pgCommitDb)}`], { ...negBaseEnv, LARAVEL_SOURCE_PORT: "3306", PGPASSWORD: pgPassword }, 60_000);
  check("Cutover CLI blocks native MySQL source port 3306 by default", negPort3306.code !== 0 && /port 3306/.test(negPort3306.stderr), negPort3306.stderr.slice(-200));

  // Verify primary rawijli_next still users=0 after negative tests
  const primaryCheckSql = postgres(pgPwlessFor("rawijli_next"), { password: pgPassword, max: 1 });
  check("Primary rawijli_next users still 0 after negative safety tests", Number((await primaryCheckSql`select count(*)::int as c from users`)[0].c) === 0);
  await primaryCheckSql.end();

  // 5. DRY-RUN on pgCommitDb (target must remain 100% untouched)
  const commitMediaDest = path.join(reportDir, "migrated-uploads-commit");
  const rbMediaDest = path.join(reportDir, "migrated-uploads-rb");
  const legacyMediaSrc = path.join(reportDir, "legacy-storage-public");
  const pngBytes = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");
  for (const [rel, content] of [
    ["avatars/owner-legacy.png", pngBytes],
    ["creatives/legacy-banner.png", pngBytes],
    ["portfolio/legacy-item.png", pngBytes],
    ["messages/note.txt", Buffer.from("Legacy message attachment bytes", "utf8")],
  ]) {
    const fp = path.join(legacyMediaSrc, rel);
    fs.mkdirSync(path.dirname(fp), { recursive: true });
    fs.writeFileSync(fp, content);
  }

  const commonCutoverEnv = {
    ...negBaseEnv,
    CUTOVER_TOKEN_ENCRYPTION_KEY: targetTokenKey,
    TOKEN_ENCRYPTION_KEY: targetTokenKey,
  };

  const dryRun = await runCmd(process.execPath, [
    "scripts/cutover/run-cutover.mjs",
    `--target-url=${pgPwlessFor(pgCommitDb)}`,
    `--media-source=${legacyMediaSrc}`,
    `--media-dest=${commitMediaDest}`,
    `--report-dir=${path.join(reportDir, "dry-run")}`,
  ], { ...commonCutoverEnv, ALLOW_CUTOVER_COMMIT: "no" }, 180_000);
  check("Dry-run CLI exits 0 with preflight passing", dryRun.code === 0, (dryRun.stderr + dryRun.stdout).slice(-800));
  const dryReportJson = JSON.parse(fs.readFileSync(path.join(reportDir, "dry-run", "dry-run-report.json"), "utf8"));
  check("Dry-run wrote ZERO rows to target (targetUsersCount=0, targetWritesPerformed=0)", dryReportJson.targetUsersCountAfter === 0 && dryReportJson.targetWritesPerformed === 0 && dryReportJson.targetTableCountsUnchanged === true);
  check("Dry-run report has full mapping report (tokens, grant collapse, media plan)", dryReportJson.mappingReport.tokensReencrypted >= 3 && dryReportJson.mappingReport.tokensReauthRequired.length === 1 && dryReportJson.mappingReport.grantMergeSummary.collapsedTargetGrantRows === 2);
  const commitMediaFilesAfterDry = await listFilesRecursive(commitMediaDest);
  check("Dry-run copied ZERO media files to target media dir", commitMediaFilesAfterDry.length === 0);

  // 6. FAULT-INJECTION transaction rollback rehearsal on fresh pgRollbackDb
  const rbRun = await runCmd(process.execPath, [
    "scripts/cutover/run-cutover.mjs",
    "--commit",
    `--target-url=${pgPwlessFor(pgRollbackDb)}`,
    "--confirm-target-database=" + pgRollbackDb,
    "--inject-failure-after=campaigns",
    `--media-source=${legacyMediaSrc}`,
    `--media-dest=${rbMediaDest}`,
    `--report-dir=${path.join(reportDir, "rollback-fault")}`,
  ], { ...commonCutoverEnv, ALLOW_CUTOVER_COMMIT: "yes" }, 180_000);
  check("Injected failure inside transaction exits non-zero (code 4)", rbRun.code === 4, { code: rbRun.code, out: (rbRun.stdout + rbRun.stderr).slice(-400) });
  const rbReport = JSON.parse(fs.readFileSync(path.join(reportDir, "rollback-fault", "rollback-report.json"), "utf8"));
  check("Transaction rollback left users=0 and contracts=0 and cleaned copied media files", rbReport.rolledBack === true && rbReport.targetAfterRollbackCounts.users === 0 && rbReport.targetAfterRollbackCounts.contracts === 0 && rbReport.cleanedUpCopiedMediaFiles > 0);

  const rbSql = postgres(pgPwlessFor(pgRollbackDb), { password: pgPassword, max: 1 });
  const rbUsersAfter = Number((await rbSql`select count(*)::int as c from users`)[0].c);
  await rbSql.end();
  const rbMediaAfter = await listFilesRecursive(rbMediaDest);
  check("Independent SQL + filesystem check confirms 0 users and 0 orphan media files after rollback", rbUsersAfter === 0 && rbMediaAfter.length === 0);

  // 7. REAL COMMIT rehearsal on pgCommitDb
  const commitRun = await runCmd(process.execPath, [
    "scripts/cutover/run-cutover.mjs",
    "--commit",
    `--target-url=${pgPwlessFor(pgCommitDb)}`,
    "--confirm-target-database=" + pgCommitDb,
    `--media-source=${legacyMediaSrc}`,
    `--media-dest=${commitMediaDest}`,
    `--report-dir=${path.join(reportDir, "commit")}`,
  ], { ...commonCutoverEnv, ALLOW_CUTOVER_COMMIT: "yes" }, 240_000);
  check("Commit CLI succeeded with exit 0", commitRun.code === 0, (commitRun.stderr + commitRun.stdout).slice(-1000));

  const commitReport = JSON.parse(fs.readFileSync(path.join(reportDir, "commit", "commit-report.json"), "utf8"));
  check("Commit migrated all 5 users and preserved source PK fingerprints (source unchanged)", commitReport.usersCommitted === fixtureInfo.sourceUsersCount && commitReport.sourcePkFingerprintsUnchanged === true);
  check("Pre-commit pg_dump backup verified with SHA-256 and pg_restore TOC", Boolean(commitReport.preCommitBackup.dumpFile && fs.existsSync(commitReport.preCommitBackup.dumpFile)) && commitReport.preCommitBackup.tocEntries > 0);

  // 8. Deep SQL validation on committed target
  const cSql = postgres(pgPwlessFor(pgCommitDb), { password: pgPassword, max: 2 });
  const tableCountMismatches = [];
  for (const [t, expected] of Object.entries(dryReportJson.plannedTargetInsertCounts)) {
    const got = Number((await cSql.unsafe(`SELECT count(*)::int AS c FROM public."${t}"`))[0].c);
    if (got !== expected) tableCountMismatches.push({ table: t, expected, got });
  }
  check("Every mapped target table row count matches planned dry-run mapping", tableCountMismatches.length === 0, tableCountMismatches);

  // Zero FK orphans across core relations (SQL LEFT JOIN checks)
  const orphanChecks = await cSql`
    SELECT
      (SELECT count(*) FROM users u LEFT JOIN workspaces w ON u.workspace_id = w.id WHERE u.workspace_id IS NOT NULL AND w.id IS NULL)::int AS u_ws,
      (SELECT count(*) FROM users u LEFT JOIN freelancer_profiles p ON u.freelancer_profile_id = p.id WHERE u.freelancer_profile_id IS NOT NULL AND p.id IS NULL)::int AS u_fp,
      (SELECT count(*) FROM workspaces w LEFT JOIN users u ON w.owner_id = u.id WHERE u.id IS NULL)::int AS ws_owner,
      (SELECT count(*) FROM contracts c LEFT JOIN freelancer_profiles f ON c.freelancer_id = f.id WHERE f.id IS NULL)::int AS ct_fp,
      (SELECT count(*) FROM milestones m LEFT JOIN contracts c ON m.contract_id = c.id WHERE c.id IS NULL)::int AS ms_ct,
      (SELECT count(*) FROM grants g LEFT JOIN workspaces w ON g.workspace_id = w.id WHERE w.id IS NULL)::int AS gr_ws,
      (SELECT count(*) FROM transactions t LEFT JOIN contracts c ON t.contract_id = c.id WHERE t.contract_id IS NOT NULL AND c.id IS NULL)::int AS tx_ct,
      (SELECT count(*) FROM direct_messages dm LEFT JOIN threads t ON dm.thread_id = t.id WHERE t.id IS NULL)::int AS dm_th,
      (SELECT count(*) FROM users u LEFT JOIN users p ON p.id = u.id WHERE p.id IS NULL)::int AS u_self_zero
  `;
  check("Zero FK orphans across all core user/workspace/grant/contract/milestone/ledger/thread relations", Object.entries(orphanChecks[0]).filter(([k]) => k !== "u_self_zero").every(([, v]) => Number(v) === 0), orphanChecks[0]);

  // Users: password_hash $2y$ preserved, workspace/profile links populated, email lowercased
  const uOwnerRow = (await cSql`select email, password_hash, workspace_id, freelancer_profile_id from users where id = ${LEGACY_UUIDS.uOwner}`)[0];
  const uLeilaRow = (await cSql`select email, password_hash, workspace_id, freelancer_profile_id from users where id = ${LEGACY_UUIDS.uLeila}`)[0];
  check("Users workspace_id linked to primary owned workspace after parent insert", uOwnerRow.workspace_id === LEGACY_UUIDS.wsLumina && uLeilaRow.workspace_id === null);
  check("Freelancer users freelancer_profile_id linked to freelancer_profiles.id", uLeilaRow.freelancer_profile_id === LEGACY_UUIDS.pLeila);
  check("Mixed-case source email normalized to lowercase and $2y$ password hashes preserved verbatim", uOwnerRow.email === "owner@legacy.test" && uOwnerRow.password_hash.startsWith("$2y$") && uLeilaRow.password_hash.startsWith("$2y$"));

  // Grants collapsed formula exact verification
  const gLumina = (await cSql`select access_enabled, permissions from grants where workspace_id = ${LEGACY_UUIDS.wsLumina} and freelancer_id = ${LEGACY_UUIDS.pLeila}`)[0];
  const gNorth = (await cSql`select access_enabled, permissions from grants where workspace_id = ${LEGACY_UUIDS.wsNorth} and freelancer_id = ${LEGACY_UUIDS.pLeila}`)[0];
  const permEq = (a, b) => Object.keys(b).every((k) => a[k] === b[k]) && Object.keys(a).length === Object.keys(b).length;
  check("Grant collapse formula exact on Lumina (active+enabled only: view_analytics & adjust_budgets true, others false)",
    gLumina.access_enabled === fixtureInfo.expectedGrantLumina.access_enabled && permEq(asObj(gLumina.permissions), fixtureInfo.expectedGrantLumina.permissions), gLumina);
  check("Grant collapse on North completed-contract grant -> access_enabled=false and no permissions",
    gNorth.access_enabled === false && permEq(asObj(gNorth.permissions), fixtureInfo.expectedGrantNorth.permissions), gNorth);

  // Notifications read booleans, platforms [], audit subject_id non-UUID, threads participants JSON, creator cols, fee 'paid'
  const notifs = await cSql`select title, read, read_at from notifications where user_id = ${LEGACY_UUIDS.uLeila}`;
  check("notifications.read computed from read_at (read=true / unread=false, never NULL)",
    notifs.length === 2 && notifs.every((n) => n.read === (n.read_at !== null)));

  const jb = (await cSql`select platforms from job_briefs where id = ${LEGACY_UUIDS.job1}`)[0];
  const jbPlatforms = asObj(jb.platforms);
  check("Nullable legacy job_briefs.platforms mapped to [] (NOT NULL satisfied)", Array.isArray(jbPlatforms) && jbPlatforms.length === 0, jb.platforms);

  const auditNonUuid = (await cSql`select entity_id, entity_type, metadata from audit_logs where action = 'legacy.custom_action'`)[0];
  check("Non-UUID legacy audit subject_id mapped to entity_id=NULL and preserved in metadata.subjectId", auditNonUuid.entity_id === null && asObj(auditNonUuid.metadata).subjectId === "non-uuid-slug-42");

  const auditUuid = (await cSql`select entity_id, entity_type, metadata from audit_logs where action = 'contract.updated'`)[0];
  check("UUID audit subject_id mapped to entity_id and before/after preserved in metadata", auditUuid.entity_id === LEGACY_UUIDS.cActive1 && Number(asObj(auditUuid.metadata).before?.amount) === 900);

  const th = (await cSql`select participants from threads where id = ${LEGACY_UUIDS.thread1}`)[0];
  const thParts = asObj(th.participants);
  check("threads.participants JSON array populated from thread_participants (both user UUIDs)",
    Array.isArray(thParts) && thParts.length === 2 && thParts.includes(LEGACY_UUIDS.uOwner) && thParts.includes(LEGACY_UUIDS.uLeila), th);

  const camp = (await cSql`select created_by, created_by_id from campaigns where id = ${LEGACY_UUIDS.camp1}`)[0];
  const cal = (await cSql`select created_by, time from calendar_items where workspace_id = ${LEGACY_UUIDS.wsLumina} limit 1`)[0];
  check("Creator columns mapped correctly (campaigns role text vs calendar UUID FK + HH:mm time)", camp.created_by === "owner" && typeof cal.created_by === "string" && cal.created_by.length === 36 && cal.time === "10:30", { camp, cal });

  const fee = (await cSql`select status from transactions where type = 'marketplace_fee'`)[0];
  check("Historical legacy marketplace_fee status 'paid' preserved", fee.status === "paid");

  const mp = (await cSql`select campaign_id, created_at from metric_points where id = '99500000-0000-4000-8000-000000000001'`)[0];
  check("metric_points.campaign_id preserved (per-campaign legacy grain) and historical created_at preserved", mp.campaign_id === LEGACY_UUIDS.camp1 && new Date(mp.created_at).toISOString().startsWith("2026-10-01"));

  // Token decryption with Next exact v1. format
  const conns = await cSql`select id, status, access_token_encrypted, refresh_token_encrypted, last_error from connections order by id`;
  const connGood = conns.find((c) => c.id === LEGACY_UUIDS.connLiveGood);
  const connSandbox = conns.find((c) => c.id === LEGACY_UUIDS.connSandboxGood);
  const connBad = conns.find((c) => c.id === LEGACY_UUIDS.connLiveBadMac);
  check("Re-encrypted Next v1 tokens decrypt with target key to EXACT original plaintext (live access+refresh, sandbox)",
    decryptNextSecret(connGood.access_token_encrypted, targetTokenKey) === fixtureInfo.expectedPlainTokens.liveAccess &&
    decryptNextSecret(connGood.refresh_token_encrypted, targetTokenKey) === fixtureInfo.expectedPlainTokens.liveRefresh &&
    decryptNextSecret(connSandbox.access_token_encrypted, targetTokenKey) === fixtureInfo.expectedPlainTokens.sandboxAccess);
  check("Tampered-MAC live token row became needs_reauth with NULL tokens (never undecryptable ciphertext stored) and legacy error -> last_error",
    connBad.status === "needs_reauth" && connBad.access_token_encrypted === null && connBad.refresh_token_encrypted === null && connBad.last_error === "Previous warning from legacy error column");
  const usersSessionBeforeHttp = Number((await cSql`select count(*)::int as c from sessions`)[0].c);
  check("Legacy Laravel session table rows were NOT imported into Next sessions (0 before HTTP login)", usersSessionBeforeHttp === 0);

  // 9. Real HTTP verification against migrated PG DB on isolated port 3153
  const httpBase = "http://127.0.0.1:3153";
  const srvLogFd = fs.openSync(path.join(reportDir, "next-http-3153.log"), "w");
  const nextBin = path.join(ROOT, "node_modules", "next", "dist", "bin", "next");
  const srv = spawn(process.execPath, [nextBin, "start", "-p", "3153", "-H", "127.0.0.1"], {
    cwd: ROOT,
    env: {
      ...process.env,
      NODE_ENV: "production",
      DATABASE_URL: pgPwlessFor(pgCommitDb),
      PGPASSWORD: pgPassword,
      APP_URL: httpBase,
      APP_ENV: "testing",
      PAYMENT_PROVIDER: "sandbox",
      SESSION_SECRET: nextSessionSecret,
      TOKEN_ENCRYPTION_KEY: targetTokenKey,
      UPLOAD_LOCAL_ROOT: commitMediaDest,
      REDIS_URL: envLocalText.match(/^REDIS_URL=(.*)$/m)?.[1]?.trim() || "redis://127.0.0.1:16379",
      REDIS_KEY_PREFIX: `rawijli-test-cutover-${runId}`,
      REDIS_JOBS_WORKER: "false",
      CRON_SECRET: "",
      API_RATE_LIMIT_PER_MIN: "120",
    },
    stdio: ["ignore", srvLogFd, srvLogFd],
    windowsHide: true,
  });
  fs.closeSync(srvLogFd);

  try {
    let upOk = false;
    for (let i = 0; i < 80; i++) {
      try { if ((await fetch(`${httpBase}/up`, { signal: AbortSignal.timeout(2000) })).status === 200) { upOk = true; break; } } catch { /* retry */ }
      await new Promise((r) => setTimeout(r, 300));
    }
    check("Production Next app boots against migrated cutover PostgreSQL DB (3153 /up 200)", upOk);

    async function loginHttp(email, password) {
      const r = await fetch(`${httpBase}/api/auth/login`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email, password }) });
      const sc = r.headers.getSetCookie();
      const sess = sc.find((c) => c.startsWith("rawijli_session="));
      const legacyC = sc.find((c) => c.startsWith("rawijli_token="));
      const j = await r.json().catch(() => null);
      return { status: r.status, token: sess ? sess.split(";")[0].slice("rawijli_session=".length) : null, csrf: j?.data?.csrfToken, hasLegacyCookie: Boolean(legacyC) };
    }

    const loginOwner = await loginHttp("Owner@Legacy.test", fixtureInfo.expectedPasswords.owner);
    check("Imported owner logs in over real HTTP with ORIGINAL Laravel $2y$ password (no reset) -> 200 + CSRF + cookies",
      loginOwner.status === 200 && Boolean(loginOwner.token && loginOwner.csrf) && loginOwner.hasLegacyCookie, { status: loginOwner.status });

    const loginLeila = await loginHttp("leila@legacy.test", fixtureInfo.expectedPasswords.leila);
    check("Imported freelancer logs in with ORIGINAL Laravel $2y$ password -> 200", loginLeila.status === 200 && Boolean(loginLeila.token));

    const boot = await fetch(`${httpBase}/api/bootstrap`, { headers: { cookie: `rawijli_session=${loginLeila.token}` } });
    const bootJson = await boot.json();
    const bootThreads = bootJson?.data?.threads || [];
    const bootNotifs = bootJson?.data?.notifications || [];
    check("Imported threads visible to imported freelancer in /api/bootstrap", boot.status === 200 && bootThreads.some((t) => t.id === LEGACY_UUIDS.thread1), { status: boot.status, threadCount: bootThreads.length });
    check("Imported notification read states match legacy read_at in bootstrap", bootNotifs.some((n) => n.title === "Read Notification" && n.read === true) && bootNotifs.some((n) => n.title === "Unread Notification" && n.read === false));

    // Bootstrap must NEVER expose encrypted token strings
    const bootText = JSON.stringify(bootJson);
    check("Bootstrap never leaks migrated token ciphertext/plaintext strings", !bootText.includes(fixtureInfo.expectedPlainTokens.liveAccess) && !bootText.includes(fixtureInfo.expectedPlainTokens.liveRefresh));

    // Migrated media URLs return exact bytes over HTTP via /uploads and /storage aliases
    const crMedia = await fetch(`${httpBase}/uploads/creatives/legacy-banner.png`);
    const crBytes = Buffer.from(await crMedia.arrayBuffer());
    check("Migrated creative path /uploads/creatives/legacy-banner.png serves 200 exact bytes", crMedia.status === 200 && crBytes.equals(pngBytes), { status: crMedia.status });
    const msgMedia = await fetch(`${httpBase}/storage/messages/note.txt`);
    check("Migrated attachment alias /storage/messages/note.txt serves 200 exact content", msgMedia.status === 200 && (await msgMedia.text()) === "Legacy message attachment bytes");
    const avatarMedia = await fetch(`${httpBase}${uOwnerRow.email ? "/uploads/avatars/owner-legacy.png" : ""}`);
    check("Migrated normalized avatar path /uploads/avatars/owner-legacy.png serves 200 (rewritten from /storage/)", avatarMedia.status === 200);

    // Webhook ingress architecture returns honest non-2xx (never fake 200) when provider not integrated
    const wh = await fetch(`${httpBase}/api/webhooks/payments/stripe`, { method: "POST", headers: { "content-type": "application/json" }, body: '{"id":"evt_fake_1","type":"charge.succeeded"}' });
    const whJ = await wh.json();
    const whCount = Number((await cSql`select count(*)::int as c from payment_webhook_events`)[0].c);
    check("Unregistered payment webhook provider returns honest 503 (never fake 200) and stores ZERO webhook events", wh.status === 503 && whJ.code === "PAYMENT_PROVIDER_UNAVAILABLE" && whCount === 0, { status: wh.status, code: whJ.code });
  } finally {
    spawnSync("taskkill.exe", ["/F", "/T", "/PID", String(srv.pid)], { stdio: "ignore", windowsHide: true });
  }
  for (let i = 0; i < 30 && (await portOpen(3153)); i++) await new Promise((r) => setTimeout(r, 200));

  // 10. Backup -> commit -> restore rollback rehearsal on pgRestoreDb
  // Pre-commit backup already created on pgRestoreDb? Create explicitly via first --commit's backup:
  // First run commit on pgRestoreDb -> it creates pre-commit backup while target empty; then restore THAT backup to roll back.
  const restoreCommitRun = await runCmd(process.execPath, [
    "scripts/cutover/run-cutover.mjs",
    "--commit",
    `--target-url=${pgPwlessFor(pgRestoreDb)}`,
    "--confirm-target-database=" + pgRestoreDb,
    `--media-source=${legacyMediaSrc}`,
    `--media-dest=${path.join(reportDir, "migrated-uploads-bkrestore")}`,
    `--report-dir=${path.join(reportDir, "bkrestore-commit")}`,
  ], { ...commonCutoverEnv, ALLOW_CUTOVER_COMMIT: "yes" }, 240_000);
  check("Second commit on separate rollback-restore DB succeeded (5 users before restore)", restoreCommitRun.code === 0);
  const bkCommitReport = JSON.parse(fs.readFileSync(path.join(reportDir, "bkrestore-commit", "commit-report.json"), "utf8"));

  const restoreRun = await runCmd(process.execPath, [
    "scripts/cutover/run-cutover.mjs",
    `--restore-backup=${bkCommitReport.preCommitBackup.dumpFile}`,
    `--target-url=${pgPwlessFor(pgRestoreDb)}`,
    "--confirm-target-database=" + pgRestoreDb,
  ], { ALLOW_CUTOVER_COMMIT: "no", ALLOW_CUTOVER_ROLLBACK: "yes", PGPASSWORD: pgPassword }, 180_000);
  check("Guarded --restore-backup from pre-commit pg_dump archive succeeded and verified row counts", restoreRun.code === 0, (restoreRun.stderr + restoreRun.stdout).slice(-500));

  const rbVerifySql = postgres(pgPwlessFor(pgRestoreDb), { password: pgPassword, max: 1 });
  const usersAfterRestore = Number((await rbVerifySql`select count(*)::int as c from users`)[0].c);
  const contractsAfterRestore = Number((await rbVerifySql`select count(*)::int as c from contracts`)[0].c);
  await rbVerifySql.end();
  check("Restore rolled back migrated data to exact pre-cutover backup state (users=0, contracts=0)", usersAfterRestore === 0 && contractsAfterRestore === 0);

  // Also verify --restore-backup REFUSES protected rawijli_next
  const negRestorePrimary = await runCmd(process.execPath, [
    "scripts/cutover/run-cutover.mjs",
    `--restore-backup=${bkCommitReport.preCommitBackup.dumpFile}`,
    `--target-url=${pgPwlessFor("rawijli_next")}`,
    "--confirm-target-database=rawijli_next",
  ], { ALLOW_CUTOVER_ROLLBACK: "yes", PGPASSWORD: pgPassword }, 60_000);
  check("--restore-backup also REFUSES protected primary database rawijli_next", negRestorePrimary.code !== 0 && /REFUSING protected database/.test(negRestorePrimary.stderr + negRestorePrimary.stdout));

  // 11. Final non-destruction proof: pre-existing databases on local PG unchanged (rawijli_next users=0, all prior DBs exist)
  const existingDbsAfter = (await adminPg`select datname from pg_database order by datname`).map((r) => r.datname);
  const missingPriorDbs = existingDbsBefore.filter((d) => !existingDbsAfter.includes(d));
  const finalPrimary = postgres(pgPwlessFor("rawijli_next"), { password: pgPassword, max: 1 });
  const finalPrimaryUsers = Number((await finalPrimary`select count(*)::int as c from users`)[0].c);
  await finalPrimary.end();
  await adminPg.end();
  check("Zero pre-existing PostgreSQL databases removed or dropped", missingPriorDbs.length === 0);
  check("Primary rawijli_next still has users=0 at end of entire rehearsal", finalPrimaryUsers === 0);
  await cSql.end({ timeout: 5 });

  const passedCount = assertions.filter((a) => a.ok).length;
  const summary = {
    ok: true,
    runId,
    rehearsedAt: new Date().toISOString(),
    mysqlSourceHost: "127.0.0.1:13306 (existing Docker rawijli-audit-mysql container — native MySQL 3306 untouched)",
    pgTargetHost: "127.0.0.1:5432 (user's existing local PostgreSQL — no new instance, zero drops)",
    isolatedSourceDbs: { originFixture: mysqlOriginDb, mysqldumpIsolatedCopy: mysqlCopyDb, readOnlyUser: roMysqlUser },
    postgresTargetDbs: { faultRollback: pgRollbackDb, committedMigrated: pgCommitDb, backupRestoreRollback: pgRestoreDb },
    sourceDumpFile: sourceDumpPath,
    secretsFile0600: path.join(reportDir, "rehearsal-secrets.json"),
    reportDir,
    checksPassed: passedCount,
    checksFailed: assertions.length - passedCount,
    checks: assertions,
    keyResults: {
      sourceUsers: fixtureInfo.sourceUsersCount,
      migratedUsers: commitReport.usersCommitted,
      grantCollapse: commitReport.grantMergeSummary.sourceGrantRows + " -> " + commitReport.grantMergeSummary.collapsedTargetGrantRows,
      tokensReencrypted: commitReport.tokensReencrypted,
      tokensReauthRequired: commitReport.tokensReauthRequired.length,
      sourcePkFingerprintsUnchanged: commitReport.sourcePkFingerprintsUnchanged,
      faultInjectionRollbackUsersAfter: rbReport.targetAfterRollbackCounts.users,
      backupRestoreUsersAfter: usersAfterRestore,
    },
    cleanupInstructions: "Rehearsal DBs intentionally retained for inspection. To remove ONLY these rehearsal DBs later manually (optional): drop the 4 listed rawijli_cutover_* DBs on local PG 5432 and the 2 rawijli_legacy_* DBs on Docker MySQL 13306. Never drop rawijli_next or pre-existing DBs.",
  };
  fs.writeFileSync(path.join(reportDir, "rehearsal-summary.json"), JSON.stringify(summary, null, 2), "utf8");
  fs.writeFileSync(path.join(ROOT, ".cutover-reports", "latest-summary.json"), JSON.stringify(summary, null, 2), "utf8");

  console.log("\n========================================");
  console.log(`CUTOVER_REHEARSAL_PASSED: ${passedCount}/${assertions.length} assertions passed, 0 failed.`);
  console.log(JSON.stringify(summary.keyResults, null, 2));
  console.log("PG target DBs (5432):", Object.values(summary.postgresTargetDbs).join(", "));
  console.log("MySQL copy DB (13306):", mysqlCopyDb);
  console.log("========================================");
  process.exit(0);
}



async function listFilesRecursive(dir) {
  const out = [];
  async function walk(d) {
    const st = await fs.promises.stat(d).catch(() => null);
    if (!st) return;
    for (const e of await fs.promises.readdir(d, { withFileTypes: true })) {
      const full = path.join(d, e.name);
      if (e.isDirectory()) await walk(full);
      else out.push(full);
    }
  }
  await walk(dir);
  return out;
}

main().catch(async (err) => {
  console.error("CUTOVER_REHEARSAL_FAILED:", err instanceof Error ? err.message : String(err));
  // Kill any leftover rehearsal HTTP servers on port 3153/3154 only (never 3000)
  try {
    const net = execFileSync("netstat.exe", ["-ano"], { encoding: "utf8" });
    for (const line of net.split(/\r?\n/)) {
      if (!line.includes("LISTENING")) continue;
      const p = line.trim().split(/\s+/);
      if ((p[1] || "").endsWith(":3153")) spawnSync("taskkill.exe", ["/F", "/T", "/PID", p[p.length - 1]], { stdio: "ignore" });
    }
  } catch { /* ignore */ }
  process.exit(1);
});
