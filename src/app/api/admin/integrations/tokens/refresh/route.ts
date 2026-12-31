import { NextRequest } from "next/server";
import { runScheduledHttpJob } from "@/server/jobs/http-runner";
import { refreshExpiringConnectionTokens } from "@/server/services/connection-maintenance.service";

export async function POST(request: NextRequest) {
  return runScheduledHttpJob("refresh_connection_tokens", request, (actor) => refreshExpiringConnectionTokens(actor));
}
