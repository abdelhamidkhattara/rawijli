import { NextRequest } from "next/server";
import { ok, withErrorHandling } from "@/server/http/response";
import { requireAuth } from "@/server/auth/require-auth";
import { removePackage } from "@/server/services/profile.service";

export async function DELETE(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  return withErrorHandling(async () => {
    const actor = await requireAuth(request);
    const { id } = await params;
    return ok(await removePackage(actor, id));
  });
}
