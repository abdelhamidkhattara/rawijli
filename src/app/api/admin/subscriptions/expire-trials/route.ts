import { NextRequest } from "next/server";
import { runScheduledHttpJob } from "@/server/jobs/http-runner";
import { expireTrialingSubscriptions } from "@/server/services/subscription.service";

export async function POST(request: NextRequest) {
  return runScheduledHttpJob("expire_trialing_subscriptions", request, (actor) => expireTrialingSubscriptions(actor));
}
