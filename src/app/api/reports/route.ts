import { NextRequest } from "next/server";
import { ok, withErrorHandling } from "@/server/http/response";
import { requireAuth } from "@/server/auth/require-auth";
import { readJson } from "@/server/http/request";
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
