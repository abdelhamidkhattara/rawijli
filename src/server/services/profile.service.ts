import "server-only";

import { unlink } from "node:fs/promises";
import path from "node:path";
import { eq } from "drizzle-orm";
import { z } from "zod";
import type { NextRequest } from "next/server";
import { getDb } from "@/server/db/drizzle";
import {
  freelancerPackages,
  freelancerPortfolioItems,
  freelancerProfiles,
  users,
} from "@/server/db/schema";
import { AppError } from "@/server/http/errors";
import { assertRole, forbidden } from "@/server/authz/permissions";
import type { SessionActor } from "@/server/auth/session";
import { fieldError, uuidParam } from "@/server/http/validate";
import { isMultipart, readJson, readFormData} from "@/server/http/request";
import { saveUpload } from "@/server/storage/local";
import { notifyUsers } from "@/server/notifications";
import { recordAudit } from "@/server/audit";
import { invalidatePublicDirectoryCache } from "@/server/redis/cache";
import { loadFreelancerById } from "@/server/db/queries";

const SKILLS = ["media_buying", "graphic_design", "video_editing", "copywriting"] as const;
const PLATFORMS = ["meta", "tiktok"] as const;

function isUploadedFile(value: unknown): value is File {
  return typeof value === "object" && value !== null && "arrayBuffer" in value && "size" in value && "type" in value;
}

function clean(value: string | null | undefined) {
  const v = value?.trim();
  return v ? v : null;
}

function uniqueList<T>(values: T[]) {
  return Array.from(new Set(values));
}

async function loadOwnProfileRow(actor: SessionActor) {
  assertRole(actor, ["freelancer"]);
  if (!actor.freelancerProfileId) throw forbidden("Only freelancers have a freelancer profile.");
  const db = getDb();
  const rows = await db.select().from(freelancerProfiles).where(eq(freelancerProfiles.id, actor.freelancerProfileId)).limit(1);
  const profile = rows[0];
  if (!profile) throw new AppError({ message: "Freelancer profile not found", status: 404, code: "NOT_FOUND" });
  return { db, profile };
}

export async function getOwnProfile(actor: SessionActor) {
  await loadOwnProfileRow(actor);
  const profile = await loadFreelancerById(getDb(), actor.freelancerProfileId!);
  if (!profile) throw new AppError({ message: "Freelancer profile not found", status: 404, code: "NOT_FOUND" });
  return profile;
}

const profilePatchSchema = z
  .object({
    name: z.string().trim().min(1).max(120).optional(),
    headline: z.string().trim().max(190).nullable().optional(),
    bio: z.string().trim().max(5000).nullable().optional(),
    hourlyRate: z.coerce.number().min(1).max(100_000).optional(),
    location: z.string().trim().max(120).nullable().optional(),
    availability: z.string().trim().max(120).nullable().optional(),
    publicVisible: z.boolean().optional(),
    skills: z.array(z.enum(SKILLS)).max(4).optional(),
    platforms: z.array(z.enum(PLATFORMS)).max(2).optional(),
  })
  .refine((d) => Object.values(d).some((v) => v !== undefined), "Provide at least one field");

export async function updateOwnProfile(actor: SessionActor, input: unknown) {
  const { db, profile } = await loadOwnProfileRow(actor);
  const data = profilePatchSchema.parse(input);
  const now = new Date();

  await db.transaction(async (tx) => {
    const patch: Partial<typeof freelancerProfiles.$inferInsert> = { updatedAt: now };
    if (data.name !== undefined) patch.name = data.name;
    if (data.headline !== undefined) patch.headline = clean(data.headline);
    if (data.bio !== undefined) patch.bio = clean(data.bio);
    if (data.hourlyRate !== undefined) patch.hourlyRate = data.hourlyRate.toFixed(2);
    if (data.location !== undefined) patch.location = clean(data.location);
    if (data.availability !== undefined) patch.availability = clean(data.availability);
    if (data.publicVisible !== undefined) patch.publicVisible = data.publicVisible;
    if (data.skills !== undefined) patch.skills = uniqueList(data.skills);
    if (data.platforms !== undefined) patch.platforms = uniqueList(data.platforms);

    await tx.update(freelancerProfiles).set(patch).where(eq(freelancerProfiles.id, profile.id));

    const userPatch: Partial<typeof users.$inferInsert> = { updatedAt: now };
    if (data.name !== undefined) userPatch.name = data.name;
    if (data.headline !== undefined) userPatch.title = clean(data.headline);
    if (Object.keys(userPatch).length > 1) {
      await tx.update(users).set(userPatch).where(eq(users.id, profile.userId));
    }

    await recordAudit(tx, actor, {
      action: "profile.updated",
      entityType: "freelancer_profile",
      entityId: profile.id,
      summary: `Updated freelancer profile fields: ${Object.keys(data).join(", ")}`,
      metadata: { changed: Object.keys(data) },
    });
  });

  await invalidatePublicDirectoryCache();
  const updated = await loadFreelancerById(db, profile.id);
  if (!updated) throw new AppError({ message: "Freelancer profile not found", status: 404, code: "NOT_FOUND" });
  return updated;
}

export async function uploadAvatar(actor: SessionActor, request: NextRequest) {
  const { db, profile } = await loadOwnProfileRow(actor);
  if (!isMultipart(request)) throw fieldError("avatar", "Upload an avatar using multipart form data.");

  const form = await readFormData(request);
  const file = form.get("avatar");
  if (!isUploadedFile(file)) throw fieldError("avatar", "Choose an avatar image to upload.");

  const stored = await saveUpload(file, "avatars");
  const now = new Date();

  await db.transaction(async (tx) => {
    await tx.update(users).set({ avatar: stored.path, updatedAt: now }).where(eq(users.id, profile.userId));
    await tx.update(freelancerProfiles).set({ avatar: stored.path, updatedAt: now }).where(eq(freelancerProfiles.id, profile.id));
    await recordAudit(tx, actor, {
      action: "profile.avatar_updated",
      entityType: "freelancer_profile",
      entityId: profile.id,
      summary: "Updated profile avatar",
      metadata: { path: stored.path, sizeBytes: stored.sizeBytes, mimeType: stored.mimeType },
    });
  });

  await invalidatePublicDirectoryCache();
  const updated = await loadFreelancerById(db, profile.id);
  if (!updated) throw new AppError({ message: "Freelancer profile not found", status: 404, code: "NOT_FOUND" });
  return updated;
}

const vettingSubmitSchema = z.object({ note: z.string().trim().max(3000).nullable().optional() });

export async function submitVetting(actor: SessionActor, input: unknown) {
  const { db, profile } = await loadOwnProfileRow(actor);
  const data = vettingSubmitSchema.parse(input ?? {});

  await db.transaction(async (tx) => {
    await tx
      .update(freelancerProfiles)
      .set({
        vetting: "pending",
        publicVisible: false,
        vettingReason: clean(data.note) ?? profile.vettingReason,
        updatedAt: new Date(),
      })
      .where(eq(freelancerProfiles.id, profile.id));
    await tx.update(users).set({ status: "pending", updatedAt: new Date() }).where(eq(users.id, profile.userId));

    const admins = await tx.select({ id: users.id }).from(users).where(eq(users.role, "admin"));
    await notifyUsers(tx, admins.map((a) => a.id), {
      title: "Vetting request submitted",
      body: `${profile.name} submitted their profile for vetting review.`,
      href: "/admin/vetting",
    });
    await recordAudit(tx, actor, {
      action: "vetting.submitted",
      entityType: "freelancer_profile",
      entityId: profile.id,
      summary: `${profile.name} submitted for vetting`,
      metadata: { note: clean(data.note), previousStatus: profile.vetting },
    });
  });

  await invalidatePublicDirectoryCache();
  const updated = await loadFreelancerById(db, profile.id);
  if (!updated) throw new AppError({ message: "Freelancer profile not found", status: 404, code: "NOT_FOUND" });
  return updated;
}

const vettingReviewSchema = z.object({
  decision: z.enum(["approved", "rejected"]),
  reason: z.string().trim().max(1000).nullable().optional(),
});

export async function reviewVetting(actor: SessionActor, freelancerIdRaw: string, input: unknown) {
  assertRole(actor, ["admin"]);
  const data = vettingReviewSchema.parse(input);
  const id = uuidParam(freelancerIdRaw, "Freelancer");
  const db = getDb();
  const rows = await db.select().from(freelancerProfiles).where(eq(freelancerProfiles.id, id)).limit(1);
  const profile = rows[0];
  if (!profile) throw new AppError({ message: "Freelancer not found", status: 404, code: "NOT_FOUND" });
  const reason = clean(data.reason);
  const now = new Date();

  await db.transaction(async (tx) => {
    await tx
      .update(freelancerProfiles)
      .set({
        vetting: data.decision,
        publicVisible: data.decision === "approved",
        // Filament FreelancerProfileResource approve action also marks profile verified.
        verified: data.decision === "approved" ? true : profile.verified,
        vettingReason: data.decision === "approved" ? null : (reason ?? profile.vettingReason ?? "Rejected during admin review."),
        updatedAt: now,
      })
      .where(eq(freelancerProfiles.id, profile.id));

    // Legacy AdminController::vet: approved activates user; rejected suspends user account.
    await tx
      .update(users)
      .set({ status: data.decision === "approved" ? "active" : "suspended", updatedAt: now })
      .where(eq(users.id, profile.userId));

    await recordAudit(tx, actor, {
      action: data.decision === "approved" ? "vetting.approved" : "vetting.rejected",
      entityType: "freelancer_profile",
      entityId: profile.id,
      summary: `${profile.name} vetting ${data.decision}`,
      metadata: { decision: data.decision, reason, from: profile.vetting },
    });
  });

  await notifyUsers(db, [profile.userId], {
    title: data.decision === "approved" ? "Profile approved" : "Vetting decision",
    body:
      data.decision === "approved"
        ? "You are now a vetted freelancer on Rawijli and can send proposals to open briefs."
        : reason || "Your profile was not approved during vetting. Update your profile and submit again.",
    href: "/pro/profile",
  });

  await invalidatePublicDirectoryCache();
  const updated = await loadFreelancerById(db, profile.id);
  if (!updated) throw new AppError({ message: "Freelancer not found", status: 404, code: "NOT_FOUND" });
  return updated;
}

const packageSchema = z.object({
  name: z.string().trim().min(1).max(120),
  price: z.coerce.number().min(1).max(10_000_000),
  detail: z.string().trim().min(1).max(3000),
});

export async function addPackage(actor: SessionActor, input: unknown) {
  const { db, profile } = await loadOwnProfileRow(actor);
  const data = packageSchema.parse(input);
  const [created] = await db
    .insert(freelancerPackages)
    .values({
      freelancerProfileId: profile.id,
      name: data.name,
      price: data.price.toFixed(2),
      detail: clean(data.detail),
    })
    .returning();
  await recordAudit(db, actor, {
    action: "profile.package_added",
    entityType: "freelancer_package",
    entityId: created.id,
    summary: `Added package “${created.name}”`,
    metadata: { freelancerProfileId: profile.id, price: data.price },
  });
  await invalidatePublicDirectoryCache();
  return { id: created.id, name: created.name, price: Number(created.price), detail: created.detail };
}

export async function removePackage(actor: SessionActor, idRaw: string) {
  const { db, profile } = await loadOwnProfileRow(actor);
  const id = uuidParam(idRaw, "Package");
  const rows = await db.select().from(freelancerPackages).where(eq(freelancerPackages.id, id)).limit(1);
  const pkg = rows[0];
  if (!pkg) throw new AppError({ message: "Package not found", status: 404, code: "NOT_FOUND" });
  if (pkg.freelancerProfileId !== profile.id) throw forbidden("You can only remove packages from your own profile.");
  await db.delete(freelancerPackages).where(eq(freelancerPackages.id, id));
  await recordAudit(db, actor, {
    action: "profile.package_removed",
    entityType: "freelancer_package",
    entityId: id,
    summary: `Removed package “${pkg.name}”`,
    metadata: { freelancerProfileId: profile.id },
  });
  await invalidatePublicDirectoryCache();
  return { ok: true, deleted: true };
}

const portfolioSchema = z.object({
  title: z.string().trim().min(1).max(160),
  caption: z.string().trim().max(2000).nullable().optional(),
  kind: z.enum(["image", "video"]).default("image"),
  hue: z.coerce.number().int().min(0).max(360).default(260),
});

export async function addPortfolio(actor: SessionActor, request: NextRequest) {
  const { db, profile } = await loadOwnProfileRow(actor);
  let fields: Record<string, unknown> = {};
  let file: File | null = null;

  if (isMultipart(request)) {
    const form = await readFormData(request);
    for (const key of ["title", "caption", "kind", "hue"]) {
      const value = form.get(key);
      if (value !== null && typeof value === "string" && value.length > 0) fields[key] = value;
    }
    const rawFile = form.get("file");
    if (isUploadedFile(rawFile)) file = rawFile;
  } else {
    const json = await readJson(request);
    if (!json || typeof json !== "object" || Array.isArray(json)) {
      throw new AppError({ message: "Invalid request body", status: 400, code: "BAD_REQUEST" });
    }
    fields = json as Record<string, unknown>;
  }

  const data = portfolioSchema.parse(fields);
  const kind: "image" | "video" = file ? (file.type.startsWith("video/") ? "video" : "image") : data.kind;
  const stored = file ? await saveUpload(file, "portfolio") : null;

  const [created] = await db
    .insert(freelancerPortfolioItems)
    .values({
      freelancerProfileId: profile.id,
      title: data.title,
      kind,
      hue: data.hue,
      caption: clean(data.caption),
      path: stored?.path ?? null,
    })
    .returning();

  await recordAudit(db, actor, {
    action: "profile.portfolio_added",
    entityType: "freelancer_portfolio_item",
    entityId: created.id,
    summary: `Added portfolio item “${created.title}”`,
    metadata: { freelancerProfileId: profile.id, path: created.path, kind },
  });

  await invalidatePublicDirectoryCache();
  return {
    id: created.id,
    title: created.title,
    kind: created.kind as "image" | "video",
    hue: created.hue,
    caption: created.caption ?? "",
    path: created.path,
  };
}

export async function removePortfolio(actor: SessionActor, idRaw: string) {
  const { db, profile } = await loadOwnProfileRow(actor);
  const id = uuidParam(idRaw, "Portfolio item");
  const rows = await db.select().from(freelancerPortfolioItems).where(eq(freelancerPortfolioItems.id, id)).limit(1);
  const item = rows[0];
  if (!item) throw new AppError({ message: "Portfolio item not found", status: 404, code: "NOT_FOUND" });
  if (item.freelancerProfileId !== profile.id) throw forbidden("You can only remove portfolio items from your own profile.");

  await db.delete(freelancerPortfolioItems).where(eq(freelancerPortfolioItems.id, id));
  if (item.path && item.path.startsWith("/uploads/portfolio/")) {
    const base = path.basename(item.path);
    await unlink(path.join(process.cwd(), "public", "uploads", "portfolio", base)).catch(() => undefined);
  }
  await recordAudit(db, actor, {
    action: "profile.portfolio_removed",
    entityType: "freelancer_portfolio_item",
    entityId: id,
    summary: `Removed portfolio item “${item.title}”`,
    metadata: { freelancerProfileId: profile.id },
  });
  await invalidatePublicDirectoryCache();
  return { ok: true, deleted: true };
}

const portfolioUpdateSchema = z.object({
  title: z.string().trim().min(1).max(160),
  caption: z.string().trim().max(2000).nullable().optional(),
  kind: z.enum(["image", "video"]).nullable().optional(),
  hue: z.coerce.number().int().min(0).max(360).optional(),
});

export async function updatePortfolio(actor: SessionActor, idRaw: string, input: unknown) {
  const { db, profile } = await loadOwnProfileRow(actor);
  const id = uuidParam(idRaw, "Portfolio item");
  const rows = await db.select().from(freelancerPortfolioItems).where(eq(freelancerPortfolioItems.id, id)).limit(1);
  const item = rows[0];
  if (!item) throw new AppError({ message: "Portfolio item not found", status: 404, code: "NOT_FOUND" });
  if (item.freelancerProfileId !== profile.id) throw forbidden("You can only update portfolio items on your own profile.");

  const data = portfolioUpdateSchema.parse(input);
  const [updated] = await db
    .update(freelancerPortfolioItems)
    .set({
      title: data.title,
      caption: data.caption !== undefined ? clean(data.caption) : item.caption,
      kind: data.kind ?? item.kind,
      hue: data.hue ?? item.hue,
    })
    .where(eq(freelancerPortfolioItems.id, id))
    .returning();

  await recordAudit(db, actor, {
    action: "profile.portfolio_updated",
    entityType: "freelancer_portfolio_item",
    entityId: id,
    summary: `Updated portfolio item “${updated.title}”`,
    metadata: { freelancerProfileId: profile.id },
  });

  await invalidatePublicDirectoryCache();
  return {
    id: updated.id,
    title: updated.title,
    kind: updated.kind as "image" | "video",
    hue: updated.hue,
    caption: updated.caption ?? "",
    path: updated.path,
  };
}
