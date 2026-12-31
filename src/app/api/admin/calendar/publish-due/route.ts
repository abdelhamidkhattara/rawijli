import { NextRequest } from "next/server";
import { runScheduledHttpJob } from "@/server/jobs/http-runner";
import { publishDueCalendarItems } from "@/server/services/publishing.service";

export async function POST(request: NextRequest) {
  return runScheduledHttpJob("publish_due_calendar", request, (actor) => publishDueCalendarItems(actor));
}
