import { NextRequest } from "next/server";
import { ok, withErrorHandling } from "@/server/http/response";
import { requireAuth } from "@/server/auth/require-auth";
import { readJson } from "@/server/http/request";
import { replaceContractMilestones } from "@/server/services/marketplace.service";

async function handler(request: NextRequest, context: { params: Promise<{ id: string }> }) {
  return withErrorHandling(async () => {
    const actor = await requireAuth(request);
    const { id } = await context.params;
    const body = await readJson(request);
    return ok(await replaceContractMilestones(actor, id, body));
  });
}

export const POST = handler;
export const PUT = handler;
