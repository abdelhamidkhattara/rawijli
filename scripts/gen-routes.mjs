import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

const root = join(process.cwd(), "src", "app", "api");
const files = {};

const IMP = {
  ok: `import { ok, withErrorHandling } from "@/server/http/response";`,
  okNext: `import { NextResponse } from "next/server";\nimport { ok, withErrorHandling } from "@/server/http/response";`,
  req: `import { NextRequest } from "next/server";`,
  next: `import { NextRequest, NextResponse } from "next/server";`,
  auth: `import { requireAuth } from "@/server/auth/require-auth";`,
  json: `import { readJson } from "@/server/http/request";`,
};

/* ---------------- bootstrap ---------------- */
files["bootstrap/route.ts"] = `${IMP.ok}
${IMP.auth}
import { buildBootstrap } from "@/server/services/bootstrap.service";

export async function GET() {
  return withErrorHandling(async () => {
    const actor = await requireAuth();
    return ok(await buildBootstrap(actor));
  });
}
`;

/* ---------------- workspaces ---------------- */
files["workspaces/[workspaceId]/route.ts"] = `${IMP.req}
${IMP.ok}
${IMP.auth}
${IMP.json}
import { getWorkspace, updateWorkspace } from "@/server/services/workspace.service";

export async function GET(_request: NextRequest, { params }: { params: Promise<{ workspaceId: string }> }) {
  return withErrorHandling(async () => {
    const actor = await requireAuth();
    const { workspaceId } = await params;
    return ok(await getWorkspace(actor, workspaceId));
  });
}

export async function PATCH(request: NextRequest, { params }: { params: Promise<{ workspaceId: string }> }) {
  return withErrorHandling(async () => {
    const actor = await requireAuth(request);
    const { workspaceId } = await params;
    const body = await readJson(request);
    return ok(await updateWorkspace(actor, workspaceId, body));
  });
}
`;

files["workspaces/clients/route.ts"] = `${IMP.ok}
${IMP.auth}
import { listClientWorkspaces } from "@/server/services/workspace.service";

export async function GET() {
  return withErrorHandling(async () => {
    const actor = await requireAuth();
    return ok(await listClientWorkspaces(actor));
  });
}
`;

files["workspaces/[workspaceId]/analytics/route.ts"] = `${IMP.req}
${IMP.ok}
${IMP.auth}
import { buildAnalytics, parseAnalyticsFilters } from "@/server/services/analytics.service";

export async function GET(request: NextRequest, { params }: { params: Promise<{ workspaceId: string }> }) {
  return withErrorHandling(async () => {
    const actor = await requireAuth();
    const { workspaceId } = await params;
    const filters = parseAnalyticsFilters(request.nextUrl.searchParams);
    return ok(await buildAnalytics(actor, workspaceId, filters));
  });
}
`;

files["workspaces/[workspaceId]/analytics/export/route.ts"] = `${IMP.next}
${IMP.auth}
import { exportAnalyticsCsv } from "@/server/services/analytics.service";

export async function GET(request: NextRequest, { params }: { params: Promise<{ workspaceId: string }> }) {
  return withErrorHandling(async () => {
    const actor = await requireAuth();
    const { workspaceId } = await params;
    const { csv, filename } = await exportAnalyticsCsv(actor, workspaceId, request.nextUrl.searchParams);
    return new NextResponse(csv, {
      status: 200,
      headers: {
        "content-type": "text/csv; charset=utf-8",
        "content-disposition": 'attachment; filename="' + filename + '"',
      },
    });
  });
}
`;

files["workspaces/[workspaceId]/grants/route.ts"] = `${IMP.req}
${IMP.ok}
${IMP.auth}
${IMP.json}
import { createGrant, listGrants } from "@/server/services/workspace.service";

export async function GET(request: NextRequest, { params }: { params: Promise<{ workspaceId: string }> }) {
  return withErrorHandling(async () => {
    const actor = await requireAuth();
    const { workspaceId } = await params;
    return ok(await listGrants(actor, workspaceId, request.nextUrl.searchParams));
  });
}

export async function POST(request: NextRequest, { params }: { params: Promise<{ workspaceId: string }> }) {
  return withErrorHandling(async () => {
    const actor = await requireAuth(request);
    const { workspaceId } = await params;
    const body = await readJson(request);
    return ok(await createGrant(actor, workspaceId, body), { status: 201 });
  });
}
`;

const grantIdRoute = `${IMP.req}
${IMP.ok}
${IMP.auth}
${IMP.json}
import { deleteGrant, updateGrant } from "@/server/services/workspace.service";

export async function PATCH(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  return withErrorHandling(async () => {
    const actor = await requireAuth(request);
    const { id } = await params;
    const body = await readJson(request);
    return ok(await updateGrant(actor, id, body));
  });
}

export async function DELETE(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  return withErrorHandling(async () => {
    const actor = await requireAuth(request);
    const { id } = await params;
    return ok(await deleteGrant(actor, id));
  });
}
`;
files["workspaces/[workspaceId]/grants/[id]/route.ts"] = grantIdRoute;
files["grants/[id]/route.ts"] = grantIdRoute;

files["account/route.ts"] = `${IMP.req}
${IMP.ok}
${IMP.auth}
${IMP.json}
import { updateAccount } from "@/server/services/workspace.service";

export async function PATCH(request: NextRequest) {
  return withErrorHandling(async () => {
    const actor = await requireAuth(request);
    const body = await readJson(request);
    return ok(await updateAccount(actor, body));
  });
}
`;

/* ---------------- campaigns / ad sets / ads ---------------- */
files["campaigns/route.ts"] = `${IMP.req}
${IMP.ok}
${IMP.auth}
${IMP.json}
import { createCampaign, listCampaigns } from "@/server/services/campaign.service";

export async function GET(request: NextRequest) {
  return withErrorHandling(async () => {
    const actor = await requireAuth();
    return ok(await listCampaigns(actor, request.nextUrl.searchParams));
  });
}

export async function POST(request: NextRequest) {
  return withErrorHandling(async () => {
    const actor = await requireAuth(request);
    const body = await readJson(request);
    const result = await createCampaign(actor, body);
    return ok(result.campaign, { status: 201 });
  });
}
`;

const simplePost = (importLine, fn, mode = "id", status = 200) => `${IMP.req}
${IMP.ok}
${IMP.auth}
${IMP.json}
${importLine}

export async function POST(request: NextRequest, { params }: { params: Promise<{ ${mode}: string }> }) {
  return withErrorHandling(async () => {
    const actor = await requireAuth(request);
    const { ${mode} } = await params;
    const body = await readJson(request);
    return ok(await ${fn}(actor, ${mode}, body)${status === 201 ? ", { status: 201 }" : ""});
  });
}
`;

files["campaigns/[id]/status/route.ts"] = simplePost(
  `import { updateCampaignStatus } from "@/server/services/campaign.service";`,
  "updateCampaignStatus",
);

files["campaigns/[id]/budget/route.ts"] = `${IMP.req}
${IMP.ok}
${IMP.auth}
${IMP.json}
import { requestBudgetChange } from "@/server/services/campaign.service";

export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  return withErrorHandling(async () => {
    const actor = await requireAuth(request);
    const { id } = await params;
    const body = await readJson(request);
    const result = await requestBudgetChange(actor, id, body);
    const isApprovalRequest = typeof result === "object" && result !== null && "id" in result && "status" in result && !("applied" in result);
    return ok(result, { status: isApprovalRequest ? 201 : 200 });
  });
}
`;

files["campaigns/[id]/ad-sets/route.ts"] = simplePost(
  `import { createAdSet } from "@/server/services/campaign.service";`,
  "createAdSet",
  "id",
  201,
);

const adSetIdRoute = `${IMP.req}
${IMP.ok}
${IMP.auth}
${IMP.json}
import { deleteAdSet, updateAdSet } from "@/server/services/campaign.service";

export async function PATCH(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  return withErrorHandling(async () => {
    const actor = await requireAuth(request);
    const { id } = await params;
    const body = await readJson(request);
    return ok(await updateAdSet(actor, id, body));
  });
}

export async function DELETE(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  return withErrorHandling(async () => {
    const actor = await requireAuth(request);
    const { id } = await params;
    return ok(await deleteAdSet(actor, id));
  });
}
`;
files["ad-sets/[id]/route.ts"] = adSetIdRoute;

files["ad-sets/[id]/ads/route.ts"] = simplePost(
  `import { createAd } from "@/server/services/campaign.service";`,
  "createAd",
  "id",
  201,
);

files["ads/[id]/route.ts"] = `${IMP.req}
${IMP.ok}
${IMP.auth}
${IMP.json}
import { deleteAd, updateAd } from "@/server/services/campaign.service";

export async function PATCH(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  return withErrorHandling(async () => {
    const actor = await requireAuth(request);
    const { id } = await params;
    const body = await readJson(request);
    return ok(await updateAd(actor, id, body));
  });
}

export async function DELETE(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  return withErrorHandling(async () => {
    const actor = await requireAuth(request);
    const { id } = await params;
    return ok(await deleteAd(actor, id));
  });
}
`;

/* ---------------- approvals / calendar / creatives / reports ---------------- */
files["approvals/route.ts"] = `${IMP.req}
${IMP.ok}
${IMP.auth}
import { listApprovals } from "@/server/services/approval.service";

export async function GET(request: NextRequest) {
  return withErrorHandling(async () => {
    const actor = await requireAuth();
    return ok(await listApprovals(actor, request.nextUrl.searchParams));
  });
}
`;

files["approvals/[id]/route.ts"] = `${IMP.req}
${IMP.ok}
${IMP.auth}
${IMP.json}
import { decideApproval } from "@/server/services/approval.service";

export async function PATCH(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  return withErrorHandling(async () => {
    const actor = await requireAuth(request);
    const { id } = await params;
    const body = await readJson(request);
    return ok(await decideApproval(actor, id, body));
  });
}
`;

files["calendar/route.ts"] = `${IMP.req}
${IMP.ok}
${IMP.auth}
${IMP.json}
import { createCalendarItem, listCalendar } from "@/server/services/calendar.service";

export async function GET(request: NextRequest) {
  return withErrorHandling(async () => {
    const actor = await requireAuth();
    return ok(await listCalendar(actor, request.nextUrl.searchParams));
  });
}

export async function POST(request: NextRequest) {
  return withErrorHandling(async () => {
    const actor = await requireAuth(request);
    const body = await readJson(request);
    const result = await createCalendarItem(actor, body);
    return ok(result.item, { status: 201 });
  });
}
`;

files["calendar/[id]/route.ts"] = `${IMP.req}
${IMP.ok}
${IMP.auth}
${IMP.json}
import { deleteCalendarItem, updateCalendarItem } from "@/server/services/calendar.service";

export async function PATCH(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  return withErrorHandling(async () => {
    const actor = await requireAuth(request);
    const { id } = await params;
    const body = await readJson(request);
    return ok(await updateCalendarItem(actor, id, body));
  });
}

export async function DELETE(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  return withErrorHandling(async () => {
    const actor = await requireAuth(request);
    const { id } = await params;
    return ok(await deleteCalendarItem(actor, id));
  });
}
`;

files["creatives/route.ts"] = `${IMP.req}
${IMP.ok}
${IMP.auth}
import { createCreative, listCreatives } from "@/server/services/creative.service";

export async function GET(request: NextRequest) {
  return withErrorHandling(async () => {
    const actor = await requireAuth();
    return ok(await listCreatives(actor, request.nextUrl.searchParams));
  });
}

export async function POST(request: NextRequest) {
  return withErrorHandling(async () => {
    const actor = await requireAuth(request);
    return ok(await createCreative(actor, request), { status: 201 });
  });
}
`;

files["creatives/[id]/route.ts"] = `${IMP.req}
${IMP.ok}
${IMP.auth}
import { deleteCreative } from "@/server/services/creative.service";

export async function DELETE(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  return withErrorHandling(async () => {
    const actor = await requireAuth(request);
    const { id } = await params;
    return ok(await deleteCreative(actor, id));
  });
}
`;

files["reports/route.ts"] = `${IMP.req}
${IMP.ok}
${IMP.auth}
${IMP.json}
import { createReport, listReports } from "@/server/services/analytics.service";

export async function GET(request: NextRequest) {
  return withErrorHandling(async () => {
    const actor = await requireAuth();
    return ok(await listReports(actor, request.nextUrl.searchParams));
  });
}

export async function POST(request: NextRequest) {
  return withErrorHandling(async () => {
    const actor = await requireAuth(request);
    const body = await readJson(request);
    return ok(await createReport(actor, body), { status: 201 });
  });
}
`;

files["reports/[id]/download/route.ts"] = `${IMP.next}
${IMP.auth}
import { buildReportFile } from "@/server/services/analytics.service";

export async function GET(_request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  return withErrorHandling(async () => {
    const actor = await requireAuth();
    const { id } = await params;
    const file = await buildReportFile(actor, id);
    return new NextResponse(new Uint8Array(file.bytes), {
      status: 200,
      headers: {
        "content-type": file.contentType,
        "content-disposition": 'attachment; filename="' + file.filename + '"',
      },
    });
  });
}
`;

for (const [rel, content] of Object.entries(files)) {
  const full = join(root, rel);
  mkdirSync(dirname(full), { recursive: true });
  writeFileSync(full, content, "utf8");
}
console.log("wrote", Object.keys(files).length, "files");
