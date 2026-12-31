import { NextRequest } from "next/server";
import { ok, withErrorHandling } from "@/server/http/response";
import { requireAuth } from "@/server/auth/require-auth";
import { readJson } from "@/server/http/request";
import { changeOwnerSubscriptionPlan } from "@/server/services/subscription.service";

export async function POST(request: NextRequest) {
  return withErrorHandling(async () => {
    const actor = await requireAuth(request);
    const body = await readJson(request);
    return ok(await changeOwnerSubscriptionPlan(actor, body));
  });
}
