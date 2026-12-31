import { NextRequest, NextResponse } from "next/server";
import { getSessionActor } from "@/server/auth/session";
import { frontendBaseUrl } from "@/server/integrations/config";
import { OAUTH_STATE_COOKIE, oauthCallback } from "@/server/services/connection.service";

function clearStateCookie(response: NextResponse) {
  response.cookies.set({
    name: OAUTH_STATE_COOKIE,
    value: "",
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge: 0,
  });
  return response;
}

export async function GET(request: NextRequest, { params }: { params: Promise<{ platform: string }> }) {
  const { platform } = await params;
  const actor = await getSessionActor();
  if (!actor) {
    return clearStateCookie(NextResponse.redirect(frontendBaseUrl() + "/login"));
  }
  const cookieState = request.cookies.get(OAUTH_STATE_COOKIE)?.value ?? null;
  const result = await oauthCallback(actor, platform, request.nextUrl.searchParams, cookieState);
  return clearStateCookie(NextResponse.redirect(result.url));
}
