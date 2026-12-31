/**
 * Legacy Laravel MySQL schema DDL + authentic fixture rows for isolated cutover rehearsals ONLY.
 * Used by scripts/cutover/rehearse-cutover.mjs against a brand-new isolated MySQL database on Docker 13306
 * (never native MySQL 3306, never any existing database). Models documented D1–D13 legacy schema differences.
 */
import bcrypt from "bcryptjs";
import { encryptLaravelPayloadForFixture } from "./crypto.mjs";

export const LEGACY_UUIDS = {
  uOwner: "91000000-0000-4000-8000-000000000001",
  uMarcus: "91000000-0000-4000-8000-000000000002",
  uLeila: "91000000-0000-4000-8000-000000000003",
  uJonas: "91000000-0000-4000-8000-000000000004",
  uAdmin: "91000000-0000-4000-8000-000000000005",
  wsLumina: "92000000-0000-4000-8000-000000000001",
  wsNorth: "92000000-0000-4000-8000-000000000002",
  pLeila: "93000000-0000-4000-8000-000000000001",
  pJonas: "93000000-0000-4000-8000-000000000003",
  cActive1: "94000000-0000-4000-8000-000000000001",
  cCompleted: "94000000-0000-4000-8000-000000000002",
  cActive2: "94000000-0000-4000-8000-000000000003",
  cNorth: "94000000-0000-4000-8000-000000000004",
  job1: "95000000-0000-4000-8000-000000000001",
  thread1: "96000000-0000-4000-8000-000000000001",
  connLiveGood: "97000000-0000-4000-8000-000000000001",
  connSandboxGood: "97000000-0000-4000-8000-000000000002",
  connLiveBadMac: "97000000-0000-4000-8000-000000000003",
  camp1: "98000000-0000-4000-8000-000000000001",
};

export const LEGACY_DDL = [
  `CREATE TABLE users (
    id CHAR(36) NOT NULL PRIMARY KEY, name VARCHAR(255) NOT NULL, email VARCHAR(255) NOT NULL UNIQUE,
    password VARCHAR(255) NOT NULL, role ENUM('owner','freelancer','admin') NOT NULL DEFAULT 'owner',
    avatar VARCHAR(500) NULL, title VARCHAR(255) NULL, company VARCHAR(255) NULL,
    plan ENUM('starter','growth','scale') NULL, status ENUM('active','pending','suspended') NOT NULL DEFAULT 'active',
    ai_credits_used INT NOT NULL DEFAULT 0, ai_credits_limit INT NOT NULL DEFAULT 200,
    remember_token VARCHAR(100) NULL, email_verified_at DATETIME NULL, created_at DATETIME NULL, updated_at DATETIME NULL
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
  `CREATE TABLE workspaces (
    id CHAR(36) NOT NULL PRIMARY KEY, name VARCHAR(255) NOT NULL, owner_id CHAR(36) NOT NULL,
    industry VARCHAR(120) NOT NULL DEFAULT 'Other', timezone VARCHAR(64) NOT NULL DEFAULT 'UTC', currency CHAR(3) NOT NULL DEFAULT 'USD',
    created_at DATETIME NULL, updated_at DATETIME NULL,
    CONSTRAINT fk_ws_owner FOREIGN KEY (owner_id) REFERENCES users(id)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
  `CREATE TABLE subscriptions (
    id CHAR(36) NOT NULL PRIMARY KEY, workspace_id CHAR(36) NOT NULL, plan ENUM('starter','growth','scale') NOT NULL,
    status VARCHAR(40) NOT NULL DEFAULT 'trialing', amount DECIMAL(8,2) NOT NULL DEFAULT 49.00,
    current_period_ends_at DATETIME NULL, created_at DATETIME NULL, updated_at DATETIME NULL,
    CONSTRAINT fk_sub_ws FOREIGN KEY (workspace_id) REFERENCES workspaces(id)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
  `CREATE TABLE connections (
    id CHAR(36) NOT NULL PRIMARY KEY, workspace_id CHAR(36) NOT NULL,
    platform ENUM('meta','tiktok') NOT NULL, kind ENUM('page','profile','ad_account','tiktok_account') NOT NULL,
    name VARCHAR(255) NOT NULL, external_id VARCHAR(255) NOT NULL,
    status ENUM('connected','needs_reauth','disconnected') NOT NULL DEFAULT 'connected',
    driver ENUM('sandbox','live') NOT NULL DEFAULT 'sandbox',
    access_token LONGTEXT NULL, refresh_token LONGTEXT NULL,
    token_expires_at DATETIME NULL, last_sync_at DATETIME NULL, error TEXT NULL,
    spend_30d DECIMAL(14,2) NOT NULL DEFAULT 0, scopes JSON NULL, metadata JSON NULL, sync_history JSON NULL,
    created_at DATETIME NULL, updated_at DATETIME NULL,
    CONSTRAINT fk_conn_ws FOREIGN KEY (workspace_id) REFERENCES workspaces(id)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
  `CREATE TABLE freelancer_profiles (
    id CHAR(36) NOT NULL PRIMARY KEY, user_id CHAR(36) NOT NULL,
    headline VARCHAR(255) NULL, bio TEXT NULL, skills JSON NULL, platforms JSON NULL,
    hourly_rate DECIMAL(8,2) NULL, rating DECIMAL(3,2) NOT NULL DEFAULT 0, reviews INT NOT NULL DEFAULT 0,
    completed_jobs INT NOT NULL DEFAULT 0, location VARCHAR(120) NULL, availability VARCHAR(120) NULL,
    verified TINYINT(1) NOT NULL DEFAULT 0, public_visible TINYINT(1) NOT NULL DEFAULT 1,
    vetting ENUM('approved','pending','rejected') NOT NULL DEFAULT 'pending', vetting_reason TEXT NULL, badges JSON NULL,
    created_at DATETIME NULL, updated_at DATETIME NULL,
    CONSTRAINT fk_fp_user FOREIGN KEY (user_id) REFERENCES users(id)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
  `CREATE TABLE packages (
    id CHAR(36) NOT NULL PRIMARY KEY, freelancer_profile_id CHAR(36) NOT NULL,
    name VARCHAR(255) NOT NULL, price DECIMAL(8,2) NOT NULL, detail TEXT NULL, created_at DATETIME NULL,
    CONSTRAINT fk_pkg_fp FOREIGN KEY (freelancer_profile_id) REFERENCES freelancer_profiles(id)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
  `CREATE TABLE portfolio_items (
    id CHAR(36) NOT NULL PRIMARY KEY, freelancer_profile_id CHAR(36) NOT NULL,
    title VARCHAR(255) NOT NULL, kind VARCHAR(20) NOT NULL DEFAULT 'image', hue INT NOT NULL DEFAULT 250,
    caption TEXT NULL, path VARCHAR(500) NULL, created_at DATETIME NULL,
    CONSTRAINT fk_pi_fp FOREIGN KEY (freelancer_profile_id) REFERENCES freelancer_profiles(id)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
  `CREATE TABLE job_briefs (
    id CHAR(36) NOT NULL PRIMARY KEY, workspace_id CHAR(36) NOT NULL, owner_id CHAR(36) NOT NULL,
    title VARCHAR(255) NOT NULL, description TEXT NOT NULL, skills JSON NULL, platforms JSON NULL,
    budget DECIMAL(12,2) NOT NULL, duration_days INT NULL, status ENUM('open','reviewing','hired','closed') NOT NULL DEFAULT 'open',
    ai_generated TINYINT(1) NOT NULL DEFAULT 0, created_at DATETIME NULL, updated_at DATETIME NULL,
    CONSTRAINT fk_jb_ws FOREIGN KEY (workspace_id) REFERENCES workspaces(id),
    CONSTRAINT fk_jb_owner FOREIGN KEY (owner_id) REFERENCES users(id)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
  `CREATE TABLE contracts (
    id CHAR(36) NOT NULL PRIMARY KEY, workspace_id CHAR(36) NOT NULL, freelancer_id CHAR(36) NOT NULL,
    job_id CHAR(36) NULL, title VARCHAR(255) NOT NULL, amount DECIMAL(14,2) NOT NULL, terms TEXT NULL,
    status ENUM('active','completed','disputed','cancelled') NOT NULL DEFAULT 'active',
    started_at DATETIME NULL, created_at DATETIME NULL, updated_at DATETIME NULL,
    CONSTRAINT fk_ct_ws FOREIGN KEY (workspace_id) REFERENCES workspaces(id),
    CONSTRAINT fk_ct_fp FOREIGN KEY (freelancer_id) REFERENCES freelancer_profiles(id)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
  `CREATE TABLE proposals (
    id CHAR(36) NOT NULL PRIMARY KEY, job_id CHAR(36) NOT NULL, freelancer_id CHAR(36) NOT NULL,
    cover TEXT NOT NULL, bid DECIMAL(12,2) NOT NULL, days INT NOT NULL DEFAULT 14,
    status VARCHAR(30) NOT NULL DEFAULT 'sent', created_at DATETIME NULL, updated_at DATETIME NULL,
    CONSTRAINT uq_prop UNIQUE (job_id, freelancer_id)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
  `CREATE TABLE milestones (
    id CHAR(36) NOT NULL PRIMARY KEY, contract_id CHAR(36) NOT NULL,
    title VARCHAR(255) NOT NULL, amount DECIMAL(14,2) NOT NULL,
    status ENUM('pending','submitted','approved','paid') NOT NULL DEFAULT 'pending',
    due_date DATE NULL, created_at DATETIME NULL, updated_at DATETIME NULL,
    CONSTRAINT fk_ms_ct FOREIGN KEY (contract_id) REFERENCES contracts(id)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
  `CREATE TABLE transactions (
    id CHAR(36) NOT NULL PRIMARY KEY, contract_id CHAR(36) NULL, workspace_id CHAR(36) NULL,
    type ENUM('escrow_hold','escrow_release','marketplace_fee','subscription','refund') NOT NULL,
    status ENUM('held','released','paid','pending','completed','refunded') NOT NULL,
    amount DECIMAL(14,2) NOT NULL, provider_reference VARCHAR(255) NOT NULL UNIQUE,
    created_at DATETIME NULL, updated_at DATETIME NULL
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
  `CREATE TABLE grants (
    id CHAR(36) NOT NULL PRIMARY KEY, workspace_id CHAR(36) NOT NULL, freelancer_id CHAR(36) NOT NULL,
    contract_id CHAR(36) NOT NULL, updated_by_id CHAR(36) NULL,
    access_enabled TINYINT(1) NOT NULL DEFAULT 0, permissions JSON NULL,
    created_at DATETIME NULL, updated_at DATETIME NULL,
    CONSTRAINT uq_grant_per_contract UNIQUE (workspace_id, freelancer_id, contract_id),
    CONSTRAINT fk_gr_ct FOREIGN KEY (contract_id) REFERENCES contracts(id) ON DELETE CASCADE
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
  `CREATE TABLE campaigns (
    id CHAR(36) NOT NULL PRIMARY KEY, workspace_id CHAR(36) NOT NULL, connection_id CHAR(36) NULL,
    platform ENUM('meta','tiktok') NOT NULL, name VARCHAR(255) NOT NULL, objective VARCHAR(120) NOT NULL,
    status ENUM('active','paused','draft','pending_approval') NOT NULL DEFAULT 'draft',
    daily_budget DECIMAL(14,2) NOT NULL, spend DECIMAL(14,2) NOT NULL DEFAULT 0, revenue DECIMAL(14,2) NOT NULL DEFAULT 0,
    impressions BIGINT UNSIGNED NOT NULL DEFAULT 0, clicks BIGINT UNSIGNED NOT NULL DEFAULT 0, conversions INT UNSIGNED NOT NULL DEFAULT 0,
    created_by_role ENUM('owner','freelancer','ai') NOT NULL DEFAULT 'owner', created_by_id CHAR(36) NULL,
    created_at DATETIME NULL, updated_at DATETIME NULL,
    CONSTRAINT fk_cp_ws FOREIGN KEY (workspace_id) REFERENCES workspaces(id)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
  `CREATE TABLE ad_sets (
    id CHAR(36) NOT NULL PRIMARY KEY, campaign_id CHAR(36) NOT NULL, name VARCHAR(255) NOT NULL,
    targeting VARCHAR(255) NULL, daily_budget DECIMAL(14,2) NOT NULL, status ENUM('active','paused','draft') NOT NULL DEFAULT 'active',
    spend DECIMAL(14,2) NOT NULL DEFAULT 0, roas DECIMAL(8,4) NOT NULL DEFAULT 0, created_at DATETIME NULL, updated_at DATETIME NULL,
    CONSTRAINT fk_as_cp FOREIGN KEY (campaign_id) REFERENCES campaigns(id)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
  `CREATE TABLE ads (
    id CHAR(36) NOT NULL PRIMARY KEY, ad_set_id CHAR(36) NOT NULL, name VARCHAR(255) NOT NULL,
    format VARCHAR(20) NOT NULL DEFAULT 'image', headline VARCHAR(255) NULL, primary_text TEXT NULL, destination_url TEXT NULL,
    spend DECIMAL(14,2) NOT NULL DEFAULT 0, ctr DECIMAL(8,4) NOT NULL DEFAULT 0, roas DECIMAL(8,4) NOT NULL DEFAULT 0,
    status ENUM('active','paused','draft') NOT NULL DEFAULT 'active', created_at DATETIME NULL, updated_at DATETIME NULL,
    CONSTRAINT fk_ad_as FOREIGN KEY (ad_set_id) REFERENCES ad_sets(id)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
  `CREATE TABLE metric_points (
    id CHAR(36) NOT NULL PRIMARY KEY, workspace_id CHAR(36) NOT NULL, campaign_id CHAR(36) NOT NULL,
    date DATE NOT NULL, spend DECIMAL(14,2) NOT NULL DEFAULT 0, revenue DECIMAL(14,2) NOT NULL DEFAULT 0,
    impressions BIGINT UNSIGNED NOT NULL DEFAULT 0, clicks BIGINT UNSIGNED NOT NULL DEFAULT 0, conversions INT UNSIGNED NOT NULL DEFAULT 0,
    created_at DATETIME NULL, updated_at DATETIME NULL,
    CONSTRAINT uq_mp UNIQUE (workspace_id, campaign_id, date),
    CONSTRAINT fk_mp_cp FOREIGN KEY (campaign_id) REFERENCES campaigns(id)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
  `CREATE TABLE approvals (
    id CHAR(36) NOT NULL PRIMARY KEY, workspace_id CHAR(36) NOT NULL, freelancer_id CHAR(36) NULL,
    type ENUM('new_campaign','budget_change','schedule_post') NOT NULL, title VARCHAR(255) NOT NULL,
    summary TEXT NULL, payload JSON NULL, status ENUM('pending','approved','rejected') NOT NULL DEFAULT 'pending',
    created_at DATETIME NULL, updated_at DATETIME NULL
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
  `CREATE TABLE calendar_items (
    id CHAR(36) NOT NULL PRIMARY KEY, workspace_id CHAR(36) NOT NULL, date DATE NOT NULL, time TIME NOT NULL,
    channel ENUM('instagram','facebook','tiktok') NOT NULL, kind ENUM('organic','ad') NOT NULL DEFAULT 'organic',
    title VARCHAR(255) NOT NULL, caption TEXT NULL, status ENUM('draft','scheduled','published','pending_approval') NOT NULL DEFAULT 'draft',
    created_by_id CHAR(36) NULL, created_at DATETIME NULL, updated_at DATETIME NULL
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
  `CREATE TABLE creatives (
    id CHAR(36) NOT NULL PRIMARY KEY, workspace_id CHAR(36) NOT NULL, title VARCHAR(255) NOT NULL,
    caption TEXT NULL, headline VARCHAR(255) NULL, hue INT NOT NULL DEFAULT 258, platform VARCHAR(30) NOT NULL DEFAULT 'instagram',
    path VARCHAR(500) NULL, created_by_id CHAR(36) NULL, created_at DATETIME NULL, updated_at DATETIME NULL
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
  `CREATE TABLE chat_messages (
    id CHAR(36) NOT NULL PRIMARY KEY, workspace_id CHAR(36) NOT NULL, user_id CHAR(36) NULL,
    role VARCHAR(20) NOT NULL, content TEXT NOT NULL, cards JSON NULL, created_at DATETIME NULL
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
  `CREATE TABLE threads (
    id CHAR(36) NOT NULL PRIMARY KEY, workspace_id CHAR(36) NULL, job_id CHAR(36) NULL, contract_id CHAR(36) NULL,
    last_message TEXT NULL, created_at DATETIME NULL, updated_at DATETIME NULL
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
  `CREATE TABLE thread_participants (
    id CHAR(36) NOT NULL PRIMARY KEY, thread_id CHAR(36) NOT NULL, user_id CHAR(36) NOT NULL,
    last_read_at DATETIME NULL,
    CONSTRAINT uq_tp UNIQUE (thread_id, user_id)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
  `CREATE TABLE direct_messages (
    id CHAR(36) NOT NULL PRIMARY KEY, thread_id CHAR(36) NOT NULL, from_id CHAR(36) NOT NULL,
    body TEXT NOT NULL, attachment_path VARCHAR(500) NULL, read_at DATETIME NULL, created_at DATETIME NULL
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
  `CREATE TABLE deliverables (
    id CHAR(36) NOT NULL PRIMARY KEY, contract_id CHAR(36) NOT NULL, workspace_id CHAR(36) NOT NULL, freelancer_id CHAR(36) NOT NULL,
    title VARCHAR(255) NOT NULL, notes TEXT NULL, status ENUM('submitted','revision','approved') NOT NULL DEFAULT 'submitted',
    submitted_at DATETIME NULL, current_version INT NOT NULL DEFAULT 1, created_at DATETIME NULL, updated_at DATETIME NULL
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
  `CREATE TABLE deliverable_versions (
    id CHAR(36) NOT NULL PRIMARY KEY, deliverable_id CHAR(36) NOT NULL, version INT NOT NULL DEFAULT 1,
    notes TEXT NULL, file_path VARCHAR(500) NULL, link VARCHAR(500) NULL, created_at DATETIME NULL
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
  `CREATE TABLE deliverable_comments (
    id CHAR(36) NOT NULL PRIMARY KEY, deliverable_id CHAR(36) NOT NULL, user_id CHAR(36) NOT NULL,
    body TEXT NOT NULL, created_at DATETIME NULL
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
  `CREATE TABLE disputes (
    id CHAR(36) NOT NULL PRIMARY KEY, contract_id CHAR(36) NOT NULL, opened_by CHAR(36) NOT NULL,
    reason TEXT NOT NULL, resolution TEXT NULL, status ENUM('open','resolved','escalated') NOT NULL DEFAULT 'open',
    created_at DATETIME NULL, updated_at DATETIME NULL
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
  `CREATE TABLE dispute_events (
    id CHAR(36) NOT NULL PRIMARY KEY, dispute_id CHAR(36) NOT NULL, actor_id CHAR(36) NULL,
    status VARCHAR(40) NOT NULL, comment TEXT NULL, created_at DATETIME NULL
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
  `CREATE TABLE invitations (
    id CHAR(36) NOT NULL PRIMARY KEY, freelancer_id CHAR(36) NOT NULL, workspace_id CHAR(36) NOT NULL,
    reason TEXT NULL, status VARCHAR(30) NOT NULL DEFAULT 'open', created_at DATETIME NULL, updated_at DATETIME NULL
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
  `CREATE TABLE notifications (
    id CHAR(36) NOT NULL PRIMARY KEY, user_id CHAR(36) NOT NULL, title VARCHAR(255) NOT NULL,
    body TEXT NULL, href VARCHAR(255) NULL, read_at DATETIME NULL, created_at DATETIME NULL
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
  `CREATE TABLE reports (
    id CHAR(36) NOT NULL PRIMARY KEY, workspace_id CHAR(36) NOT NULL, user_id CHAR(36) NOT NULL,
    date_from DATE NOT NULL, date_to DATE NOT NULL, status ENUM('processing','ready','failed') NOT NULL DEFAULT 'ready',
    payload JSON NULL, created_at DATETIME NULL, updated_at DATETIME NULL
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
  `CREATE TABLE audit_logs (
    id CHAR(36) NOT NULL PRIMARY KEY, actor_id CHAR(36) NULL, workspace_id CHAR(36) NULL,
    action VARCHAR(120) NOT NULL, subject_type VARCHAR(120) NOT NULL, subject_id VARCHAR(64) NULL,
    \`before\` JSON NULL, \`after\` JSON NULL, ip_address VARCHAR(45) NULL, created_at DATETIME NULL
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
  `CREATE TABLE publishing_attempts (
    id CHAR(36) NOT NULL PRIMARY KEY, calendar_item_id CHAR(36) NOT NULL, idempotency_key VARCHAR(255) NOT NULL UNIQUE,
    status VARCHAR(40) NOT NULL, error TEXT NULL, created_at DATETIME NULL, updated_at DATETIME NULL
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
  // Laravel framework tables that must NEVER be migrated into Next runtime tables
  `CREATE TABLE sessions (id VARCHAR(255) NOT NULL PRIMARY KEY, user_id CHAR(36) NULL, ip_address VARCHAR(45) NULL, user_agent TEXT NULL, payload LONGTEXT NOT NULL, last_activity INT NOT NULL) ENGINE=InnoDB`,
  `CREATE TABLE password_reset_tokens (email VARCHAR(255) NOT NULL PRIMARY KEY, token VARCHAR(255) NOT NULL, created_at DATETIME NULL) ENGINE=InnoDB`,
  `CREATE TABLE cache (\`key\` VARCHAR(255) NOT NULL PRIMARY KEY, \`value\` MEDIUMTEXT NOT NULL, expiration INT NOT NULL) ENGINE=InnoDB`,
  `CREATE TABLE cache_locks (\`key\` VARCHAR(255) NOT NULL PRIMARY KEY, \`owner\` VARCHAR(255) NOT NULL, expiration INT NOT NULL) ENGINE=InnoDB`,
  `CREATE TABLE jobs (id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY, queue VARCHAR(255) NOT NULL, payload LONGTEXT NOT NULL, attempts TINYINT UNSIGNED NOT NULL, reserved_at INT UNSIGNED NULL, available_at INT UNSIGNED NOT NULL, created_at INT UNSIGNED NOT NULL) ENGINE=InnoDB`,
  `CREATE TABLE job_batches (id VARCHAR(36) NOT NULL PRIMARY KEY, name VARCHAR(255) NOT NULL, total_jobs INT NOT NULL, pending_jobs INT NOT NULL, failed_jobs INT NOT NULL, failed_job_ids LONGTEXT NOT NULL, options MEDIUMTEXT NULL, cancelled_at INT NULL, created_at INT NOT NULL, finished_at INT NULL) ENGINE=InnoDB`,
  `CREATE TABLE failed_jobs (id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY, uuid VARCHAR(36) NOT NULL, connection TEXT NOT NULL, queue TEXT NOT NULL, payload LONGTEXT NOT NULL, exception LONGTEXT NOT NULL, failed_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP) ENGINE=InnoDB`,
  `CREATE TABLE personal_access_tokens (id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY, tokenable_type VARCHAR(255) NOT NULL, tokenable_id CHAR(36) NOT NULL, name TEXT NOT NULL, token VARCHAR(64) NOT NULL UNIQUE, abilities TEXT NULL, last_used_at TIMESTAMP NULL, created_at DATETIME NULL, updated_at DATETIME NULL) ENGINE=InnoDB`,
  `CREATE TABLE migrations (id INT NOT NULL AUTO_INCREMENT PRIMARY KEY, migration VARCHAR(255) NOT NULL, batch INT NOT NULL) ENGINE=InnoDB`,
];

export const EXPECTED_LEGACY_PASSWORDS = {
  owner: "LegacyOwner!Pass99",
  marcus: "LegacyNorth!Pass99",
  leila: "LeilaLaravel!456",
  jonas: "JonasLaravel!789",
  admin: "LegacyAdmin!123",
};

export const EXPECTED_PLAIN_TOKENS = {
  liveAccess: "EAAG-live-plaintext-access-TOKEN-ABC123456",
  liveRefresh: "live-plaintext-refresh-TOKEN-XYZ987",
  sandboxAccess: "sandbox-page-token-Crypt-Plain-777",
};

const ts = (iso) => iso.replace("T", " ").replace(/\.\d{3}Z$/, "");
const T0 = "2026-11-01T09:00:00.000Z";
const T1 = "2026-11-15T10:30:00.000Z";

export async function populateLegacyFixtureDatabase(conn, appKey) {
  for (const ddl of LEGACY_DDL) await conn.query(ddl);

  async function ins(table, cols, rows) {
    if (!rows.length) return;
    const keys = cols;
    const placeholders = rows.map(() => `(${keys.map(() => "?").join(",")})`).join(",");
    const vals = [];
    for (const r of rows) for (const k of keys) vals.push(r[k] === undefined ? null : r[k]);
    await conn.query(`INSERT INTO \`${table}\` (${keys.map((k) => `\`${k}\``).join(",")}) VALUES ${placeholders}`, vals);
  }

  const h = async (pw) => (await bcrypt.hash(pw, 10)).replace(/^\$2[ab]\$/, "$2y$");
  const U = LEGACY_UUIDS;

  await ins("users", ["id","name","email","password","role","avatar","title","company","plan","status","ai_credits_used","ai_credits_limit","remember_token","email_verified_at","created_at","updated_at"], [
    { id: U.uOwner, name: "Legacy Lumina Owner", email: "Owner@Legacy.test", password: await h(EXPECTED_LEGACY_PASSWORDS.owner), role: "owner", avatar: "/storage/avatars/owner-legacy.png", title: "Founder", company: "Lumina Legacy", plan: "scale", status: "active", ai_credits_used: 3, ai_credits_limit: 2000, remember_token: "rem1", email_verified_at: ts(T0), created_at: ts(T0), updated_at: ts(T1) },
    { id: U.uMarcus, name: "Legacy North Owner", email: "north@legacy.test", password: await h(EXPECTED_LEGACY_PASSWORDS.marcus), role: "owner", avatar: null, title: null, company: "North Legacy", plan: "growth", status: "active", ai_credits_used: 1, ai_credits_limit: 600, remember_token: null, email_verified_at: ts(T0), created_at: ts(T0), updated_at: ts(T1) },
    { id: U.uLeila, name: "Leila Haddad Legacy", email: "leila@legacy.test", password: await h(EXPECTED_LEGACY_PASSWORDS.leila), role: "freelancer", avatar: null, title: "Media buyer", company: null, plan: null, status: "active", ai_credits_used: 0, ai_credits_limit: 100, remember_token: null, email_verified_at: ts(T0), created_at: ts(T0), updated_at: ts(T1) },
    { id: U.uJonas, name: "Jonas Weber Legacy", email: "jonas@legacy.test", password: await h(EXPECTED_LEGACY_PASSWORDS.jonas), role: "freelancer", avatar: null, title: null, company: null, plan: null, status: "active", ai_credits_used: 0, ai_credits_limit: 50, remember_token: null, email_verified_at: ts(T0), created_at: ts(T0), updated_at: ts(T1) },
    { id: U.uAdmin, name: "Legacy Admin", email: "admin@legacy.test", password: await h(EXPECTED_LEGACY_PASSWORDS.admin), role: "admin", avatar: null, title: null, company: null, plan: null, status: "active", ai_credits_used: 0, ai_credits_limit: 0, remember_token: null, email_verified_at: ts(T0), created_at: ts(T0), updated_at: ts(T1) },
  ]);
  // NOTE: mixed-case email in source ("Owner@Legacy.test") tests lowercase normalization.

  await ins("workspaces", ["id","name","owner_id","industry","timezone","currency","created_at","updated_at"], [
    { id: U.wsLumina, name: "Lumina Legacy Workspace", owner_id: U.uOwner, industry: "Other", timezone: "UTC", currency: "USD", created_at: ts(T0), updated_at: ts(T1) },
    { id: U.wsNorth, name: "North Legacy Workspace", owner_id: U.uMarcus, industry: "Fitness", timezone: "UTC", currency: "USD", created_at: ts(T0), updated_at: ts(T1) },
  ]);

  await ins("subscriptions", ["id","workspace_id","plan","status","amount","current_period_ends_at","created_at","updated_at"], [
    { id: "93000000-0000-4000-8000-00000000b001", workspace_id: U.wsLumina, plan: "scale", status: "trialing", amount: "399.00", current_period_ends_at: "2026-12-01 09:00:00", created_at: ts(T0), updated_at: ts(T1) },
  ]);

  await ins("freelancer_profiles", ["id","user_id","headline","bio","skills","platforms","hourly_rate","rating","reviews","completed_jobs","location","availability","verified","public_visible","vetting","vetting_reason","badges","created_at","updated_at"], [
    { id: U.pLeila, user_id: U.uLeila, headline: "Senior buyer legacy", bio: "Legacy bio", skills: JSON.stringify(["media_buying"]), platforms: JSON.stringify(["meta"]), hourly_rate: "80.00", rating: "4.75", reviews: 10, completed_jobs: 9, location: "Cairo", availability: "available", verified: 1, public_visible: 1, vetting: "approved", vetting_reason: null, badges: JSON.stringify(["Top rated"]), created_at: ts(T0), updated_at: ts(T1) },
    { id: U.pJonas, user_id: U.uJonas, headline: "Performance legacy", bio: null, skills: JSON.stringify(["media_buying"]), platforms: JSON.stringify(["meta"]), hourly_rate: "65.00", rating: "4.50", reviews: 4, completed_jobs: 3, location: null, availability: "available", verified: 1, public_visible: 1, vetting: "approved", vetting_reason: null, badges: null, created_at: ts(T0), updated_at: ts(T1) },
  ]);

  await ins("packages", ["id","freelancer_profile_id","name","price","detail","created_at"], [
    { id: "9a000000-0000-4000-8000-000000000001", freelancer_profile_id: U.pLeila, name: "Legacy Audit Package", price: "300.00", detail: "Audit details", created_at: ts(T0) },
  ]);
  await ins("portfolio_items", ["id","freelancer_profile_id","title","kind","hue","caption","path","created_at"], [
    { id: "9b000000-0000-4000-8000-000000000001", freelancer_profile_id: U.pLeila, title: "Legacy Case Study", kind: "image", hue: 280, caption: "Case caption", path: "/storage/portfolio/legacy-item.png", created_at: ts(T0) },
  ]);

  await ins("job_briefs", ["id","workspace_id","owner_id","title","description","skills","platforms","budget","duration_days","status","ai_generated","created_at","updated_at"], [
    { id: U.job1, workspace_id: U.wsLumina, owner_id: U.uOwner, title: "Legacy Brief Platforms Null", description: "Brief description", skills: JSON.stringify(["media_buying"]), platforms: null, budget: "1200.00", duration_days: 14, status: "open", ai_generated: 0, created_at: ts(T0), updated_at: ts(T1) },
  ]);

  await ins("contracts", ["id","workspace_id","freelancer_id","job_id","title","amount","terms","status","started_at","created_at","updated_at"], [
    { id: U.cActive1, workspace_id: U.wsLumina, freelancer_id: U.pLeila, job_id: null, title: "Active Sprint 1", amount: "1000.00", terms: "Legacy terms", status: "active", started_at: ts(T0), created_at: ts(T0), updated_at: ts(T1) },
    { id: U.cCompleted, workspace_id: U.wsLumina, freelancer_id: U.pLeila, job_id: null, title: "Completed Old", amount: "500.00", terms: null, status: "completed", started_at: ts(T0), created_at: ts(T0), updated_at: ts(T1) },
    { id: U.cActive2, workspace_id: U.wsLumina, freelancer_id: U.pLeila, job_id: null, title: "Active Sprint 2 (Disabled Grant)", amount: "800.00", terms: null, status: "active", started_at: ts(T0), created_at: ts(T0), updated_at: ts(T1) },
    { id: U.cNorth, workspace_id: U.wsNorth, freelancer_id: U.pLeila, job_id: null, title: "North Completed", amount: "300.00", terms: null, status: "completed", started_at: ts(T0), created_at: ts(T0), updated_at: ts(T1) },
  ]);

  await ins("milestones", ["id","contract_id","title","amount","status","due_date","created_at","updated_at"], [
    { id: "99000000-0000-4000-8000-000000000001", contract_id: U.cActive1, title: "M1 Paid", amount: "400.00", status: "paid", due_date: null, created_at: ts(T0), updated_at: ts(T1) },
    { id: "99000000-0000-4000-8000-000000000002", contract_id: U.cActive1, title: "M2 Approved", amount: "600.00", status: "approved", due_date: "2026-12-05", created_at: ts(T0), updated_at: ts(T1) },
    { id: "99000000-0000-4000-8000-000000000003", contract_id: U.cCompleted, title: "M3 Paid", amount: "500.00", status: "paid", due_date: null, created_at: ts(T0), updated_at: ts(T1) },
    { id: "99000000-0000-4000-8000-000000000004", contract_id: U.cActive2, title: "M4 Pending", amount: "800.00", status: "pending", due_date: null, created_at: ts(T0), updated_at: ts(T1) },
    { id: "99000000-0000-4000-8000-000000000005", contract_id: U.cNorth, title: "M5 North Paid", amount: "300.00", status: "paid", due_date: null, created_at: ts(T0), updated_at: ts(T1) },
  ]);

  await ins("transactions", ["id","contract_id","workspace_id","type","status","amount","provider_reference","created_at","updated_at"], [
    { id: "99100000-0000-4000-8000-000000000001", contract_id: U.cActive1, workspace_id: U.wsLumina, type: "escrow_hold", status: "held", amount: "1000.00", provider_reference: "legacy_hold_active1", created_at: ts(T0), updated_at: ts(T0) },
    { id: "99100000-0000-4000-8000-000000000002", contract_id: U.cActive1, workspace_id: U.wsLumina, type: "escrow_release", status: "released", amount: "400.00", provider_reference: "legacy_release_m1", created_at: ts(T1), updated_at: ts(T1) },
    { id: "99100000-0000-4000-8000-000000000003", contract_id: U.cActive1, workspace_id: U.wsLumina, type: "marketplace_fee", status: "paid", amount: "40.00", provider_reference: "legacy_fee_paid_status", created_at: ts(T1), updated_at: ts(T1) },
    { id: "99100000-0000-4000-8000-000000000004", contract_id: U.cNorth, workspace_id: U.wsNorth, type: "escrow_hold", status: "released", amount: "300.00", provider_reference: "legacy_hold_north", created_at: ts(T0), updated_at: ts(T1) },
    { id: "99100000-0000-4000-8000-000000000005", contract_id: U.cNorth, workspace_id: U.wsNorth, type: "escrow_release", status: "released", amount: "300.00", provider_reference: "legacy_rel_north", created_at: ts(T1), updated_at: ts(T1) },
  ]);

  // Per-contract grants designed to test exact PRE-04 collapse formula
  await ins("grants", ["id","workspace_id","freelancer_id","contract_id","updated_by_id","access_enabled","permissions","created_at","updated_at"], [
    { id: "99200000-0000-4000-8000-000000000001", workspace_id: U.wsLumina, freelancer_id: U.pLeila, contract_id: U.cActive1, updated_by_id: U.uOwner, access_enabled: 1, permissions: JSON.stringify({ view_analytics: true, adjust_budgets: true, draft_campaigns: false }), created_at: ts(T0), updated_at: ts(T1) },
    { id: "99200000-0000-4000-8000-000000000002", workspace_id: U.wsLumina, freelancer_id: U.pLeila, contract_id: U.cCompleted, updated_by_id: U.uOwner, access_enabled: 1, permissions: JSON.stringify({ upload_creatives: true, draft_campaigns: true }), created_at: ts(T0), updated_at: ts(T1) },
    { id: "99200000-0000-4000-8000-000000000003", workspace_id: U.wsLumina, freelancer_id: U.pLeila, contract_id: U.cActive2, updated_by_id: U.uOwner, access_enabled: 0, permissions: JSON.stringify({ draft_campaigns: true, schedule_posts: true }), created_at: ts(T0), updated_at: ts(T1) },
    { id: "99200000-0000-4000-8000-000000000004", workspace_id: U.wsNorth, freelancer_id: U.pLeila, contract_id: U.cNorth, updated_by_id: U.uMarcus, access_enabled: 1, permissions: JSON.stringify({ view_analytics: true }), created_at: ts(T0), updated_at: ts(T1) },
  ]);

  await ins("campaigns", ["id","workspace_id","connection_id","platform","name","objective","status","daily_budget","spend","revenue","impressions","clicks","conversions","created_by_role","created_by_id","created_at","updated_at"], [
    { id: U.camp1, workspace_id: U.wsLumina, connection_id: null, platform: "meta", name: "Legacy Campaign", objective: "Conversions", status: "active", daily_budget: "150.00", spend: "300.00", revenue: "450.00", impressions: 50000, clicks: 1000, conversions: 25, created_by_role: "owner", created_by_id: U.uOwner, created_at: ts(T0), updated_at: ts(T1) },
  ]);
  await ins("ad_sets", ["id","campaign_id","name","targeting","daily_budget","status","spend","roas","created_at","updated_at"], [
    { id: "99300000-0000-4000-8000-000000000001", campaign_id: U.camp1, name: "Legacy AdSet", targeting: "Broad", daily_budget: "100.00", status: "active", spend: "150.00", roas: "1.5", created_at: ts(T0), updated_at: ts(T1) },
  ]);
  await ins("ads", ["id","ad_set_id","name","format","headline","primary_text","destination_url","spend","ctr","roas","status","created_at","updated_at"], [
    { id: "99400000-0000-4000-8000-000000000001", ad_set_id: "99300000-0000-4000-8000-000000000001", name: "Legacy Ad", format: "image", headline: "Headline", primary_text: "Text", destination_url: "https://example.test", spend: "50.00", ctr: "2.0", roas: "1.5", status: "active", created_at: ts(T0), updated_at: ts(T1) },
  ]);
  await ins("metric_points", ["id","workspace_id","campaign_id","date","spend","revenue","impressions","clicks","conversions","created_at","updated_at"], [
    { id: "99500000-0000-4000-8000-000000000001", workspace_id: U.wsLumina, campaign_id: U.camp1, date: "2026-10-01", spend: "100.00", revenue: "150.00", impressions: 10000, clicks: 200, conversions: 5, created_at: ts("2026-10-01T00:05:00.000Z"), updated_at: ts("2026-10-01T01:00:00.000Z") },
    { id: "99500000-0000-4000-8000-000000000002", workspace_id: U.wsLumina, campaign_id: U.camp1, date: "2026-10-02", spend: "200.00", revenue: "300.00", impressions: 40000, clicks: 800, conversions: 20, created_at: ts("2026-10-02T00:05:00.000Z"), updated_at: ts("2026-10-02T01:00:00.000Z") },
  ]);

  await ins("creatives", ["id","workspace_id","title","caption","headline","hue","platform","path","created_by_id","created_at","updated_at"], [
    { id: "99600000-0000-4000-8000-000000000001", workspace_id: U.wsLumina, title: "Legacy Banner Creative", caption: "Banner", headline: "HL", hue: 258, platform: "instagram", path: "creatives/legacy-banner.png", created_by_id: U.uOwner, created_at: ts(T0), updated_at: ts(T1) },
  ]);
  await ins("calendar_items", ["id","workspace_id","date","time","channel","kind","title","caption","status","created_by_id","created_at","updated_at"], [
    { id: "99700000-0000-4000-8000-000000000001", workspace_id: U.wsLumina, date: "2026-12-10", time: "10:30:00", channel: "instagram", kind: "organic", title: "Legacy Calendar Draft", caption: "Cal", status: "draft", created_by_id: U.uOwner, created_at: ts(T0), updated_at: ts(T1) },
  ]);

  await ins("threads", ["id","workspace_id","job_id","contract_id","last_message","created_at","updated_at"], [
    { id: U.thread1, workspace_id: U.wsLumina, job_id: U.job1, contract_id: null, last_message: "Legacy hello thread", created_at: ts(T0), updated_at: ts(T1) },
  ]);
  await ins("thread_participants", ["id","thread_id","user_id","last_read_at"], [
    { id: "99800000-0000-4000-8000-000000000001", thread_id: U.thread1, user_id: U.uOwner, last_read_at: ts(T1) },
    { id: "99800000-0000-4000-8000-000000000002", thread_id: U.thread1, user_id: U.uLeila, last_read_at: null },
  ]);
  await ins("direct_messages", ["id","thread_id","from_id","body","attachment_path","read_at","created_at"], [
    { id: "99900000-0000-4000-8000-000000000001", thread_id: U.thread1, from_id: U.uOwner, body: "Legacy message one", attachment_path: "/storage/messages/note.txt", read_at: ts(T1), created_at: ts(T0) },
    { id: "99900000-0000-4000-8000-000000000002", thread_id: U.thread1, from_id: U.uLeila, body: "Legacy reply two", attachment_path: null, read_at: null, created_at: ts(T1) },
  ]);

  await ins("notifications", ["id","user_id","title","body","href","read_at","created_at"], [
    { id: "99910000-0000-4000-8000-000000000001", user_id: U.uLeila, title: "Read Notification", body: "Read body", href: "/pro", read_at: ts(T1), created_at: ts(T0) },
    { id: "99910000-0000-4000-8000-000000000002", user_id: U.uLeila, title: "Unread Notification", body: "Unread body", href: "/pro", read_at: null, created_at: ts(T1) },
  ]);

  await ins("audit_logs", ["id","actor_id","workspace_id","action","subject_type","subject_id","before","after","ip_address","created_at"], [
    { id: "99920000-0000-4000-8000-000000000001", actor_id: U.uOwner, workspace_id: U.wsLumina, action: "contract.updated", subject_type: "contract", subject_id: U.cActive1, before: JSON.stringify({ amount: 900 }), after: JSON.stringify({ amount: 1000 }), ip_address: "127.0.0.1", created_at: ts(T0) },
    { id: "99920000-0000-4000-8000-000000000002", actor_id: U.uOwner, workspace_id: U.wsLumina, action: "legacy.custom_action", subject_type: "system_rule", subject_id: "non-uuid-slug-42", before: null, after: JSON.stringify({ on: true }), ip_address: null, created_at: ts(T1) },
  ]);

  // Proposals, deliverables, invitations minimal coverage
  await ins("proposals", ["id","job_id","freelancer_id","cover","bid","days","status","created_at","updated_at"], [
    { id: "99930000-0000-4000-8000-000000000001", job_id: U.job1, freelancer_id: U.pLeila, cover: "Proposal cover", bid: "1000.00", days: 14, status: "shortlisted", created_at: ts(T0), updated_at: ts(T1) },
  ]);
  await ins("deliverables", ["id","contract_id","workspace_id","freelancer_id","title","notes","status","submitted_at","current_version","created_at","updated_at"], [
    { id: "99940000-0000-4000-8000-000000000001", contract_id: U.cActive1, workspace_id: U.wsLumina, freelancer_id: U.pLeila, title: "Legacy Deliverable", notes: "Notes", status: "submitted", submitted_at: ts(T1), current_version: 1, created_at: ts(T0), updated_at: ts(T1) },
  ]);
  await ins("deliverable_versions", ["id","deliverable_id","version","notes","file_path","link","created_at"], [
    { id: "99950000-0000-4000-8000-000000000001", deliverable_id: "99940000-0000-4000-8000-000000000001", version: 1, notes: "v1", file_path: null, link: "https://example.test/file", created_at: ts(T1) },
  ]);

  // Connections with real Laravel Crypt ciphertexts + one tampered MAC row
  const liveAccessCt = encryptLaravelPayloadForFixture(EXPECTED_PLAIN_TOKENS.liveAccess, appKey);
  const liveRefreshCt = encryptLaravelPayloadForFixture(EXPECTED_PLAIN_TOKENS.liveRefresh, appKey);
  const sandboxCt = encryptLaravelPayloadForFixture(EXPECTED_PLAIN_TOKENS.sandboxAccess, appKey);
  // Tamper ciphertext payload without recomputing MAC -> MAC mismatch guaranteed
  const tamperedObj = JSON.parse(Buffer.from(liveAccessCt, "base64").toString("utf8"));
  tamperedObj.value = Buffer.from("tampered-bytes-here!").toString("base64");
  const badMacCt = Buffer.from(JSON.stringify(tamperedObj), "utf8").toString("base64");

  await ins("connections", ["id","workspace_id","platform","kind","name","external_id","status","driver","access_token","refresh_token","token_expires_at","last_sync_at","error","spend_30d","scopes","metadata","sync_history","created_at","updated_at"], [
    { id: U.connLiveGood, workspace_id: U.wsLumina, platform: "meta", kind: "ad_account", name: "Legacy Live Meta Ad Account", external_id: "act_legacy_1", status: "connected", driver: "live", access_token: liveAccessCt, refresh_token: liveRefreshCt, token_expires_at: "2027-02-01 00:00:00", last_sync_at: ts(T1), error: null, spend_30d: "1234.56", scopes: JSON.stringify(["ads_read"]), metadata: JSON.stringify({ meta_user_id: "muser1" }), sync_history: JSON.stringify([{ status: "ok" }]), created_at: ts(T0), updated_at: ts(T1) },
    { id: U.connSandboxGood, workspace_id: U.wsLumina, platform: "meta", kind: "page", name: "Legacy Sandbox Page", external_id: "page_legacy_1", status: "connected", driver: "sandbox", access_token: sandboxCt, refresh_token: null, token_expires_at: null, last_sync_at: null, error: null, spend_30d: "0.00", scopes: null, metadata: null, sync_history: null, created_at: ts(T0), updated_at: ts(T1) },
    { id: U.connLiveBadMac, workspace_id: U.wsLumina, platform: "tiktok", kind: "tiktok_account", name: "Legacy Tampered Token Account", external_id: "tt_legacy_bad", status: "connected", driver: "live", access_token: badMacCt, refresh_token: null, token_expires_at: "2027-01-01 00:00:00", last_sync_at: null, error: "Previous warning from legacy error column", spend_30d: "0.00", scopes: null, metadata: null, sync_history: null, created_at: ts(T0), updated_at: ts(T1) },
  ]);

  // Non-empty Laravel framework tables — MUST be excluded by cutover
  await ins("sessions", ["id","user_id","ip_address","user_agent","payload","last_activity"], [
    { id: "laravel-non-uuid-session-string-abcdef0123456789", user_id: U.uOwner, ip_address: "127.0.0.1", user_agent: "Legacy UA", payload: "base64:serialized", last_activity: 1798000000 },
  ]);
  await ins("cache", ["key","value","expiration"], [{ key: "legacy_cache_key", value: "v1", expiration: 1798000000 }]);
  await ins("cache_locks", ["key","owner","expiration"], [{ key: "legacy_lock", owner: "o1", expiration: 1798000000 }]);
  await ins("jobs", ["queue","payload","attempts","reserved_at","available_at","created_at"], [{ queue: "default", payload: "{}", attempts: 0, reserved_at: null, available_at: 1798000000, created_at: 1798000000 }]);
  await ins("password_reset_tokens", ["email","token","created_at"], [{ email: "owner@legacy.test", token: "reset-token-hash", created_at: ts(T0) }]);
  await ins("personal_access_tokens", ["tokenable_type","tokenable_id","name","token","abilities","last_used_at","created_at","updated_at"], [
    { tokenable_type: "App\\Models\\User", tokenable_id: U.uOwner, name: "Legacy Sanctum", token: "deadbeefdeadbeefdeadbeefdeadbeefdeadbeefdeadbeefdeadbeefdeadbeef", abilities: '["*"]', last_used_at: null, created_at: ts(T0), updated_at: ts(T0) },
  ]);
  await ins("migrations", ["migration","batch"], [{ migration: "2014_10_12_000000_create_users_table", batch: 1 }]);

  // Expected values for post-migration assertions
  const expectedGrantLumina = {
    access_enabled: true,
    permissions: { view_analytics: true, draft_campaigns: false, adjust_budgets: true, schedule_posts: false, upload_creatives: false },
  };
  const expectedGrantNorth = {
    access_enabled: false,
    permissions: { view_analytics: false, draft_campaigns: false, adjust_budgets: false, schedule_posts: false, upload_creatives: false },
  };

  return {
    uuids: U,
    expectedPasswords: EXPECTED_LEGACY_PASSWORDS,
    expectedPlainTokens: EXPECTED_PLAIN_TOKENS,
    expectedGrantLumina,
    expectedGrantNorth,
    sourceDomainRowCountsNote: "Domain row counts verified by source reader rowCounts and compared to migrated target tables.",
    expectedMediaFiles: [
      "avatars/owner-legacy.png",
      "creatives/legacy-banner.png",
      "messages/note.txt",
      "portfolio/legacy-item.png",
    ],
    sourceUsersCount: 5,
    sourceContractsCount: 4,
    sourceGrantsCountBeforeCollapse: 4,
    expectedCollapsedGrantsCount: 2, // (Lumina, Leila) and (North, Leila)
  };
}
