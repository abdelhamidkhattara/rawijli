import { NextRequest } from "next/server";
import { ok, withErrorHandling } from "@/server/http/response";
import { requireAuth } from "@/server/auth/require-auth";
import { readJson } from "@/server/http/request";
import {
  deleteCopilotConversation,
  getCopilotConversation,
  renameCopilotConversation,
} from "@/server/services/copilot-conversations.service";

type RouteContext = { params: Promise<{ id: string }> };

export async function GET(request: NextRequest, { params }: RouteContext) {
  return withErrorHandling(async () => {
    const actor = await requireAuth(request);
    const { id } = await params;
    return ok(await getCopilotConversation(actor, id));
  });
}

export async function PATCH(request: NextRequest, { params }: RouteContext) {
  return withErrorHandling(async () => {
    const actor = await requireAuth(request);
    const { id } = await params;
    const body = await readJson(request);
    return ok(await renameCopilotConversation(actor, id, body));
  });
}

export async function DELETE(request: NextRequest, { params }: RouteContext) {
  return withErrorHandling(async () => {
    const actor = await requireAuth(request);
    const { id } = await params;
    return ok(await deleteCopilotConversation(actor, id));
  });
}
