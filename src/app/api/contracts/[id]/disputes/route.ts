import { NextRequest } from "next/server";
import { ok, withErrorHandling } from "@/server/http/response";
import { requireAuth } from "@/server/auth/require-auth";
import { readJson } from "@/server/http/request";
import { listDisputes, openDispute } from "@/server/services/marketplace.service";

export async function GET(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  return withErrorHandling(async () => {
    const actor = await requireAuth();
    const { id } = await params;
    const search = new URLSearchParams(request.nextUrl.searchParams);
    search.set("contractId", id);
    return ok(await listDisputes(actor, search));
  });
}

export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  return withErrorHandling(async () => {
    const actor = await requireAuth(request);
    const { id } = await params;
    const body = await readJson(request);
    return ok(await openDispute(actor, id, body), { status: 201 });
  });
}
