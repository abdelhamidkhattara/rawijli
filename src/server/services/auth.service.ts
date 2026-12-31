import "server-only";

import { eq } from "drizzle-orm";
import { z } from "zod";
import { getDb } from "@/server/db/drizzle";
import { users, workspaces, subscriptions, transactions, freelancerProfiles } from "@/server/db/schema";
import { getPaymentProvider, getPaymentProviderStatus } from "@/server/payments/registry";
import { PLAN_MONTHLY_USD } from "./subscription.service";
import { AppError } from "@/server/http/errors";
import { hashPassword, verifyPassword, needsRehash } from "@/server/auth/password";
import {
  createSession,
  getSessionToken,
  makeCsrfToken,
  revokeCurrentSession,
} from "@/server/auth/session";
import { serializeUser, serializeWorkspace } from "@/server/serializers";
import type { SessionUser, Workspace } from "@/shared/types/domain";

const loginSchema = z.object({
  email: z.string().trim().email(),
  password: z.string().min(1),
});

const registerSchema = z.object({
  name: z.string().trim().min(1).max(120),
  email: z.string().trim().email(),
  password: z.string().min(8).max(200),
  role: z.enum(["owner", "freelancer"]),
  company: z.string().trim().max(160).optional(),
  plan: z.enum(["starter", "growth", "scale"]).optional(),
  headline: z.string().trim().max(160).optional(),
});

export type PublicUser = SessionUser;

async function workspaceForUser(user: typeof users.$inferSelect): Promise<Workspace | null> {
  const db = getDb();
  let rows: (typeof workspaces.$inferSelect)[] = [];
  if (user.workspaceId) {
    rows = await db.select().from(workspaces).where(eq(workspaces.id, user.workspaceId)).limit(1);
  }
  if (!rows[0] && user.role === "owner") {
    rows = await db.select().from(workspaces).where(eq(workspaces.ownerId, user.id)).limit(1);
  }
  return rows[0] ? serializeWorkspace(rows[0]) : null;
}

async function sessionPayload(user: typeof users.$inferSelect, csrfToken: string | null): Promise<SessionUser> {
  const workspace = await workspaceForUser(user);
  return { ...serializeUser(user), workspace, csrfToken };
}

export async function login(input: unknown) {
  const { email, password } = loginSchema.parse(input);
  const db = getDb();
  const rows = await db.select().from(users).where(eq(users.email, email.toLowerCase())).limit(1);
  const user = rows[0];
  if (!user || !user.passwordHash) {
    throw new AppError({ message: "Invalid credentials", status: 401, code: "UNAUTHORIZED" });
  }
  const ok = await verifyPassword(password, user.passwordHash);
  if (!ok) throw new AppError({ message: "Invalid credentials", status: 401, code: "UNAUTHORIZED" });
  if (user.status === "suspended") throw new AppError({ message: "Account suspended", status: 403, code: "FORBIDDEN" });

  if (needsRehash(user.passwordHash)) {
    const newHash = await hashPassword(password);
    await db.update(users).set({ passwordHash: newHash, updatedAt: new Date() }).where(eq(users.id, user.id));
  }

  const session = await createSession(user.id);
  return sessionPayload(user, makeCsrfToken(session.token));
}

export async function register(input: unknown) {
  const data = registerSchema.parse(input);
  const db = getDb();
  const email = data.email.toLowerCase();
  const existing = await db.select({ id: users.id }).from(users).where(eq(users.email, email)).limit(1);
  if (existing[0]) {
    throw new AppError({
      message: "Email already in use",
      status: 422,
      code: "VALIDATION_ERROR",
      errors: { email: ["Email already in use"] },
    });
  }

  const passwordHash = await hashPassword(data.password);

  let result: typeof users.$inferSelect;
  try {
    result = await db.transaction(async (tx) => {
    const plan = data.role === "owner" ? (data.plan ?? "starter") : null;
    const [user] = await tx
      .insert(users)
      .values({
        name: data.name,
        email,
        passwordHash,
        role: data.role,
        company: data.role === "owner" ? data.company || null : null,
        title: data.role === "freelancer" ? data.headline || null : null,
        plan,
        status: data.role === "freelancer" ? "pending" : "active",
        // Legacy AuthController::register: starter 200 / growth 600 / scale 2000, freelancer 50.
        aiCreditsLimit:
          data.role === "owner"
            ? ({ starter: 200, growth: 600, scale: 2000 } as const)[(data.plan ?? "starter") as "starter" | "growth" | "scale"]
            : 50,
        aiCreditsUsed: 0,
      })
      .returning();

    if (data.role === "owner") {
      const [workspace] = await tx
        .insert(workspaces)
        .values({
          name: data.company?.trim() || `${data.name}'s Workspace`,
          ownerId: user.id,
          industry: "general",
          timezone: "UTC",
          currency: "USD",
        })
        .returning();

      const chosenPlan = (plan ?? "starter") as "starter" | "growth" | "scale";
      // Legacy AuthController::register: PaymentProvider.subscribe + trialing Subscription (14 days) + pending subscription Transaction.
      const payments = getPaymentProvider();
      const payment = payments.subscribe(chosenPlan, workspace.id);
      const paymentStatus = getPaymentProviderStatus();
      await tx.insert(subscriptions).values({
        workspaceId: workspace.id,
        plan: chosenPlan,
        status: "trialing",
        amount: PLAN_MONTHLY_USD[chosenPlan].toFixed(2),
        currentPeriodEndsAt: new Date(Date.now() + 14 * 86_400_000),
      });
      await tx.insert(transactions).values({
        workspaceId: workspace.id,
        contractId: null,
        amount: "0.00",
        type: "subscription",
        status: "pending",
        currency: workspace.currency ?? "USD",
        providerReference: payment.reference,
        metadata: {
          paymentDriver: paymentStatus.provider,
          isSandbox: paymentStatus.isSandbox,
          simulatedProviderStatus: payment.status,
          plan: chosenPlan,
        },
      });

      const [updated] = await tx
        .update(users)
        .set({ workspaceId: workspace.id, updatedAt: new Date() })
        .where(eq(users.id, user.id))
        .returning();
      return updated;
    }

    const [profile] = await tx
      .insert(freelancerProfiles)
      .values({
        userId: user.id,
        name: data.name,
        headline: data.headline ?? null,
        vetting: "pending",
        publicVisible: false,
        verified: false,
      })
      .returning();

    const [updated] = await tx
      .update(users)
      .set({ freelancerProfileId: profile.id, updatedAt: new Date() })
      .where(eq(users.id, user.id))
      .returning();
    return updated;
    });
  } catch (err) {
    const code = (err as { code?: string })?.code ?? (err as { cause?: { code?: string } })?.cause?.code;
    if (code === "23505") {
      throw new AppError({
        message: "Email already in use",
        status: 422,
        code: "VALIDATION_ERROR",
        errors: { email: ["Email already in use"] },
      });
    }
    throw err;
  }

  const session = await createSession(result.id);
  return sessionPayload(result, makeCsrfToken(session.token));
}

export async function logout() {
  await revokeCurrentSession();
  return { ok: true };
}

export async function me(actorId: string) {
  const db = getDb();
  const rows = await db.select().from(users).where(eq(users.id, actorId)).limit(1);
  const user = rows[0];
  if (!user) throw new AppError({ message: "Unauthenticated", status: 401, code: "UNAUTHORIZED" });
  const token = await getSessionToken();
  return sessionPayload(user, token ? makeCsrfToken(token) : null);
}
