import { NextRequest } from "next/server";
import { ok, withErrorHandling } from "@/server/http/response";
import { requireAuth } from "@/server/auth/require-auth";
import { readJson } from "@/server/http/request";
import { getWorkspace, updateWorkspace } from "@/server/services/workspace.service";

export async function GET(_request: NextRequest, { params }: { params: Promise<{ workspaceId: string }> }) {
  return withErrorHandling(async () => {
    const actor = await requireAuth();
    const { workspaceId } = await params;
    return ok(await getWorkspace(actor, workspaceId));
  });
}

export async function PATCH(request: NextRequest, { params }: { params: Promise<{ workspaceId: string }> }) {
  return withErrorHandling(async () => {
    const actor = await requireAuth(request);
    const { workspaceId } = await params;
    const body = await readJson(request);
    return ok(await updateWorkspace(actor, workspaceId, body));
  });
}
