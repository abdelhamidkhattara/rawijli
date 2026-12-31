import { NextRequest } from "next/server";
import { ok, withErrorHandling } from "@/server/http/response";
import { requireAuth } from "@/server/auth/require-auth";
import { readJson } from "@/server/http/request";
import { createGrant, listGrants } from "@/server/services/workspace.service";

export async function GET(request: NextRequest, { params }: { params: Promise<{ workspaceId: string }> }) {
  return withErrorHandling(async () => {
    const actor = await requireAuth();
    const { workspaceId } = await params;
    return ok(await listGrants(actor, workspaceId, request.nextUrl.searchParams));
  });
}

export async function POST(request: NextRequest, { params }: { params: Promise<{ workspaceId: string }> }) {
  return withErrorHandling(async () => {
    const actor = await requireAuth(request);
    const { workspaceId } = await params;
    const body = await readJson(request);
    return ok(await createGrant(actor, workspaceId, body), { status: 201 });
  });
}
