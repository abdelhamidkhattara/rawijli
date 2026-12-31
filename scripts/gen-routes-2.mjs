import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

const root = join(process.cwd(), "src", "app", "api");
const files = {};

/* ---------------- connections ---------------- */
files["connections/status/route.ts"] = `import { ok, withErrorHandling } from "@/server/http/response";
import { requireAuth } from "@/server/auth/require-auth";
import { integrationStatus } from "@/server/services/connection.service";

export async function GET() {
  return withErrorHandling(async () => {
    await requireAuth();
    return ok(integrationStatus());
  });
}
`;

files["connections/accounts/route.ts"] = `import { NextRequest } from "next/server";
import { ok, withErrorHandling } from "@/server/http/response";
import { requireAuth } from "@/server/auth/require-auth";
import { listSandboxAccounts } from "@/server/services/connection.service";

export async function GET(request: NextRequest) {
  return withErrorHandling(async () => {
    await requireAuth();
    return ok(listSandboxAccounts(request.nextUrl.searchParams.get("kind")));
  });
}
`;

files["connections/route.ts"] = `import { NextRequest } from "next/server";
import { ok, withErrorHandling } from "@/server/http/response";
import { requireAuth } from "@/server/auth/require-auth";
import { readJson } from "@/server/http/request";
import { connectSandbox } from "@/server/services/connection.service";

export async function POST(request: NextRequest) {
  return withErrorHandling(async () => {
    const actor = await requireAuth(request);
    const body = await readJson(request);
    const result = await connectSandbox(actor, body);
    return ok(result.connection, { status: result.created ? 201 : 200 });
  });
}
`;

files["connections/[id]/action/route.ts"] = `import { NextRequest } from "next/server";
import { ok, withErrorHandling } from "@/server/http/response";
import { requireAuth } from "@/server/auth/require-auth";
import { readJson } from "@/server/http/request";
import { connectionAction } from "@/server/services/connection.service";

export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  return withErrorHandling(async () => {
    const actor = await requireAuth(request);
    const { id } = await params;
    const body = await readJson(request);
    return ok(await connectionAction(actor, id, body));
  });
}
`;

files["connections/oauth/[platform]/route.ts"] = `import { NextRequest, NextResponse } from "next/server";
import { getSessionActor } from "@/server/auth/session";
import { AppError } from "@/server/http/errors";
import { appUrl } from "@/server/http/request";
import { OAUTH_STATE_COOKIE, oauthStart } from "@/server/services/connection.service";

function redirectTo(url: string) {
  return NextResponse.redirect(url);
}

function errorRedirect(message: string) {
  return redirectTo(appUrl() + "/app/connections?error=" + encodeURIComponent(message.slice(0, 300)));
}

export async function GET(request: NextRequest, { params }: { params: Promise<{ platform: string }> }) {
  const { platform } = await params;
  try {
    const actor = await getSessionActor();
    if (!actor) return redirectTo(appUrl() + "/login");
    if (actor.status === "suspended") {
      throw new AppError({ message: "Account suspended", status: 403, code: "FORBIDDEN" });
    }
    const result = await oauthStart(actor, platform, request.nextUrl.searchParams);
    const response = redirectTo(result.url);
    if (result.cookie) {
      response.cookies.set({
        name: OAUTH_STATE_COOKIE,
        value: result.cookie.value,
        httpOnly: true,
        sameSite: "lax",
        secure: process.env.NODE_ENV === "production",
        path: "/",
        maxAge: result.cookie.maxAge,
      });
    }
    return response;
  } catch (error) {
    const message = error instanceof AppError ? error.message : "Connection failed. Try again.";
    return errorRedirect(message);
  }
}
`;

files["connections/oauth/[platform]/callback/route.ts"] = `import { NextRequest, NextResponse } from "next/server";
import { getSessionActor } from "@/server/auth/session";
import { appUrl } from "@/server/http/request";
import { OAUTH_STATE_COOKIE, oauthCallback } from "@/server/services/connection.service";

function clearStateCookie(response: NextResponse) {
  response.cookies.set({
    name: OAUTH_STATE_COOKIE,
    value: "",
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge: 0,
  });
  return response;
}

export async function GET(request: NextRequest, { params }: { params: Promise<{ platform: string }> }) {
  const { platform } = await params;
  const actor = await getSessionActor();
  if (!actor) {
    return clearStateCookie(NextResponse.redirect(appUrl() + "/login"));
  }
  const cookieState = request.cookies.get(OAUTH_STATE_COOKIE)?.value ?? null;
  const result = await oauthCallback(actor, platform, request.nextUrl.searchParams, cookieState);
  return clearStateCookie(NextResponse.redirect(result.url));
}
`;

/* ---------------- public ---------------- */
files["public/freelancers/route.ts"] = `import { NextRequest } from "next/server";
import { ok, withErrorHandling } from "@/server/http/response";
import { listPublicFreelancers } from "@/server/services/marketplace.service";

export async function GET(request: NextRequest) {
  return withErrorHandling(async () => {
    return ok(await listPublicFreelancers(request.nextUrl.searchParams));
  });
}
`;

files["public/freelancers/[id]/route.ts"] = `import { NextRequest } from "next/server";
import { ok, withErrorHandling } from "@/server/http/response";
import { publicFreelancerProfile } from "@/server/services/marketplace.service";

export async function GET(_request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  return withErrorHandling(async () => {
    const { id } = await params;
    return ok(await publicFreelancerProfile(id));
  });
}
`;

/* ---------------- marketplace ---------------- */
files["marketplace/freelancers/route.ts"] = `import { NextRequest } from "next/server";
import { ok, withErrorHandling } from "@/server/http/response";
import { requireAuth } from "@/server/auth/require-auth";
import { listMarketplaceFreelancers } from "@/server/services/marketplace.service";

export async function GET(request: NextRequest) {
  return withErrorHandling(async () => {
    const actor = await requireAuth();
    return ok(await listMarketplaceFreelancers(actor, request.nextUrl.searchParams));
  });
}
`;

files["marketplace/freelancers/[id]/route.ts"] = `import { NextRequest } from "next/server";
import { ok, withErrorHandling } from "@/server/http/response";
import { requireAuth } from "@/server/auth/require-auth";
import { getFreelancerProfile } from "@/server/services/marketplace.service";

export async function GET(_request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  return withErrorHandling(async () => {
    const actor = await requireAuth();
    const { id } = await params;
    return ok(await getFreelancerProfile(actor, id));
  });
}
`;

files["marketplace/jobs/route.ts"] = `import { NextRequest } from "next/server";
import { ok, withErrorHandling } from "@/server/http/response";
import { requireAuth } from "@/server/auth/require-auth";
import { readJson } from "@/server/http/request";
import { createJob, listJobs } from "@/server/services/marketplace.service";

export async function GET(request: NextRequest) {
  return withErrorHandling(async () => {
    const actor = await requireAuth();
    return ok(await listJobs(actor, request.nextUrl.searchParams));
  });
}

export async function POST(request: NextRequest) {
  return withErrorHandling(async () => {
    const actor = await requireAuth(request);
    const body = await readJson(request);
    return ok(await createJob(actor, body), { status: 201 });
  });
}
`;

files["marketplace/jobs/ai-draft/route.ts"] = `import { NextRequest } from "next/server";
import { ok, withErrorHandling } from "@/server/http/response";
import { requireAuth } from "@/server/auth/require-auth";
import { readJson } from "@/server/http/request";
import { aiDraftJob } from "@/server/services/marketplace.service";

export async function POST(request: NextRequest) {
  return withErrorHandling(async () => {
    const actor = await requireAuth(request);
    const body = await readJson(request);
    return ok(await aiDraftJob(actor, body));
  });
}
`;

files["marketplace/jobs/[id]/route.ts"] = `import { NextRequest } from "next/server";
import { ok, withErrorHandling } from "@/server/http/response";
import { requireAuth } from "@/server/auth/require-auth";
import { readJson } from "@/server/http/request";
import { updateJob } from "@/server/services/marketplace.service";

export async function PATCH(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  return withErrorHandling(async () => {
    const actor = await requireAuth(request);
    const { id } = await params;
    const body = await readJson(request);
    return ok(await updateJob(actor, id, body));
  });
}
`;

files["marketplace/jobs/[id]/propose/route.ts"] = `import { NextRequest } from "next/server";
import { ok, withErrorHandling } from "@/server/http/response";
import { requireAuth } from "@/server/auth/require-auth";
import { readJson } from "@/server/http/request";
import { proposeToJob } from "@/server/services/marketplace.service";

export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  return withErrorHandling(async () => {
    const actor = await requireAuth(request);
    const { id } = await params;
    const body = await readJson(request);
    return ok(await proposeToJob(actor, id, body), { status: 201 });
  });
}
`;

files["marketplace/hire/route.ts"] = `import { NextRequest } from "next/server";
import { ok, withErrorHandling } from "@/server/http/response";
import { requireAuth } from "@/server/auth/require-auth";
import { readJson } from "@/server/http/request";
import { hire } from "@/server/services/marketplace.service";

export async function POST(request: NextRequest) {
  return withErrorHandling(async () => {
    const actor = await requireAuth(request);
    const body = await readJson(request);
    return ok(await hire(actor, body), { status: 201 });
  });
}
`;

files["marketplace/invitations/route.ts"] = `import { NextRequest } from "next/server";
import { ok, withErrorHandling } from "@/server/http/response";
import { requireAuth } from "@/server/auth/require-auth";
import { readJson } from "@/server/http/request";
import { createInvitation, listInvitations } from "@/server/services/marketplace.service";

export async function GET(request: NextRequest) {
  return withErrorHandling(async () => {
    const actor = await requireAuth();
    return ok(await listInvitations(actor, request.nextUrl.searchParams));
  });
}

export async function POST(request: NextRequest) {
  return withErrorHandling(async () => {
    const actor = await requireAuth(request);
    const body = await readJson(request);
    return ok(await createInvitation(actor, body), { status: 201 });
  });
}
`;

files["marketplace/invitations/[id]/route.ts"] = `import { NextRequest } from "next/server";
import { ok, withErrorHandling } from "@/server/http/response";
import { requireAuth } from "@/server/auth/require-auth";
import { readJson } from "@/server/http/request";
import { deleteInvitation, respondInvitation } from "@/server/services/marketplace.service";

export async function PATCH(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  return withErrorHandling(async () => {
    const actor = await requireAuth(request);
    const { id } = await params;
    const body = await readJson(request);
    return ok(await respondInvitation(actor, id, body));
  });
}

export async function DELETE(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  return withErrorHandling(async () => {
    const actor = await requireAuth(request);
    const { id } = await params;
    return ok(await deleteInvitation(actor, id));
  });
}
`;

files["marketplace/milestones/[id]/route.ts"] = `import { NextRequest } from "next/server";
import { ok, withErrorHandling } from "@/server/http/response";
import { requireAuth } from "@/server/auth/require-auth";
import { readJson } from "@/server/http/request";
import { milestoneAction } from "@/server/services/marketplace.service";

export async function PATCH(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  return withErrorHandling(async () => {
    const actor = await requireAuth(request);
    const { id } = await params;
    const body = await readJson(request);
    return ok(await milestoneAction(actor, id, body));
  });
}
`;

files["contracts/[id]/disputes/route.ts"] = `import { NextRequest } from "next/server";
import { ok, withErrorHandling } from "@/server/http/response";
import { requireAuth } from "@/server/auth/require-auth";
import { readJson } from "@/server/http/request";
import { openDispute } from "@/server/services/marketplace.service";

export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  return withErrorHandling(async () => {
    const actor = await requireAuth(request);
    const { id } = await params;
    const body = await readJson(request);
    return ok(await openDispute(actor, id, body), { status: 201 });
  });
}
`;

/* ---------------- deliverables ---------------- */
files["deliverables/route.ts"] = `import { NextRequest } from "next/server";
import { ok, withErrorHandling } from "@/server/http/response";
import { requireAuth } from "@/server/auth/require-auth";
import { createDeliverable, listDeliverables } from "@/server/services/deliverable.service";

export async function GET(request: NextRequest) {
  return withErrorHandling(async () => {
    const actor = await requireAuth();
    return ok(await listDeliverables(actor, request.nextUrl.searchParams));
  });
}

export async function POST(request: NextRequest) {
  return withErrorHandling(async () => {
    const actor = await requireAuth(request);
    return ok(await createDeliverable(actor, request), { status: 201 });
  });
}
`;

files["deliverables/[id]/revisions/route.ts"] = `import { NextRequest } from "next/server";
import { ok, withErrorHandling } from "@/server/http/response";
import { requireAuth } from "@/server/auth/require-auth";
import { reviseDeliverable } from "@/server/services/deliverable.service";

export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  return withErrorHandling(async () => {
    const actor = await requireAuth(request);
    const { id } = await params;
    return ok(await reviseDeliverable(actor, id, request), { status: 201 });
  });
}
`;

files["deliverables/[id]/review/route.ts"] = `import { NextRequest } from "next/server";
import { ok, withErrorHandling } from "@/server/http/response";
import { requireAuth } from "@/server/auth/require-auth";
import { readJson } from "@/server/http/request";
import { reviewDeliverable } from "@/server/services/deliverable.service";

export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  return withErrorHandling(async () => {
    const actor = await requireAuth(request);
    const { id } = await params;
    const body = await readJson(request);
    return ok(await reviewDeliverable(actor, id, body));
  });
}
`;

files["deliverables/[id]/comments/route.ts"] = `import { NextRequest } from "next/server";
import { ok, withErrorHandling } from "@/server/http/response";
import { requireAuth } from "@/server/auth/require-auth";
import { readJson } from "@/server/http/request";
import { commentDeliverable } from "@/server/services/deliverable.service";

export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  return withErrorHandling(async () => {
    const actor = await requireAuth(request);
    const { id } = await params;
    const body = await readJson(request);
    return ok(await commentDeliverable(actor, id, body), { status: 201 });
  });
}
`;

/* ---------------- messaging / notifications / copilot ---------------- */
files["threads/route.ts"] = `import { NextRequest } from "next/server";
import { ok, withErrorHandling } from "@/server/http/response";
import { requireAuth } from "@/server/auth/require-auth";
import { readJson } from "@/server/http/request";
import { createThread, listThreads } from "@/server/services/messaging.service";

export async function GET() {
  return withErrorHandling(async () => {
    const actor = await requireAuth();
    return ok(await listThreads(actor));
  });
}

export async function POST(request: NextRequest) {
  return withErrorHandling(async () => {
    const actor = await requireAuth(request);
    const body = await readJson(request);
    const result = await createThread(actor, body);
    return ok(result, { status: result.created ? 201 : 200 });
  });
}
`;

files["threads/[id]/messages/route.ts"] = `import { NextRequest } from "next/server";
import { ok, withErrorHandling } from "@/server/http/response";
import { requireAuth } from "@/server/auth/require-auth";
import { listMessages, sendMessage } from "@/server/services/messaging.service";

export async function GET(_request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  return withErrorHandling(async () => {
    const actor = await requireAuth();
    const { id } = await params;
    return ok(await listMessages(actor, id));
  });
}

export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  return withErrorHandling(async () => {
    const actor = await requireAuth(request);
    const { id } = await params;
    return ok(await sendMessage(actor, id, request), { status: 201 });
  });
}
`;

files["notifications/route.ts"] = `import { NextRequest } from "next/server";
import { ok, withErrorHandling } from "@/server/http/response";
import { requireAuth } from "@/server/auth/require-auth";
import { listNotifications } from "@/server/services/messaging.service";

export async function GET(request: NextRequest) {
  return withErrorHandling(async () => {
    const actor = await requireAuth();
    return ok(await listNotifications(actor, request.nextUrl.searchParams));
  });
}
`;

files["notifications/read-all/route.ts"] = `import { NextRequest } from "next/server";
import { ok, withErrorHandling } from "@/server/http/response";
import { requireAuth } from "@/server/auth/require-auth";
import { markAllNotificationsRead } from "@/server/services/messaging.service";

export async function POST(request: NextRequest) {
  return withErrorHandling(async () => {
    const actor = await requireAuth(request);
    return ok(await markAllNotificationsRead(actor));
  });
}
`;

files["notifications/[id]/read/route.ts"] = `import { NextRequest } from "next/server";
import { ok, withErrorHandling } from "@/server/http/response";
import { requireAuth } from "@/server/auth/require-auth";
import { markNotificationRead } from "@/server/services/messaging.service";

export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  return withErrorHandling(async () => {
    const actor = await requireAuth(request);
    const { id } = await params;
    return ok(await markNotificationRead(actor, id));
  });
}
`;

files["copilot/ask/route.ts"] = `import { NextRequest } from "next/server";
import { ok, withErrorHandling } from "@/server/http/response";
import { requireAuth } from "@/server/auth/require-auth";
import { readJson } from "@/server/http/request";
import { askCopilot } from "@/server/services/copilot.service";

export async function POST(request: NextRequest) {
  return withErrorHandling(async () => {
    const actor = await requireAuth(request);
    const body = await readJson(request);
    return ok(await askCopilot(actor, body));
  });
}
`;

for (const [rel, content] of Object.entries(files)) {
  const full = join(root, rel);
  mkdirSync(dirname(full), { recursive: true });
  writeFileSync(full, content, "utf8");
}
console.log("wrote", Object.keys(files).length, "files");
