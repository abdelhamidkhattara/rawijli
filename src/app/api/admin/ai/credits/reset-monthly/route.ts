import { NextRequest } from "next/server";
import { runScheduledHttpJob } from "@/server/jobs/http-runner";
import { resetMonthlyAiCredits } from "@/server/ai/credits";

export async function POST(request: NextRequest) {
  return runScheduledHttpJob("reset_monthly_ai_credits", request, (actor) =>
    resetMonthlyAiCredits({ actor: actor.role === "system" ? null : actor, trigger: "admin-api" }),
  );
}
