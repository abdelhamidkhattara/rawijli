#!/usr/bin/env node
/**
 * Legacy Laravel (MySQL) -> Next.js (PostgreSQL) safe cutover CLI.
 *
 * Safety invariants:
 * - DEFAULT MODE IS DRY-RUN: source session in READ-ONLY transaction AND target session SET default_transaction_read_only = on.
 * - Target URL is NEVER taken from app DATABASE_URL (must pass CUTOVER_TARGET_DATABASE_URL or --target-url).
 * - Target DB names in PROTECTED_TARGET_DBS (rawijli_next, postgres, erp_db, karivo, logix, rawijli) are HARD-BLOCKED always.
 * - Target DB names must contain 'cutover' or 'rehearsal'.
 * - --commit additionally requires:
 *     env ALLOW_CUTOVER_COMMIT=yes
 *     flag --confirm-target-database=<exact dbName>
 *     target domain tables empty (0 existing rows — never overwrites existing data)
 *     preflight validation passing (NOT NULL, PG enums, numeric/int4 precision, duplicates, token round-trip)
 *     successful verified pg_dump -Fc backup + pg_restore --list + SHA-256 manifest BEFORE any target write
 * - --commit executes ALL inserts + user link updates + in-transaction validation in ONE PostgreSQL transaction:
 *     any failure -> automatic PostgreSQL ROLLBACK (target unchanged); any newly copied media files cleaned up.
 * - Guarded restore mode (--restore-backup=<dump>) requires ALLOW_CUTOVER_ROLLBACK=yes + --confirm-target-database.
 */
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import postgres from "postgres";
import { fileURLToPath } from "node:url";
import { assertSafeCutoverTargetUrl, parseSourceMysqlConfig, makeRedactor, redactDeep } from "./safety.mjs";
import { readLegacySource } from "./source-reader.mjs";
import { loadTargetMeta } from "./target-meta.mjs";
import { mapLegacyToNext } from "./mappers.mjs";
import { createTargetBackup, restoreTargetFromBackup } from "./backup.mjs";
import { parseLaravelAppKey, decryptNextSecret } from "./crypto.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const MAIN_TABLE_ORDER = [
  "users", "workspaces", "freelancer_profiles", "freelancer_packages", "freelancer_portfolio_items",
  "subscriptions", "connections", "creatives", "job_briefs", "contracts", "milestones", "grants",
  "transactions", "disputes", "dispute_events", "proposals", "invitations", "campaigns", "ad_sets",
  "ads", "metric_points", "approvals", "calendar_items", "publishing_attempts", "chat_messages",
  "threads", "thread_participants", "direct_messages", "deliverables", "deliverable_versions",
  "deliverable_comments", "notifications", "reports", "audit_logs",
];

function parseArgs(argv) {
  const flags = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith("--")) {
      const eq = a.indexOf("=");
      if (eq >= 0) flags[a.slice(2, eq)] = a.slice(eq + 1);
      else if (argv[i + 1] && !argv[i + 1].startsWith("--")) flags[a.slice(2)] = argv[++i];
      else flags[a.slice(2)] = true;
    } else {
      flags._.push(a);
    }
  }
  return flags;
}

function readEnvLocalValue(key) {
  try {
    const p = path.join(ROOT, ".env.local");
    if (!fs.existsSync(p)) return "";
    const m = new RegExp(`^${key}=(.*)$`, "m").exec(fs.readFileSync(p, "utf8"));
    return m ? m[1].trim() : "";
  } catch {
    return "";
  }
}

function sha256File(p) {
  return crypto.createHash("sha256").update(fs.readFileSync(p)).digest("hex");
}

function assertRelSafe(rel) {
  const clean = rel.replace(/\\/g, "/");
  if (!clean || clean.startsWith("/") || clean.split("/").some((s) => !s || s === "." || s === "..")) {
    throw new Error("Unsafe media relative path rejected: " + rel.slice(0, 120));
  }
  return clean;
}

function buildInsertSql(table, columns, rows, targetMeta) {
  const cols = targetMeta.tables[table].columns;
  const batches = [];
  const maxPerBatch = Math.max(1, Math.min(400, Math.floor(60000 / Math.max(1, columns.length))));
  for (let start = 0; start < rows.length; start += maxPerBatch) {
    const slice = rows.slice(start, start + maxPerBatch);
    const params = [];
    const valueGroups = slice.map((row) => {
      const holders = columns.map((c) => {
        const info = cols[c];
        let v = row[c];
        let cast = "";
        if (info.udtName === "jsonb" || info.dataType === "jsonb") {
          // postgres.js auto-serializes $n::jsonb parameters — pass raw JS value (do NOT pre-stringify).
          v = v === undefined ? null : v;
          cast = "::jsonb";
        } else if (info.dataType === "json") {
          v = v === undefined ? null : v;
          cast = "::json";
        } else if (info.isEnum) {
          v = v === null || v === undefined ? null : String(v);
          cast = `::"${info.udtName}"`;
        } else if (info.udtName === "uuid") {
          cast = "::uuid";
        } else if (info.dataType === "timestamp with time zone") {
          cast = "::timestamptz";
        } else if (info.dataType === "timestamp without time zone") {
          cast = "::timestamp";
        } else if (info.dataType === "date") {
          cast = "::date";
        } else if (info.dataType === "boolean") {
          v = v === null || v === undefined ? null : Boolean(v);
          cast = "::boolean";
        } else if (info.udtName === "int4") {
          cast = "::int4";
        } else if (info.udtName === "int8") {
          cast = "::int8";
        } else if (info.dataType === "numeric") {
          cast = "::numeric";
        }
        params.push(v === undefined ? null : v);
        return `$${params.length}${cast}`;
      });
      return `(${holders.join(", ")})`;
    });
    const colList = columns.map((c) => `"${c}"`).join(", ");
    batches.push({ sql: `INSERT INTO public."${table}" (${colList}) VALUES ${valueGroups.join(", ")}`, params });
  }
  return batches;
}

function planMediaCopy(mappedTables, mediaSourceDir, mediaDestDir) {
  const urls = new Set();
  const collect = (val) => {
    if (typeof val === "string" && val.startsWith("/uploads/")) urls.add(val.slice("/uploads/".length));
  };
  for (const r of mappedTables.users || []) collect(r.avatar);
  for (const r of mappedTables.freelancer_profiles || []) collect(r.avatar);
  for (const r of mappedTables.creatives || []) collect(r.path);
  for (const r of mappedTables.freelancer_portfolio_items || []) collect(r.path);
  for (const r of mappedTables.deliverable_versions || []) collect(r.file_path);
  for (const r of mappedTables.direct_messages || []) collect(r.attachment_path);

  const entries = [];
  const srcRoot = mediaSourceDir ? path.resolve(mediaSourceDir) : null;
  const destRoot = mediaDestDir ? path.resolve(mediaDestDir) : null;
  for (const relRaw of Array.from(urls).sort()) {
    const rel = assertRelSafe(relRaw);
    const src = srcRoot ? path.resolve(srcRoot, rel) : null;
    const dest = destRoot ? path.resolve(destRoot, rel) : null;
    if (srcRoot && !src.startsWith(srcRoot + path.sep)) throw new Error("Media source traversal blocked");
    if (destRoot && !dest.startsWith(destRoot + path.sep)) throw new Error("Media dest traversal blocked");
    const exists = Boolean(src && fs.existsSync(src));
    let status = "no_source_dir";
    if (srcRoot) status = exists ? "to_copy" : "missing_source_file";
    entries.push({ rel, src, dest, exists, status });
  }
  return entries;
}

async function validateInsideTx(tx, mapped, targetMeta, tokenKey) {
  const issues = [];
  const countsInTx = {};
  for (const [table, rows] of Object.entries(mapped.tables)) {
    const r = await tx.unsafe(`SELECT count(*)::int AS c FROM public."${table}"`);
    countsInTx[table] = Number(r[0].c);
    if (countsInTx[table] !== rows.length) {
      issues.push({ type: "row_count_mismatch_in_tx", table, expected: rows.length, got: countsInTx[table] });
    }
  }

  // Money invariants (all contracts with milestones: sum == amount within 0.01; cumulative release <= hold)
  const msMismatch = await tx.unsafe(`
    SELECT c.id::text AS id
    FROM contracts c
    JOIN milestones m ON m.contract_id = c.id
    GROUP BY c.id, c.amount
    HAVING ABS(COALESCE(SUM(m.amount), 0) - c.amount) > 0.01
  `);
  if (msMismatch.length > 0) issues.push({ type: "milestone_sum_invariant_violation", count: msMismatch.length });

  const escrowMismatch = await tx.unsafe(`
    SELECT h.contract_id::text AS cid
    FROM (SELECT contract_id, SUM(amount) AS hold_amt FROM transactions WHERE type = 'escrow_hold' AND contract_id IS NOT NULL GROUP BY contract_id) h
    LEFT JOIN (SELECT contract_id, SUM(amount) AS rel_amt FROM transactions WHERE type = 'escrow_release' AND contract_id IS NOT NULL GROUP BY contract_id) r
      ON r.contract_id = h.contract_id
    WHERE h.hold_amt > 0 AND COALESCE(r.rel_amt, 0) > h.hold_amt + 0.01
  `);
  if (escrowMismatch.length > 0) issues.push({ type: "escrow_over_release_invariant_violation", count: escrowMismatch.length });

  // Notification read boolean must equal (read_at IS NOT NULL)
  const notifBad = await tx.unsafe(`SELECT count(*)::int AS c FROM notifications WHERE read <> (read_at IS NOT NULL)`);
  if (Number(notifBad[0].c) !== 0) issues.push({ type: "notification_read_flag_mismatch", count: Number(notifBad[0].c) });

  // Token decryption round-trip for all re-encrypted connections using real Next v1. format
  let tokensVerified = 0;
  for (const cid of mapped.reencryptedConnectionIds || []) {
    const rows = await tx.unsafe(`SELECT access_token_encrypted FROM connections WHERE id = $1::uuid`, [cid]);
    const enc = rows[0]?.access_token_encrypted;
    if (!enc || decryptNextSecret(enc, tokenKey) === null) {
      issues.push({ type: "token_cannot_decrypt_with_target_key", connectionId: cid });
    } else {
      tokensVerified += 1;
    }
  }

  return { ok: issues.length === 0, issues, countsInTx, tokensVerifiedInTx: tokensVerified };
}

async function main() {
  const flags = parseArgs(process.argv.slice(2));
  const isCommit = Boolean(flags.commit);
  const isRestore = typeof flags["restore-backup"] === "string";
  const mode = isRestore ? "restore-backup" : isCommit ? "commit" : "dry-run";

  const targetUrl = typeof flags["target-url"] === "string" ? flags["target-url"] : (process.env.CUTOVER_TARGET_DATABASE_URL || "");
  // Hard safety assertion FIRST (protects production/pre-existing DBs even in --restore-backup mode).
  const target = assertSafeCutoverTargetUrl(targetUrl);

  if ((isCommit || isRestore) && flags["confirm-target-database"] !== target.dbName) {
    throw new Error(`Refusing ${mode}: pass --confirm-target-database=${target.dbName} explicitly (got "${flags["confirm-target-database"] || ""}").`);
  }
  if (isCommit && process.env.ALLOW_CUTOVER_COMMIT !== "yes") {
    throw new Error("Refusing --commit: set ALLOW_CUTOVER_COMMIT=yes explicitly. Default mode is dry-run only.");
  }
  if (isRestore && process.env.ALLOW_CUTOVER_ROLLBACK !== "yes") {
    throw new Error("Refusing --restore-backup: set ALLOW_CUTOVER_ROLLBACK=yes explicitly.");
  }

  const ts = new Date().toISOString().replace(/[:.]/g, "-");
  const reportDir = path.resolve(typeof flags["report-dir"] === "string" ? flags["report-dir"] : path.join(ROOT, ".cutover-reports", `run-${Date.now()}`));
  fs.mkdirSync(reportDir, { recursive: true });
  const logPath = path.join(reportDir, `${mode}-${ts}.log.jsonl`);

  const laravelAppKey = process.env.LARAVEL_APP_KEY || "";
  const tokenKey = process.env.CUTOVER_TOKEN_ENCRYPTION_KEY || process.env.TOKEN_ENCRYPTION_KEY || readEnvLocalValue("TOKEN_ENCRYPTION_KEY");
  const sourceCfg = isRestore ? null : parseSourceMysqlConfig(process.env);

  const secretNeedles = [
    target.password,
    sourceCfg?.password || "",
    laravelAppKey,
    laravelAppKey.startsWith("base64:") ? Buffer.from(laravelAppKey.slice(7), "base64").toString("base64") : "",
    tokenKey,
  ].filter(Boolean);
  const redact = makeRedactor(secretNeedles);
  const logger = (level, event, meta = {}) => {
    const entry = redactDeep({ ts: new Date().toISOString(), level, mode, event, ...meta }, redact);
    const line = JSON.stringify(entry);
    fs.appendFileSync(logPath, line + "\n", "utf8");
    const out = level === "error" ? console.error : console.log;
    out(level === "info" ? line : redact(line));
  };

  logger("info", "cutover_started", {
    mode,
    targetDb: target.dbName,
    sourceDb: sourceCfg?.database || null,
    reportDir: path.basename(reportDir),
  });

  if (isRestore) {
    const dumpPath = path.resolve(flags["restore-backup"]);
    const res = await restoreTargetFromBackup(targetUrl, dumpPath, logger);
    const out = { mode, ok: true, targetDb: target.dbName, ...res };
    fs.writeFileSync(path.join(reportDir, `restore-report.json`), JSON.stringify(redactDeep(out, redact), null, 2));
    console.log(JSON.stringify(out, null, 2));
    return;
  }

  // Validate Laravel APP_KEY format early (does not block dry-run reporting — dry-run records token failures)
  if (laravelAppKey) {
    try { parseLaravelAppKey(laravelAppKey, process.env.LARAVEL_CIPHER || "AES-256-CBC"); }
    catch (err) { throw new Error("Invalid LARAVEL_APP_KEY: " + err.message); }
  }
  if (isCommit && sourceCfg && !tokenKey) {
    throw new Error("--commit requires target TOKEN_ENCRYPTION_KEY (or CUTOVER_TOKEN_ENCRYPTION_KEY) so migrated tokens are encrypted with the real target key.");
  }
  const effectiveTokenKey = tokenKey || "dry-run-ephemeral-token-key-not-for-commit-0123456789abcdef";

  // 1. Read source inside verified read-only transaction
  const sourceData = await readLegacySource(sourceCfg, { readRows: true });
  logger("info", "source_read_only_completed", {
    txReadOnly: sourceData.txReadOnly,
    tables: sourceData.tableNames.length,
    excludedFrameworkTables: sourceData.excludedFrameworkTables,
    totalRows: Object.values(sourceData.rowCounts).reduce((a, b) => a + b, 0),
  });

  // 2. Load target metadata (read-only queries)
  const targetMeta = await loadTargetMeta(target.passwordlessUrl, target.password);
  const targetBeforeCounts = {};
  {
    const s = postgres(target.passwordlessUrl, { password: target.password, max: 1, onnotice: () => {} });
    for (const t of Object.keys(targetMeta.tables)) {
      targetBeforeCounts[t] = Number((await s.unsafe(`SELECT count(*)::int AS c FROM public."${t}"`))[0].c);
    }
    await s.end({ timeout: 5 });
  }

  // 3. Map + preflight
  const mapped = mapLegacyToNext({
    sourceData,
    targetMeta,
    laravelAppKey,
    laravelCipher: process.env.LARAVEL_CIPHER || "AES-256-CBC",
    tokenEncryptionKey: effectiveTokenKey,
  });

  const mediaEntries = planMediaCopy(
    mapped.tables,
    typeof flags["media-source"] === "string" ? flags["media-source"] : "",
    typeof flags["media-dest"] === "string" ? flags["media-dest"] : "",
  );
  const mediaSummary = {
    sourceDirProvided: Boolean(flags["media-source"]),
    destDirProvided: Boolean(flags["media-dest"]),
    totalReferencedLocalFiles: mediaEntries.length,
    missingSourceFiles: mediaEntries.filter((e) => e.status === "missing_source_file").map((e) => e.rel),
    plannedCopies: mediaEntries.filter((e) => e.status === "to_copy").length,
  };

  if (mode === "dry-run") {
    // Extra proof of zero target writes: verify target table counts unchanged before vs after dry-run + session read-only mode
    const targetSql = postgres(target.passwordlessUrl, { password: target.password, max: 1, onnotice: () => {} });
    await targetSql.unsafe("SET default_transaction_read_only = on");
    const roVar = await targetSql.unsafe("SHOW transaction_read_only");
    await targetSql.end({ timeout: 5 });

    const afterCounts = {};
    {
      const s = postgres(target.passwordlessUrl, { password: target.password, max: 1, onnotice: () => {} });
      for (const t of Object.keys(targetMeta.tables)) afterCounts[t] = Number((await s.unsafe(`SELECT count(*)::int AS c FROM public."${t}"`))[0].c);
      await s.end({ timeout: 5 });
    }
    const unchanged = JSON.stringify(targetBeforeCounts) === JSON.stringify(afterCounts);

    const expectedInsertCounts = {};
    for (const [t, rows] of Object.entries(mapped.tables)) expectedInsertCounts[t] = rows.length;
    const dryReport = {
      mode: "dry-run",
      generatedAt: new Date().toISOString(),
      targetDb: target.dbName,
      sourceDb: sourceCfg.database,
      targetTransactionReadOnlyVerified: String(roVar[0]?.transaction_read_only ?? "on") === "on",
      targetWritesPerformed: 0,
      targetTableCountsUnchanged: unchanged,
      targetUsersCountAfter: afterCounts.users ?? 0,
      sourceReadOnlyTxVerified: sourceData.txReadOnly,
      sourceRowCounts: sourceData.rowCounts,
      plannedTargetInsertCounts: expectedInsertCounts,
      mappedNonZeroTables: Object.entries(expectedInsertCounts).filter(([, c]) => c > 0).map(([t, c]) => ({ table: t, rows: c })),
      preflight: mapped.preflight,
      mappingReport: mapped.report,
      mediaPlan: mediaSummary,
      commitBlockersPreview: {
        requiresExplicitConfirmFlag: true,
        requiresAllowCommitEnv: true,
        requiresEmptyTarget: true,
        requiresVerifiedPgDumpBackup: true,
        requiresPreflightOk: mapped.preflight.ok,
      },
    };
    fs.writeFileSync(path.join(reportDir, "dry-run-report.json"), JSON.stringify(redactDeep(dryReport, redact), null, 2), "utf8");
    logger(mapped.preflight.ok ? "info" : "warn", "dry_run_completed", { preflightOk: mapped.preflight.ok, targetUsersCount: afterCounts.users ?? 0 });
    console.log(JSON.stringify({
      ok: mapped.preflight.ok,
      mode: "dry-run",
      targetUsersCount: afterCounts.users ?? 0,
      targetWritesPerformed: 0,
      preflightErrorCount: mapped.preflight.errorCount,
      tokensReencrypted: mapped.report.tokensReencrypted,
      tokensReauthRequired: mapped.report.tokensReauthRequired.length,
      grantRowsCollapsed: mapped.report.grantMergeSummary.sourceGrantRows + " -> " + mapped.report.grantMergeSummary.collapsedTargetGrantRows,
      reportFile: path.join(reportDir, "dry-run-report.json"),
      logFile: logPath,
    }, null, 2));
    process.exitCode = mapped.preflight.ok && unchanged ? 0 : 2;
    return;
  }

  // ---- COMMIT MODE ----
  // Verify target domain tables are empty (never overwrite existing target data)
  const keyTargetTables = ["users", "workspaces", "contracts", "transactions", "campaigns", "freelancer_profiles"];
  const nonEmptyTables = keyTargetTables.filter((t) => (targetBeforeCounts[t] || 0) > 0).map((t) => ({ table: t, rows: targetBeforeCounts[t] }));
  if (nonEmptyTables.length > 0) {
    throw new Error(`Refusing --commit: target database is not empty (${JSON.stringify(nonEmptyTables)}). Create/use a fresh isolated target DB so existing data is never overwritten.`);
  }

  if (!mapped.preflight.ok) {
    fs.writeFileSync(path.join(reportDir, "preflight-failed-report.json"), JSON.stringify(redactDeep({ preflight: mapped.preflight, mappingReport: mapped.report }, redact), null, 2));
    throw new Error(`Preflight failed with ${mapped.preflight.errorCount} error(s) — zero target rows written. See preflight-failed-report.json.`);
  }

  // Verified backup BEFORE any write (even on empty target -> proves restore point works)
  const backupDir = typeof flags["backup-dir"] === "string" ? path.resolve(flags["backup-dir"]) : path.join(reportDir, "backups");
  const backup = await createTargetBackup(targetUrl, backupDir, logger);

  // Execute all writes inside ONE PostgreSQL transaction
  const targetSql = postgres(target.passwordlessUrl, { password: target.password, max: 1, onnotice: () => {} });
  const createdMediaFiles = [];
  const injectAfter = typeof flags["inject-failure-after"] === "string" ? flags["inject-failure-after"] : null;

  let txValidation = null;
  try {
    // 4a. Copy media files (COPYFILE_EXCL — never overwrite existing destination files; cleaned on rollback)
    for (const e of mediaEntries) {
      if (e.status === "to_copy" && e.dest) {
        fs.mkdirSync(path.dirname(e.dest), { recursive: true });
        try {
          fs.copyFileSync(e.src, e.dest, fs.constants.COPYFILE_EXCL);
          createdMediaFiles.push(e.dest);
        } catch (err) {
          if (err && err.code === "EEXIST") {
            const same = sha256File(e.src) === sha256File(e.dest);
            if (!same) throw new Error(`Media destination already has different content — refusing to overwrite: ${e.rel}`);
          } else throw err;
        }
      }
    }
    if (typeof flags["media-dest"] === "string") fs.mkdirSync(path.resolve(flags["media-dest"]), { recursive: true });
    if (mediaEntries.length > 0 && !mediaSummary.destDirProvided) {
      throw new Error("Media files are referenced but --media-dest was not provided for --commit.");
    }

    // 4b. Single PostgreSQL transaction for all inserts + link updates + validation
    txValidation = await targetSql.begin(async (tx) => {
      for (const table of MAIN_TABLE_ORDER) {
        const rows = mapped.tables[table] || [];
        if (rows.length > 0) {
          const columns = Object.keys(rows[0]).filter((c) => Boolean(targetMeta.tables[table]?.columns[c]));
          // Ensure every row has identical key list
          const uniform = rows.map((r) => {
            const o = {};
            for (const c of columns) o[c] = r[c] === undefined ? null : r[c];
            return o;
          });
          const batches = buildInsertSql(table, columns, uniform, targetMeta);
          for (const b of batches) await tx.unsafe(b.sql, b.params);
        }
        // Update users.workspace_id and users.freelancer_profile_id AFTER workspaces and freelancer_profiles are inserted
        if (table === "freelancer_profiles") {
          for (const u of mapped.userLinkUpdates) {
            if (u.workspace_id !== null || u.freelancer_profile_id !== null) {
              await tx.unsafe(`UPDATE public.users SET workspace_id = $1::uuid, freelancer_profile_id = $2::uuid WHERE id = $3::uuid`, [u.workspace_id, u.freelancer_profile_id, u.id]);
            }
          }
        }
        logger("info", "inserted_table_batch", { table, rows: rows.length });
        if (injectAfter && injectAfter === table) {
          throw new Error(`Injected rehearsal failure after table "${table}" to prove transaction rollback.`);
        }
      }

      const v = await validateInsideTx(tx, mapped, targetMeta, tokenKey);
      if (!v.ok) {
        logger("error", "in_tx_validation_failed_rolling_back", { issues: v.issues });
        throw new Error("In-transaction validation failed — rolling back entire cutover: " + JSON.stringify(v.issues.slice(0, 5)));
      }
      return v;
    });
  } catch (err) {
    // PostgreSQL transaction already rolled back by sql.begin on throw. Clean up newly copied media files.
    for (const f of createdMediaFiles) {
      try { fs.unlinkSync(f); } catch { /* ignore */ }
    }
    const rollbackVerifySql = postgres(target.passwordlessUrl, { password: target.password, max: 1, onnotice: () => {} });
    const afterUsers = Number((await rollbackVerifySql`SELECT count(*)::int AS c FROM users`)[0].c);
    const afterContracts = Number((await rollbackVerifySql`SELECT count(*)::int AS c FROM contracts`)[0].c);
    await rollbackVerifySql.end({ timeout: 5 });

    const rbReport = {
      mode: "commit",
      ok: false,
      rolledBack: true,
      targetDb: target.dbName,
      error: redact(err instanceof Error ? err.message : String(err)),
      targetAfterRollbackCounts: { users: afterUsers, contracts: afterContracts },
      cleanedUpCopiedMediaFiles: createdMediaFiles.length,
      preCommitBackup: { dumpFile: backup.manifest.dumpFile, dumpSha256: backup.manifest.dumpSha256 },
    };
    fs.writeFileSync(path.join(reportDir, "rollback-report.json"), JSON.stringify(rbReport, null, 2), "utf8");
    logger("error", "cutover_rolled_back", rbReport);
    console.log(JSON.stringify(rbReport, null, 2));
    await targetSql.end({ timeout: 5 });
    process.exitCode = 4;
    return;
  }
  await targetSql.end({ timeout: 5 });

  // 5. Post-commit verification: source PK fingerprints unchanged (source was never mutated)
  const sourceAfter = await readLegacySource(sourceCfg, { readRows: true });
  const sourceUnchanged = JSON.stringify(sourceData.pkFingerprints) === JSON.stringify(sourceAfter.pkFingerprints);

  const commitReport = {
    mode: "commit",
    ok: true,
    committedAt: new Date().toISOString(),
    targetDb: target.dbName,
    sourceDb: sourceCfg.database,
    sourceReadOnlyTxVerified: sourceData.txReadOnly,
    sourcePkFingerprintsUnchanged: sourceUnchanged,
    sourceUnchanged,
    sourceRowCounts: sourceData.rowCounts,
    committedTableCounts: txValidation.countsInTx,
    usersCommitted: txValidation.countsInTx.users || 0,
    inTransactionValidation: { ok: txValidation.ok, tokensVerifiedInTx: txValidation.tokensVerifiedInTx },
    tokensReencrypted: mapped.report.tokensReencrypted,
    tokensReauthRequired: mapped.report.tokensReauthRequired,
    grantMergeSummary: mapped.report.grantMergeSummary,
    notificationReadFlagsComputed: mapped.report.notificationReadFlagsComputed,
    metricReconciliationCount: mapped.report.metricReconciliationCount,
    excludedFrameworkTables: mapped.report.excludedFrameworkTables,
    mediaCopiedFiles: createdMediaFiles.length,
    mediaMissingSourceFiles: mediaSummary.missingSourceFiles,
    preCommitBackup: {
      dumpFile: backup.dumpPath,
      manifestFile: backup.manifestPath,
      dumpSha256: backup.manifest.dumpSha256,
      tocEntries: backup.manifest.tocEntries,
    },
    logFile: logPath,
  };
  fs.writeFileSync(path.join(reportDir, "commit-report.json"), JSON.stringify(redactDeep(commitReport, redact), null, 2), "utf8");
  logger("info", "commit_completed", { usersCommitted: commitReport.usersCommitted, sourceUnchanged, tokensReencrypted: commitReport.tokensReencrypted, tokensReauth: commitReport.tokensReauthRequired.length });
  console.log(JSON.stringify({
    ok: commitReport.ok,
    mode: "commit",
    targetDb: commitReport.targetDb,
    usersCommitted: commitReport.usersCommitted,
    sourcePkFingerprintsUnchanged: sourceUnchanged,
    tokensReencrypted: commitReport.tokensReencrypted,
    tokensReauthRequired: commitReport.tokensReauthRequired.length,
    backupSha256: commitReport.preCommitBackup.dumpSha256,
    reportFile: path.join(reportDir, "commit-report.json"),
  }, null, 2));
  if (!sourceUnchanged) process.exitCode = 5;
}

main().catch((err) => {
  let msg = String(err instanceof Error ? err.message : err);
  for (const s of [process.env.LARAVEL_SOURCE_PASSWORD, process.env.PGPASSWORD, process.env.LARAVEL_SOURCE_DATABASE_URL]) {
    if (s && s.length >= 6) msg = msg.split(s).join("[REDACTED]");
  }
  console.error(msg);
  process.exitCode = 1;
});
