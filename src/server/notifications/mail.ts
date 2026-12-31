import "server-only";

import { logger } from "@/server/logger";
import { sendSmtpMail } from "./smtp";

export type NotificationMailResult = {
  transport: "log" | "smtp";
  /** True ONLY when an external SMTP server accepted the message for delivery (never true for log driver). */
  sent: boolean;
  /** True when written to server logs via MAIL_MAILER=log (local development). */
  logged: boolean;
  messageId?: string;
  error?: string;
};

/** Port of App\Contracts\NotificationMailProvider::send(User $user, string $subject, string $body). */
export interface NotificationMailProvider {
  send(user: { id: string; email: string }, subject: string, body: string): Promise<NotificationMailResult> | NotificationMailResult;
}

/** Exact port of App\Providers\Sandbox\LogNotificationMailProvider. */
export class LogNotificationMailProvider implements NotificationMailProvider {
  send(user: { id: string; email: string }, subject: string): NotificationMailResult {
    logger.info("Sandbox notification email", { userId: user.id, subject });
    return { transport: "log", sent: false, logged: true };
  }
}

/**
 * App NotificationMailProvider:
 * - MAIL_MAILER unset or 'log' (default for local dev): writes full email to server logs; `sent` stays false so
 *   log output is never misrepresented as external delivery.
 * - MAIL_MAILER=smtp: sends real SMTP via nodemailer (`sendSmtpMail`). If SMTP is misconfigured or unavailable,
 *   logs `Notification email failed` (error level) and returns `sent: false` — never falls back to log pretending
 *   an email was sent and never fails in-app DB persistence.
 */
export class AppNotificationMailProvider implements NotificationMailProvider {
  constructor(private readonly mailer = (process.env.MAIL_MAILER?.trim() || "log").toLowerCase()) {}

  async send(user: { id: string; email: string }, subject: string, body: string): Promise<NotificationMailResult> {
    if (this.mailer === "log") {
      logger.info("Notification email (MAIL_MAILER=log)", {
        to: user.email,
        subject,
        body: body.slice(0, 4000),
      });
      return { transport: "log", sent: false, logged: true };
    }

    if (this.mailer === "smtp") {
      const res = await sendSmtpMail(user.email, subject, body);
      if (!res.ok) {
        return { transport: "smtp", sent: false, logged: false, error: res.error };
      }
      return { transport: "smtp", sent: true, logged: false, messageId: res.messageId };
    }

    const error = `Unsupported MAIL_MAILER=${this.mailer} (use 'log' or 'smtp')`;
    logger.error("Notification email failed", { userId: user.id, subject, sent: false, error });
    return { transport: "log", sent: false, logged: false, error };
  }
}

export function getNotificationMailProvider(): NotificationMailProvider {
  const driver = (process.env.NOTIFICATION_MAIL_PROVIDER ?? "app").trim().toLowerCase();
  if (driver === "log-sandbox" || driver === "sandbox") return new LogNotificationMailProvider();
  return new AppNotificationMailProvider();
}

export { verifySmtpConnection } from "./smtp";
