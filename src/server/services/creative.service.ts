import "server-only";

import { and, count, desc, eq, ilike, or, type SQL } from "drizzle-orm";
import { z } from "zod";
import { getDb } from "@/server/db/drizzle";
import { ads, calendarItems, creatives } from "@/server/db/schema";
import { AppError } from "@/server/http/errors";
import { assertWorkspaceAccess, assertWorkspaceOwner, assertWorkspacePermission, resolveWorkspaceId } from "@/server/authz/permissions";
import type { SessionActor } from "@/server/auth/session";
import { serializeCreative } from "@/server/serializers";
import { fieldError, uuidParam, uuidSchema } from "@/server/http/validate";
import { paginationMeta, parsePagination, searchTerm } from "@/server/http/pagination";
import { readJson, isMultipart, readFormData} from "@/server/http/request";
import { saveUpload } from "@/server/storage/local";
import { getImageGenerator } from "@/server/ai/registry";
import { getMediaStorage } from "@/server/ai/storage";
import { logger } from "@/server/logger";
import { recordAudit } from "@/server/audit";
import type { NextRequest } from "next/server";

const CREATIVE_PLATFORMS = ["instagram", "facebook", "tiktok"] as const;
const CREATIVE_KINDS = ["generated", "upload"] as const;

const creativeSchema = z.object({
  workspaceId: uuidSchema,
  title: z.string().trim().min(1).max(160),
  caption: z.string().trim().max(2000).nullable().optional(),
  headline: z.string().trim().max(200).nullable().optional(),
  platform: z.enum(CREATIVE_PLATFORMS),
  hue: z.coerce.number().int().min(0).max(360).default(258),
  kind: z.enum(CREATIVE_KINDS).default("generated"),
  aspectRatio: z.enum(["4:5", "1:1", "9:16"]).optional().default("4:5"),
});

function isUploadedFile(value: unknown): value is File {
  return typeof value === "object" && value !== null && "arrayBuffer" in value && "size" in value && "type" in value;
}

export async function listCreatives(actor: SessionActor, searchParams: URLSearchParams) {
  const workspaceId = await resolveWorkspaceId(actor, searchParams.get("workspaceId"));
  await assertWorkspaceAccess(actor, workspaceId);

  const { page, perPage, offset } = parsePagination(searchParams, { defaultPerPage: 12, maxPerPage: 50 });
  const conditions: SQL[] = [eq(creatives.workspaceId, workspaceId)];
  const platform = searchParams.get("platform");
  if (platform) {
    if (!(CREATIVE_PLATFORMS as readonly string[]).includes(platform)) throw fieldError("platform", "Unknown platform");
    conditions.push(eq(creatives.platform, platform as (typeof CREATIVE_PLATFORMS)[number]));
  }
  const kind = searchParams.get("kind");
  if (kind) {
    if (!(CREATIVE_KINDS as readonly string[]).includes(kind)) throw fieldError("kind", "Expected generated or upload");
    conditions.push(eq(creatives.kind, kind));
  }
  const q = searchTerm(searchParams);
  if (q) {
    conditions.push(or(ilike(creatives.title, `%${q}%`), ilike(creatives.caption, `%${q}%`), ilike(creatives.headline, `%${q}%`))!);
  }

  const where = and(...conditions);
  const db = getDb();
  const [totalRows, rows] = await Promise.all([
    db.select({ value: count() }).from(creatives).where(where),
    db.select().from(creatives).where(where).orderBy(desc(creatives.createdAt)).limit(perPage).offset(offset),
  ]);
  return {
    items: rows.map(serializeCreative),
    meta: paginationMeta(Number(totalRows[0]?.value ?? 0), page, perPage),
  };
}

export async function createCreative(actor: SessionActor, request: NextRequest) {
  const db = getDb();
  if (isMultipart(request)) {
    const form = await readFormData(request);
    const raw: Record<string, unknown> = {
      workspaceId: String(form.get("workspaceId") ?? ""),
      title: String(form.get("title") ?? ""),
      caption: form.get("caption") ? String(form.get("caption")) : null,
      headline: form.get("headline") ? String(form.get("headline")) : null,
      platform: String(form.get("platform") ?? "instagram"),
      kind: "upload",
    };
    if (form.get("hue") !== null && form.get("hue") !== "") raw.hue = String(form.get("hue"));
    const data = creativeSchema.parse(raw);
    const file = form.get("file");
    if (!isUploadedFile(file)) throw fieldError("file", "A creative file is required");
    await assertWorkspacePermission(actor, data.workspaceId, "upload_creatives");
    const stored = await saveUpload(file, "creatives");
    const [created] = await db
      .insert(creatives)
      .values({
        workspaceId: data.workspaceId,
        title: data.title,
        caption: data.caption ?? null,
        headline: data.headline ?? null,
        platform: data.platform,
        hue: data.hue,
        kind: "upload",
        path: stored.path,
        mimeType: stored.mimeType,
        originalName: stored.originalName,
        sizeBytes: stored.sizeBytes,
        createdBy: actor.id,
      })
      .returning();
    return serializeCreative(created);
  }

  const data = creativeSchema.parse(await readJson(request));
  if (data.kind === "upload") throw fieldError("file", "Upload creatives as multipart/form-data with a file");
  await assertWorkspacePermission(actor, data.workspaceId, "upload_creatives");

  // Legacy CreativeController::store: kind === 'generated' renders visual via ImageGenerator contract.
  const generator = getImageGenerator();
  const image = await generator.generate(data.workspaceId, data.headline ?? data.title, data.aspectRatio);
  const [created] = await db
    .insert(creatives)
    .values({
      workspaceId: data.workspaceId,
      title: data.title,
      caption: data.caption ?? null,
      headline: data.headline ?? null,
      platform: data.platform,
      hue: image.hue,
      kind: "generated",
      path: image.path,
      aspectRatio: data.aspectRatio,
      processingStatus: "ready",
      mimeType: image.path.endsWith(".svg") ? "image/svg+xml" : null,
      createdBy: actor.id,
    })
    .returning();
  logger.info("Creative generated via ImageGenerator", { workspaceId: data.workspaceId, userId: actor.id, imageProvider: image.provider, creativeId: created.id });
  return serializeCreative(created);
}

const creativeUpdateSchema = z
  .object({
    workspaceId: uuidSchema.optional(),
    title: z.string().trim().min(1).max(180).optional(),
    caption: z.string().trim().max(5000).nullable().optional(),
    headline: z.string().trim().max(200).nullable().optional(),
    platform: z.enum(CREATIVE_PLATFORMS).optional(),
    hue: z.coerce.number().int().min(0).max(360).optional(),
    aspectRatio: z.enum(["4:5", "1:1", "9:16"]).optional(),
    kind: z.enum(CREATIVE_KINDS).optional(),
  })
  .refine((data) => Object.values(data).some((v) => v !== undefined), "Provide at least one field");

export async function updateCreative(actor: SessionActor, idRaw: string, input: unknown) {
  const data = creativeUpdateSchema.parse(input);
  const id = uuidParam(idRaw, "Creative");
  const db = getDb();
  const rows = await db.select().from(creatives).where(eq(creatives.id, id)).limit(1);
  const creative = rows[0];
  if (!creative) throw new AppError({ message: "Creative not found", status: 404, code: "NOT_FOUND" });
  if (actor.role === "owner") await assertWorkspaceOwner(actor, creative.workspaceId);
  else await assertWorkspacePermission(actor, creative.workspaceId, "upload_creatives");

  if (data.workspaceId !== undefined && data.workspaceId !== creative.workspaceId) {
    throw new AppError({
      message: "A creative cannot be moved between workspaces.",
      status: 422,
      code: "VALIDATION_ERROR",
      errors: { workspaceId: ["A creative cannot be moved between workspaces."] },
    });
  }

  const patch: Partial<typeof creatives.$inferInsert> = { updatedAt: new Date(), processingStatus: "ready" };
  if (data.title !== undefined) patch.title = data.title;
  if (data.caption !== undefined) patch.caption = data.caption;
  if (data.headline !== undefined) patch.headline = data.headline;
  if (data.platform !== undefined) patch.platform = data.platform;
  if (data.hue !== undefined) patch.hue = data.hue;
  if (data.aspectRatio !== undefined) patch.aspectRatio = data.aspectRatio;
  if (data.kind !== undefined) patch.kind = data.kind;

  const [updated] = await db.update(creatives).set(patch).where(eq(creatives.id, creative.id)).returning();
  await recordAudit(db, actor, {
    action: "creative.updated",
    entityType: "creative",
    entityId: creative.id,
    workspaceId: creative.workspaceId,
    summary: updated.title,
  });
  return serializeCreative(updated);
}

export async function duplicateCreative(actor: SessionActor, idRaw: string) {
  const id = uuidParam(idRaw, "Creative");
  const db = getDb();
  const rows = await db.select().from(creatives).where(eq(creatives.id, id)).limit(1);
  const creative = rows[0];
  if (!creative) throw new AppError({ message: "Creative not found", status: 404, code: "NOT_FOUND" });
  if (actor.role === "owner") await assertWorkspaceOwner(actor, creative.workspaceId);
  else await assertWorkspacePermission(actor, creative.workspaceId, "upload_creatives");

  const [copy] = await db
    .insert(creatives)
    .values({
      workspaceId: creative.workspaceId,
      title: `${creative.title} (Copy)`.slice(0, 180),
      caption: creative.caption,
      headline: creative.headline,
      platform: creative.platform,
      hue: creative.hue,
      kind: creative.kind,
      path: creative.path,
      aspectRatio: creative.aspectRatio,
      processingStatus: creative.processingStatus,
      mimeType: creative.mimeType,
      originalName: creative.originalName,
      sizeBytes: creative.sizeBytes,
      createdBy: actor.id,
    })
    .returning();
  await recordAudit(db, actor, {
    action: "creative.duplicated",
    entityType: "creative",
    entityId: copy.id,
    workspaceId: copy.workspaceId,
    summary: copy.title,
    metadata: { sourceCreativeId: creative.id },
  });
  return serializeCreative(copy);
}

export async function deleteCreative(actor: SessionActor, idRaw: string) {
  const id = uuidParam(idRaw, "Creative");
  const db = getDb();
  const rows = await db.select().from(creatives).where(eq(creatives.id, id)).limit(1);
  const creative = rows[0];
  if (!creative) throw new AppError({ message: "Creative not found", status: 404, code: "NOT_FOUND" });
  if (actor.role === "owner") await assertWorkspaceOwner(actor, creative.workspaceId);
  else await assertWorkspacePermission(actor, creative.workspaceId, "upload_creatives");

  const [calRefs, adRefs] = await Promise.all([
    db.select({ id: calendarItems.id }).from(calendarItems).where(eq(calendarItems.creativeId, creative.id)).limit(1),
    db.select({ id: ads.id }).from(ads).where(eq(ads.creativeId, creative.id)).limit(1),
  ]);
  if (calRefs.length > 0 || adRefs.length > 0) {
    throw new AppError({
      message: "Remove this creative from scheduled posts and ads before deleting it.",
      status: 409,
      code: "CONFLICT",
    });
  }

  await db.transaction(async (tx) => {
    await tx.delete(creatives).where(eq(creatives.id, creative.id));
    await recordAudit(tx, actor, {
      action: "creative.deleted",
      entityType: "creative",
      entityId: creative.id,
      workspaceId: creative.workspaceId,
      summary: creative.title,
    });
  });

  // Only unlink the backing file when no other creative (e.g. a duplicate) still references it.
  if (creative.path) {
    const stillUsed = await db
      .select({ id: creatives.id })
      .from(creatives)
      .where(eq(creatives.path, creative.path))
      .limit(1);
    if (stillUsed.length === 0) {
      await getMediaStorage().deletePublicPath(creative.path);
    }
  }
  return { ok: true };
}
