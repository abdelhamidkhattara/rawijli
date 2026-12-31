import { NextRequest, NextResponse } from "next/server";
import { withErrorHandling } from "@/server/http/response";
import { requireAuth } from "@/server/auth/require-auth";
import { exportAnalyticsCsv } from "@/server/services/analytics.service";

export async function GET(request: NextRequest, { params }: { params: Promise<{ workspaceId: string }> }) {
  return withErrorHandling(async () => {
    const actor = await requireAuth();
    const { workspaceId } = await params;
    const { csv, filename } = await exportAnalyticsCsv(actor, workspaceId, request.nextUrl.searchParams);
    return new NextResponse(csv, {
      status: 200,
      headers: {
        "content-type": "text/csv; charset=utf-8",
        "content-disposition": 'attachment; filename="' + filename + '"',
      },
    });
  });
}
