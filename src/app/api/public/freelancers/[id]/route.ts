import { NextRequest } from "next/server";
import { ok, withErrorHandling } from "@/server/http/response";
import { publicFreelancerProfile } from "@/server/services/marketplace.service";

export async function GET(_request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  return withErrorHandling(async () => {
    const { id } = await params;
    return ok(await publicFreelancerProfile(id));
  });
}
