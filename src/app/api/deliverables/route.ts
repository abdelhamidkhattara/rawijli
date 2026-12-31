import { NextRequest } from "next/server";
import { ok, withErrorHandling } from "@/server/http/response";
import { requireAuth } from "@/server/auth/require-auth";
import { createDeliverable, listDeliverables } from "@/server/services/deliverable.service";

export async function GET(request: NextRequest) {
  return withErrorHandling(async () => {
    const actor = await requireAuth();
    return ok(await listDeliverables(actor, request.nextUrl.searchParams));
  });
}

export async function POST(request: NextRequest) {
  return withErrorHandling(async () => {
    const actor = await requireAuth(request);
    return ok(await createDeliverable(actor, request), { status: 201 });
  });
}
