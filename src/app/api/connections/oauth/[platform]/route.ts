import { NextRequest, NextResponse } from "next/server";
import { getSessionActor } from "@/server/auth/session";
import { AppError } from "@/server/http/errors";
import { frontendBaseUrl } from "@/server/integrations/config";
import { OAUTH_STATE_COOKIE, oauthStart } from "@/server/services/connection.service";

function redirectTo(url: string) {
  return NextResponse.redirect(url);
}

function errorRedirect(message: string) {
  return redirectTo(frontendBaseUrl() + "/app/connections?error=" + encodeURIComponent(message.slice(0, 220)));
}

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
  try {
    const actor = await getSessionActor();
    if (!actor) return redirectTo(frontendBaseUrl() + "/login");
    if (actor.status === "suspended") {
      throw new AppError({ message: "Account suspended", status: 403, code: "FORBIDDEN" });
    }
    const result = await oauthStart(actor, platform, request.nextUrl.searchParams);
    const response = redirectTo(result.url);
    if (result.cookie) {
      response.cookies.set({
        name: OAUTH_STATE_COOKIE,
        value: result.cookie.value,
        httpOnly: true,
        sameSite: "lax",
        secure: process.env.NODE_ENV === "production",
        path: "/",
        maxAge: result.cookie.maxAge,
      });
    } else {
      clearStateCookie(response);
    }
    return response;
  } catch (error) {
    const message = error instanceof AppError ? error.message : "Connection failed. Try again.";
    return clearStateCookie(errorRedirect(message));
  }
}
