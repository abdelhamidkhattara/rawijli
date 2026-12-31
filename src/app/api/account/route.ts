import { NextRequest } from "next/server";
import { ok, withErrorHandling } from "@/server/http/response";
import { requireAuth } from "@/server/auth/require-auth";
import { readJson } from "@/server/http/request";
import { updateAccount } from "@/server/services/workspace.service";

export async function PATCH(request: NextRequest) {
  return withErrorHandling(async () => {
    const actor = await requireAuth(request);
    const body = await readJson(request);
    return ok(await updateAccount(actor, body));
  });
}
