import "server-only";

import { and, desc, eq, gte, inArray, lte } from "drizzle-orm";
import { z } from "zod";
import { getDb } from "@/server/db/drizzle";
import { campaigns, metricPoints, reports, workspaces } from "@/server/db/schema";
import { AppError } from "@/server/http/errors";
import { assertWorkspacePermission } from "@/server/authz/permissions";
import type { SessionActor } from "@/server/auth/session";
import { num, serializeCampaign, serializeReport } from "@/server/serializers";
import {
  addDaysIso,
  dateOnlySchema,
  daysBetween,
  fieldError,
  todayIso,
  uuidParam,
  uuidSchema,
} from "@/server/http/validate";
import type {
  AnalyticsCampaign,
  AnalyticsResult,
  AnalyticsTotals,
  Campaign,
  MetricPoint,
  Platform,
  CampaignStatus,
} from "@/shared/types/domain";
import { toCsv, buildPerformanceReportPdf } from "@/server/reports/export";

const CAMPAIGN_STATUSES = ["active", "paused", "draft", "pending_approval"] as const;
const MAX_RANGE_DAYS = 366;

export interface AnalyticsFilters {
  from: string;
  to: string;
  platform?: Platform;
  status?: CampaignStatus;
  objective?: string;
  connectionId?: string;
  q?: string;
}

function isPlatform(value: string | null): value is Platform {
  return value === "meta" || value === "tiktok";
}

function isCampaignStatus(value: string | null): value is CampaignStatus {
  return (CAMPAIGN_STATUSES as readonly string[]).includes(value ?? "");
}

export function parseAnalyticsFilters(searchParams: URLSearchParams): AnalyticsFilters {
  const rawTo = searchParams.get("to");
  const rawFrom = searchParams.get("from");
  let to = todayIso();
  if (rawTo) {
    if (!dateOnlySchema.safeParse(rawTo).success) throw fieldError("to", "Expected YYYY-MM-DD");
    to = rawTo;
  }
  let from = addDaysIso(to, -13);
  if (rawFrom) {
    if (!dateOnlySchema.safeParse(rawFrom).success) throw fieldError("from", "Expected YYYY-MM-DD");
    from = rawFrom;
  }
  if (from > to) throw fieldError("from", "The start date must be before the end date");
  if (daysBetween(from, to) > MAX_RANGE_DAYS) throw fieldError("to", `Date range cannot exceed ${MAX_RANGE_DAYS} days`);

  const filters: AnalyticsFilters = { from, to };
  const platform = searchParams.get("platform");
  if (platform && platform !== "all") {
    if (!isPlatform(platform)) throw fieldError("platform", "Expected all, meta or tiktok");
    filters.platform = platform;
  }
  const status = searchParams.get("status");
  if (status && status !== "all") {
    if (!isCampaignStatus(status)) throw fieldError("status", "Unknown campaign status");
    filters.status = status;
  }
  const objective = (searchParams.get("objective") ?? "").trim().slice(0, 80);
  if (objective) filters.objective = objective;
  // Legacy AnalyticsController uses connection_id; next clients use connectionId — accept both.
  const connectionId = (searchParams.get("connectionId") ?? searchParams.get("connection_id") ?? "").trim();
  if (connectionId) {
    if (!uuidSchema.safeParse(connectionId).success) throw fieldError("connectionId", "Invalid identifier");
    filters.connectionId = connectionId;
  }
  const q = (searchParams.get("q") ?? "").trim().slice(0, 160);
  if (q) filters.q = q;
  return filters;
}

function totalsFromValues(input: {
  spend: number;
  revenue: number;
  impressions: number;
  clicks: number;
  conversions: number;
}): AnalyticsTotals {
  const { spend, revenue, impressions, clicks, conversions } = input;
  return {
    spend,
    revenue,
    impressions,
    clicks,
    conversions,
    roas: spend > 0 ? revenue / spend : 0,
    ctr: impressions > 0 ? (clicks / impressions) * 100 : 0,
    cpc: clicks > 0 ? spend / clicks : 0,
    cpm: impressions > 0 ? (spend / impressions) * 1000 : 0,
  };
}

function totalsFromCampaigns(list: Campaign[]): AnalyticsTotals {
  return totalsFromValues({
    spend: list.reduce((a, c) => a + c.spend, 0),
    revenue: list.reduce((a, c) => a + c.revenue, 0),
    impressions: list.reduce((a, c) => a + c.impressions, 0),
    clicks: list.reduce((a, c) => a + c.clicks, 0),
    conversions: list.reduce((a, c) => a + c.conversions, 0),
  });
}

function totalsFromPoints(points: MetricPoint[]): AnalyticsTotals {
  return totalsFromValues({
    spend: points.reduce((a, p) => a + p.spend, 0),
    revenue: points.reduce((a, p) => a + p.revenue, 0),
    impressions: points.reduce((a, p) => a + (p.impressions ?? 0), 0),
    clicks: points.reduce((a, p) => a + (p.clicks ?? 0), 0),
    conversions: points.reduce((a, p) => a + p.conversions, 0),
  });
}

function filterCampaigns(list: Campaign[], filters: AnalyticsFilters) {
  const q = filters.q?.toLowerCase() ?? "";
  return list
    .filter((c) => !filters.platform || c.platform === filters.platform)
    .filter((c) => !filters.status || c.status === filters.status)
    .filter((c) => !filters.objective || c.objective.toLowerCase() === filters.objective.toLowerCase())
    .filter((c) => !filters.connectionId || c.connectionId === filters.connectionId)
    .filter((c) => !q || c.name.toLowerCase().includes(q));
}

function withCpm(campaign: Campaign): AnalyticsCampaign {
  return { ...campaign, cpm: campaign.impressions > 0 ? (campaign.spend / campaign.impressions) * 1000 : 0 };
}

export async function buildAnalytics(
  actor: SessionActor,
  workspaceIdRaw: string,
  filters: AnalyticsFilters,
): Promise<AnalyticsResult> {
  const workspaceId = uuidParam(workspaceIdRaw, "Workspace");
  await assertWorkspacePermission(actor, workspaceId, "view_analytics");

  const db = getDb();
  const length = daysBetween(filters.from, filters.to) + 1;
  const previousTo = addDaysIso(filters.from, -1);
  const previousFrom = addDaysIso(previousTo, -(length - 1));

  const [campaignRows, pointRows] = await Promise.all([
    db.select().from(campaigns).where(eq(campaigns.workspaceId, workspaceId)).orderBy(desc(campaigns.createdAt)),
    db
      .select()
      .from(metricPoints)
      .where(and(eq(metricPoints.workspaceId, workspaceId), gte(metricPoints.date, previousFrom), lte(metricPoints.date, filters.to)))
      .orderBy(metricPoints.date),
  ]);

  const allCampaigns = campaignRows.map(serializeCampaign);
  const filtered = filterCampaigns(allCampaigns, filters);
  const hasCampaignFilters = Boolean(
    filters.platform || filters.status || filters.objective || filters.connectionId || filters.q,
  );

  const pointsInRange: MetricPoint[] = pointRows
    .filter((p) => p.date >= filters.from && p.date <= filters.to)
    .map((p) => ({
      date: p.date,
      spend: num(p.spend),
      revenue: num(p.revenue),
      impressions: p.impressions,
      clicks: p.clicks,
      conversions: p.conversions,
    }));
  const previousPoints: MetricPoint[] = pointRows
    .filter((p) => p.date >= previousFrom && p.date <= previousTo)
    .map((p) => ({
      date: p.date,
      spend: num(p.spend),
      revenue: num(p.revenue),
      impressions: p.impressions,
      clicks: p.clicks,
      conversions: p.conversions,
    }));

  // Daily series always spans the full selected range (zero-filled) so charts and counts stay stable.
  const byDate = new Map<string, MetricPoint>();
  for (const point of pointsInRange) {
    const existing = byDate.get(point.date);
    if (existing) {
      existing.spend += point.spend;
      existing.revenue += point.revenue;
      existing.impressions = (existing.impressions ?? 0) + (point.impressions ?? 0);
      existing.clicks = (existing.clicks ?? 0) + (point.clicks ?? 0);
      existing.conversions += point.conversions;
    } else {
      byDate.set(point.date, { ...point });
    }
  }
  const series: AnalyticsResult["series"] = [];
  for (let i = 0; i < length; i++) {
    const date = addDaysIso(filters.from, i);
    const point = byDate.get(date);
    series.push({
      date,
      spend: point?.spend ?? 0,
      revenue: point?.revenue ?? 0,
      impressions: point?.impressions ?? 0,
      clicks: point?.clicks ?? 0,
      conversions: point?.conversions ?? 0,
    });
  }

  // Without campaign-level filters the workspace metric points are the source of truth;
  // campaign filters switch KPI aggregation to the matching campaigns.
  let totals: AnalyticsTotals;
  let previous: AnalyticsTotals;
  if (hasCampaignFilters) {
    totals = totalsFromCampaigns(filtered);
    previous = totalsFromCampaigns([]);
  } else if (pointsInRange.length > 0) {
    totals = totalsFromPoints(pointsInRange);
    previous = totalsFromPoints(previousPoints);
  } else {
    totals = totalsFromCampaigns(allCampaigns);
    previous = totalsFromValues({ spend: 0, revenue: 0, impressions: 0, clicks: 0, conversions: 0 });
  }

  return {
    campaigns: filtered.map(withCpm),
    series,
    kpis: { ...totals, previous },
    range: { from: filters.from, to: filters.to, previousFrom, previousTo },
  };
}

export function analyticsToCsv(result: AnalyticsResult): string {
  const k = result.kpis;
  const rows: (string | number)[][] = [
    [
      "Campaign",
      "Platform",
      "Status",
      "Objective",
      "Daily Budget",
      "Spend",
      "Revenue",
      "ROAS",
      "CTR %",
      "CPC",
      "CPM",
      "Impressions",
      "Clicks",
      "Conversions",
    ],
    ...result.campaigns.map((c) => [
      c.name,
      c.platform,
      c.status,
      c.objective,
      c.dailyBudget.toFixed(2),
      c.spend.toFixed(2),
      c.revenue.toFixed(2),
      c.roas.toFixed(2),
      c.ctr.toFixed(2),
      c.cpc.toFixed(2),
      c.cpm.toFixed(2),
      c.impressions,
      c.clicks,
      c.conversions,
    ]),
    ["Totals", "", "", "", "", k.spend.toFixed(2), k.revenue.toFixed(2), k.roas.toFixed(2), k.ctr.toFixed(2), k.cpc.toFixed(2), k.cpm.toFixed(2), k.impressions, k.clicks, k.conversions],
    [],
    ["Date", "Spend", "Revenue", "Impressions", "Clicks", "Conversions"],
    ...result.series.map((p) => [p.date, p.spend.toFixed(2), p.revenue.toFixed(2), p.impressions, p.clicks, p.conversions]),
  ];
  return toCsv(rows);
}

export async function exportAnalyticsCsv(actor: SessionActor, workspaceIdRaw: string, searchParams: URLSearchParams) {
  const filters = parseAnalyticsFilters(searchParams);
  const result = await buildAnalytics(actor, workspaceIdRaw, filters);
  return { csv: analyticsToCsv(result), filename: `rawijli-analytics-${filters.from}-to-${filters.to}.csv` };
}

const reportCreateSchema = z.object({
  workspaceId: uuidSchema,
  dateFrom: dateOnlySchema,
  dateTo: dateOnlySchema,
  format: z.enum(["csv", "pdf"]).default("csv"),
  platform: z.enum(["meta", "tiktok"]).optional(),
  status: z.enum(CAMPAIGN_STATUSES).optional(),
  objective: z.string().trim().max(80).optional(),
  connectionId: uuidSchema.optional(),
});

export async function createReport(actor: SessionActor, input: unknown) {
  const data = reportCreateSchema.parse(input);
  if (data.dateFrom > data.dateTo) throw fieldError("dateFrom", "The start date must be before the end date");
  if (daysBetween(data.dateFrom, data.dateTo) > MAX_RANGE_DAYS) throw fieldError("dateTo", `Date range cannot exceed ${MAX_RANGE_DAYS} days`);
  await assertWorkspacePermission(actor, data.workspaceId, "view_analytics");

  const db = getDb();
  const wsRows = await db.select({ name: workspaces.name }).from(workspaces).where(eq(workspaces.id, data.workspaceId)).limit(1);
  if (!wsRows[0]) throw new AppError({ message: "Workspace not found", status: 404, code: "NOT_FOUND" });

  const params = new URLSearchParams({ from: data.dateFrom, to: data.dateTo });
  if (data.platform) params.set("platform", data.platform);
  if (data.status) params.set("status", data.status);
  if (data.objective) params.set("objective", data.objective);
  if (data.connectionId) params.set("connectionId", data.connectionId);
  const analytics = await buildAnalytics(actor, data.workspaceId, parseAnalyticsFilters(params));

  const generatedAt = new Date().toISOString();
  const payload = {
    format: data.format,
    workspace: wsRows[0].name,
    workspaceName: wsRows[0].name,
    preparedBy: actor.name,
    generatedAt,
    dateFrom: data.dateFrom,
    dateTo: data.dateTo,
    filters: {
      platform: data.platform ?? null,
      status: data.status ?? null,
      objective: data.objective ?? null,
      connectionId: data.connectionId ?? null,
    },
    totals: analytics.kpis,
    previous: analytics.kpis.previous ?? null,
    series: analytics.series,
    campaigns: analytics.campaigns,
    range: analytics.range,
  };

  const [created] = await db
    .insert(reports)
    .values({
      workspaceId: data.workspaceId,
      userId: actor.id,
      dateFrom: data.dateFrom,
      dateTo: data.dateTo,
      status: "ready",
      payload,
    })
    .returning();
  return serializeReport(created);
}

export async function listReports(actor: SessionActor, searchParams?: URLSearchParams) {
  const db = getDb();
  const requestedWorkspace = (searchParams?.get("workspaceId") ?? "").trim();
  let workspaceIds: string[] = [];

  if (requestedWorkspace) {
    const workspaceId = uuidParam(requestedWorkspace, "Workspace");
    await assertWorkspacePermission(actor, workspaceId, "view_analytics");
    workspaceIds = [workspaceId];
  } else if (actor.role === "owner") {
    const wsRows = await db.select({ id: workspaces.id }).from(workspaces).where(eq(workspaces.ownerId, actor.id));
    workspaceIds = wsRows.map((w) => w.id);
  } else if (actor.role === "freelancer" && actor.freelancerProfileId) {
    const { grants } = await import("@/server/db/schema");
    const { normalizePermissions } = await import("@/server/authz/permissions");
    const rows = await db
      .select({ workspaceId: grants.workspaceId, permissions: grants.permissions, accessEnabled: grants.accessEnabled })
      .from(grants)
      .where(eq(grants.freelancerId, actor.freelancerProfileId));
    workspaceIds = rows
      .filter((r) => r.accessEnabled && normalizePermissions(r.permissions).view_analytics)
      .map((r) => r.workspaceId);
  } else if (actor.role === "admin") {
    const wsRows = await db.select({ id: workspaces.id }).from(workspaces);
    workspaceIds = wsRows.map((w) => w.id);
  }

  if (workspaceIds.length === 0) return [];
  const rows = await db
    .select()
    .from(reports)
    .where(inArray(reports.workspaceId, workspaceIds))
    .orderBy(desc(reports.createdAt))
    .limit(100);
  if (actor.role === "freelancer") {
    const { grants } = await import("@/server/db/schema");
    const { normalizePermissions } = await import("@/server/authz/permissions");
    const owned = actor.freelancerProfileId
      ? await db.select().from(grants).where(eq(grants.freelancerId, actor.freelancerProfileId))
      : [];
    const allowed = new Set(
      owned.filter((g) => g.accessEnabled && normalizePermissions(g.permissions).view_analytics).map((g) => g.workspaceId),
    );
    return rows.filter((r) => allowed.has(r.workspaceId)).map(serializeReport);
  }
  return rows.map(serializeReport);
}

interface StoredReportPayload {
  format?: string;
  workspaceName?: string;
  preparedBy?: string;
  generatedAt?: string;
  dateFrom?: string;
  dateTo?: string;
  totals?: AnalyticsTotals;
  previous?: AnalyticsTotals | null;
  series?: Array<{ date: string; spend: number; revenue: number; impressions: number; clicks: number; conversions: number }>;
  campaigns?: AnalyticsCampaign[];
}

export async function buildReportFile(actor: SessionActor, reportIdRaw: string) {
  const reportId = uuidParam(reportIdRaw, "Report");
  const db = getDb();
  const rows = await db.select().from(reports).where(eq(reports.id, reportId)).limit(1);
  const report = rows[0];
  if (!report) throw new AppError({ message: "Report not found", status: 404, code: "NOT_FOUND" });
  await assertWorkspacePermission(actor, report.workspaceId, "view_analytics");

  const payload = (report.payload ?? {}) as StoredReportPayload;
  const format = payload.format === "csv" ? "csv" : "pdf";
  const baseName = `rawijli-report-${report.dateFrom}-to-${report.dateTo}`;

  const t = payload.totals;
  const zeroTotals: AnalyticsTotals = {
    spend: 0,
    revenue: 0,
    impressions: 0,
    clicks: 0,
    conversions: 0,
    roas: 0,
    ctr: 0,
    cpc: 0,
    cpm: 0,
  };
  const totals = t ?? zeroTotals;
  const campaignRows: (string | number)[][] = (payload.campaigns ?? []).map((c) => [
    c.name,
    c.platform,
    c.status,
    c.objective,
    c.dailyBudget,
    c.spend.toFixed(2),
    c.revenue.toFixed(2),
    c.roas.toFixed(2),
    c.ctr.toFixed(2),
    c.cpc.toFixed(2),
    c.cpm.toFixed(2),
    c.impressions,
    c.clicks,
    c.conversions,
  ]);
  const seriesRows: (string | number)[][] = (payload.series ?? []).map((p) => [
    p.date,
    p.spend.toFixed(2),
    p.revenue.toFixed(2),
    p.impressions,
    p.clicks,
    p.conversions,
  ]);

  if (format === "csv") {
    const csv = toCsv([
      ["Campaign", "Platform", "Status", "Objective", "Daily Budget", "Spend", "Revenue", "ROAS", "CTR %", "CPC", "CPM", "Impressions", "Clicks", "Conversions"],
      ...campaignRows,
      [
        "Totals",
        "",
        "",
        "",
        "",
        totals.spend.toFixed(2),
        totals.revenue.toFixed(2),
        totals.roas.toFixed(2),
        totals.ctr.toFixed(2),
        totals.cpc.toFixed(2),
        totals.cpm.toFixed(2),
        totals.impressions,
        totals.clicks,
        totals.conversions,
      ],
      [],
      ["Date", "Spend", "Revenue", "Impressions", "Clicks", "Conversions"],
      ...seriesRows,
    ]);
    return {
      bytes: Buffer.from(csv, "utf8"),
      contentType: "text/csv; charset=utf-8",
      filename: `${baseName}.csv`,
    };
  }

  const bytes = buildPerformanceReportPdf({
    workspaceName: payload.workspaceName ?? "Workspace",
    dateFrom: report.dateFrom,
    dateTo: report.dateTo,
    kpis: totals,
    previous: payload.previous ?? null,
    campaigns: payload.campaigns ?? [],
  });
  return { bytes: Buffer.from(bytes), contentType: "application/pdf", filename: `${baseName}.pdf` };
}
