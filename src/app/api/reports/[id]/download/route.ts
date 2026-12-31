import { NextRequest, NextResponse } from "next/server";
import { withErrorHandling } from "@/server/http/response";
import { requireAuth } from "@/server/auth/require-auth";
import { buildReportFile } from "@/server/services/analytics.service";

export async function GET(_request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  return withErrorHandling(async () => {
    const actor = await requireAuth();
    const { id } = await params;
    const file = await buildReportFile(actor, id);
    return new NextResponse(new Uint8Array(file.bytes), {
      status: 200,
      headers: {
        "content-type": file.contentType,
        "content-disposition": 'attachment; filename="' + file.filename + '"',
      },
    });
  });
}
