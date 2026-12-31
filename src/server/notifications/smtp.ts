import "server-only";

import nodemailer, { type Transporter } from "nodemailer";
import { logger } from "@/server/logger";

export type SmtpConfig = {
  host: string;
  port: number;
  secure: boolean;
  requireTLS: boolean;
  username: string;
  password: string;
  fromAddress: string;
  fromName: string;
  timeoutMs: number;
};

export type SmtpConfigResult = { ok: true; config: SmtpConfig } | { ok: false; error: string };

/** Reads Laravel-compatible MAIL_* environment variables. Never invents sender addresses or credentials. */
export function getSmtpConfig(): SmtpConfigResult {
  const host = (process.env.MAIL_HOST || "").trim();
  if (!host) {
    return { ok: false, error: "MAIL_HOST is not configured for MAIL_MAILER=smtp" };
  }

  const enc = (process.env.MAIL_ENCRYPTION || process.env.MAIL_SCHEME || "").trim().toLowerCase();
  let secure = false;
  let requireTLS = false;
  if (enc === "ssl" || enc === "smtps") secure = true;
  else if (enc === "tls" || enc === "starttls") requireTLS = true;
  else if (enc === "" || enc === "none" || enc === "null") {
    // Unset/empty means no forced encryption (plain local SMTP or explicit STARTTLS negotiated by server).
  } else {
    return { ok: false, error: `Unsupported MAIL_ENCRYPTION value: ${enc}` };
  }

  const portRaw = (process.env.MAIL_PORT || "").trim();
  const port = portRaw ? Number(portRaw) : secure ? 465 : 587;
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    return { ok: false, error: "MAIL_PORT must be an integer between 1 and 65535" };
  }

  const username = process.env.MAIL_USERNAME || "";
  const password = process.env.MAIL_PASSWORD || "";
  if (username && !password) {
    return { ok: false, error: "MAIL_PASSWORD is required when MAIL_USERNAME is set" };
  }

  const fromAddress = (process.env.MAIL_FROM_ADDRESS || "").trim();
  if (!fromAddress || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(fromAddress)) {
    return { ok: false, error: "A valid MAIL_FROM_ADDRESS is required for MAIL_MAILER=smtp (never defaults to a fake address)" };
  }
  const fromName = (process.env.MAIL_FROM_NAME || process.env.NEXT_PUBLIC_APP_NAME || "Rawijli").trim() || "Rawijli";

  const timeoutRaw = Number(process.env.MAIL_TIMEOUT_MS || 10_000);
  const timeoutMs = Number.isFinite(timeoutRaw) && timeoutRaw >= 1000 ? Math.floor(timeoutRaw) : 10_000;

  return {
    ok: true,
    config: { host, port, secure, requireTLS, username, password, fromAddress, fromName, timeoutMs },
  };
}

/** Removes password fragments if any error string ever echoes them, bounds length. */
export function safeSmtpError(err: unknown, password?: string): string {
  let msg = err instanceof Error ? err.message : String(err ?? "SMTP error");
  if (password) msg = msg.split(password).join("***");
  return msg.slice(0, 300);
}

function buildTransporter(cfg: SmtpConfig): Transporter {
  return nodemailer.createTransport({
    host: cfg.host,
    port: cfg.port,
    secure: cfg.secure,
    requireTLS: cfg.requireTLS,
    ...(cfg.username ? { auth: { user: cfg.username, pass: cfg.password } } : {}),
    connectionTimeout: cfg.timeoutMs,
    greetingTimeout: cfg.timeoutMs,
    socketTimeout: cfg.timeoutMs * 2,
    pool: false,
    // Security hardening: never allow message content to read local files or fetch URLs as attachments.
    disableFileAccess: true,
    disableUrlAccess: true,
  });
}

export type SmtpSendResult =
  | { ok: true; messageId: string }
  | { ok: false; error: string };

/** Real SMTP send via nodemailer. Returns ok:true ONLY when the SMTP server accepted the message. */
export async function sendSmtpMail(to: string, subject: string, body: string): Promise<SmtpSendResult> {
  const cfgResult = getSmtpConfig();
  if (!cfgResult.ok) {
    logger.error("Notification email failed", { transport: "smtp", sent: false, error: cfgResult.error });
    return { ok: false, error: cfgResult.error };
  }
  const cfg = cfgResult.config;
  let transporter: Transporter | null = null;
  try {
    transporter = buildTransporter(cfg);
    const info = await transporter.sendMail({
      from: { name: cfg.fromName, address: cfg.fromAddress },
      to,
      subject: subject.slice(0, 250),
      text: body,
    });
    const messageId = String(info.messageId || "");
    logger.info("Notification email sent via SMTP", { to, subject, messageId });
    return { ok: true, messageId };
  } catch (err) {
    const safe = safeSmtpError(err, cfg.password);
    logger.error("Notification email failed", { transport: "smtp", sent: false, to, subject, error: safe });
    return { ok: false, error: safe };
  } finally {
    if (transporter) {
      try { transporter.close(); } catch { /* ignore */ }
    }
  }
}

/** Real SMTP handshake verification (EHLO + optional STARTTLS + AUTH). Never fakes ok=true. */
export async function verifySmtpConnection(): Promise<{ ok: boolean; transport: "log" | "smtp"; error?: string }> {
  const mailer = (process.env.MAIL_MAILER?.trim() || "log").toLowerCase();
  if (mailer === "log") {
    return { ok: true, transport: "log", error: "MAIL_MAILER=log writes emails to server logs only (no external delivery)" };
  }
  if (mailer !== "smtp") {
    return { ok: false, transport: "smtp", error: `Unsupported MAIL_MAILER=${mailer}` };
  }
  const cfgResult = getSmtpConfig();
  if (!cfgResult.ok) return { ok: false, transport: "smtp", error: cfgResult.error };
  let transporter: Transporter | null = null;
  try {
    transporter = buildTransporter(cfgResult.config);
    await transporter.verify();
    return { ok: true, transport: "smtp" };
  } catch (err) {
    return { ok: false, transport: "smtp", error: safeSmtpError(err, cfgResult.config.password) };
  } finally {
    if (transporter) {
      try { transporter.close(); } catch { /* ignore */ }
    }
  }
}
