import "server-only";

import { inArray } from "drizzle-orm";
import { notifications, users } from "@/server/db/schema";
import type { Db } from "@/server/db/drizzle";
import { logger } from "@/server/logger";
import { getNotificationMailProvider } from "./notifications/mail";

type NotifyDb = Pick<Db, "insert" | "select">;

export interface NotifyInput {
  title: string;
  body?: string | null;
  href?: string | null;
}

/**
 * Port of App\Services\Notifier — creates in-app notifications inside the caller's DB/transaction handle
 * and dispatches best-effort notification email via NotificationMailProvider (never fails DB persistence).
 */
export async function notifyUsers(db: NotifyDb, userIds: Array<string | null | undefined>, input: NotifyInput) {
  const unique = Array.from(new Set(userIds.filter((id): id is string => typeof id === "string" && id.length > 0)));
  if (unique.length === 0) return;
  await db.insert(notifications).values(
    unique.map((userId) => ({
      userId,
      title: input.title.slice(0, 200),
      body: input.body ? input.body.slice(0, 1000) : null,
      href: input.href ?? null,
    })),
  );

  try {
    const mail = getNotificationMailProvider();
    const recipients = await db
      .select({ id: users.id, email: users.email })
      .from(users)
      .where(inArray(users.id, unique));
    const subject = input.title.slice(0, 200);
    const bodyText = input.body ?? input.title;
    for (const recipient of recipients) {
      // Awaited with bounded SMTP timeouts so delivery outcome is real; failures are caught and never roll back in-app rows.
      await mail.send({ id: recipient.id, email: recipient.email }, subject, bodyText);
    }
  } catch (err) {
    logger.warn("Notification email dispatch failed", {
      error: err instanceof Error ? err.message : "unknown",
    });
  }
}
