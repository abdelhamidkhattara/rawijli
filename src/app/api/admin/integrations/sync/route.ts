import { NextRequest } from "next/server";
import { runScheduledHttpJob } from "@/server/jobs/http-runner";
import { syncConnectedLiveAccounts } from "@/server/services/connection-maintenance.service";

export async function POST(request: NextRequest) {
  return runScheduledHttpJob("sync_connected_accounts", request, (actor) => syncConnectedLiveAccounts(actor));
}
