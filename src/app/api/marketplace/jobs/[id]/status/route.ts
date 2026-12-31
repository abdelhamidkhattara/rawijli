import { NextRequest } from "next/server";
import { ok, withErrorHandling } from "@/server/http/response";
import { requireAuth } from "@/server/auth/require-auth";
import { readJson } from "@/server/http/request";
import { fieldError } from "@/server/http/validate";
import { updateJob } from "@/server/services/marketplace.service";

export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  return withErrorHandling(async () => {
    const actor = await requireAuth(request);
    const { id } = await params;
    const body = (await readJson(request)) as { status?: string } | null;
    const status = body?.status;
    if (status !== "open" && status !== "closed") {
      throw fieldError("status", "Expected open or closed");
    }
    return ok(await updateJob(actor, id, { status }));
  });
}
