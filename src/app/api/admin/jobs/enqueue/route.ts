import { NextRequest } from "next/server";
import { ok, withErrorHandling } from "@/server/http/response";
import { requireCronOrAdmin } from "@/server/auth/cron-or-admin";
import { readJson } from "@/server/http/request";
import { enqueueBackgroundJob } from "@/server/jobs/queue";

export async function POST(request: NextRequest) {
  return withErrorHandling(async () => {
    await requireCronOrAdmin(request);
    const body = await readJson(request);
    const result = await enqueueBackgroundJob(body);
    return ok(result, { status: 202 });
  });
}
