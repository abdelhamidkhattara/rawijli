import "server-only";

import { NextRequest } from "next/server";
import { AppError } from "@/server/http/errors";
import { getApiGlobalUserLimit, rateLimit } from "@/server/http/rate-limit";
import { getSessionActor, getSessionToken, verifyCsrfToken } from "./session";

export async function requireAuth(request?: NextRequest) {
  const actor = await getSessionActor();
  if (!actor) throw new AppError({ message: "Unauthenticated", status: 401, code: "UNAUTHORIZED" });
  if (actor.status === "suspended") throw new AppError({ message: "Account suspended", status: 403, code: "FORBIDDEN" });

  // Global shared Redis per-user API throttle — legacy throttleApi 120/min keyed by verified user.id (never cookie-spoofable).
  const globalLimit = getApiGlobalUserLimit();
  if (globalLimit > 0) {
    await rateLimit(`api:${actor.id}`, globalLimit, 60_000);
  }

  if (request && ["POST", "PUT", "PATCH", "DELETE"].includes(request.method.toUpperCase())) {
    const token = await getSessionToken();
    const csrf = request.headers.get("x-csrf-token");
    if (!token || !verifyCsrfToken(token, csrf)) {
      throw new AppError({ message: "Invalid CSRF token", status: 403, code: "FORBIDDEN" });
    }
  }

  return actor;
}
