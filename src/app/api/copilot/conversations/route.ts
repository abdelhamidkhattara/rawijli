import { NextRequest } from "next/server";
import { ok, withErrorHandling } from "@/server/http/response";
import { requireAuth } from "@/server/auth/require-auth";
import { readJson } from "@/server/http/request";
import { createCopilotConversation, listCopilotConversations } from "@/server/services/copilot-conversations.service";

export async function GET(request: NextRequest) {
  return withErrorHandling(async () => {
    const actor = await requireAuth(request);
    return ok(await listCopilotConversations(actor, request.nextUrl.searchParams));
  });
}

export async function POST(request: NextRequest) {
  return withErrorHandling(async () => {
    const actor = await requireAuth(request);
    const body = await readJson(request);
    return ok(await createCopilotConversation(actor, body));
  });
}
