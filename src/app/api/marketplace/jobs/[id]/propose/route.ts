import { NextRequest } from "next/server";
import { ok, withErrorHandling } from "@/server/http/response";
import { requireAuth } from "@/server/auth/require-auth";
import { readJson } from "@/server/http/request";
import { proposeToJob } from "@/server/services/marketplace.service";

export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  return withErrorHandling(async () => {
    const actor = await requireAuth(request);
    const { id } = await params;
    const body = await readJson(request);
    return ok(await proposeToJob(actor, id, body), { status: 201 });
  });
}
