import { NextRequest } from "next/server";
import { ok, withErrorHandling } from "@/server/http/response";
import { AppError } from "@/server/http/errors";
import { requireCronOrAdmin } from "@/server/auth/cron-or-admin";
import { getBackgroundJobStatus } from "@/server/jobs/queue";

export async function GET(request: NextRequest, { params }: { params: Promise<{ jobId: string }> }) {
  return withErrorHandling(async () => {
    await requireCronOrAdmin(request);
    const { jobId } = await params;
    const status = await getBackgroundJobStatus(jobId);
    if (!status) throw new AppError({ message: "Background job not found", status: 404, code: "NOT_FOUND" });
    return ok(status);
  });
}
