import { NextRequest } from "next/server";
import { ok, withErrorHandling } from "@/server/http/response";
import { requireAuth } from "@/server/auth/require-auth";
import { readJson } from "@/server/http/request";
import { getOwnProfile, updateOwnProfile } from "@/server/services/profile.service";

export async function GET() {
  return withErrorHandling(async () => {
    const actor = await requireAuth();
    return ok(await getOwnProfile(actor));
  });
}

export async function PATCH(request: NextRequest) {
  return withErrorHandling(async () => {
    const actor = await requireAuth(request);
    const body = await readJson(request);
    return ok(await updateOwnProfile(actor, body));
  });
}
