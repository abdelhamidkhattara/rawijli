import { NextRequest } from "next/server";
import { ok, withErrorHandling } from "@/server/http/response";
import { logout } from "@/server/services/auth.service";
import { getSessionToken, verifyCsrfToken } from "@/server/auth/session";
import { AppError } from "@/server/http/errors";

export async function POST(request: NextRequest) {
  return withErrorHandling(async () => {
    const token = await getSessionToken();
    if (token) {
      const csrf = request.headers.get("x-csrf-token");
      if (!verifyCsrfToken(token, csrf)) {
        throw new AppError({ message: "Invalid CSRF token", status: 403, code: "FORBIDDEN" });
      }
    }
    const result = await logout();
    return ok(result);
  });
}
